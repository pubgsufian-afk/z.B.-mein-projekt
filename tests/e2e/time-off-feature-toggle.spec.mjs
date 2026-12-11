import { test, expect } from '@playwright/test'

// Non-destructive UI checks for the central "Wunschfreie Tage" switch. All portal APIs are mocked.
const users = {
  admin: { id: 'admin-1', email: 'admin@example.test', role: 'admin', name: 'Test Admin' },
  owner: { id: 'owner-1', email: 'owner@example.test', role: 'owner', name: 'Test Owner' },
  manager: { id: 'manager-1', email: 'manager@example.test', role: 'manager', name: 'Test Leitung' },
  employee: { id: 'employee-anna', email: 'anna@example.test', role: 'employee', name: 'Anna Beispiel' },
}
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function identityUser(u) {
  return { id: u.id, email: u.email, aud: '', role: 'authenticated', app_metadata: { provider: 'email', roles: [u.role] }, user_metadata: { full_name: u.name }, created_at: '2026-08-06T00:00:00.000Z', confirmed_at: '2026-08-06T00:00:00.000Z', updated_at: '2026-08-06T00:00:00.000Z' }
}
function token(user) {
  const now = Math.floor(Date.now() / 1000)
  return { access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ aud: 'authenticated', sub: user.id, email: user.email, role: 'authenticated', exp: now + 3600, iat: now, app_metadata: user.app_metadata, user_metadata: user.user_metadata })}.sig`, token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'r', user }
}

async function setup(page, key, { enabled = false } = {}) {
  const u = users[key]
  const user = identityUser(u)
  const state = { enabled, featureWrites: [], timeOffCalls: [] }
  await page.route('**/.netlify/identity**', (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/settings')) return route.fulfill({ json: { disable_signup: false, autoconfirm: true, external: {} } })
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: token(user) })
    if (url.pathname.endsWith('/user')) return route.fulfill({ json: user })
    return route.fulfill({ json: {} })
  })
  // Generic fallback for unrelated portal data so pages render without a backend.
  await page.route('**/api/**', (route) => route.fulfill({ json: { entries: [], employees: [], requests: [], objects: [], reports: [], items: [], notifications: [], messages: [], documents: [], unread: 0 } }))
  await page.route('**/api/session', (route) => route.fulfill({ json: { userId: u.id, id: u.id, email: u.email, fullName: u.name, role: u.role, employeeCount: 1, location: 'Objekt Nord' } }))
  await page.route('**/api/company-settings', (route) => route.fulfill({ json: { settings: { companyName: 'HABUN', phone: '1', email: 'info@example.test', address: 'A', logoUrl: '/habun-logo.png' } } }))
  await page.route('**/api/portal-features', (route) => {
    const req = route.request()
    const admin = ['owner', 'admin'].includes(u.role)
    if (req.method() === 'PUT') {
      if (!admin) return route.fulfill({ status: 403, json: { message: 'Keine Berechtigung.' } })
      state.enabled = req.postDataJSON().timeOffRequests === true
      state.featureWrites.push(state.enabled)
    }
    return route.fulfill({ json: { features: { timeOffRequests: state.enabled }, canManage: admin } })
  })
  await page.route('**/api/time-off**', (route) => {
    const url = new URL(route.request().url())
    state.timeOffCalls.push(route.request().method() + ' ' + (url.searchParams.get('resource') || ''))
    if (!state.enabled && url.searchParams.get('resource') !== 'days') return route.fulfill({ status: 403, json: { message: 'Die Funktion „Wunschfreie Tage“ ist derzeit deaktiviert.', code: 'FEATURE_DISABLED' } })
    return route.fulfill({ json: { daysOff: [], requests: [{ id: 'old-1', employeeUserId: 'employee-anna', employeeName: 'Anna Beispiel', date: '2026-12-01', reason: 'Bestehender Altantrag', status: 'approved', decisionNote: '' }] } })
  })
  return { state, user }
}

async function login(page, key, path = '/', expectedHeading = key === 'employee' ? 'Stempeluhr' : 'Übersicht') {
  const { user } = await setup.current
  // Start with an existing Identity session cookie; the Identity API itself is mocked above.
  const base = new URL(test.info().project.use.baseURL)
  await page.context().addCookies([{ name: 'nf_jwt', value: token(user).access_token, domain: base.hostname, path: '/' }])
  await page.goto(path)
  await expect(page.getByRole('heading', { name: expectedHeading, exact: true })).toBeVisible()
}

async function openMenu(page) {
  const menu = page.getByRole('button', { name: 'Menü öffnen' })
  if (await menu.isVisible().catch(() => false)) await menu.click()
}

for (const key of ['employee', 'manager', 'admin', 'owner']) {
  test(`${key}: Freiwünsche hidden while the feature is disabled`, async ({ page }) => {
    setup.current = setup(page, key)
    const { state } = await setup.current
    await login(page, key)
    await openMenu(page)
    await expect(page.getByRole('button', { name: 'Freiwünsche', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Dienstplan', exact: true }).first()).toBeVisible()
    expect(state.timeOffCalls.filter((c) => c !== 'GET days')).toEqual([])
  })
}

test('employee: direct URL ?view=time-off falls back to the start page while disabled', async ({ page }) => {
  setup.current = setup(page, 'employee')
  await login(page, 'employee', '/?view=time-off')
  await expect(page.getByRole('heading', { name: 'Freiwünsche & Dienstfrei' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Freiwunsch senden' })).toHaveCount(0)
})

test('employee: feature enabled shows menu and existing requests again', async ({ page }) => {
  setup.current = setup(page, 'employee', { enabled: true })
  await login(page, 'employee', '/?view=time-off', 'Freiwünsche & Dienstfrei')
  await expect(page.getByRole('navigation', { name: 'Mitarbeiterbereiche' }).getByRole('button')).toHaveText(['Stempeluhr', 'Dienstplan', 'Freiwünsche', 'Stunden', 'Postfach', 'Berichte'])
  await expect(page.getByRole('heading', { name: 'Freiwünsche & Dienstfrei' })).toBeVisible()
  await expect(page.getByText('Bestehender Altantrag')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Freiwünsche', exact: true })).toBeVisible()
})

test('manager: no feature switch in the portal', async ({ page }) => {
  setup.current = setup(page, 'manager')
  await login(page, 'manager', '/?view=settings')
  await expect(page.locator('[data-portal-feature-settings]')).toHaveCount(0)
})

test('admin: re-enable and disable again from Einstellungen without code changes', async ({ page }) => {
  setup.current = setup(page, 'admin')
  const { state } = await setup.current
  await login(page, 'admin')
  await openMenu(page)
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click()
  const panel = page.locator('[data-portal-feature-settings]')
  await expect(panel).toContainText('Wunschfreie Tage')
  await expect(panel.locator('.portal-feature-state')).toHaveText('Deaktiviert')
  page.once('dialog', (d) => d.accept())
  await panel.getByRole('switch').click()
  await expect(panel.locator('.portal-feature-state')).toHaveText('Aktiv')
  await openMenu(page)
  await page.getByRole('button', { name: 'Freiwünsche', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Freiwünsche & Dienstfrei' })).toBeVisible()
  await expect(page.getByText('Bestehender Altantrag')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Freiwunsch senden' })).toBeVisible()
  // Disable again: the page is left and the menu item disappears.
  await openMenu(page)
  await page.getByRole('button', { name: 'Einstellungen', exact: true }).click()
  page.once('dialog', (d) => d.accept())
  await page.locator('[data-portal-feature-settings]').getByRole('switch').click()
  await expect(page.locator('[data-portal-feature-settings] .portal-feature-state')).toHaveText('Deaktiviert')
  await openMenu(page)
  await expect(page.getByRole('button', { name: 'Freiwünsche', exact: true })).toHaveCount(0)
  expect(state.featureWrites).toEqual([true, false])
})
