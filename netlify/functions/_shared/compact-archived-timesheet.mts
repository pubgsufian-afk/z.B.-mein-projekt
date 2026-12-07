import { PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream, rgb } from 'pdf-lib'

// Only recognize the exact older HABUN monthly PDF geometry.
// Keep the signed original immutable; never regenerate from live hours.
function pageStream(page:any):string{
 const contents=page.node.Contents()
 const streams=contents instanceof PDFArray?contents.asArray().map(ref=>page.doc.context.lookup(ref)):[contents]
 return streams.map(stream=>{if(!(stream instanceof PDFRawStream))throw Error('Unknown archive stream');return Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1')}).join('\n')
}
function hasRect(stream:string,x:number,y:number,w:number,h:number){
 return stream.includes('1 0 0 1 '+x+' '+y+' cm\n1 0 0 1 0 0 cm\n1 0 0 1 0 0 cm\n0 0 m\n0 '+h+' l\n'+w+' '+h+' l\n'+w+' 0 l\nh\n')
}
const stampPattern=/q\s+BT\n(?:(?!ET\nQ)[\s\S])*?1 0 0 1 164\.5 50 Tm\n(?:(?!ET\nQ)[\s\S])*?ET\nQ/g
export async function normalizeSinglePageTimestamp(bytes:Uint8Array,stamp:string):Promise<Uint8Array|null>{
 const pdf=await PDFDocument.load(bytes)
 if(pdf.getSubject()==='HABUN personal signature v2'||pdf.getPageCount()!==1)return null
 const page=pdf.getPage(0),stream=pageStream(page)
 if(page.getWidth()!==595||page.getHeight()!==842||!hasRect(stream,157.5,40,280,133)||(stream.match(stampPattern)||[]).length!==1)return null
 page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream(stream.replace(stampPattern,''))))
 const font=await pdf.embedFont(StandardFonts.Helvetica)
 page.drawText(stamp,{x:164.5,y:50,font,size:8,color:rgb(.12,.12,.12)})
 return pdf.save()
}
export async function compactArchivedTimesheet(bytes:Uint8Array,month:string,stamp?:string):Promise<Uint8Array|null>{
 const source=await PDFDocument.load(bytes)
 if(source.getPageCount()!==2||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return null
 const [year,m]=month.split('-').map(Number),days=new Date(Date.UTC(year,m,0)).getUTCDate()
 const [first,second]=source.getPages()
 if([first,second].some(p=>p.getWidth()!==595||p.getHeight()!==842||p.getRotation().angle!==0))return null
 const a=pageStream(first),b=pageStream(second)
 const rowPattern=/0 0 m\n0 17 l\n571 17 l\n571 0 l\nh\nB/g
 if((a.match(rowPattern)||[]).length!==days||(b.match(rowPattern)||[]).length!==0)return null
 for(let day=1;day<=days;day++)if(!hasRect(a,12,694-day*17,571,17))return null
 if(!hasRect(a,12,760,571,68)||!hasRect(a,12,694,571,38)||!hasRect(b,12,658,425,24)||!hasRect(b,157.5,40,280,133))return null
 if(!b.includes('1 0 0 1 164.5 156 Tm')||!b.includes('1 0 0 1 164.5 65 Tm')||!b.includes('1 0 0 1 164.5 50 Tm')||!b.includes('1 0 0 1 165.5 78 cm'))return null
 // Split the exact original drawing operations. Reuse resources and fonts.
 // This also avoids duplicate invisible text in PDF readers' extraction.
 const footerPattern=/q\s+BT\n(?:(?!ET\nQ)[\s\S])*?1 0 0 1 12 22 Tm\n(?:(?!ET\nQ)[\s\S])*?ET\nQ/g
 const footers=a.match(footerPattern)||[]
 if(footers.length!==1)return null
 const totalStart=b.indexOf('q\n0.91 0.52 0.24 rg')
 const signatureStart=b.indexOf('q\n0.12 0.12 0.12 RG')
 if(totalStart<0||signatureStart<=totalStart)return null
 const totalOps=b.slice(totalStart,signatureStart).trim()
 // The old pdf-lib save wraps pre-signature content in one outer q/Q.
 // Retain balanced individual operations only.
 const totalEnd=totalOps.lastIndexOf('ET\nQ')
 if(totalEnd<0)return null
 const setStream=(p:any,s:string)=>p.node.set(PDFName.of('Contents'),source.context.register(source.context.flateStream(s)))
 const bottom=694-days*17-1
 const result=await PDFDocument.create()
 const page=result.addPage([595,842])
 setStream(first,a.replace(footers[0],''))
 const top=await result.embedPage(first,{left:0,bottom,right:595,top:842})
 page.drawPage(top,{x:0,y:240,width:595,height:602})
 setStream(second,totalOps.slice(0,totalEnd+4))
 const total=await result.embedPage(second,{left:0,bottom:657,right:595,top:683})
 page.drawPage(total,{x:0,y:205,width:595,height:26})
 const signatureOps=b.slice(signatureStart)
 if(stamp&&(signatureOps.match(stampPattern)||[]).length!==1)return null
 setStream(second,stamp?signatureOps.replace(stampPattern,''):signatureOps)
 const signature=await result.embedPage(second,{left:0,bottom:39,right:595,top:174})
 page.drawPage(signature,{x:0,y:39,width:595,height:135})
 setStream(first,footers[0])
 const footer=await result.embedPage(first,{left:0,bottom:0,right:595,top:33})
 page.drawPage(footer,{x:0,y:0,width:595,height:33})
 const font=await result.embedFont(StandardFonts.Helvetica)
 if(stamp)page.drawText(stamp,{x:164.5,y:50,font,size:8,color:rgb(.12,.12,.12)})
 page.drawText('Einseitige Druckkopie des unterschriebenen Archivoriginals',{x:12,y:9,font,size:6.5,color:rgb(.35,.35,.35)})
 result.setTitle('Stundenzettel '+month+' - einseitige Druckkopie')
 return result.save()
}
