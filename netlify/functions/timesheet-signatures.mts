import type { Config, Context } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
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
import { signatureTimestamp, remarksForRange, drawAdminRemark } from './_shared/timesheet-admin-remarks.mts'
import { compactArchivedTimesheet, normalizeSinglePageTimestamp, repositionSinglePageSignature } from './_shared/compact-archived-timesheet.mts'
import { rollupDailyTimesheetRows } from '../../shared/timesheet-daily-rollup.mjs'
import { notifyPortalAdmins } from './_shared/portal-notification-service.mts'
import { withDeploymentContext } from './_shared/portal-notification-storage.mts'
import { isSignatureAdmin, canReadSignature, hashBytes, signatureMonth, berlinMonth, timesheetRevision, parseSignature } from './_shared/timesheet-signature-policy.mjs'

import { activeSignature, hasActiveSignature, withSignatureMonthLock } from './_shared/timesheet-active-signatures.mts'

import { signatureBox, signatureScale, signatureSubject, signatureX, signatureY } from './_shared/timesheet-signature-layout.mts'

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex'}
const json=(data:unknown,status=200)=>Response.json(data,{status,headers})
const columns='id, employee_user_id, employee_name, month_key, revision, total_minutes, employee_signed_at, admin_name, admin_signed_at'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const sha=/^[a-f0-9]{64}$/
const clean=(v:unknown)=>String(v||'').trim().replace(/[\r\n\t]+/g,' ').slice(0,160)
function pdfResponse(bytes:Uint8Array,month:string,kind:string){
  return new Response(Buffer.from(bytes),{headers:{...headers,'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="HABUN-Stundenzettel-'+month+'-'+kind+'.pdf"','Content-Security-Policy':'sandbox'}})
}
function publicRow(row:any,current:string){
  return {id:row.id,employeeName:row.employee_name,month:row.month_key,revision:row.revision,totalMinutes:row.total_minutes,employeeSignedAt:row.employee_signed_at,adminName:row.admin_name,adminSignedAt:row.admin_signed_at,current:row.revision===current}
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
async function drawSignature(bytes:Uint8Array, image:Buffer, name:string, date:Date){
  const pdf=await PDFDocument.load(bytes)
  pdf.registerFontkit(fontkit)
  const font=await pdf.embedFont(await readFile(resolve('node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf')),{subset:true})
  const page=pdf.getPages().at(-1)!
  const color=rgb(.12,.12,.12)
  const ink=await pdf.embedPng(image)
  const label='Eigene Arbeitszeiten vollständig und korrekt bestätigt'
  const stamp=signatureTimestamp(date)
  pdf.setSubject(signatureSubject)
  const size=Math.min(9*signatureScale,220/Math.max(1,font.widthOfTextAtSize(name,1)))
  page.drawRectangle({...signatureBox,borderColor:color,borderWidth:.6})
  page.drawText(label,{x:signatureX(164.5),y:signatureY(156),size:Math.min(8*signatureScale,225/font.widthOfTextAtSize(label,1)),font,color})
  const scale=signatureScale*Math.min(246/ink.width,64/ink.height)
  page.drawImage(ink,{x:signatureX(165.5),y:signatureY(78),width:ink.width*scale,height:ink.height*scale})
  page.drawText(name,{x:signatureX(164.5),y:signatureY(65),size,font,color})
  page.drawText(stamp,{x:signatureX(164.5),y:signatureY(50),size:8*signatureScale,font,color})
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
        const result=await db.pool.query('SELECT * FROM timesheet_signatures s WHERE id=$1 AND ($3::boolean OR (employee_user_id=$2 AND '+activeSignature+'))',[id,actor.userId,admin])
        const row=result.rows[0]
        if(!canReadSignature(actor,row))return json({message:'Dokument nicht gefunden.'},404)
        // Always return the immutable personal signature, never an old countersigned copy.
        const range=signatureMonth(row.month_key)
        const current=range&&timesheetRevision(await listTimesheetEntries({...range,employeeUserId:row.employee_user_id}))===row.revision
        const kind=(current?'':'ALTE-VERSION-')+'persoenlich-unterschrieben-'+row.revision.slice(0,8)
        const original=storedBytes(row.employee_pdf_base64,row.employee_pdf_sha256)
        if(url.searchParams.get('original')!=='1'){
          const stamp=signatureTimestamp(new Date(row.employee_signed_at))
          const compact=await compactArchivedTimesheet(original,row.month_key,stamp).catch(()=>null)
          const timestampCopy=compact?null:await normalizeSinglePageTimestamp(original,stamp).catch(()=>null)
          const moved=compact?null:await repositionSinglePageSignature(timestampCopy||original).catch(()=>null)
          const normalized=compact||moved||timestampCopy
          const remarks=range?await remarksForRange(range.from,range.to,[row.employee_user_id]):new Map()
          const remark=remarks.get(row.employee_user_id)
          if(remark?.remark){
            const pdf=await PDFDocument.load(normalized||original)
            if(pdf.getPageCount()!==1)throw Error('Unknown archive layout')
            await drawAdminRemark(pdf,pdf.getPage(0),remark,175,Boolean(compact||moved||pdf.getSubject()===signatureSubject))
            return pdfResponse(await pdf.save(),row.month_key,kind+'-Druckkopie-mit-Bemerkung')
          }
          if(normalized)return pdfResponse(normalized,row.month_key,kind+'-Druckkopie-einseitig')
        }
        return pdfResponse(original,row.month_key,kind)
      }
      const month=url.searchParams.get('month')||'',range=signatureMonth(month)
      if(!range)return json({message:'Ungültiger Monat.'},400)
      if(action==='admin-remark'){
        if(!admin)return json({message:'Keine Berechtigung.'},403)
        const employeeUserId=url.searchParams.get('employeeUserId')||''
        if(!employeeUserId||employeeUserId.length>180)return json({message:'Mitarbeiter auswählen.'},400)
        const entries=await listTimesheetEntries({...range,employeeUserId})
        if(!entries.length)return json({message:'Keine Arbeitszeiten für diesen Monat.'},404)
        const remarks=await remarksForRange(range.from,range.to,[employeeUserId])
        return json({remark:remarks.get(employeeUserId)?.remark||''})
      }
      if(action==='list'){
        if(!admin)return json({message:'Keine Berechtigung.'},403)
        const selected=String(url.searchParams.get('employeeUserId')||'').trim().slice(0,180)
        const [result,entries]=await Promise.all([db.pool.query('SELECT '+columns+" FROM timesheet_signatures s WHERE month_key=$1 AND ($2='' OR employee_user_id=$2) AND "+activeSignature+" ORDER BY employee_signed_at DESC",[month,selected]),listTimesheetEntries({...range,...(selected?{employeeUserId:selected}:{})})])
        const groups=new Map<string,TimesheetEntry[]>()
        for(const entry of entries){if(entry.employeeUserId){const group=groups.get(entry.employeeUserId)||[];group.push(entry);groups.set(entry.employeeUserId,group)}}
        const revisions=new Map([...groups].map(([id,rows])=>[id,timesheetRevision(rows)]))
        const documents=result.rows.map(row=>publicRow(row,revisions.get(row.employee_user_id)||''))
        const signed=new Set(result.rows.map(row=>row.employee_user_id))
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
      const result=await db.pool.query('SELECT '+columns+' FROM timesheet_signatures s WHERE employee_user_id=$1 AND month_key=$2 AND '+activeSignature+' ORDER BY employee_signed_at DESC',[actor.userId,month])
      return json({revision,rows:rows.map(r=>({date:r.workDate,start:r.start,end:r.end,pauseMinutes:r.pauseMinutes,netMinutes:r.netMinutes})),canSign:month<berlinMonth()&&entries.length>0&&!result.rows.length,documents:result.rows.map(row=>publicRow(row,revision))})
    }
    if(request.method!=='POST')return json({message:'Methode nicht erlaubt.'},405)
    try{verifyRequestOrigin(request)}catch{return json({message:'Ungültige Anfragequelle.'},403)}
    const body=await request.json().catch(()=>null)
    if(body?.action==='admin-remark'){
      if(!admin)return json({message:'Keine Berechtigung.'},403)
      const range=signatureMonth(body.month),employeeUserId=body.employeeUserId
      if(!range||typeof employeeUserId!=='string'||!employeeUserId||employeeUserId.length>180||typeof body.remark!=='string'||body.remark.length>240)return json({message:'Ungültige Bemerkung.'},400)
      const remark=body.remark.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim()
      const entries=await listTimesheetEntries({...range,employeeUserId})
      if(!entries.length)return json({message:'Keine Arbeitszeiten für diesen Monat.'},404)
      await db.pool.query('INSERT INTO timesheet_admin_remarks(employee_user_id,month_key,remark,author_user_id) VALUES($1,$2,$3,$4)',[employeeUserId,body.month,remark,actor.userId])
      return json({remark})
    }
    if(!body||body.confirmed!==true)return json({message:'Bitte die Bestätigung auswählen.'},400)
    if(body.action==='employee'){
      // Reject any attempt to supply a different signer or document identifier.
      if(Object.keys(body).some(key=>!['action','month','revision','signature','confirmed'].includes(key)))return json({message:'Nur der eigene Stundenzettel darf unterschrieben werden.'},403)
      const month=body.month,range=signatureMonth(month)
      if(!range||month>=berlinMonth())return json({message:'Nur abgeschlossene Kalendermonate können unterschrieben werden.'},400)
      if(!sha.test(String(body.revision||'')))return json({message:'Ungültige Version.'},400)
      const entries=await listTimesheetEntries({...range,employeeUserId:actor.userId})
      const revision=timesheetRevision(entries)
      if(!entries.length||revision!==body.revision)return json({message:'Stunden haben sich geändert. Bitte erneut prüfen.'},409)
      const employeeName=clean(entries[0].employeeName)
      if(!employeeName)return json({message:'Mitarbeitername fehlt.'},409)
      if(await hasActiveSignature(db.pool,actor.userId,month))return json({message:'Für diesen Monat gibt es bereits einen Stundenzettel. Nur die Administration kann ihn im Archiv in den Papierkorb verschieben und die Erstellung wieder freigeben.'},409)
      const image=verifiedInk(body.signature), now=new Date(), id=randomUUID()
      const rows=rollupDailyTimesheetRows(entries)
      const unsigned=await buildPdf(request,rows,range.from,range.to,true)
      const bytes=await drawSignature(unsigned,image,employeeName,now)
      // Re-read after PDF creation; the archived version never changes even if the source is edited later.
      if(timesheetRevision(await listTimesheetEntries({...range,employeeUserId:actor.userId}))!==revision)return json({message:'Stunden wurden inzwischen geändert. Bitte erneut prüfen.'},409)
      const created=await withSignatureMonthLock(db.pool,actor.userId,month,async client=>{
        if(await hasActiveSignature(client,actor.userId,month))return false
        await client.query('INSERT INTO timesheet_signatures(id,employee_user_id,employee_name,month_key,revision,total_minutes,employee_signed_at,employee_pdf_base64,employee_pdf_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,actor.userId,employeeName,month,revision,rows.reduce((s,r)=>s+r.netMinutes,0),now,bytes.toString('base64'),hashBytes(bytes)])
        return true
      })
      if(!created)return json({message:'Für diesen Monat gibt es bereits einen Stundenzettel. Bitte aktualisieren.'},409)
      if(context.deploy?.context==='production')await notifyPortalAdmins({eventKey:'timesheet-signed:'+id,title:'HABUN – Stundenzettel',body:'Ein unterschriebener Stundenzettel wurde eingereicht.',url:'/?view=timesheet&month='+month})
      return json({id},201)
    }
    if(body.action==='admin')return json({message:'Auch Admins dürfen ausschließlich ihren eigenen Stundenzettel unterschreiben.'},403)
    return json({message:'Unbekannte Aktion.'},400)
  }catch(error){if(error instanceof TypeError)return json({message:'Ungültige Unterschrift oder Anfrage.'},400);console.error('Timesheet signature request failed');return json({message:'Stundenzettel konnte nicht verarbeitet werden.'},500)}
}
export const config:Config={path:'/api/timesheet-signatures'}
