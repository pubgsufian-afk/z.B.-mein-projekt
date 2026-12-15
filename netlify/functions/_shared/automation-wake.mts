import { getStore } from '@netlify/blobs'

// A hint only. The scheduled job still runs every minute. Never cache recipients,
// attendance data or delivery decisions. Recheck at least at each full hour.
const key = 'next-check-v1'
const store = () => getStore({ name: 'automation-wake', consistency: 'strong' })

export async function invalidateWake() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await store().setJSON(key, { until: 0, revision: crypto.randomUUID() })
      return
    } catch { /* A committed shift or attendance change must still succeed. */ }
  }
  console.error('Automation wake invalidation failed')
}

// Include all published assignments, even without an active employee or clock-in.
// The real delivery and checkout queries apply the eligibility checks.
export const wakeSQL = `
WITH shifts AS (
  SELECT ((shift_date + start_time) AT TIME ZONE 'Europe/Berlin') AS starts,
         ((shift_date + end_time + CASE WHEN end_time <= start_time THEN interval '1 day'
             ELSE interval '0 day' END) AT TIME ZONE 'Europe/Berlin') AS ends
    FROM schedule_shifts
   WHERE status='published'
     AND shift_date BETWEEN (now() AT TIME ZONE 'Europe/Berlin')::date-2
                        AND (now() AT TIME ZONE 'Europe/Berlin')::date+1
), deadlines AS (
  SELECT event_at FROM shifts CROSS JOIN LATERAL (VALUES
    (starts - interval '30 minutes'), (starts - interval '5 minutes'),
    (ends - interval '30 minutes'), (ends - interval '5 minutes'), (ends),
    (ends + interval '25 minutes'), (ends + interval '30 minutes')
  ) AS times(event_at)
  UNION ALL
  SELECT client_occurred_at + interval '12 hours'
    FROM attendance_events
   WHERE action='clock-in' AND client_occurred_at >= now() - interval '12 hours 2 minutes'
)
SELECT least(date_trunc('hour',now()) + interval '1 hour', min(event_at)) AS wake_at
  FROM deadlines WHERE event_at >= now() - interval '2 minutes'`

export async function readWake() {
  try {
    const entry = await store().getWithMetadata(key, { type: 'json' })
    const until = entry?.data?.until
    const now = Date.now()
    const skip = Number.isSafeInteger(until) && until > now + 15000 && until <= now + 3600000
    return { skip, etag: entry?.etag }
  } catch { return null }
}

export async function rememberWake(snapshot: {etag?: string}, pool: {query: Function}) {
  try {
    const { rows } = await pool.query(wakeSQL)
    const until = new Date(rows[0].wake_at).getTime()
    if (!(until > Date.now() + 15000)) return
    // A concurrent schedule edit or clock event supersedes this snapshot.
    await store().setJSON(key, { until }, snapshot.etag ? { onlyIfMatch: snapshot.etag } : { onlyIfNew: true })
  } catch { console.warn('Automation wake unavailable, using minute checks') }
}
