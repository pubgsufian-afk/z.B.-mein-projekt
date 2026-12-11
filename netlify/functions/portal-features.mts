import type { Config, Context } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { currentPortalActor } from './_shared/portal-role.mts'
import { readPortalFeatures, writePortalFeatures } from './_shared/portal-feature-settings.mts'
import { FEATURE_ADMIN_ROLES } from './_shared/portal-feature-policy.mjs'
import { tryRecordPortalAdminChange } from './_shared/portal-private-audit-service.mts'

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } })
}

// Only the switch states are exposed; who changed them stays with administration.
const publicView = (features: { timeOffRequests: boolean }) => ({ timeOffRequests: features.timeOffRequests })

export default async function portalFeatures(request: Request, _context: Context) {
  const actor = await currentPortalActor()
  if (!actor) return json({ message: 'Bitte anmelden.' }, 401)
  if (actor.role === 'pending') return json({ message: 'Das Konto ist noch nicht freigeschaltet.' }, 403)
  const administration = FEATURE_ADMIN_ROLES.includes(actor.role)

  if (request.method === 'GET') {
    const features = await readPortalFeatures()
    return json({ features: administration ? features : publicView(features), canManage: administration })
  }
  if (request.method !== 'PUT') return json({ message: 'Methode nicht erlaubt.' }, 405)
  if (!administration) return json({ message: 'Keine Berechtigung.' }, 403)
  try { verifyRequestOrigin(request) } catch { return json({ message: 'Ungültige Anfragequelle.' }, 403) }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body.timeOffRequests !== 'boolean') return json({ message: 'Ungültige Eingabe.' }, 400)
  try {
    const previous = await readPortalFeatures()
    const features = await writePortalFeatures({ timeOffRequests: body.timeOffRequests }, { userId: actor.userId })
    await tryRecordPortalAdminChange({
      actor, category: 'Einstellungen',
      action: features.timeOffRequests ? 'Wunschfreie Tage aktiviert' : 'Wunschfreie Tage deaktiviert',
      entityId: 'feature:timeOffRequests',
      before: { timeOffRequests: previous.timeOffRequests }, after: { timeOffRequests: features.timeOffRequests },
    })
    return json({ features, canManage: true })
  } catch (error) {
    console.error('Portal feature settings write', error)
    return json({ message: 'Die Einstellung konnte nicht gespeichert werden.' }, 500)
  }
}

export const config: Config = { path: '/api/portal-features' }
