import {useEffect,useRef,useState} from 'react'
const api='/api/timesheet-signatures'
const monthNow=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'}).format(new Date())
export const previousMonth=()=>{const [y,m]=monthNow().split('-').map(Number);return new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,7)}
export const requestedTimesheetMonth=()=>{const value=new URLSearchParams(window.location.search).get('month');return /^\d{4}-(0[1-9]|1[0-2])$/.test(value||'')&&value>='2000-01'&&value<='2100-12'?value:null}
const hours=m=>Math.floor(m/60)+':'+String(m%60).padStart(2,'0')+' Std.'
const date=t=>new Date(t).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})
async function request(params,body){
  const res=await fetch(api+'?'+new URLSearchParams(params),{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!res.ok){const err=await res.json().catch(()=>({}));throw Error(err.message||'Anfrage fehlgeschlagen.')}
  return res.headers.get('content-type')?.includes('application/pdf')?res.blob():res.json()
}
async function download(params,name){
  const blob=await request(params),url=URL.createObjectURL(blob),a=document.createElement('a')
  a.href=url;a.download=name;a.rel='noopener';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)
}
function Pad({onChange}){
  const canvas=useRef(null),active=useRef(null),moved=useRef(false)
  const clear=()=>{active.current=null;moved.current=false;canvas.current.getContext('2d').clearRect(0,0,800,250);onChange('')}
  const xy=e=>{const r=e.currentTarget.getBoundingClientRect();return [(e.clientX-r.left)*800/r.width,(e.clientY-r.top)*250/r.height]}
  return <div className="signature-pad"><strong>Hier unterschreiben</strong><canvas aria-label="Unterschriftsfeld" ref={canvas} width="800" height="250" style={{width:'100%',maxWidth:600,display:'block',border:'1px solid #999',background:'#fff',touchAction:'none',borderRadius:8}} onPointerDown={e=>{if(active.current!==null)return;active.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);const ctx=e.currentTarget.getContext('2d');ctx.beginPath();ctx.moveTo(...xy(e));ctx.strokeStyle='#18273d';ctx.lineWidth=4;ctx.lineCap='round';ctx.lineJoin='round'}} onPointerMove={e=>{if(active.current!==e.pointerId)return;const ctx=e.currentTarget.getContext('2d');ctx.lineTo(...xy(e));ctx.stroke();moved.current=true}} onPointerUp={e=>{if(active.current!==e.pointerId)return;active.current=null;if(moved.current)onChange(e.currentTarget.toDataURL('image/png'))}} onPointerCancel={clear}/><button type="button" className="secondary-button" onClick={clear}>Unterschrift löschen</button></div>
}
function SignForm({onSubmit,busy}){
  const [signature,setSignature]=useState(''),[confirmed,setConfirmed]=useState(false)
  return <form className="signature-form" onSubmit={e=>{e.preventDefault();if(signature&&confirmed&&!busy)onSubmit({signature,confirmed})}}>
    <label className="signature-confirmation"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Ich bestätige, dass meine aufgeführten Arbeitszeiten vollständig und korrekt sind.</label>
    <Pad onChange={setSignature}/><button type="submit" className="primary-button" disabled={!signature||!confirmed||busy}>Unterschreiben und an Admin senden</button>
  </form>
}
function Status({doc}){return <span>{!doc.current?'Arbeitszeiten wurden nach der Unterschrift geändert – Administration muss eine Neuerstellung freigeben':'Persönlich unterschrieben'}</span>}
function Document({doc,onDownload}){
  return <article className="signature-document"><strong>{doc.employeeName} · {doc.month} · {hours(doc.totalMinutes)}</strong><p><Status doc={doc}/></p><p>Persönliche Unterschrift: {date(doc.employeeSignedAt)}</p><button type="button" className="secondary-button" onClick={()=>onDownload(doc,false)}>Unterschriebenes PDF herunterladen</button><button type="button" className="text-button" onClick={()=>onDownload(doc,true)}>Archivoriginal herunterladen</button></article>
}
export function OwnTimesheetSignatures({month,refreshKey=0,onSigned}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState(0),[ok,setOk]=useState(''),[signedRevision,setSignedRevision]=useState('')
  useEffect(()=>{let active=true;setError('');request({action:'mine',month}).then(d=>{if(active){setData(d);if(!d.documents?.length){setOk('');setSignedRevision('')}}}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[month,version,refreshKey])
  async function run(fn){if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e.message)}finally{setBusy(false)}}
  const submitted=Boolean(data?.documents?.length)
  return <section className="panel signature-panel" id="own-timesheet-signature"><h2>Eigenen Stundenzettel unterschreiben</h2><p className="signature-period">Monat: {month.split('-').reverse().join('.')}</p><p>Nur dein eigener Verwaltungs-Stundenzettel. Die unterschriebene PDF-Datei wird direkt an die Administration übermittelt.</p>{error&&<p role="alert">{error}</p>}{ok&&(!data||data.revision===signedRevision)&&<p role="status">{ok}</p>}
    <button className="secondary-button" disabled={busy} onClick={()=>{setOk('');setVersion(v=>v+1)}}>Status aktualisieren</button>
    {!data&&!error&&<p>Wird geladen …</p>}{data&&<>{!data.canSign&&!submitted&&<p>{month>=monthNow()?'Dieser Monat ist noch nicht abgeschlossen. Wähle den letzten abgeschlossenen Monat.':'Für diesen Monat sind keine Verwaltungs-Stundenzettel auf deinem eigenen Konto hinterlegt. Bitte die Verwaltung um Prüfung der Zuordnung.'}</p>}
    {submitted&&<p>Für diesen Monat wurde bereits ein Stundenzettel erstellt. Eine Neuerstellung ist erst möglich, wenn die Administration ihn im Archiv in den Papierkorb verschiebt.</p>}
    {data.canSign&&!submitted&&<><p>Bitte prüfe genau diese Version des Stundenzettels:</p><div className="signature-total"><span>{data.rows.length} Arbeitstage</span><strong>Gesamt: {hours(data.rows.reduce((s,r)=>s+r.netMinutes,0))}</strong></div><details className="signature-days" open={data.rows.length<=3}><summary>Alle Arbeitstage anzeigen ({data.rows.length})</summary><div className="signature-hours-table" tabIndex={0} aria-label="Arbeitszeiten zum Prüfen"><table><thead><tr><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pause</th><th>Stunden</th></tr></thead><tbody>{data.rows.map(r=><tr key={r.date}><td data-label="Datum">{r.date.split('-').reverse().join('.')}</td><td data-label="Beginn">{r.start}</td><td data-label="Ende">{r.end}</td><td data-label="Pause">{r.pauseMinutes} Min.</td><td data-label="Stunden">{hours(r.netMinutes)}</td></tr>)}</tbody></table></div></details><button className="secondary-button" data-direct-pdf-download disabled={busy} onClick={()=>run(()=>download({action:'preview',month,revision:data.revision},'HABUN-Vorschau-'+month+'.pdf'))}>PDF zur Prüfung herunterladen</button><SignForm key={data.revision+':'+version} busy={busy} onSubmit={input=>run(async()=>{await request({}, {action:'employee',month,revision:data.revision,...input});setOk('Unterschrieben und an die Administration gesendet.');setSignedRevision(data.revision);setVersion(v=>v+1);onSigned?.();window.dispatchEvent(new Event('habun-notice-refresh'))})}/></>}
    {data.documents.map(doc=><Document key={doc.id} doc={doc} onDownload={(d,original)=>run(()=>download({action:'download',id:d.id,...(original?{original:'1'}:{})},'HABUN-Stundenzettel-'+d.month+'-'+(d.current?'':'ALTE-VERSION-')+d.revision.slice(0,8)+(original?'-Archivoriginal':'')+'.pdf'))}/>)}</>}
  </section>
}
export function AdminTimesheetSignatures({month,employeeUserId='',refreshKey=0}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState(0)
  useEffect(()=>{let active=true;setData(null);setError('');request({action:'list',month,...(employeeUserId?{employeeUserId}:{})}).then(d=>{if(active)setData(d)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[month,version,employeeUserId,refreshKey])
  async function run(fn){if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e.message)}finally{setBusy(false)}}
  const save=(d,original)=>run(()=>download({action:'download',id:d.id,...(original?{original:'1'}:{})},'HABUN-Stundenzettel-'+d.employeeName.replace(/[^\p{L}\p{N} -]/gu,'_')+'-'+d.month+'-'+(d.current?'':'ALTE-VERSION-')+d.revision.slice(0,8)+(original?'-Archivoriginal':'')+'.pdf'))
  return <section className="panel signature-panel" id="submitted-timesheets"><h2>Unterschriebene Stundenzettel</h2><p>Alle persönlich unterschriebenen Stundenzettel. Auch die Administration darf nicht für andere Personen unterschreiben. Nur einsehen, prüfen und herunterladen.</p><p>Zeitraum: {month}</p><button className="secondary-button" disabled={busy} onClick={()=>setVersion(v=>v+1)}>Aktualisieren</button>{error&&<p role="alert">{error}</p>}
  {data?<><p><strong>Unterschrift fehlt: {data.missing.length}</strong></p>{data.missing.length>0&&<p>{data.missing.map(m=>m.name).join(', ')}</p>}{data.documents.length?data.documents.map(doc=><Document key={doc.id} doc={doc} onDownload={save}/>):<p>Noch keine unterschriebenen Stundenzettel.</p>}</>:!error&&<p>Wird geladen …</p>}</section>
}
