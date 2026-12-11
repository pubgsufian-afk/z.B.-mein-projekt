// Central, pure policy for switchable portal features. Kept free of runtime
// imports so the same rules can be verified by plain Node tests.

// Missing or unreadable settings always mean "disabled" (safe default).
export const DEFAULT_PORTAL_FEATURES = Object.freeze({ timeOffRequests: false })

export function normalizePortalFeatures(stored) {
  const source = stored && typeof stored === 'object' ? stored : {}
  return {
    timeOffRequests: source.timeOffRequests === true,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt.slice(0, 80) : '',
    updatedBy: typeof source.updatedBy === 'string' ? source.updatedBy.slice(0, 120) : '',
  }
}

// Only the "Wunschfreie Tage / Freiwünsche" workflow is switchable. Day-off
// entries maintained by scheduling (resource=days, set-day-off, remove-day-off)
// belong to the Dienstplan and stay available in every state.
export const TIME_OFF_REQUEST_ACTIONS = Object.freeze(['request', 'decide', 'withdraw'])
export const TIME_OFF_REQUEST_RESOURCES = Object.freeze(['all', 'requests'])

export function timeOffOperationBlocked(features, { method, action, resource }) {
  if (normalizePortalFeatures(features).timeOffRequests) return false
  if (String(method).toUpperCase() === 'GET') return TIME_OFF_REQUEST_RESOURCES.includes(String(resource || 'all'))
  return TIME_OFF_REQUEST_ACTIONS.includes(String(action || ''))
}

export const FEATURE_ADMIN_ROLES = Object.freeze(['owner', 'admin'])
