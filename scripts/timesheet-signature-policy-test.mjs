import assert from 'node:assert/strict'
import {notificationUrl} from '../netlify/functions/_shared/portal-notification-policy.mjs'
import {isSignatureAdmin,canReadSignature,signatureMonth,timesheetRevision,parseSignature,berlinMonth} from '../netlify/functions/_shared/timesheet-signature-policy.mjs'
const row={employee_user_id:'a'}
assert.equal(canReadSignature({userId:'a',role:'employee'},row),true)
assert.equal(canReadSignature({userId:'b',role:'employee'},row),false)
assert.equal(canReadSignature({userId:'b',role:'manager'},row),false)
assert.equal(canReadSignature({userId:'b',role:'admin'},row),true)
assert.equal(canReadSignature({userId:'b',role:'owner'},row),true)
assert.equal(canReadSignature(null,row),false)
assert.equal(isSignatureAdmin('manager'),false)
assert.deepEqual(signatureMonth('2028-02'),{from:'2028-02-01',to:'2028-02-29'})
assert.equal(signatureMonth('2026-13'),null)
assert.equal(berlinMonth(new Date('2026-11-30T23:30:00Z')),'2026-12')
const a={id:'a',employeeUserId:'a',netMinutes:60},b={id:'b',employeeUserId:'a',netMinutes:90}
assert.equal(timesheetRevision([a,b]),timesheetRevision([b,a]))
assert.notEqual(timesheetRevision([a,b]),timesheetRevision([{...a,netMinutes:61},b]))
assert.throws(()=>parseSignature(''))
assert.throws(()=>parseSignature('data:image/png;base64,AAAA'))
assert.equal(notificationUrl('/?view=signed-timesheets'),'/?view=timesheet')
assert.equal(notificationUrl('/?view=timesheet&month=2026-11'),'/?view=timesheet&month=2026-11')
assert.equal(notificationUrl('/?view=my-hours&month=2026-11'),'/?view=my-hours&month=2026-11')
assert.equal(notificationUrl('/?view=timesheet&month=2026-13'),'/?view=notifications')
console.log('Timesheet signature policy tests passed')
