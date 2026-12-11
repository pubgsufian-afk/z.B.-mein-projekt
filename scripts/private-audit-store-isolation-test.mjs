// Regression test: the private owner audit (events + owner identity lock) and the
// "Wunschfreie Tage" feature switch must never read or write production blob
// stores outside the production deploy context. Everything runs against
// in-memory mocks; no network, no Netlify API, no production data.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const OWNER_EMAIL = 'owner@example.test'
const state = {
  calls: [], // { fn: 'getStore' | 'getDeployStore', name, op, key }
  stores: new Map(), // "<kind>:<name>" -> Map(key -> value)
  actor: null,
  deployContext: 'deploy-preview',
}
globalThis.__auditIsolation = state
globalThis.Netlify = {
  env: { get: (key) => key === 'PORTAL_PRIVATE_AUDIT_OWNER_EMAIL' || key === 'PORTAL_OWNER_EMAILS' ? OWNER_EMAIL : '' },
  get context() { return { deploy: { context: state.deployContext } } },
}

const blobsMock = `
const s = globalThis.__auditIsolation
function make(fn, opts) {
  const name = typeof opts === 'string' ? opts : opts?.name
  const id = fn + ':' + name
  if (!s.stores.has(id)) s.stores.set(id, new Map())
  const data = s.stores.get(id)
  const log = (op, key) => {
    s.calls.push({ fn, name, op, key })
    if (op !== 'open' && fn === 'getDeployStore' && s.failDeployStore) throw new Error('deploy store unavailable')
  }
  log('open')
  return {
    async get(key) { log('get', key); return data.has(key) ? structuredClone(data.get(key)) : null },
    async setJSON(key, value) { log('setJSON', key); data.set(key, structuredClone(value)) },
    async set(key, value) { log('set', key); data.set(key, value) },
    async delete(key) { log('delete', key); data.delete(key) },
    async list({ prefix = '' } = {}) {
      log('list', prefix)
      return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })) }
    },
  }
}
export function getStore(opts) { return make('getStore', opts) }
export function getDeployStore(opts) { return make('getDeployStore', opts) }
`
const mocks = {
  '@netlify/blobs': blobsMock,
  '@netlify/identity': "export async function getUser(){return globalThis.__auditIsolation.actor} export function verifyRequestOrigin(){}",
}

