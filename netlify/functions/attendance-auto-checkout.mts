import { readWake } from './_shared/automation-wake.mts'
import { deploymentContext, withDeploymentContext } from './_shared/portal-notification-storage.mts'
import { sendPushToUsers } from './_shared/push-core.mts'
import { getStore } from '@netlify/blobs'
import type { Config, Context } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
import { createAttendanceService } from './_shared/attendance-service.mts'
import { createAttendanceRepository } from './_shared/neon-attendance.mts'
import { databaseConnectionString } from './_shared/database-connection.mts'
import {
  autoEventId,
  flexCheckoutDeadline,
  normalCheckoutDeadline,
} from './_shared/attendance-automation-policy.mts'
import {
  findScheduleTiming,
  finishFlexAutoShift,
  nextPublishedShiftStart,
  writeAutomationScheduleAudit,
} from './_shared/attendance-auto-shift.mts'

type OpenSession = {
  userId: string
  phase: 'working' | 'paused'
  clockInAt: string
  latestAt: string
  scheduleId: string | null
  objectId: string | null
}

type ScheduleTiming = {
  source: string
  scheduledEndAt: string
}

export function checkoutDeadlineForSession(session: Pick<OpenSession, 'clockInAt'>, timing: ScheduleTiming) {
  return timing.source === 'attendance-flex'
    ? flexCheckoutDeadline(session.clockInAt)
    : normalCheckoutDeadline(timing.scheduledEndAt)
}

export function automaticActionsForPhase(phase: string) {
  return phase === 'paused' ? ['break-end', 'clock-out'] : ['clock-out']
}

async function listOpenSessions(userId: string | null, now: Date, recentOnly: boolean): Promise<OpenSession[]> {
  const database = getDatabase()
  const result = await database.pool.query(
    `WITH latest AS (
       SELECT DISTINCT ON (e.user_id)
              e.user_id, e.action, e.client_occurred_at, e.schedule_id, e.object_id
         FROM attendance_events e
        WHERE ($1::text IS NULL OR e.user_id = $1::text)
          AND (NOT $3::boolean OR e.event_date >= ($2::timestamptz AT TIME ZONE 'Europe/Berlin')::date - 1)
        ORDER BY e.user_id, e.client_occurred_at DESC, e.server_occurred_at DESC, e.id DESC
     )
     SELECT l.user_id, l.action, l.client_occurred_at AS latest_at,
            COALESCE(start_event.schedule_id,l.schedule_id) AS schedule_id,
            COALESCE(start_event.object_id,l.object_id) AS object_id,
            start_event.client_occurred_at AS clock_in_at
       FROM latest l
       JOIN LATERAL (
         SELECT e.client_occurred_at, e.schedule_id, e.object_id
           FROM attendance_events e
          WHERE e.user_id = l.user_id
            AND e.action = 'clock-in'
            AND e.client_occurred_at <= l.client_occurred_at
          ORDER BY e.client_occurred_at DESC, e.server_occurred_at DESC, e.id DESC
          LIMIT 1
       ) start_event ON true
       JOIN schedule_shifts s ON s.id=COALESCE(start_event.schedule_id,l.schedule_id)
          AND s.employee_user_id=l.user_id AND s.status='published'
      WHERE l.action IN ('clock-in', 'break-start', 'break-end')
        AND CASE WHEN s.source='attendance-flex' THEN start_event.client_occurred_at+interval '12 hours'
          ELSE ((s.shift_date+s.end_time+CASE WHEN s.end_time<=s.start_time THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE 'Europe/Berlin')+interval '30 minutes'
          END <= $2::timestamptz
      ORDER BY l.user_id`,
    [userId, now.toISOString(), recentOnly],
  )
  return result.rows.map((row) => ({
    userId: String(row.user_id),
    phase: row.action === 'break-start' ? 'paused' : 'working',
    clockInAt: new Date(row.clock_in_at).toISOString(),
    latestAt: new Date(row.latest_at).toISOString(),
    scheduleId: row.schedule_id == null ? null : String(row.schedule_id),
    objectId: row.object_id == null ? null : String(row.object_id),
  }))
}

