import {useEffect,useState} from 'react'
import {downloadLargeEmployeeDocument} from './EmployeeSelfService.jsx'
import './document-archive.css'

const kinds={timesheet:'Stundenzettel',contract:'Arbeitsvertrag',payslip:'Lohnabrechnung',warning:'Abmahnung',termination:'Kündigung',other:'Sonstige Dokumente',attachment:'Nachrichtenanhang'}
const states={signed:'Persönlich unterschrieben',published:'Zugestellt',revoked:'Zurückgezogen',withdraw:'Zurückgezogen',cancel:'Storniert',acknowledged:'Empfang bestätigt',saved:'Gespeichert',attachment:'Anhang'}
const endpoints={timesheet:'/api/timesheet-signatures',mailbox:'/api/employee-documents',personnel:'/api/personnel-documents',message:'/api/portal-messages'}
const empty={name:'',kind:'',month:''}

function ArchiveRemark({doc,onBusy,onClose}){
 const [value,setValue]=useState(''),[status,setStatus]=useState(''),[error,setError]=useState(''),[ready,setReady]=useState(false),[saving,setSaving]=useState(false),[retry,setRetry]=useState(0)
 useEffect(()=>{
  const controller=new AbortController()
  setReady(false);setError('');setStatus('')
  const params=new URLSearchParams({action:'admin-remark',month:doc.month_key,employeeUserId:doc.employee_id})
  fetch('/api/timesheet-signatures?'+params,{credentials:'same-origin',cache:'no-store',signal:controller.signal})
   .then(async r=>{const d=await r.json();if(!r.ok||typeof d.remark!=='string')throw Error(d.message||'Bemerkung konnte nicht geladen werden.');return d})
   .then(d=>{if(!controller.signal.aborted){setValue(d.remark);setReady(true)}})
   .catch(e=>{if(!controller.signal.aborted)setError(e.message)})
  return ()=>controller.abort()
 },[doc.month_key,doc.employee_id,retry])
 async function save(e){
  e.preventDefault();if(!ready||saving)return
  setSaving(true);onBusy(true);setError('');setStatus('')
  try{
   const r=await fetch('/api/timesheet-signatures',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'admin-remark',month:doc.month_key,employeeUserId:doc.employee_id,remark:value})})
   const d=await r.json();if(!r.ok||typeof d.remark!=='string')throw Error(d.message||'Bemerkung konnte nicht gespeichert werden.')
   setValue(d.remark);setStatus('Bemerkung gespeichert.')
  }catch(e){setError(e.message)}finally{setSaving(false);onBusy(false)}
 }
 return <form className="archive-remark" onSubmit={save} aria-label="Bemerkung zum archivierten Stundenzettel">
  <label>Bemerkung<textarea aria-label="Monatsbemerkung der Administration" rows={3} maxLength={240} value={value} disabled={!ready||saving} onChange={e=>{setValue(e.target.value);setStatus('')}}/></label>
  <small>{value.length}/240 Zeichen · Leer speichern zum Entfernen.</small>
  <small>Gilt für diesen Mitarbeiter und Monat, auch für weitere Fassungen. Erscheint auf der PDF-Druckkopie; das Archivoriginal bleibt unverändert.</small>
  {error&&<p role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
  {!ready&&!error&&<p role="status">Bemerkung wird geladen …</p>}
  <div className="archive-actions"><button type="submit" className="primary-button" disabled={!ready||saving}>{saving?'Wird gespeichert …':'Bemerkung speichern'}</button>{!ready&&error&&<button type="button" className="secondary-button" onClick={()=>setRetry(v=>v+1)}>Erneut laden</button>}<button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Schließen</button></div>
 </form>
}

