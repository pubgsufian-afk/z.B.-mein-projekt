import assert from 'node:assert/strict'
import {createECDH,randomBytes} from 'node:crypto'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {build} from 'esbuild'
const require = createRequire(import.meta.url)
const ece = createRequire(require.resolve('web-push'))('http_ece')
const peer = createECDH('prime256v1')
const keys = {p256dh:peer.generateKeys().toString('base64url'),auth:randomBytes(16).toString('base64url')}
const stores = new Map(), claims = new Set(), notices=[], deliveries=[]
const mocks = {
 '@netlify/database':'export const getDatabase=()=>({pool:globalThis.db})',
 '@netlify/blobs':'export const getStore=({name})=>globalThis.getTestStore(name)',
 './_shared/database-connection.mts':'export const databaseConnectionString=()=> "test"',
 './_shared/neon-attendance.mts':'export const createAttendanceRepository=()=>({})',
 './_shared/attendance-service.mts':'export const createAttendanceService=()=>({record:async()=>{globalThis.committed=true}})',
 './_shared/attendance-auto-shift.mts':`export const findScheduleTiming=()=>({id:'s',employeeUserId:'staff',scheduledEndAt:'2026-01-02T09:00:00Z'}),
 nextPublishedShiftStart=()=>null,finishFlexAutoShift=()=>{},writeAutomationScheduleAudit=()=>{}`,
}
globalThis.getTestStore=name=>{
 if(!stores.has(name))stores.set(name,new Map())
 const m=stores.get(name)
 return {get:async k=>m.get(k),setJSON:async(k,v)=>m.set(k,v),delete:async k=>m.delete(k),
 list:async({prefix})=>({blobs:[...m.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key}))})}
}
globalThis.db={async query(sql,params){
 if(sql.includes('WITH latest'))return {rows:[{user_id:'staff',schedule_id:'s',clock_in_at:'2026-01-02T01:00Z',latest_at:'2026-01-02T01:00Z'}]}
 if(sql.includes('WITH scheduled'))return {rows:[['start',30],['start',5],['end',30],['end',5],['end',0],['end',-25]].map(([kind,minutes])=>({kind,minutes,employee_user_id:'staff',id:'s',target:'2026-01-02T09:00Z',clock:'10:00'}))}
 if(sql.startsWith('INSERT INTO schedule_push_reminders')){
   if(claims.has(params[0]))return {rows:[]}
   claims.add(params[0]);return {rows:[{}]}
 }
 if(sql.startsWith('INSERT INTO portal_notifications'))notices.push(params)
 else if(!sql.startsWith('SELECT s.id')&&!sql.startsWith('UPDATE schedule_push_reminders'))throw Error(sql)
 return {rows:[{}]}
}}
globalThis.fetch=async (url,init)=>{
 assert.equal(url,'https://test.invalid/mobile')
 assert.equal(init.headers['Content-Encoding'],'aes128gcm')
 assert.equal(init.headers.Topic.length,32)
 const plain=ece.decrypt(init.body,{version:'aes128gcm',privateKey:peer,authSecret:keys.auth})
 const msg=JSON.parse(plain)
 assert.equal(init.headers.Topic,msg.id)
 if(msg.body.includes('automatisch ausgestempelt'))assert.ok(globalThis.committed)
 deliveries.push(msg)
 return new Response(null,{status:201})
}
const bundle=await build({stdin:{contents:`
 export {default as tick} from './netlify/functions/schedule-start-reminders.mts'
 export {default as hourly} from './netlify/functions/attendance-auto-checkout.mts'
 export {registerPushDevice,sendPushToUsers} from './netlify/functions/_shared/push-core.mts'
 export {withDeploymentContext} from './netlify/functions/_shared/portal-notification-storage.mts'
`,resolveDir:process.cwd()},platform:'node',bundle:true,format:'cjs',external:['web-push'],write:false,plugins:[{name:'mock',setup(b){
 b.onResolve({filter:/.*/},a=>mocks[a.path]?{path:a.path,namespace:'mock'}:undefined)
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path]}))
}}]})
const mod={exports:{}}
new Function('module','exports','require',bundle.outputFiles[0].text)(mod,mod.exports,require)
const {tick,hourly,registerPushDevice,sendPushToUsers,withDeploymentContext}=mod.exports
await getTestStore('portal-access').setJSON('access/staff',{status:'active',role:'employee'})
for(const [id,mobile] of [['desktop',false],['mobile',true]])await registerPushDevice({userId:'staff',keys,mobile},'https://test.invalid/'+id)
const production={deploy:{context:'production'}}
await tick(null,{deploy:{context:'deploy-preview'}})
assert.equal(claims.size,0)
await Promise.all([tick(null,production),hourly(null,production)])
await tick(null,production)
assert.equal(claims.size,7)
assert.equal(deliveries.length,7)
assert.equal(new Set(deliveries.map(m=>m.id)).size,7)
assert.equal(deliveries.filter(m=>m.body.includes('automatisch ausgestempelt')).length,1)
assert.equal(notices.length,0)
for(const record of stores.get('portal-push-devices-v1').values()){
 assert.ok(!record.latestMessage && !record.lastSignal)
}
for(const url of ['schedule','mailbox','personnel','notifications']){
 await withDeploymentContext(production,()=>sendPushToUsers({userIds:['other'],title:'HABUN',body:'Test',url:'/?view='+url}))
}
assert.equal(notices.length,4)
for(const file of ['public/push-sw.js','frontend/public/push-sw.js']){
 const handlers={},shown=[]
 const self={addEventListener:(k,fn)=>handlers[k]=fn,registration:{showNotification:(title,opts)=>shown.push({title,...opts})}}
 runInNewContext(readFileSync(file,'utf8'),{self,clients:{matchAll:async()=>[]}})
 for(const message of deliveries){
   let task
   handlers.push({data:{json:()=>message},waitUntil:p=>task=p})
   await task
   assert.equal(shown.at(-1).body,message.body)
   assert.equal(shown.at(-1).tag,message.id)
   assert.equal(shown.at(-1).data.url,'/?view=attendance')
 }
 assert.equal(shown.length,7)
}
console.log('PASS encrypted mobile reminders, concurrent workers, persistent notices and closed-app worker')