// Minute timer, hourly reconciliation and the per-user refresh can race.
// Claim the same committed clock-out only once across all three entry points.
async function confirmCheckout(userId: string, shiftId: string, deadline: Date) {
  if (deploymentContext() !== 'production') return
  const access = await getStore({name:'portal-access', consistency:'strong'})
    .get('access/' + userId, {type:'json'}) as {status?:string;role?:string} | null
  if (access?.status !== 'active' || access.role === 'pending') return
  const db = getDatabase()
  const key = autoEventId('clock-out', userId, deadline)
  const claim = await db.pool.query(
    'INSERT INTO schedule_push_reminders(reminder_key,shift_id,scheduled_start,user_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING reminder_key',
    [key, shiftId, deadline.toISOString(), userId])
  if (!claim.rows.length) return
  const clock = deadline.toLocaleTimeString('de-DE', { timeZone:'Europe/Berlin', hour:'2-digit', minute:'2-digit' })
  await sendPushToUsers({
    eventKey: key, userIds: [userId], signal: {kind:'checkout', minutes:0, clock},
    title: 'HABUN – Stempeluhr', body: 'Du wurdest um ' + clock + ' Uhr automatisch ausgestempelt.',
    url: '/?view=attendance',
  })
  await db.pool.query("UPDATE schedule_push_reminders SET status='processed',processed_at=now() WHERE reminder_key=$1", [key])
}

async function runAutoCheckout(userId: string | null, now = new Date(), recentOnly = false) {
  const connectionString = databaseConnectionString()
  if (!connectionString) {
    console.error('Attendance auto-checkout skipped: database is not configured')
    return { checked: 0, checkedOut: 0, scanFailed: true }
  }

  let sessions: OpenSession[] = []
  try {
    sessions = await listOpenSessions(userId, now, recentOnly)
  } catch (error) {
    console.error('Attendance auto-checkout open-session lookup failed', error)
    return { checked: 0, checkedOut: 0, scanFailed: true }
  }

  if (!sessions.length) return { checked: 0, checkedOut: 0 }
  const repository = await createAttendanceRepository(connectionString)
  const service = createAttendanceService({ repository })
  let checkedOut = 0
  for (const session of sessions) {
    if (!session.scheduleId) continue
    try {
      const timing = await findScheduleTiming(session.scheduleId)
      if (!timing || timing.employeeUserId !== session.userId) continue
      const deadline = checkoutDeadlineForSession(session, timing)
      if (now.getTime() < deadline.getTime()) continue

      const nextStart = await nextPublishedShiftStart(session.userId, timing.scheduledStartAt)
      if (nextStart && new Date(nextStart).getTime() <= deadline.getTime()) {
        // Hourly safety scan records conflicts; the minute scan must not flood the audit log.
        if (!recentOnly) await writeAutomationScheduleAudit('auto-checkout-conflict', timing.id, {
          employeeUserId: session.userId,
          deadline: deadline.toISOString(),
          nextShiftStart: nextStart,
        })
        continue
      }

      const systemActor = {
        userId: session.userId,
        actorId: 'system:auto-checkout',
        email: 'system@habun.invalid',
        role: 'system',
      }
      for (const action of automaticActionsForPhase(session.phase)) {
        await service.record(systemActor, {
          action,
          clientEventId: autoEventId(action, session.userId, deadline),
          clientOccurredAt: deadline.toISOString(),
          scheduleId: timing.id,
          objectId: timing.objectId || session.objectId,
          offlineCaptured: false,
          location: null,
        })
      }
      if (timing.source === 'attendance-flex') {
        await finishFlexAutoShift(timing.id, session.userId, deadline)
      }
      checkedOut += 1
      try { await confirmCheckout(session.userId, timing.id, deadline) }
      catch { console.error('Auto-checkout confirmation failed') }
    } catch (error) {
      console.error('Attendance auto-checkout session failed', { userId: session.userId, scheduleId: session.scheduleId, error })
    }
  }
  return { checked: sessions.length, checkedOut }
}

export async function runAutoCheckoutForUser(userId: string, now = new Date()) {
  const normalizedUserId = String(userId || '').trim()
  if (!normalizedUserId) throw new TypeError('Benutzer-ID ist erforderlich.')
  return runAutoCheckout(normalizedUserId, now)
}

// Reuse the already scheduled minute reminder worker; restrict its scan to recent
// events. The independent hourly job remains a safety net for older sessions.
export async function runDueAutoCheckouts(now = new Date()) {
  return runAutoCheckout(null, now, true)
}
export default async function attendanceAutoCheckout(_request: Request, context: Context) {
  if (context.deploy?.context !== 'production') return
  if ((await readWake())?.skipHourly) return
  await withDeploymentContext(context, () => runAutoCheckout(null, new Date()))
}

export const config: Config = { schedule: '@hourly' }
