import { getDatabase } from '@netlify/database'
import { PDFDocument, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { signatureMonth } from './timesheet-signature-policy.mjs'

export function signatureTimestamp(date:Date){
 return new Intl.DateTimeFormat('de-DE',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Berlin'}).format(date)+' Uhr'
}
export async function remarksForRange(from:string,to:string,ids:string[]){
 const range=signatureMonth(from.slice(0,7))
 if(!range||range.from!==from||range.to!==to||!ids.length)return new Map<string,any>()
 const result=await getDatabase().pool.query('SELECT DISTINCT ON (employee_user_id) employee_user_id,remark,updated_at FROM timesheet_admin_remarks WHERE month_key=$1 AND employee_user_id=ANY($2::text[]) ORDER BY employee_user_id,id DESC',[from.slice(0,7),ids])
 return new Map<string,any>(result.rows.map(r=>[r.employee_user_id,r]))
}
export async function drawAdminRemark(pdf:PDFDocument,page:any,remark:any,y:number,besideSignature=false){
 if(!remark?.remark)return
 pdf.registerFontkit(fontkit)
 const font=await pdf.embedFont(await readFile(resolve('node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf')),{subset:true})
 const color=rgb(.15,.15,.15)
 const label='Bemerkung:'
 if(besideSignature){
  const width=321,bottom=40,height=113.05
  page.drawRectangle({x:12,y:bottom,width,height,borderColor:color,borderWidth:.5})
  page.drawText(label,{x:19,y:bottom+height-15,font,size:8,color})
  const value=String(remark.remark)
  let lines=[''],size=9
  const wrap=()=>{lines=[''];for(const ch of value){const i=lines.length-1;if(font.widthOfTextAtSize(lines[i]+ch,size)>width-14)lines.push(ch);else lines[i]+=ch}}
  wrap();while(lines.length>7&&size>6){size-=.25;wrap()}
  if(lines.length>7)throw Error('Bemerkung passt nicht ins PDF.')
  lines.forEach((s,i)=>page.drawText(s,{x:19,y:bottom+height-30-i*11,font,size,color}))
  return
 }
 page.drawRectangle({x:12,y,width:571,height:29,borderColor:color,borderWidth:.5})
 page.drawText(label,{x:17,y:y+20,font,size:7,color})
 const value=String(remark.remark)
 // Two lines, preserve all accepted text including long words.
 let lines=[''],size=8
 const wrap=()=>{lines=[''];for(const ch of value){const i=lines.length-1;if(font.widthOfTextAtSize(lines[i]+ch,size)>560)lines.push(ch);else lines[i]+=ch}}
 wrap();while(lines.length>2&&size>4.5){size-=.25;wrap()}
 if(lines.length>2)throw Error('Bemerkung passt nicht ins PDF.')
 lines.forEach((s,i)=>page.drawText(s,{x:17,y:y+10-i*8,font,size,color}))
}
