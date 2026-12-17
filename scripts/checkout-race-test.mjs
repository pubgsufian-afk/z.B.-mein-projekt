import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'

const mocks = {
  '@netlify/identity': 'export const getUser=async()=>({id:"staff",email:"staff@example.invalid"})',
  '@netlify/blobs': 'export const getStore=()=>({get:async()=>({role:"employee",status:"active"}),list:async()=>({blobs:[]})})',
  './_shared/database-connection.mts':'export const databaseConnectionString=()=>"test"',
  './_shared/neon-attendance.mts':'export const createAttendanceRepository=()=>({})',
  './_shared/schedule-neon-repository.mts':'export const listScheduleShifts=async()=>[]',
  './_shared/daily-attendance-service.mts':`
    export const createAttendanceService=()=>({getState:async()=>globalThis.states.shift()})
    export const eventDateInBerlin=()=>"2026-01-02",normalizeClockRequest=()=>({})
    export class AttendanceServiceError extends Error {}`,
  './_shared/attendance-auto-shift.mts':`
    export const findScheduleTiming=async id=>({employeeUserId:"staff",source:"portal",
      scheduledEndAt:id==="night"?"2026-01-02T04:00Z":"2099-01-02T12:00Z"})`,
  './attendance-auto-checkout.mts':'export const runAutoCheckoutForUser=async()=>({checkedOut:0})',
  './_shared/portal-notification-storage.mts':'export const withDeploymentContext=(_,fn)=>fn()'
}
const result=await build({entryPoints:['netlify/functions/attendance.mts'],platform:'node',bundle:true,format:'cjs',write:false,plugins:[{name:'mock',setup(b){
 b.onResolve({filter:/.*/},a=>mocks[a.path]?{path:a.path,namespace:'mock'}:undefined)
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path]}))
}}]})
const mod={exports:{}}
new Function('module','exports','require',result.outputFiles[0].text)(mod,mod.exports,createRequire(import.meta.url))
const opened={phase:'paused',clockInAt:'2026-01-01T20:00Z',events:[
  {action:'clock-in',scheduleId:'night'},{action:'break-start',scheduleId:'next'}]}
async function read(after){
  globalThis.states=[opened,after]
  const res=await mod.exports.default(new Request('https://test.invalid/api/attendance?resource=state'),{})
  assert.equal(res.status,200)
  assert.equal(globalThis.states.length,0)
  return res.json()
}
const closed=await read({phase:'completed',events:[]})
assert.equal(closed.rawPhase,'completed')
assert.equal(closed.autoCheckoutAt,null)
const pending=await read(opened)
assert.equal(pending.rawPhase,'paused')
assert.equal(pending.checkoutOverdue,true)
assert.equal(pending.autoCheckoutAt,'2026-01-02T04:30:00.000Z')
console.log('PASS concurrent checkout, overnight break, unconfirmed checkout')
