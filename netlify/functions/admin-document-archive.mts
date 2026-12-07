import type { Config, Context } from '@netlify/functions'
import { verifyRequestOrigin } from '@netlify/identity'
import { getDatabase } from '@netlify/database'
import { requirePortalRole } from './_shared/portal-role.mts'
import { withDeploymentContext } from './_shared/portal-notification-storage.mts'

import { hasActiveSignature, withSignatureMonthLock } from './_shared/timesheet-active-signatures.mts'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex'}
const json=(data:unknown,status=200)=>Response.json(data,{status,headers})
// Read only metadata. Existing private download handlers retain their own access
// checks, original signatures, integrity checks and download auditing.
const archiveCte = `
WITH name_candidates AS (
 SELECT user_id, full_name AS name, 0 AS priority, synced_at AS seen FROM schedule_employees
 UNION ALL SELECT employee_user_id,employee_name,1,employee_signed_at FROM timesheet_signatures
 UNION ALL SELECT employee_user_id,employee_name,1,created_at FROM personnel_documents WHERE lifecycle_action IS DISTINCT FROM 'delete'
 UNION ALL SELECT sender_user_id,sender_name,2,created_at FROM portal_mail_messages WHERE to_administration
), names AS (
 SELECT DISTINCT ON (user_id) user_id,name FROM name_candidates
 WHERE btrim(name)<>'' ORDER BY user_id,priority,seen DESC NULLS LAST,name
), archive AS (
 SELECT 'timesheet'::text AS source, s.id::text AS id, s.employee_user_id AS employee_id,
 s.employee_name AS employee_name, 'timesheet'::text AS kind,
 'Stundenzettel '||s.month_key AS title, s.month_key AS month_key,
 s.employee_signed_at AS created_at, 'signed'::text AS state,
 false AS large, true AS available, false AS receipt
 FROM timesheet_signatures s
 UNION ALL
 SELECT 'mailbox', d.id::text,d.employee_user_id,coalesce(n.name,''),d.document_type,
 d.title,to_char(d.published_at AT TIME ZONE 'Europe/Berlin','YYYY-MM'),d.published_at,
 CASE WHEN d.revoked_at IS NULL THEN 'published' ELSE 'revoked' END,
 d.byte_size > 4194304,d.revoked_at IS NULL,false
 FROM employee_documents d LEFT JOIN names n ON n.user_id=d.employee_user_id
 UNION ALL
 SELECT 'personnel',p.id::text,p.employee_user_id,p.employee_name,p.kind,p.title,
 to_char(p.created_at AT TIME ZONE 'Europe/Berlin','YYYY-MM'),p.created_at,
 coalesce(p.lifecycle_action,CASE WHEN p.receipt_at IS NOT NULL THEN 'acknowledged' WHEN p.published_at IS NOT NULL THEN 'published' ELSE 'saved' END),
 false,true,p.receipt_at IS NOT NULL
 FROM personnel_documents p WHERE p.lifecycle_action IS DISTINCT FROM 'delete'
 UNION ALL
 SELECT 'message',m.id::text,CASE WHEN m.to_administration THEN m.sender_user_id ELSE m.recipient_user_id END,
 CASE WHEN m.to_administration THEN m.sender_name ELSE coalesce(n.name,'') END,
 'attachment',m.attachment_name,to_char(m.created_at AT TIME ZONE 'Europe/Berlin','YYYY-MM'),m.created_at,
 'attachment',false,true,false
 FROM portal_mail_messages m LEFT JOIN names n ON n.user_id=m.recipient_user_id
 WHERE m.attachment_name IS NOT NULL AND m.attachment_name<>'' AND
 (m.sender_user_id=$1 OR m.recipient_user_id=$1 OR m.to_administration)
)`
export const archiveSql=archiveCte+`
SELECT archive.*,t.removed_at,t.removed_by FROM archive LEFT JOIN admin_archive_trash t ON t.source=archive.source AND t.document_id=archive.id::uuid AND t.restored_at IS NULL
WHERE (CASE WHEN $6::boolean THEN t.removed_at IS NOT NULL ELSE t.removed_at IS NULL END) AND ($2='' OR position(lower($2) in lower(coalesce(employee_name,'')||' '||coalesce(employee_id,'')))>0 OR EXISTS (SELECT 1 FROM names n WHERE n.user_id=archive.employee_id AND position(lower($2) in lower(n.name))>0))
AND ($3='' OR kind=$3) AND ($4='' OR month_key=$4)
ORDER BY created_at DESC NULLS LAST,archive.source,archive.id LIMIT 51 OFFSET $5
`
export default async function handler(request:Request,context:Context){
 return withDeploymentContext(context,async()=>{
  const access=await requirePortalRole(['owner','admin'])
  if(access.response||!access.current)return access.response
  if(request.method==='POST'){
   try{verifyRequestOrigin(request)}catch{return json({message:'Ungültige Anfragequelle.'},403)}
   const body=await request.json().catch(()=>null)
   if(!body||!['trash','restore'].includes(body.action)||body.confirmed!==true||!['timesheet','mailbox','personnel','message'].includes(body.source)||typeof body.id!=='string'||!(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.id)))return json({message:'Ungültige Anfrage.'},400)
   try{
    const db=getDatabase(),args=[access.current.userId,body.source,body.id]
    const sql=body.action==='trash'?archiveCte+` INSERT INTO admin_archive_trash(source,document_id,removed_by) SELECT source,id::uuid,$1 FROM archive WHERE source=$2 AND id=$3 ON CONFLICT(source,document_id) DO UPDATE SET removed_by=EXCLUDED.removed_by,removed_at=now(),restored_by=NULL,restored_at=NULL WHERE admin_archive_trash.restored_at IS NOT NULL RETURNING document_id`:archiveCte+` UPDATE admin_archive_trash t SET restored_by=$1,restored_at=now() FROM archive a WHERE t.source=a.source AND t.document_id=a.id::uuid AND a.source=$2 AND a.id=$3 AND t.restored_at IS NULL RETURNING t.document_id`
    const apply=async(client:any)=>{
     const result=await client.query(sql,args)
     return result.rows.length?json({ok:true}):json({message:'Dokument nicht gefunden oder bereits bearbeitet.'},404)
    }
    if(body.source==='timesheet'){
     const target=(await db.pool.query('SELECT employee_user_id,month_key FROM timesheet_signatures WHERE id=$1',[body.id])).rows[0]
     if(!target)return json({message:'Dokument nicht gefunden.'},404)
     return await withSignatureMonthLock(db.pool,target.employee_user_id,target.month_key,async client=>{
      if(body.action==='restore'){
       const trashed=await client.query("SELECT 1 FROM admin_archive_trash WHERE source='timesheet' AND document_id=$1 AND restored_at IS NULL",[body.id])
       if(!trashed.rows.length)return json({message:'Dokument nicht gefunden oder bereits bearbeitet.'},404)
       if(await hasActiveSignature(client,target.employee_user_id,target.month_key))return json({message:'Für diesen Mitarbeiter und Monat besteht bereits ein Stundenzettel. Bitte diesen zuerst in den Papierkorb verschieben.'},409)
      }
      return apply(client)
     })
    }
    return await apply(db.pool)
   }catch{return json({message:'Archiv konnte nicht geändert werden.'},500)}
  }
  if(request.method!=='GET')return json({message:'Methode nicht erlaubt.'},405)
  const params=new URL(request.url).searchParams
  const name=(params.get('name')||'').trim().slice(0,160)
  const kind=params.get('kind')||'',month=params.get('month')||''
  const page=Number(params.get('page')||0)
  if(!['','timesheet','contract','payslip','other','warning','termination','attachment'].includes(kind)||
   (month&&!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))||!Number.isSafeInteger(page)||page<0||page>100000)
   return json({message:'Ungültiger Filter.'},400)
  try {
   const db=getDatabase()
   const result=await db.pool.query(archiveSql,[access.current.userId,name,kind,month,page*50,params.get('trash')==='1'])
   return json({documents:result.rows.slice(0,50),hasMore:result.rows.length>50})
  } catch {
   console.error('Admin document archive metadata query failed')
   return json({message:'Das Dokumentenarchiv konnte nicht geladen werden.'},500)
  }
 })
}
export const config: Config={path:'/api/admin-document-archive'}