// Exercise the actual inbox queries, including old reminders and unrelated mail.
const { DatabaseSync } = await import('node:sqlite')
const sqlite = new DatabaseSync(':memory:')
sqlite.exec('CREATE TABLE portal_notifications (recipient_user_id TEXT,event_key TEXT,title TEXT,body TEXT,url TEXT,created_at TEXT,read_at TEXT)')
for(const key of ['start-v2:a','end-v2:b','auto:clock-out:c','document:d','schedule:x','personal:z']){
 sqlite.prepare("INSERT INTO portal_notifications VALUES('staff',?,'Test','Text','/',CURRENT_TIMESTAMP,NULL)").run(key)
}
globalThis.db={query:async(sql,params)=>{
 const stmt=sqlite.prepare(sql.replace('::int','').replaceAll('now()','CURRENT_TIMESTAMP'))
 return {rows:stmt.all(Object.fromEntries(params.map((v,i)=>['$'+(i+1),v])))}
}}
mocks['./_shared/portal-role.mts']="export const requirePortalRole=async()=>({current:{userId:'staff'}})"
mocks['@netlify/identity']='export const verifyRequestOrigin=()=>{}'
const inbox=await build({entryPoints:['netlify/functions/portal-notifications.mts'],platform:'node',bundle:true,format:'cjs',write:false,plugins:[{name:'mock',setup(b){
 b.onResolve({filter:/.*/},a=>mocks[a.path]?{path:a.path,namespace:'mock'}:undefined)
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path]}))
}}]})
const api={exports:{}}
new Function('module','exports','require',inbox.outputFiles[0].text)(api,api.exports,require)
const call=async(scope,opts)=> (await api.exports.default(new Request('https://test.invalid/api/portal-notifications?scope='+scope,opts))).json()
assert.deepEqual(await call('all&countOnly=1'),{unreadCount:3})
for(const scope of ['all','unread']){
 const list=await call(scope)
 assert.equal(list.unreadCount,3)
 assert.deepEqual(list.notifications.map(n=>n.id).sort(),['document:d','personal:z','schedule:x'])
}
await call('all',{method:'POST',body:JSON.stringify({action:'read-all'})})
assert.deepEqual(await call('all&countOnly=1'),{unreadCount:0})
assert.equal((await call('archive')).notifications.length,3)
assert.equal((await call('all')).unreadCount,0)
assert.equal(sqlite.prepare('SELECT count(*) n FROM portal_notifications WHERE read_at IS NULL').get().n,3)
sqlite.close()
console.log('PASS inbox, unread badge, read-all and archive preserve historical records')
