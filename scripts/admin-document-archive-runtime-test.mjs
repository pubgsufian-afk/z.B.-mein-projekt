import assert from 'node:assert/strict'
import {build} from 'esbuild'
import pg from 'pg'
import {randomUUID} from 'node:crypto'
const connectionString=process.env.TIMESHEET_TEST_DATABASE
assert.equal(connectionString,'postgresql://habun_ci:disposable-ci-only@127.0.0.1:5432/habun_ci')
const pool=new pg.Pool({connectionString})
const state={actor:null,pool,roles:{archive_admin:'admin',archive_owner:'owner',archive_employee:'employee',archive_manager:'manager'}}
globalThis.__archiveTest=state
globalThis.Netlify={env:{get:()=>''}}
const mocks={
 '@netlify/identity':"export async function getUser(){return globalThis.__archiveTest.actor} export function verifyRequestOrigin(r){if(r.headers.get('x-invalid-origin'))throw Error('origin')}",
 '@netlify/database':"export function getDatabase(){return {pool:globalThis.__archiveTest.pool}}",
 '@netlify/blobs':"export function getStore(){return {get:async key=>{const role=globalThis.__archiveTest.roles[key.slice(7)];return role?{role,status:'active'}:null}}}",
}
const result=await build({entryPoints:['netlify/functions/admin-document-archive.mts'],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'mocks',setup(c){c.onResolve({filter:/^@netlify\/(identity|database|blobs)$/},a=>({path:a.path,namespace:'mock'}));c.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'js'}))}}]})
const {default:handler}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'))
function call(id,query='',method='GET',body){state.actor=id?{id,email:id+'@example.test'}:null;return handler(new Request('https://example.test/api/admin-document-archive?'+query,{method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})}),{deploy:{context:'deploy-preview'}})}
async function list(id,q){const r=await call(id,q);assert.equal(r.status,200,await r.clone().text());assert.equal(r.headers.get('cache-control'),'private, no-store');return r.json()}
const emp='archive_employee',old='archive_old',ids=Array.from({length:8},()=>randomUUID())
try{
 await pool.query("INSERT INTO schedule_employees(user_id,full_name,role) VALUES($1,'Archiv Testname','employee')",[emp])
 await pool.query("INSERT INTO timesheet_signatures(id,employee_user_id,employee_name,month_key,revision,total_minutes,employee_signed_at,employee_pdf_base64,employee_pdf_sha256) VALUES($1,$2,'Archiv Testname','2025-10',repeat('a',64),60,'2025-10-31T12:00:00Z','test',repeat('b',64))", [ids[0],emp])
 await pool.query("INSERT INTO employee_documents(id,employee_user_id,sender_user_id,document_type,title,file_name,blob_key,sha256,byte_size,published_at) VALUES($1,$2,'archive_admin','payslip','Lohn Oktober','test.pdf',$1::uuid::text,repeat('c',64),500,'2025-10-31T12:00:00Z'),($3,$4,'archive_admin','contract','Vertrag','test.pdf',$3::uuid::text,repeat('c',64),500,'2025-10-31T12:00:00Z')",[ids[1],emp,ids[2],old])
 await pool.query("INSERT INTO personnel_documents(id,employee_user_id,employee_name,creator_user_id,creator_name,creator_function,kind,title,reason,pdf_base64,pdf_sha256,created_at) VALUES($1,$2,'Archiv Altname','archive_admin','Test','Personal','warning','Warnung','Test','test',repeat('d',64),'2025-10-31T12:00:00Z')",[ids[3],old])
 await pool.query("INSERT INTO portal_mail_messages(id,sender_user_id,sender_name,recipient_user_id,to_administration,subject,body,attachment_name,attachment_type,attachment_base64,attachment_sha256,created_at) VALUES($1,$2,'Archiv Testname',NULL,true,'Anhang','','Anhang.pdf','application/pdf','test',repeat('e',64),'2025-10-31T12:00:00Z'),($3,$2,'Archiv Testname',NULL,true,'Nur Text','Erinnerung',NULL,NULL,NULL,NULL,'2025-10-31T12:00:00Z'),($4,'archive_other_admin','Andere Verwaltung',$2,false,'Privat','','Privat.pdf','application/pdf','test',repeat('e',64),'2025-10-31T12:00:00Z')",[ids[4],emp,ids[5],ids[6]])
 assert.equal((await call(null)).status,401)
 for(const role of ['archive_employee','archive_manager'])assert.equal((await call(role)).status,403)
 assert.equal((await call('archive_admin','','POST')).status,400)
 assert.equal((await call('archive_admin','kind=invalid')).status,400)
 assert.equal((await call('archive_admin','page=-1')).status,400)
 const all=await list('archive_admin','name=Testname&month=2025-10')
 assert.deepEqual(new Set(all.documents.map(d=>d.id)),new Set([ids[0],ids[1],ids[4]]))
 assert.ok(all.documents.every(d=>!('employee_pdf_base64' in d)&&!('attachment_base64' in d)&&!('body' in d)))
 const oldDocs=await list('archive_owner','name=Altname&kind=contract')
 assert.deepEqual(oldDocs.documents.map(d=>d.id),[ids[2]])
 assert.equal((await list('archive_admin','name=Testname&kind=payslip')).documents[0].id,ids[1])
 assert.equal((await list('archive_admin','name=Testname&page=1')).documents.length,0)
 assert.equal((await list('archive_admin',"name="+encodeURIComponent("' OR 1=1 --"))).documents.length,0)
 const change={action:'trash',source:'timesheet',id:ids[0],confirmed:true}
 assert.equal((await call('archive_employee','','POST',change)).status,403)
 assert.equal((await call('archive_admin','','POST',{...change,source:'message',id:ids[6]})).status,404)
 assert.equal((await call('archive_admin','','POST',change)).status,200)
 assert.ok(!(await list('archive_admin','name=Testname')).documents.some(d=>d.id===ids[0]))
 assert.ok((await list('archive_owner','trash=1')).documents.some(d=>d.id===ids[0]))
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM timesheet_signatures WHERE id=$1',[ids[0]])).rows[0].n,1)
 assert.equal((await call('archive_owner','','POST',{...change,action:'restore'})).status,200)
 assert.ok((await list('archive_admin','name=Testname')).documents.some(d=>d.id===ids[0]))
 console.log('PASS archive PostgreSQL query, all four sources, fallback name, privacy, roles, filters, pagination and injection')
}finally{await pool.end()}