export default function AdminDocumentArchive({session}){
 const allowed=['owner','admin'].includes(session.role)
 const [filters,setFilters]=useState(empty),[applied,setApplied]=useState(empty),[page,setPage]=useState(0),[refresh,setRefresh]=useState(0),[trash,setTrash]=useState(false)
 const [remarkDoc,setRemarkDoc]=useState(''),[remarkBusy,setRemarkBusy]=useState(false)
 const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(''),[progress,setProgress]=useState('')
 useEffect(()=>{
  if(!allowed)return
  const controller=new AbortController()
  setData(null);setError('');setRemarkDoc('')
  const query=new URLSearchParams({...applied,page:String(page),trash:trash?'1':'0'})
  fetch('/api/admin-document-archive?'+query,{credentials:'same-origin',cache:'no-store',signal:controller.signal})
   .then(async r=>{const body=await r.json();if(!r.ok)throw Error(body.message||'Archiv konnte nicht geladen werden.');return body})
   .then(d=>{if(!controller.signal.aborted)setData(d)})
   .catch(e=>{if(!controller.signal.aborted)setError(e.message)})
  return ()=>controller.abort()
 },[allowed,applied,page,refresh,trash])
 async function changeArchive(doc){
  if(busy||remarkBusy||!window.confirm(trash?'Dokument wieder ins Archiv aufnehmen?':'Dokument in den Papierkorb verschieben? Das Original bleibt erhalten.'))return
  setBusy(doc.id);setError('')
  try{const r=await fetch('/api/admin-document-archive',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:trash?'restore':'trash',source:doc.source,id:doc.id,confirmed:true})});const d=await r.json();if(!r.ok)throw Error(d.message);setPage(0);setRefresh(v=>v+1)}catch(e){setError(e.message)}finally{setBusy('')}
 }
 async function download(doc,action='download',original=false){
  if(busy||remarkBusy||!doc.available)return
  setBusy(doc.source+doc.id);setError('');setProgress('')
  try{
   if(doc.source==='mailbox'&&doc.large){await downloadLargeEmployeeDocument(doc.id,setProgress);return}
   const params=new URLSearchParams({action,id:doc.id,...(original?{original:'1'}:{})})
   const r=await fetch(endpoints[doc.source]+'?'+params,{credentials:'same-origin',cache:'no-store'})
   if(!r.ok){const body=await r.json().catch(()=>({}));throw Error(body.message||'Datei konnte nicht geladen werden.')}
   const mime=(r.headers.get('content-type')||'').split(';')[0]
   if(!['application/pdf','image/png','image/jpeg'].includes(mime))throw Error('Unerwarteter Dateityp.')
   const blob=await r.blob()
   const disposition=r.headers.get('content-disposition')||''
   const filename=disposition.match(/filename="?([^";]+)"?/i)?.[1]||doc.title+(mime==='application/pdf'?'.pdf':mime==='image/png'?'.png':'.jpg')
   const url=URL.createObjectURL(blob),a=document.createElement('a')
   a.href=url;a.download=filename.replace(/[\\/]/g,'-');a.rel='noopener';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)
  }catch(e){setError(e.message)}finally{setBusy('');setProgress('')}
 }
 if(!allowed)return <p role="alert">Keine Berechtigung.</p>
 return <div className="document-archive">
  <section className="panel"><div className="page-heading"><div><h2>Dokumentenarchiv</h2><p>Alle berechtigten Personaldateien an einem Ort. Normale Mitteilungen und Diensterinnerungen erscheinen hier nicht.</p></div></div>
  <form className="archive-filters" onSubmit={e=>{e.preventDefault();if(remarkBusy)return;setPage(0);setApplied({...filters})}}>
   <label>Mitarbeitername<input type="search" value={filters.name} placeholder="Vor- oder Nachname" onChange={e=>setFilters({...filters,name:e.target.value})}/></label>
   <label>Dokumentart<select value={filters.kind} onChange={e=>setFilters({...filters,kind:e.target.value})}><option value="">Alle Dokumente</option>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Monat<input type="month" value={filters.month} onChange={e=>setFilters({...filters,month:e.target.value})}/></label>
   <button type="submit" className="primary-button" disabled={remarkBusy}>Suchen</button><button type="button" className="secondary-button" disabled={remarkBusy} onClick={()=>{setFilters({...empty});setApplied({...empty});setPage(0)}}>Filter zurücksetzen</button>
  </form></section>
  <section className="panel"><div className="page-heading"><h3>{trash?'Papierkorb':'Dokumente'}</h3><button type="button" className="secondary-button" disabled={!!busy||remarkBusy} onClick={()=>{setTrash(v=>!v);setPage(0)}}>{trash?'Zurück zum Archiv':'Papierkorb öffnen'}</button><button type="button" className="secondary-button compact" disabled={remarkBusy} onClick={()=>setRefresh(v=>v+1)}>Aktualisieren</button></div>
  {error&&<p role="alert">{error}</p>}{progress&&<p role="status">{progress}</p>}
  {!data&&!error&&<p role="status">Dokumente werden geladen …</p>}
  {data&&<><p>{data.documents.length} Dokumente auf Seite {page+1}. Neueste zuerst.</p>
  {!data.documents.length&&<p>Keine passenden Dokumente gefunden.</p>}
  {data.documents.map(d=><article className="archive-entry" key={d.source+':'+d.id}>
   <div><strong>{d.employee_name||'Mitarbeiter nicht namentlich zugeordnet'}</strong><small>Konto …{String(d.employee_id||'').slice(-8)}</small><h4>{d.title}</h4><p>{kinds[d.kind]||d.kind} · {d.month_key||''} · {states[d.state]||d.state}</p>{d.source==='timesheet'&&<small>Archivierte Unterschriftsfassung; aktuelle Stunden und Versionsstatus im Stundenzettel prüfen.</small>}</div>
   <div className="archive-actions">{d.available?<button type="button" className="secondary-button" disabled={!!busy||remarkBusy} onClick={()=>download(d)}>Datei herunterladen</button>:<span>Download gesperrt</span>}{d.source==='timesheet'&&<button type="button" className="text-button" disabled={!!busy||remarkBusy} onClick={()=>download(d,'download',true)}>Archivoriginal</button>}<button type="button" className="secondary-button" disabled={!!busy||remarkBusy} onClick={()=>changeArchive(d)}>{trash?'Wiederherstellen':'Löschen'}</button>{d.source==='timesheet'&&!trash&&<button type="button" className="secondary-button" disabled={!!busy||remarkBusy} aria-expanded={remarkDoc===d.id} onClick={()=>setRemarkDoc(v=>v===d.id?'':d.id)}>Bemerkung</button>}{d.receipt&&<button type="button" className="text-button" disabled={!!busy||remarkBusy} onClick={()=>download(d,'receipt')}>Empfangsbestätigung</button>}</div>
   {d.source==='timesheet'&&!trash&&remarkDoc===d.id&&<ArchiveRemark key={d.id} doc={d} onBusy={setRemarkBusy} onClose={()=>setRemarkDoc('')}/>}
  </article>)}
  <div className="archive-actions"><button type="button" className="secondary-button" disabled={page===0||!!busy||remarkBusy} onClick={()=>setPage(v=>v-1)}>Zurück</button><button type="button" className="secondary-button" disabled={!data.hasMore||!!busy||remarkBusy} onClick={()=>setPage(v=>v+1)}>Weitere Dokumente</button></div></>}
  </section>
 </div>
}
