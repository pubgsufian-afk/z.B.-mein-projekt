import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_PORTAL_FEATURES, normalizePortalFeatures, timeOffOperationBlocked, FEATURE_ADMIN_ROLES } from '../netlify/functions/_shared/portal-feature-policy.mjs'

// Safe default: missing, broken or non-boolean settings keep the feature disabled.
assert.equal(DEFAULT_PORTAL_FEATURES.timeOffRequests, false)
for (const stored of [null, undefined, {}, 'x', { timeOffRequests: 'true' }, { timeOffRequests: 1 }]) {
  assert.equal(normalizePortalFeatures(stored).timeOffRequests, false)
}
assert.equal(normalizePortalFeatures({ timeOffRequests: true }).timeOffRequests, true)

const off = { timeOffRequests: false }
const on = { timeOffRequests: true }
// Disabled: the request workflow is blocked server-side ...
for (const action of ['request', 'decide', 'withdraw']) assert.equal(timeOffOperationBlocked(off, { method: 'POST', action }), true, action)
assert.equal(timeOffOperationBlocked(off, { method: 'GET', resource: 'all' }), true)
assert.equal(timeOffOperationBlocked(off, { method: 'GET', resource: 'requests' }), true)
assert.equal(timeOffOperationBlocked(off, { method: 'GET' }), true)
// ... while the Dienstplan day-off functions keep working unchanged.
assert.equal(timeOffOperationBlocked(off, { method: 'GET', resource: 'days' }), false)
for (const action of ['set-day-off', 'remove-day-off']) assert.equal(timeOffOperationBlocked(off, { method: 'POST', action }), false, action)
// Re-enabled: everything is available again.
for (const action of ['request', 'decide', 'withdraw', 'set-day-off', 'remove-day-off']) assert.equal(timeOffOperationBlocked(on, { method: 'POST', action }), false)
for (const resource of ['all', 'requests', 'days']) assert.equal(timeOffOperationBlocked(on, { method: 'GET', resource }), false)
assert.deepEqual([...FEATURE_ADMIN_ROLES], ['owner', 'admin'])

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const api = read('netlify/functions/time-off.mts')
const endpoint = read('netlify/functions/portal-features.mts')
const store = read('netlify/functions/_shared/portal-feature-settings.mts')
const app = read('frontend/src/App.jsx')
assert.match(api, /timeOffOperationBlocked\(await readPortalFeatures\(\), \{ method: 'GET'/)
assert.match(api, /timeOffOperationBlocked\(await readPortalFeatures\(\), \{ method: 'POST'/)
assert.match(api, /FEATURE_DISABLED/)
assert.match(endpoint, /verifyRequestOrigin/)
assert.match(endpoint, /if \(!administration\) return json\(\{ message: 'Keine Berechtigung\.' \}, 403\)/)
assert.match(endpoint, /path: '\/api\/portal-features'/)
assert.match(store, /getDeployStore/, 'previews must never write production feature settings')
assert.doesNotMatch(store, /\.delete\(/)
assert.match(app, /\.filter\(\(item\) => item\.key !== 'time-off' \|\| timeOffEnabled\)/)
assert.match(app, /\{timeOffEnabled && <button type="button" className=\{page === 'time-off'/)
assert.match(app, /<PortalFeatureSettings /)
console.log('PASS portal feature switch for Wunschfreie Tage')