const dir = mkdtempSync(join(tmpdir(), 'audit-isolation-'))
async function load(entry) {
  const outfile = join(dir, entry.replace(/[^a-z0-9]/gi, '_') + '.mjs')
  await build({
    entryPoints: [resolve(entry)], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
    plugins: [{
      name: 'mocks',
      setup(b) {
        b.onResolve({ filter: /^@netlify\/(blobs|identity)$/ }, (args) => ({ path: args.path, namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, (args) => ({ contents: mocks[args.path], loader: 'js' }))
      },
    }],
  })
  return import(pathToFileURL(outfile).href + '?t=' + Date.now())
}

const PROD_AUDIT = 'getStore:habun-private-owner-audit'
const PREVIEW_AUDIT = 'getDeployStore:habun-private-owner-audit'
const PROD_FEATURES = 'getStore:portal-company-settings'
const seed = (id, entries) => state.stores.set(id, new Map(Object.entries(entries)))
const snapshot = (id) => JSON.stringify([...(state.stores.get(id) || new Map()).entries()])
const auditCalls = (fn) => state.calls.filter((c) => c.name === 'habun-private-owner-audit' && c.fn === fn && c.op !== 'open')
const prodWrites = () => state.calls.filter((c) => c.fn === 'getStore' && ['setJSON', 'set', 'delete'].includes(c.op))

try {
  const audit = await load('netlify/functions/_shared/portal-private-audit-service.mts')
  const features = (await load('netlify/functions/portal-features.mts')).default

  // Existing production data that must stay untouched by previews.
  const prodEvent = { id: 'p1', occurredAt: '2026-12-01T10:00:00.000Z', actorId: 'real-owner', actorRole: 'owner', category: 'Mitarbeiter', action: 'x' }
  seed(PROD_AUDIT, { 'owner/identity-lock': { userId: 'real-owner', boundAt: '2026-01-01T00:00:00.000Z' }, 'events/0000000000000001-p1': prodEvent })
  seed(PROD_FEATURES, { 'company/settings': { companyName: 'Prod GmbH' }, 'features/settings': { timeOffRequests: true, updatedAt: 'prod', updatedBy: 'real-owner' } })
  seed('getStore:portal-access', { 'access/admin-1': { role: 'admin', status: 'active' } })
  const prodAuditBefore = snapshot(PROD_AUDIT)
  const prodFeaturesBefore = snapshot(PROD_FEATURES)

  // ---- Non-production contexts (agent preview = deploy-preview, plus others) ----
  for (const context of ['deploy-preview', 'branch-deploy', 'dev', '']) {
    state.deployContext = context
    state.calls = []

    // 1) Preview switch toggling through the real endpoint (admin + owner).
    for (const [actor, value] of [[{ id: 'admin-1', email: 'admin@example.test' }, true], [{ id: 'preview-owner', email: OWNER_EMAIL }, false]]) {
      state.actor = actor
      const response = await features(new Request('https://preview.example.test/api/portal-features', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ timeOffRequests: value }),
      }), {})
      assert.equal(response.status, 200, context + ': toggle failed: ' + await response.clone().text())
      assert.equal((await response.json()).features.timeOffRequests, value)
    }

    // 2) Direct audit writes, listing, and the owner identity lock.
    await audit.recordPortalAdminChange({ actor: { userId: 'admin-1', role: 'admin', email: 'a@example.test' }, category: 'Test', action: 'direct' })
    await audit.tryRecordPortalAdminChange({ actor: { userId: 'admin-1', role: 'admin' }, category: 'Test', action: 'try' })
    const listed = await audit.listPortalAdminChanges()
    assert.ok(listed.length >= 4, context + ': preview audit events must be listed from the preview store')
    assert.ok(!listed.some((e) => e.id === 'p1'), context + ': preview must never list production audit events')

    // A preview-only identity can bind the lock in the preview store, never in production.
    assert.equal(await audit.isPrivateAuditOwner({ userId: 'preview-owner', role: 'owner', email: OWNER_EMAIL }), true)
    assert.equal(await audit.isPrivateAuditOwner({ userId: 'other-owner', role: 'owner', email: OWNER_EMAIL }), false)
    assert.equal(await audit.isPrivateAuditOwner({ userId: 'x', role: 'admin', email: OWNER_EMAIL }), false)

    assert.equal(audit.isProductionAuditContext(), false)
    assert.equal(auditCalls('getStore').length, 0, context + ': production audit store must not be read or written')
    assert.ok(state.calls.filter((c) => c.name === 'habun-private-owner-audit' && c.op === 'open').every((c) => c.fn === 'getDeployStore'))
    assert.ok(auditCalls('getDeployStore').some((c) => c.op === 'setJSON' && c.key === 'owner/identity-lock'))
    assert.ok(auditCalls('getDeployStore').some((c) => c.op === 'setJSON' && c.key.startsWith('events/')))
    assert.deepEqual(prodWrites(), [], context + ': no production blob store may be written')
    assert.equal(state.calls.filter((c) => c.name === 'portal-company-settings' && c.fn === 'getStore').length, 0, context + ': production feature switch untouched')
    assert.equal(snapshot(PROD_AUDIT), prodAuditBefore)
    assert.equal(snapshot(PROD_FEATURES), prodFeaturesBefore)
    state.stores.delete(PREVIEW_AUDIT) // next context = next isolated deploy store
  }

  // ---- Failure of the deploy store must NOT fall back to production ----
  state.deployContext = 'deploy-preview'
  state.calls = []
  state.failDeployStore = true
  await assert.rejects(audit.isPrivateAuditOwner({ userId: 'preview-owner', role: 'owner', email: OWNER_EMAIL }), /deploy store unavailable/)
  await audit.tryRecordPortalAdminChange({ actor: { userId: 'admin-1', role: 'admin' }, category: 'Test', action: 'fails quietly' })
  await assert.rejects(audit.listPortalAdminChanges(), /deploy store unavailable/)
  state.failDeployStore = false
  assert.equal(auditCalls('getStore').length, 0, 'errors must never fall back to the production audit store')
  assert.equal(snapshot(PROD_AUDIT), prodAuditBefore)

  // ---- Production uses exactly the existing shared store, keys and lock ----
  state.deployContext = 'production'
  state.calls = []
  assert.equal(audit.isProductionAuditContext(), true)
  assert.equal(await audit.isPrivateAuditOwner({ userId: 'real-owner', role: 'owner', email: OWNER_EMAIL }), true)
  assert.equal(await audit.isPrivateAuditOwner({ userId: 'preview-owner', role: 'owner', email: OWNER_EMAIL }), false, 'existing production lock stays authoritative')
  await audit.recordPortalAdminChange({ actor: { userId: 'real-owner', role: 'owner' }, category: 'Test', action: 'prod' })
  const prodListed = await audit.listPortalAdminChanges()
  assert.ok(prodListed.some((e) => e.id === 'p1'), 'existing production audit entries remain readable')
  assert.equal(auditCalls('getDeployStore').length, 0, 'production must not use a deploy store for the audit')
  assert.ok(state.calls.filter((c) => c.name === 'habun-private-owner-audit' && c.op === 'open').every((c) => c.fn === 'getStore'))
  const prodStore = state.stores.get(PROD_AUDIT)
  assert.deepEqual(prodStore.get('owner/identity-lock'), { userId: 'real-owner', boundAt: '2026-01-01T00:00:00.000Z' }, 'production lock unchanged')
  assert.deepEqual(prodStore.get('events/0000000000000001-p1'), prodEvent, 'existing production event unchanged')
  assert.equal([...prodStore.keys()].filter((k) => k.startsWith('events/')).length, 2, 'production only gained the new event')
  assert.equal(state.calls.filter((c) => c.op === 'delete').length, 0, 'nothing is ever deleted')

  console.log('PASS: private audit + identity lock + feature switch isolated from production in previews; production keeps the existing store')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
