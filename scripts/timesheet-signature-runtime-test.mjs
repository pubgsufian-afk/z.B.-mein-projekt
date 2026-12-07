import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {deflateSync} from 'node:zlib'
import {writeFile,unlink} from 'node:fs/promises'
import {resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {PDFDocument,PDFName,PDFDict,StandardFonts,rgb} from 'pdf-lib'
import pg from 'pg'
import {hashBytes} from '../netlify/functions/_shared/timesheet-signature-policy.mjs'
const connectionString=process.env.TIMESHEET_TEST_DATABASE
assert.equal(connectionString,'postgresql://habun_ci:disposable-ci-only@127.0.0.1:5432/habun_ci','Only the disposable CI database is permitted.')
const pool=new pg.Pool({connectionString})
const state={pool,actor:null,access:{a:{role:'employee',status:'active',fullName:'Şivan Çelik'},b:{role:'employee',status:'active',fullName:'Test Zwei'},m:{role:'manager',status:'active'},admin:{role:'admin',status:'active',fullName:'Verwaltung Test'},owner:{role:'owner',status:'active',fullName:'Chef Test'},pending:{role:'pending',status:'pending'},inactive:{role:'employee',status:'inactive'}},push:[],audit:[]}
globalThis.__signatureTest=state
globalThis.Netlify={env:{get:()=>''}}
globalThis.fetch=async()=>new Response(null,{status:404}) // No external requests or real logo.
const mocks={
 '@netlify/identity':"export async function getUser(){return globalThis.__signatureTest.actor} export function verifyRequestOrigin(r){if(r.headers.get('x-invalid-origin'))throw Error('origin')}",
 '@netlify/database':"export function getDatabase(){return {pool:globalThis.__signatureTest.pool}}",
 '@netlify/blobs':"export function getStore({name}){const s=globalThis.__signatureTest;return {get:async k=>name==='portal-access'?s.access[k.slice(7)]||null:null,list:async()=>({blobs:Object.keys(s.access).map(k=>({key:'access/'+k}))}),setJSON:async(k,v)=>s.audit.push(v)}} export const getDeployStore=getStore",
 './push-core.mts':"export async function sendPushToUsers(o){globalThis.__signatureTest.push.push(o)}",
 './registration-email-guard.mts':"export async function readPortalRegistrationIdentities(){return []}"
}
const tmp=resolve('.timesheet-signatures-test-'+process.pid+'.mjs')
const select=id=>{state.actor=id?{id,email:id+'@example.test'}:null}
const month='2025-11'
function call(action='mine',body,invalidOrigin=false,selectedMonth=month){
 return handler(new Request('https://example.test/api/timesheet-signatures?month='+selectedMonth+'&action='+action,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json',...(invalidOrigin?{'x-invalid-origin':'1'}:{})}}:{})}),{deploy:{context:'production'}})
}
async function expectStatus(response,status){
 assert.equal(response.status,status,response.status!==status?await response.clone().text():'')
 return response
}
function crc32(buf){let c=0xffffffff;for(const byte of buf){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0)}return(c^0xffffffff)>>>0}
function chunk(type,data){const header=Buffer.alloc(8);header.writeUInt32BE(data.length);header.write(type,4);const checksum=Buffer.alloc(4);checksum.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type),data])));return Buffer.concat([header,data,checksum])}
function signature(blank=false){
 const w=800,h=250,head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=6
 const raw=Buffer.alloc((w*4+1)*h);if(!blank)for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=y*(w*4+1)+1+x*4;if(Math.abs(y-(x/4+20))<3)raw[i+3]=255}
 return 'data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]).toString('base64')
}
const sig=signature()
let handler,notificationHandler,archiveHandler
async function getDoc(id){return (await pool.query('SELECT * FROM timesheet_signatures WHERE id=$1',[id])).rows[0]}
async function bytes(response){return Buffer.from(await (await expectStatus(response,200)).arrayBuffer())}
async function checkPdf(buf,minImages){
 const pdf=await PDFDocument.load(buf)
 assert.equal(pdf.getPageCount(),1,'One monthly signed A4 page is required')
 assert.deepEqual(pdf.getPage(0).getSize(),{width:595,height:842})
 const page=pdf.getPages().at(-1)
 const resources=page.node.Resources()
 const images=resources.lookup(PDFName.of('XObject'),PDFDict)
 assert.ok(images.keys().length>=minImages,'Expected embedded signature images on last page')
 return pdf.getPageCount()
}
function checkRightLayout(buf,withRemark=false){
 const bbox=execFileSync('pdftotext',['-bbox','-','-'],{input:buf,encoding:'utf8'})
 const words=[...bbox.matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]+)<\/word>/g)].map(m=>({x:Number(m[1]),y:Number(m[2]),right:Number(m[3]),bottom:Number(m[4]),text:m[5]}))
 const label=words.find(w=>w.text==='Eigene'&&w.y>650)
 assert.ok(label&&label.x>345&&label.x<360,'Signature label must be in right-hand box')
 const confirmation=words.filter(w=>Math.abs(w.y-label.y)<2&&w.x>=label.x)
 assert.ok(confirmation.every(w=>w.right<583),'Confirmation text must fit inside the box')
 if(withRemark){
  const remarkLabel=words.find(w=>w.text==='Bemerkung:')
  assert.ok(remarkLabel&&remarkLabel.x<30&&remarkLabel.y>650,'Remark belongs left of signature')
  const remarkWords=words.filter(w=>w.y>=remarkLabel.y&&w.y<802&&w.x<345)
  assert.ok(remarkWords.every(w=>w.right<333),'Remarks may not overlap the signature')
 }
}
function checkMonthlyText(buf,days,total,name,calendarMonth=month){
 const content=execFileSync('pdftotext',['-layout','-','-'],{input:buf,encoding:'utf8'})
 for(let day=1;day<=days;day++)assert.ok(content.includes(String(day).padStart(2,'0')+'.'+calendarMonth.slice(-2)+'.'),'Missing calendar date '+day)
 assert.ok(content.includes(total+' Std.'),'Missing monthly total')
 assert.ok(content.includes('Eigene Arbeitszeiten vollständig und korrekt bestätigt'),'Missing signature confirmation')
 assert.ok(content.includes(name),'Missing signer name')
 // The total must be entirely above the signature box (PDF y=173 from bottom).
 const bbox=execFileSync('pdftotext',['-bbox','-','-'],{input:buf,encoding:'utf8'})
 const totalWord=bbox.match(/<word xMin="[^"]+" yMin="[^"]+" xMax="[^"]+" yMax="([^"]+)">Gesamtdauer<\/word>/)
 assert.ok(totalWord&&Number(totalWord[1])<842-173,'Total and signature must not overlap')
}
try{
 const bundled=await build({stdin:{contents:"export {default as signatureHandler} from './netlify/functions/timesheet-signatures.mts'; export {default as notificationHandler} from './netlify/functions/portal-notifications.mts'; export {default as archiveHandler} from './netlify/functions/admin-document-archive.mts'",resolveDir:process.cwd()},bundle:true,format:'esm',platform:'node',packages:'external',write:false,plugins:[{name:'mock-identity-and-push',setup(c){c.onResolve({filter:/^@netlify\/(identity|database|blobs)$|^\.\/(push-core|registration-email-guard)\.mts$/},a=>({path:a.path,namespace:'mock'}));c.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'js'}))}}]})
 await writeFile(tmp,bundled.outputFiles[0].text)
 const handlers=await import(pathToFileURL(tmp));handler=handlers.signatureHandler;notificationHandler=handlers.notificationHandler;archiveHandler=handlers.archiveHandler
 for(const [id,name] of [['a','Şivan Çelik'],['b','Test Zwei'],['admin','Verwaltung Test'],['owner','Chef Test']]){
   const count=id==='a'?30:2
   for(let day=1;day<=count;day++)await pool.query("INSERT INTO timesheet_entries(id,employee_user_id,employee_name,work_date,start_time,end_time,pause_minutes,net_minutes,created_by,updated_by) VALUES($1,$2,$3,$4,'07:00','17:00',30,570,'test','test')",[id+day,id,name,month+'-'+String(day).padStart(2,'0')])
 }
 select(null);await expectStatus(await call(),401)
 for(const id of ['pending','inactive']){select(id);await expectStatus(await call(),403)}
 select('a')
 await expectStatus(await call('list'),403)
 const mine=await (await expectStatus(await call('mine&employeeUserId=b'),200)).json()
 assert.equal(mine.rows.length,30);assert.equal(mine.canSign,true);assert.equal(mine.documents.length,0)
 const input={action:'employee',month,revision:mine.revision,confirmed:true,signature:sig}
 const preview=await bytes(await call('preview&revision='+mine.revision));assert.equal((await PDFDocument.load(preview)).getPageCount(),1)
 await expectStatus(await call('mine',{...input,employeeUserId:'b'}),403)
 await expectStatus(await call('mine',{...input,confirmed:false}),400)
 await expectStatus(await call('mine',input,true),403)
 await expectStatus(await call('mine',{...input,signature:signature(true)}),400)
 await expectStatus(await call('mine',{...input,revision:'0'.repeat(64)}),409)
 const created=await (await expectStatus(await call('mine',input),201)).json(),id=created.id
 await expectStatus(await call('mine',input),409)
 const row=await getDoc(id)
 assert.equal(row.employee_user_id,'a');assert.equal(row.employee_name,'Şivan Çelik');assert.equal(row.total_minutes,30*570)
 assert.deepEqual(state.push.at(-1).userIds.sort(),['admin','owner'])
 assert.equal(state.push.at(-1).url,'/?view=timesheet&month='+month)
 const original=await bytes(await call('download&id='+id));assert.equal(hashBytes(original),row.employee_pdf_sha256)
 await checkPdf(original,1)
 checkMonthlyText(original,30,'285:00','Şivan Çelik')
 checkRightLayout(original)
 for(const who of ['b','m']){
   select(who);await expectStatus(await call('download&id='+id),404);await expectStatus(await call('list'),403)
   await expectStatus(await call('mine',{action:'admin',id,signature:sig,confirmed:true}),403)
   assert.equal((await (await call()).json()).documents.length,0)
 }
 select('admin')
 let list=await (await call('list')).json()
 assert.equal(list.documents.length,1);assert.equal(list.missing.length,3);assert.equal('canCountersign' in list.documents[0],false)
 const filtered=await (await call('list&employeeUserId=b')).json();assert.equal(filtered.documents.length,0);assert.equal(filtered.missing.length,1)
 for(const who of ['admin','owner']){
   select(who)
   assert.equal(hashBytes(await bytes(await call('download&id='+id))),hashBytes(original))
   await expectStatus(await call('mine',{action:'admin',id,signature:sig,confirmed:true}),403)
   await expectStatus(await call('mine',{...input,employeeUserId:'a'}),403)
   await expectStatus(await call('mine',input),409)
   const own=await (await call()).json()
   const ownId=(await (await expectStatus(await call('mine',{...input,revision:own.revision}),201)).json()).id
   const stored=await getDoc(ownId);assert.equal(stored.employee_user_id,who);assert.equal(stored.admin_signed_at,null)
   await checkPdf(await bytes(await call('download&id='+ownId)),1)
 }
 assert.equal((await getDoc(id)).admin_signed_at,null)
 assert.equal((await getDoc(id)).employee_pdf_sha256,row.employee_pdf_sha256)
 await assert.rejects(pool.query("UPDATE timesheet_signatures SET admin_user_id='admin',admin_name='Test',admin_signed_at=now(),final_pdf_base64=employee_pdf_base64,final_pdf_sha256=employee_pdf_sha256 WHERE id=$1",[id]),e=>e.code==='23514')
 select('a');assert.equal(hashBytes(await bytes(await call('download&id='+id))),hashBytes(original))
 await pool.query("UPDATE timesheet_entries SET net_minutes=540 WHERE id='a1'")
 const outdated=await (await call()).json();assert.equal(outdated.documents[0].current,false);assert.notEqual(outdated.revision,mine.revision)
 const stale=await call('download&id='+id);assert.match(stale.headers.get('content-disposition'),/ALTE-VERSION/)
 assert.equal(hashBytes(await bytes(stale)),hashBytes(original))
 await expectStatus(await call('mine',input),409)
 assert.equal(outdated.canSign,false)
 await expectStatus(await call('mine',{...input,revision:outdated.revision}),409)
 // Exercise short months, leap February and a maximum-length month through the real signing endpoint.
 select('a')
 for(const [selectedMonth,days] of [['2025-02',28],['2024-02',29],['2025-12',31]]){
   for(let day=1;day<=days;day++)await pool.query("INSERT INTO timesheet_entries(id,employee_user_id,employee_name,work_date,start_time,end_time,pause_minutes,net_minutes,created_by,updated_by) VALUES($1,'a','Şivan Çelik',$2,'07:00','17:00',30,570,'test','test')",[selectedMonth+'-'+day,selectedMonth+'-'+String(day).padStart(2,'0')])
   const own=await (await expectStatus(await call('mine',undefined,false,selectedMonth),200)).json()
   assert.equal(own.rows.length,days)
   const p=await bytes(await call('preview&revision='+own.revision,undefined,false,selectedMonth))
   assert.equal((await PDFDocument.load(p)).getPageCount(),1)
   const record=await (await expectStatus(await call('mine',{action:'employee',month:selectedMonth,revision:own.revision,signature:sig,confirmed:true},false,selectedMonth),201)).json()
   const signed=await bytes(await call('download&id='+record.id,undefined,false,selectedMonth))
   await checkPdf(signed,1)
   checkRightLayout(signed)
   checkMonthlyText(signed,days,Math.floor(days*570/60)+':'+String(days*570%60).padStart(2,'0'),'Şivan Çelik',selectedMonth)
 }
 console.log('PASS: 28, 29, 30 and 31 calendar days, readable text, total and signature fit on one A4 page.')
 // A synthetic legacy archive uses the old renderer's precise geometry.
 const legacy=await PDFDocument.create(),f=await legacy.embedFont(StandardFonts.Helvetica)
 const p1=legacy.addPage([595,842]),p2=legacy.addPage([595,842]),line=rgb(.32,.32,.32)
 for(const p of [p1,p2]){
  p.drawRectangle({x:12,y:760,width:571,height:68,borderColor:line,borderWidth:1})
  p.drawText('Arbeitszeitenbericht',{x:193,y:804,font:f,size:15})
  p.drawRectangle({x:12,y:694,width:571,height:38,color:rgb(.49,.67,.31),borderColor:line,borderWidth:.7})
  p.drawText('HABUN Test',{x:12,y:22,font:f,size:6.5})
 }
 for(let day=1;day<=30;day++){
  const y=694-day*17
  p1.drawRectangle({x:12,y,width:571,height:17,color:rgb(1,1,1),borderColor:line,borderWidth:.35})
  p1.drawText(String(day).padStart(2,'0')+'.11.',{x:15,y:y+6,font:f,size:7})
  p1.drawText('9:30',{x:360,y:y+6,font:f,size:7})
 }
 p2.drawRectangle({x:12,y:658,width:425,height:24,color:rgb(.91,.52,.24),borderColor:line,borderWidth:.8})
 p2.drawText('Gesamtdauer 285:00 Std.',{x:19,y:666,font:f,size:9})
 p2.drawRectangle({x:157.5,y:40,width:280,height:133,borderColor:rgb(.12,.12,.12),borderWidth:.6})
 p2.drawText('Eigene Arbeitszeiten vollständig und korrekt bestätigt',{x:164.5,y:156,font:f,size:8})
 p2.drawText('Testperson',{x:164.5,y:65,font:f,size:9})
 p2.drawText('07.12.26, 13:27 Uhr (Berlin)',{x:164.5,y:50,font:f,size:8})
 const ink=await legacy.embedPng(Buffer.from(sig.split(',')[1],'base64'))
 p2.drawImage(ink,{x:165.5,y:78,width:204.8,height:64})
 // Existing single-page v2 PDF: original image, name and timestamp must be reused.
 const single=await PDFDocument.create()
 const [oldPage]=await single.copyPages(legacy,[1]);single.addPage(oldPage)
 single.setSubject('HABUN personal signature v2')
 const oldSingle=Buffer.from(await single.save()),singleHash=hashBytes(oldSingle)
 await pool.query('UPDATE timesheet_signatures SET employee_pdf_base64=$2,employee_pdf_sha256=$3 WHERE id=$1',[id,oldSingle.toString('base64'),singleHash])
 select('a')
 const singleCopy=await bytes(await call('download&id='+id))
 checkRightLayout(singleCopy)
 const singleText=execFileSync('pdftotext',['-layout','-','-'],{input:singleCopy,encoding:'utf8'})
 assert.ok(singleText.includes('Testperson')&&singleText.includes('13:27 Uhr'))
 assert.equal(hashBytes(await bytes(await call('download&id='+id+'&original=1'))),singleHash)
 const oldBytes=Buffer.from(await legacy.save()),oldHash=hashBytes(oldBytes)
 // Only disposable test data is changed; production never writes archived PDFs.
 await pool.query('UPDATE timesheet_signatures SET employee_pdf_base64=$2,employee_pdf_sha256=$3 WHERE id=$1',[id,oldBytes.toString('base64'),oldHash])
 select('a')
 const copyResponse=await expectStatus(await call('download&id='+id),200)
 assert.match(copyResponse.headers.get('content-disposition'),/Druckkopie-einseitig/)
 const copy=Buffer.from(await copyResponse.arrayBuffer())
 assert.equal((await PDFDocument.load(copy)).getPageCount(),1)
 checkRightLayout(copy)
 const extracted=execFileSync('pdftotext',['-layout','-','-'],{input:copy,encoding:'utf8'})
 for(let day=1;day<=30;day++)assert.ok(extracted.includes(String(day).padStart(2,'0')+'.11.'))
 for(const word of ['285:00 Std.','Testperson','Uhr','Einseitige Druckkopie'])assert.ok(extracted.includes(word),word)
 assert.ok(!extracted.includes('(Berlin)'))
 assert.equal(extracted.split('HABUN Test').length-1,1)
 assert.equal(hashBytes(await bytes(await call('download&id='+id+'&original=1'))),oldHash)
 assert.equal((await getDoc(id)).employee_pdf_sha256,oldHash)
 assert.equal((await getDoc(id)).employee_pdf_base64,oldBytes.toString('base64'))
 select('b');await expectStatus(await call('download&id='+id),404)
 select('admin');assert.equal((await PDFDocument.load(await bytes(await call('download&id='+id)))).getPageCount(),1)
 const remark={action:'admin-remark',month,employeeUserId:'a',remark:'Arbeitszeiten geprüft.'}
 select('a');await expectStatus(await call('mine',remark),403)
 select('admin');await expectStatus(await call('mine',remark,true),403)
 await expectStatus(await call('mine',remark),200)
 const annotated=await bytes(await call('download&id='+id))
 assert.equal((await PDFDocument.load(annotated)).getPageCount(),1)
 checkRightLayout(annotated,true)
 const annotatedText=execFileSync('pdftotext',['-layout','-','-'],{input:annotated,encoding:'utf8'})
 assert.ok(annotatedText.includes(remark.remark))
 assert.ok(annotatedText.includes('Bemerkung:'))
 assert.ok(!annotatedText.includes('Bemerkung der Administration'))
 assert.ok(!annotatedText.includes('separat von der persönlichen Bestätigung'))
 assert.equal(hashBytes(await bytes(await call('download&id='+id+'&original=1'))),oldHash)
 const longRemark='W'.repeat(240)
 await expectStatus(await call('mine',{...remark,remark:longRemark}),200)
 const longCopy=await bytes(await call('download&id='+id));checkRightLayout(longCopy,true)
 const longText=execFileSync('pdftotext',['-layout','-','-'],{input:longCopy,encoding:'utf8'})
 assert.equal((longText.match(/W/g)||[]).length,240)
 await expectStatus(await call('mine',{...remark,remark:''}),200)
 console.log('PASS: archived two-page PDF converted for authorized downloads; original bytes unchanged and accessible.')
 // A trash action reopens the month even for the same revision; originals stay intact.
 const change=(action,docId)=>archiveHandler(new Request('https://example.test/api/admin-document-archive',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,source:'timesheet',id:docId,confirmed:true})}),{deploy:{context:'deploy-preview'}})
 select('a');await expectStatus(await change('trash',id),403)
 select('admin');await expectStatus(await change('trash',id),200)
 select('a');let reopened=await (await call()).json()
 assert.equal(reopened.canSign,true);assert.equal(reopened.documents.length,0)
 await expectStatus(await call('download&id='+id),404)
 // Reset the isolated test entry to the exact original revision.
 await pool.query("UPDATE timesheet_entries SET net_minutes=570 WHERE id='a1'")
 reopened=await (await call()).json();assert.equal(reopened.revision,mine.revision)
 const competing=await Promise.all([call('mine',input),call('mine',input)])
 assert.deepEqual(competing.map(r=>r.status).sort(),[201,409])
 const revised=await competing.find(r=>r.status===201).json()
 assert.notEqual(revised.id,id)
 assert.equal((await getDoc(id)).employee_pdf_sha256,oldHash)
 assert.equal((await (await call()).json()).canSign,false)
 select('admin');await expectStatus(await change('restore',id),409)
 assert.equal(hashBytes(await bytes(await call('download&id='+id+'&original=1'))),oldHash)
 await expectStatus(await change('trash',revised.id),200)
 await expectStatus(await change('restore',id),200)
 select('a');assert.equal((await (await call()).json()).canSign,false)
 select('admin');await expectStatus(await change('trash',id),200)
 select('a');assert.equal((await (await call()).json()).canSign,true)
 const replacement=await (await expectStatus(await call('mine',input),201)).json()
 await expectStatus(await call('mine',input),409)
 select('owner');await expectStatus(await call('mine',{action:'admin',id:replacement.id,signature:sig,confirmed:true}),403)
 // A modified archive must never be returned.
 await pool.query("UPDATE timesheet_signatures SET employee_pdf_sha256=$2 WHERE id=$1",[replacement.id,'0'.repeat(64)])
 await expectStatus(await call('download&id='+replacement.id),500)
 // Admins may also reopen their own month, but cannot sign as another person.
 const own=await (await call()).json()
 await expectStatus(await change('trash',own.documents[0].id),200)
 const reopenedOwner=await (await call()).json();assert.equal(reopenedOwner.canSign,true)
 await expectStatus(await call('mine',{...input,revision:reopenedOwner.revision}),201)
 await expectStatus(await call('mine',{...input,revision:reopenedOwner.revision}),409)
 console.log('PASS: monthly lock, trash/recreate same revision, concurrent requests, restore conflict, originals and personal admin signature.')
 // Verify legacy duplicate reconciliation against the actual migration.
 const legacyIds=['10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003']
 for(let i=0;i<3;i++)await pool.query("INSERT INTO timesheet_signatures(id,employee_user_id,employee_name,month_key,revision,total_minutes,employee_signed_at,employee_pdf_base64,employee_pdf_sha256) VALUES($1,'legacy-test','Legacy','2024-01',$2,60,$3,'original',repeat('b',64))",[legacyIds[i],String(i).repeat(64),new Date(Date.UTC(2024,1,i+1))])
 await pool.query("INSERT INTO admin_archive_trash(source,document_id,removed_by) VALUES('timesheet',$1,'original-admin')",[legacyIds[2]])
 const {readFile}=await import('node:fs/promises')
 await pool.query(await readFile('netlify/database/migrations/20261207162100_reconcile_legacy_timesheet_revisions/migration.sql','utf8'))
 const legacyTrash=(await pool.query("SELECT document_id,removed_by FROM admin_archive_trash WHERE document_id=ANY($1::uuid[]) AND restored_at IS NULL ORDER BY document_id",[legacyIds])).rows
 assert.deepEqual(legacyTrash,[{document_id:legacyIds[0],removed_by:'system:legacy-timesheet-revisions'},{document_id:legacyIds[2],removed_by:'original-admin'}])
 assert.equal((await pool.query("SELECT count(*)::int AS n FROM timesheet_signatures WHERE id=ANY($1::uuid[]) AND employee_pdf_base64='original'",[legacyIds])).rows[0].n,3)
 // The actual bell endpoint must expose older messages only to their recipient.
 const bell=(query='',body)=>notificationHandler(new Request('https://example.test/api/portal-notifications'+query,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}))
 await pool.query("INSERT INTO portal_notifications(recipient_user_id,event_key,title,body,url,created_at) SELECT 'a','own:'||i,'Test','Personal','/?view=mailbox',now()-i*interval '1 second' FROM generate_series(1,105) i")
 await pool.query("INSERT INTO portal_notifications(recipient_user_id,event_key,title,body,url) VALUES('b','other:1','Other','Private','/?view=mailbox')")
 select(null);await expectStatus(await bell(),401)
 select('a')
 let archive=await (await expectStatus(await bell('?scope=archive'),200)).json();assert.equal(archive.notifications.length,0)
 let first=await (await bell()).json();assert.equal(first.notifications.length,50);assert.equal(first.hasMore,true);assert.equal(first.unreadCount,105)
 let third=await (await bell('?page=3')).json();assert.equal(third.notifications.length,5);assert.equal(third.hasMore,false);assert.equal(third.notifications.at(-1).id,'own:105')
 await expectStatus(await bell('?scope=bad'),400)
 await expectStatus(await bell('',{action:'read',id:'other:1'}),200)
 await expectStatus(await bell('',{action:'read',id:'own:1'}),200)
 archive=await (await bell('?scope=archive')).json();assert.equal(archive.notifications.length,1);assert.equal(archive.notifications[0].id,'own:1')
 await expectStatus(await bell('',{action:'read-all'}),200)
 assert.equal((await (await bell('?scope=unread')).json()).unreadCount,0)
 assert.equal((await (await bell('?scope=archive&page=3')).json()).notifications.length,5)
 select('b');const other=await (await bell()).json();assert.equal(other.notifications.length,1);assert.equal(other.unreadCount,1);assert.equal(other.notifications[0].id,'other:1')
 console.log('PASS: central archive pagination, read status, identity isolation and no cross-account read mutation.')
 console.log('PASS: actual SQL migrations and writes; two staff accounts, manager, pending, two admin accounts; PNG/PDF, notification targets, stale revisions, duplicate and integrity checks.')
} finally {await unlink(tmp).catch(()=>{});await pool.end()}
