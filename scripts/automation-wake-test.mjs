import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { visibleRefresh } from '../frontend/src/visible-refresh.js'

let entry, writes = 0, broken = false
globalThis.testWakeStore = {
  async getWithMetadata() {
    if (broken) throw Error('unavailable')
    return entry
  },
  async setJSON(key, data, opts = {}) {
    if (opts.onlyIfNew && entry || opts.onlyIfMatch && opts.onlyIfMatch !== entry?.etag) return
    entry = { data, etag: String(++writes) }
  }
}
const result = await build({
  entryPoints: ['netlify/functions/_shared/automation-wake.mts'], bundle:true,
  write:false, format:'esm', plugins:[{name:'mock',setup(b){
    b.onResolve({filter:/^@netlify\/blobs$/},()=>({path:'blobs',namespace:'mock'}))
    b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const getStore=()=>globalThis.testWakeStore'}))
  }}]
})
const { readWake, rememberWake, invalidateWake } = await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))
const start = Date.now()
Date.now = () => start
const pool = { query: async()=>({rows:[{wake_at:new Date(start+3600000)}]}) }
const empty = await readWake()
assert.equal(empty.skip,false)
await invalidateWake()
await rememberWake(empty,pool)
assert.equal((await readWake()).skip,false)
const old = await readWake()
await invalidateWake()
await rememberWake(old,pool)
assert.equal((await readWake()).skip,false)
await rememberWake(await readWake(),pool)
for(let i=1;i<60;i++){
  Date.now = () => start+i*60000
  assert.equal((await readWake()).skip,true)
}
Date.now = () => start+3600000
assert.equal((await readWake()).skip,false)
const longPool = {query: async()=>({rows:[{wake_at:new Date(start+6*3600000),empty:true}]})}
assert.equal((await readWake()).skipHourly,false)
await rememberWake(await readWake(),longPool)
for(let i=1;i<6;i++){
  Date.now=()=>start+i*3600000
  assert.equal((await readWake()).skipHourly,true)
}
await invalidateWake()
assert.equal((await readWake()).skipHourly,false)
assert.equal((await readWake()).skip,false)
broken = true
assert.equal(await readWake(),null)

globalThis.document = new EventTarget()
globalThis.window = new EventTarget()
let tick, calls=0
globalThis.setInterval = fn => { tick=fn }
document.hidden=true
const stop = visibleRefresh(()=>calls++)
tick()
assert.equal(calls,0)
document.hidden=false
document.dispatchEvent(new Event('visibilitychange'))
window.dispatchEvent(new Event('focus'))
assert.equal(calls,1)
stop()
console.log('PASS idle hour, competing updates, storage failure, hidden and resumed app')
