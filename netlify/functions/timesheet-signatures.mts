import type { Config, Context } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
import { getStore } from '@netlify/blobs'
import { verifyRequestOrigin } from '@netlify/identity'
import { PDFDocument, rgb } from 'pdf-lib'
import UPNG from '@pdf-lib/upng'
import fontkit from '@pdf-lib/fontkit'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { requirePortalRole } from './_shared/portal-role.mts'
import { listTimesheetEntries, type TimesheetEntry } from './_shared/timesheet-repository.mts'
import { buildPdf } from './timesheet-monthly-reports.mts'
import { rollupDailyTimesheetRows } from '../../shared/timesheet-daily-rollup.mjs'
import { notifyPortalAdmins, notifyPortalUsers } from './_shared/portal-notification-service.mts'
import { withDeploymentContext } from './_shared/portal-notification-storage.mts'
import { tryRecordPortalAdminChange } from './_shared/portal-private-audit-service.mts'
import { isSignatureAdmin, canReadSignature, hashBytes, signatureMonth, berlinMonth, timesheetRevision, parseSignature } from './_shared/timesheet-signature-policy.mjs'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex'}
const json=(data:unknown,status=200)=>Response.json(data,{status,headers})
const columns='id, employee_user_id, employee_name, month_key, revision, total_minutes, employee_signed_at, admin_name, admin_signed_at'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const sha=/^[a-f0-9]{64}$/
const clean=(v:unknown)=>String(v||'').trim().replace(/[\r\n\t]+/g,' ').slice(0,160)
function pdfResponse(bytes:Uint8Array,month:string,kind:string){
  return new Response(Buffer.from(bytes),{headers:{...headers,'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="HABUN-Stundenzettel-'+month+'-'+kind+'.pdf"','Content-Security-Policy':'sandbox'}})
}
function publicRow(row:any,current:string,actorId?:string){
  return {id:row.id,employeeName:row.employee_name,month:row.month_key,revision:row.revision,totalMinutes:row.total_minutes,employeeSignedAt:row.employee_signed_at,adminName:row.admin_name,adminSignedAt:row.admin_signed_at,current:row.revision===current,canCountersign:row.revision===current&&!row.admin_signed_at&&Boolean(actorId)&&row.employee_user_id!==actorId}
}
async function actorName(db:ReturnType<typeof getDatabase>,id:string){
  const access=await getStore({name:'portal-access',consistency:'strong'}).get('access/'+id,{type:'json'}) as {fullName?:string}|null
  if(clean(access?.fullName))return clean(access?.fullName)
  const result=await db.pool.query('SELECT full_name FROM schedule_employees WHERE user_id=$1 LIMIT 1',[id])
  return clean(result.rows[0]?.full_name)
}
function verifiedInk(value:unknown){
  const image=parseSignature(value)
  try {
    const decoder=typeof UPNG.decode==='function'?UPNG:(UPNG as any).default
    const decoded=decoder.decode(image.buffer.slice(image.byteOffset,image.byteOffset+image.byteLength))
    const frames=decoder.toRGBA8(decoded)
    if(frames.length!==1)throw Error('animated image')
    const pixels=new Uint8Array(frames[0])
    let ink=0
    for(let i=0;i<pixels.length;i+=4)if(pixels[i+3]>=80&&Math.min(pixels[i],pixels[i+1],pixels[i+2])<180)ink++
    if(ink<20)throw Error('empty')
    return image
  } catch {throw new TypeError('Ungültige oder leere Unterschrift.')}
}
async function drawSignature(bytes:Uint8Array, image:Buffer, name:string, date:Date, admin:boolean){
  const pdf=await PDFDocument.load(bytes)
  pdf.registerFontkit(fontkit)
  const font=await pdf.embedFont(await readFile(resolve('node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf')),{subset:true})
  const page=pdf.getPages().at(-1)!
  const color=rgb(.12,.12,.12)
  const ink=await pdf.embedPng(image)
  const left=admin?303:12
  const label=admin?'Geprüft und gegengezeichnet (Administration)':'Arbeitszeiten vollständig und korrekt bestätigt'
  const stamp=new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'}).format(date)+' Uhr (Berlin)'
  const size=Math.min(9,256/Math.max(1,font.widthOfTextAtSize(name,1)))
  page.drawRectangle({x:left,y:40,width:280,height:133,borderColor:color,borderWidth:.6})
  page.drawText(label,{x:left+7,y:156,size:8,font,color})
  const scale=Math.min(246/ink.width,64/ink.height)
  page.drawImage(ink,{x:left+8,y:78,width:ink.width*scale,height:ink.height*scale})
  page.drawText(name,{x:left+7,y:65,size,font,color})
  page.drawText(stamp,{x:left+7,y:50,size:8,font,color})
  return Buffer.from(await pdf.save())
}
function storedBytes(base64:string,digest:string){
  const bytes=Buffer.from(base64,'base64')
  if(hashBytes(bytes)!==digest)throw Error('Stored PDF integrity mismatch')
  return bytes
}
export default async function handler(request:Request,context:Context){
  return withDeploymentContext(context,()=>handle(request,context))
}
async function handle(request:Request,context:Context){
  const access=await requirePortalRole(['owner','admin','manager','employee'])
  if(access.response||!access.current)return access.response
  const actor=access.current,admin=isSignatureAdmin(actor.role),db=getDatabase(),url=new URL(request.url)
  try {
    if(request.method==='GET'){
      const action=url.searchParams.get('action')||'mine'
      if(action==='download'){
        const id=url.searchParams.get('id')||''
        if(!uuid.test(id))return json({message:'Ungültiges Dokument.'},400)
        const result=await db.pool.query('SELECT * FROM timesheet_signatures WHERE id=$1 AND (employee_user_id=$2 OR $3::boolean)',[id,actor.userId,admin])
        const row=result.rows[0]
        if(!canReadSignature(actor,row))return json({message:'Dokument nicht gefunden.'},404)
        const final=Boolean(row.admin_signed_at)
        const range=signatureMonth(row.month_key)
        const current=range&&timesheetRevision(await listTimesheetEntries({...range,employeeUserId:row.employee_user_id}))===row.revision
        const kind=(current?'':'ALTE-VERSION-')+(final?'beide-Unterschriften':'Mitarbeiter-unterschrieben')+'-'+row.revision.slice(0,8)
        return pdfResponse(storedBytes(final?row.final_pdf_base64:row.employee_pdf_base64,final?row.final_pdf_sha256:row.employee_pdf_sha256),row.month_key,kind)
      }
      const month=url.searchParams.get('month')||'',range=signatureMonth(month)
      if(!range)return json({message:'Ungültiger Monat.'},400)
      if(action==='list'){
        if(!admin)return json({message:'Keine Berechtigung.'},403)
        const selected=String(url.searchParams.get('employeeUserId')||'').trim().slice(0,180)
        const [result,entries]=await Promise.all([db.pool.query('SELECT '+columns+" FROM timesheet_signatures WHERE month_key=$1 AND ($2='' OR employee_user_id=$2) ORDER BY employee_signed_at DESC",[month,selected]),listTimesheetEntries({...range,...(selected?{employeeUserId:selected}:{})})])
        const groups=new Map<string,TimesheetEntry[]>()
        for(const entry of entries){if(entry.employeeUserId){const group=groups.get(entry.employeeUserId)||[];group.push(entry);groups.set(entry.employeeUserId,group)}}
        const revisions=new Map([...groups].map(([id,rows])=>[id,timesheetRevision(rows)]))
        const documents=result.rows.map(row=>publicRow(row,revisions.get(row.employee_user_id)||'',actor.userId))
        const signed=new Set(result.rows.filter(row=>row.revision===revisions.get(row.employee_user_id)).map(row=>row.employee_user_id))
        return json({documents,missing:[...groups].filter(([id])=>!signed.has(id)).map(([,rows])=>({name:rows[0].employeeName}))})
      }
      const entries=await listTimesheetEntries({...range,employeeUserId:actor.userId})
      const revision=timesheetRevision(entries)
      const rows=rollupDailyTimesheetRows(entries)
      if(action==='preview'){
        if(!entries.length||url.searchParams.get('revision')!==revision)return json({message:'Stunden haben sich geändert. Bitte neu laden.'},409)
        return pdfResponse(await buildPdf(request,rows,range.from,range.to,true),month,'Vorschau')
      }
      if(action!=='mine')return json({message:'Unbekannte Aktion.'},400)
      const result=await db.pool.query('SELECT '+columns+' FROM timesheet_signatures WHERE employee_user_id=$1 AND month_key=$2 ORDER BY employee_signed_at DESC',[actor.userId,month])
      return json({revision,rows:rows.map(r=>({date:r.workDate,start:r.start,end:r.end,pauseMinutes:r.pauseMinutes,netMinutes:r.netMinutes})),canSign:month<berlinMonth()&&entries.length>0,documents:result.rows.map(row=>publicRow(row,revision))})
    }
    if(request.method!=='POST')return json({message:'Methode nicht erlaubt.'},405)
    try{verifyRequestOrigin(request)}catch{return json({message:'Ungültige Anfragequelle.'},403)}
    const body=await request.json().catch(()=>null)
    if(!body||body.confirmed!==true)return json({message:'Bitte die Bestätigung auswählen.'},400)
    if(body.action==='employee'){
      const month=body.month,range=signatureMonth(month)
      if(!range||month>=berlinMonth())return json({message:'Nur abgeschlossene Kalendermonate können unterschrieben werden.'},400)
      if(!sha.test(String(body.revision||'')))return json({message:'Ungültige Version.'},400)
      const entries=await listTimesheetEntries({...range,employeeUserId:actor.userId})
      const revision=timesheetRevision(entries)
      if(!entries.length||revision!==body.revision)return json({message:'Stunden haben sich geändert. Bitte erneut prüfen.'},409)
      const employeeName=clean(entries[0].employeeName)
      if(!employeeName)return json({message:'Mitarbeitername fehlt.'},409)
      const image=verifiedInk(body.signature), now=new Date(), id=randomUUID()
      const rows=rollupDailyTimesheetRows(entries)
      const unsigned=await buildPdf(request,rows,range.from,range.to,true)
      const bytes=await drawSignature(unsigned,image,employeeName,now,false)
      // Re-read after PDF creation; the archived version never changes even if the source is edited later.
      if(timesheetRevision(await listTimesheetEntries({...range,employeeUserId:actor.userId}))!==revision)return json({message:'Stunden wurden inzwischen geändert. Bitte erneut prüfen.'},409)
      const result=await db.pool.query('INSERT INTO timesheet_signatures(id,employee_user_id,employee_name,month_key,revision,total_minutes,employee_signed_at,employee_pdf_base64,employee_pdf_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(employee_user_id,month_key,revision) DO NOTHING RETURNING id',[id,actor.userId,employeeName,month,revision,rows.reduce((s,r)=>s+r.netMinutes,0),now,bytes.toString('base64'),hashBytes(bytes)])
      if(!result.rows.length)return json({message:'Diese Version wurde bereits unterschrieben. Bitte aktualisieren.'},409)
      if(context.deploy?.context==='production')await notifyPortalAdmins({eventKey:'timesheet-signed:'+id,title:'HABUN – Stundenzettel',body:'Ein unterschriebener Stundenzettel wurde eingereicht.',url:'/?view=timesheet&month='+month})
      return json({id},201)
    }
    if(body.action==='admin'){
      if(!admin)return json({message:'Nur Inhaber und Admins dürfen gegenzeichnen.'},403)
      if(!uuid.test(String(body.id||'')))return json({message:'Ungültiges Dokument.'},400)
      const result=await db.pool.query('SELECT * FROM timesheet_signatures WHERE id=$1',[body.id])
      const row=result.rows[0]
      if(!row)return json({message:'Dokument nicht gefunden.'},404)
      if(row.admin_signed_at)return json({message:'Bereits gegengezeichnet.'},409)
      if(row.employee_user_id===actor.userId)return json({message:'Die eigene Abrechnung muss ein anderer Admin gegenzeichnen.'},403)
      const range=signatureMonth(row.month_key)
      if(!range||timesheetRevision(await listTimesheetEntries({...range,employeeUserId:row.employee_user_id}))!==row.revision)return json({message:'Stundenzettel wurde geändert. Der Mitarbeiter muss erneut unterschreiben.'},409)
      const name=await actorName(db,actor.userId)||clean((actor.user as any).userMetadata?.full_name)||clean((actor.user as any).userMetadata?.name)
      if(!name)return json({message:'Name des Admins fehlt im Kontoprofil.'},409)
      const now=new Date(),bytes=await drawSignature(storedBytes(row.employee_pdf_base64,row.employee_pdf_sha256),verifiedInk(body.signature),name,now,true)
      if(timesheetRevision(await listTimesheetEntries({...range,employeeUserId:row.employee_user_id}))!==row.revision)return json({message:'Stunden wurden inzwischen geändert.'},409)
      const updated=await db.pool.query('UPDATE timesheet_signatures SET admin_user_id=$2,admin_name=$3,admin_signed_at=$4,final_pdf_base64=$5,final_pdf_sha256=$6 WHERE id=$1 AND admin_signed_at IS NULL RETURNING id',[row.id,actor.userId,name,now,bytes.toString('base64'),hashBytes(bytes)])
      if(!updated.rows.length)return json({message:'Bereits gegengezeichnet.'},409)
      if(context.deploy?.context==='production'){
        await tryRecordPortalAdminChange({actor,category:'timesheets',action:'countersign',entityId:row.id,targetName:row.employee_name,summary:'Stundenzettel gegengezeichnet',after:{month:row.month_key,revision:row.revision}})
        await notifyPortalUsers([row.employee_user_id],{eventKey:'timesheet-approved:'+row.id,title:'HABUN – Stundenzettel',body:'Dein Stundenzettel wurde gegengezeichnet.',url:'/?view=my-hours&month='+row.month_key})
      }
      return json({id:row.id})
    }
    return json({message:'Unbekannte Aktion.'},400)
  }catch(error){if(error instanceof TypeError)return json({message:'Ungültige Unterschrift oder Anfrage.'},400);console.error('Timesheet signature request failed');return json({message:'Stundenzettel konnte nicht verarbeitet werden.'},500)}
}
export const config:Config={path:'/api/timesheet-signatures'}
