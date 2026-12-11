import { getDeployStore, getStore } from '@netlify/blobs'
import { DEFAULT_PORTAL_FEATURES, normalizePortalFeatures } from './portal-feature-policy.mjs'

export type PortalFeatures = { timeOffRequests: boolean; updatedAt: string; updatedBy: string }

// Stored next to the existing company settings (same store, separate key), so the
// company data itself is never rewritten by a feature toggle.
const STORE_NAME = 'portal-company-settings'
const KEY = 'features/settings'

function featureStore() {
  const production = typeof Netlify !== 'undefined' && Netlify.context?.deploy?.context === 'production'
  return production
    ? getStore({ name: STORE_NAME, consistency: 'strong' })
    : getDeployStore({ name: STORE_NAME })
}

export async function readPortalFeatures(): Promise<PortalFeatures> {
  try {
    return normalizePortalFeatures(await featureStore().get(KEY, { type: 'json' })) as PortalFeatures
  } catch (error) {
    console.error('Portal feature settings read failed; using safe defaults', error)
    return normalizePortalFeatures(DEFAULT_PORTAL_FEATURES) as PortalFeatures
  }
}

export async function writePortalFeatures(input: { timeOffRequests: boolean }, audit: { userId?: string } = {}) {
  const current = await readPortalFeatures()
  const next = normalizePortalFeatures({
    ...current,
    timeOffRequests: input.timeOffRequests === true,
    updatedAt: new Date().toISOString(),
    updatedBy: String(audit.userId || ''),
  }) as PortalFeatures
  await featureStore().setJSON(KEY, next)
  return next
}
