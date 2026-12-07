import { createHash } from 'node:crypto'
export const isSignatureAdmin = role => role === 'owner' || role === 'admin'
export const canReadSignature = (actor, row) => Boolean(actor?.userId && row && (isSignatureAdmin(actor.role) || actor.userId === row.employee_user_id))
export const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex')
export function signatureMonth(month) {
  if(typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month < '2000-01' || month > '2100-12') return null
  const [year,m] = month.split('-').map(Number)
  return {from:month+'-01',to:month+'-'+String(new Date(Date.UTC(year,m,0)).getUTCDate()).padStart(2,'0')}
}
export function berlinMonth(now = new Date()) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]))
  return parts.year+'-'+parts.month
}
export function timesheetRevision(rows) {
  const stable=rows.map(r=>[r.id,r.employeeUserId,r.employeeName,r.workDate,r.start,r.end,r.pauseMinutes,r.netMinutes,r.location,r.workArea,r.source,r.manualOverride])
    .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b),'en'))
  return hashBytes(JSON.stringify(stable))
}
export function parseSignature(value) {
  if(typeof value !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length>220000) throw new TypeError('Bitte im Unterschriftsfeld unterschreiben.')
  const bytes=Buffer.from(value.slice(22),'base64')
  if(bytes.length<60 || bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || bytes.toString('ascii',12,16)!=='IHDR' || bytes.readUInt32BE(16)<1 || bytes.readUInt32BE(16)>1200 || bytes.readUInt32BE(20)<1 || bytes.readUInt32BE(20)>500) throw new TypeError('Ungültige Unterschrift.')
  return bytes
}
