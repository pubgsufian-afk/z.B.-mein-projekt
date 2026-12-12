import type { Config, Context } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { currentPortalActor } from './_shared/portal-role.mts'
import {
  pushPublicKey,
  readPushMessage,
  registerPushDevice,
  sendDeviceTestPush,
  sendPortalPush,
  unregisterPushDevice,
} from './_shared/push-core.mts'

const MANAGEMENT = new Set(['owner', 'admin', 'manager', 'scheduler'])

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex',
    },
  })
}

export default async function push(request: Request, _context: Context) {
  const url = new URL(request.url)

  if (request.method === 'GET' && url.searchParams.get('resource') === 'public-key') {
    try {
      return json({ publicKey: await pushPublicKey() })
    } catch (error) {
      console.error('Portal push public key', error)
      return json({ message: 'Push konnte nicht vorbereitet werden.' }, 503)
    }
  }

  if (request.method === 'GET' && url.searchParams.get('resource') === 'message') {
    const token = String(url.searchParams.get('token') || '').trim()
    if (!token) return json({ message: 'Geräte-Token fehlt.' }, 400)
    const message = await readPushMessage(token)
    return json({ message })
  }

  const current = await currentPortalActor()
  if (!current) return json({ message: 'Nicht angemeldet.' }, 401)
  if (current.role === 'pending') return json({ message: 'Das Konto ist noch nicht freigeschaltet.' }, 403)

  if (request.method !== 'POST') return json({ message: 'Methode nicht erlaubt.' }, 405)
  try { verifyRequestOrigin(request) } catch { return json({ message: 'Ungültige Anfragequelle.' }, 403) }

  const body = await request.json().catch(() => null) as Record<string, unknown> | null
  if (!body) return json({ message: 'Ungültige Anfrage.' }, 400)
  const action = String(body.action || '').trim()
  const actor = { userId: current.userId, email: current.email, role: current.role }

  if (action === 'subscribe') {
    const subscription = body.subscription as { endpoint?: unknown; keys?: { auth?: string; p256dh?: string } } | null
    const endpoint = String(subscription?.endpoint || '').trim()
    const existingToken = String(body.deviceToken || '').trim()
    if (!endpoint) return json({ message: 'Push-Abonnement fehlt.' }, 400)
    try {
      const {auth, p256dh} = subscription?.keys || {}
      const keys = auth && p256dh && /^[A-Za-z0-9_-]{22}={0,2}$/.test(auth) && /^[A-Za-z0-9_-]{87}=?$/.test(p256dh)
        ? {auth, p256dh} : undefined
      const mobile = typeof body.mobile === 'boolean' ? body.mobile : undefined
      return json(await registerPushDevice({...actor, keys, mobile}, endpoint, existingToken), 201)
    } catch (error) {
      return json({ message: error instanceof Error ? error.message : 'Push konnte nicht aktiviert werden.' }, 400)
    }
  }

  if (action === 'test') {
    const token = String(body.deviceToken || '').trim()
    if (!token) return json({ message: 'Geräte-Token fehlt.' }, 400)
    const result = await sendDeviceTestPush(actor, token)
    if (!result.targeted) return json({ message: 'Dieses Gerät ist nicht für das aktuelle Konto registriert.' }, 404)
    if (!result.delivered) return json({ ...result, message: 'Die Testbenachrichtigung konnte nicht zugestellt werden.' }, 502)
    return json(result)
  }

  if (action === 'unsubscribe') {
    const token = String(body.deviceToken || '').trim()
    if (!token) return json({ removed: false })
    return json({ removed: await unregisterPushDevice(actor, token) })
  }

  if (action === 'send') {
    if (!MANAGEMENT.has(String(current.role))) return json({ message: 'Keine Berechtigung.' }, 403)
    const targetUserId = String(body.targetUserId || '').trim() || undefined
    try {
      const result = await sendPortalPush({
        actorRole: String(current.role),
        targetUserId,
        title: String(body.title || 'Habun Mitarbeiterportal'),
        body: String(body.message || ''),
        url: String(body.url || '/'),
      })
      return json(result)
    } catch (error) {
      if (error instanceof TypeError) return json({ message: error.message }, 400)
      console.error('Portal push send', error)
      return json({ message: 'Die Benachrichtigung konnte nicht gesendet werden.' }, 500)
    }
  }

  return json({ message: 'Unbekannte Push-Aktion.' }, 400)
}

export const config: Config = { path: '/api/push' }
