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
  return <div><strong>Hier unterschreiben</strong><canvas aria-label="Unterschriftsfeld" ref={canvas} width="800" height="250" style={{width:'100%',maxWidth:600,display:'block',border:'1px solid #999',background:'#fff',touchAction:'none',borderRadius:8}} onPointerDown={e=>{if(active.current!==null)return;active.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);const ctx=e.currentTarget.getContext('2d');ctx.beginPath();ctx.moveTo(...xy(e));ctx.strokeStyle='#18273d';ctx.lineWidth=4;ctx.lineCap='round';ctx.lineJoin='round'}} onPointerMove={e=>{if(active.current!==e.pointerId)return;const ctx=e.currentTarget.getContext('2d');ctx.lineTo(...xy(e));ctx.stroke();moved.current=true}} onPointerUp={e=>{if(active.current!==e.pointerId)return;active.current=null;if(moved.current)onChange(e.currentTarget.toDataURL('image/png'))}} onPointerCancel={clear}/><button type="button" className="secondary-button" onClick={clear}>Unterschrift löschen</button></div>
}
function SignForm({admin=false,onSubmit,busy}){
  const [signature,setSignature]=useState(''),[confirmed,setConfirmed]=useState(false)
  return <form onSubmit={e=>{e.preventDefault();if(signature&&confirmed&&!busy)onSubmit({signature,confirmed})}}>
    <label style={{display:'flex',gap:8,alignItems:'flex-start',margin:'12px 0'}}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>{admin?'Ich habe die vom Mitarbeiter bestätigten Arbeitszeiten geprüft und bestätige diesen Stundenzettel.':'Ich bestätige, dass die aufgeführten Arbeitszeiten vollständig und korrekt sind.'}</label>
    <Pad onChange={setSignature}/><button type="submit" className="primary-button" disabled={!signature||!confirmed||busy}>{admin?'Gegenzeichnen und speichern':'Unterschreiben und an Admin senden'}</button>
  </form>
}
function Status({doc}){return <span>{!doc.current?'Alte Version – erneut unterschreiben erforderlich':doc.adminSignedAt?'Vom Mitarbeiter und Admin unterschrieben':'Vom Mitarbeiter unterschrieben – Admin ausstehend'}</span>}
function Document({doc,admin,onSelect,onDownload}){
  return <article style={{padding:'12px 0',borderBottom:'1px solid var(--border,#ddd)'}}><strong>{doc.employeeName} · {doc.month} · {hours(doc.totalMinutes)}</strong><p><Status doc={doc}/></p><p>Mitarbeiter: {date(doc.employeeSignedAt)}{doc.adminSignedAt&&' · Admin: '+doc.adminName+' · '+date(doc.adminSignedAt)}</p><div className="button-row"><button type="button" className="secondary-button" onClick={()=>onDownload(doc)}>Unterschriebenes PDF herunterladen</button>{admin&&doc.current&&!doc.adminSignedAt&&!doc.canCountersign&&<small>Ein anderer Admin muss gegenzeichnen.</small>}{admin&&doc.canCountersign&&<button type="button" className="primary-button" onClick={()=>onSelect(doc)}>Gegenzeichnen</button>}</div></article>
}
export function OwnTimesheetSignatures({month,refreshKey=0,onSigned}){
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState(0),[ok,setOk]=useState('')
  useEffect(()=>{let active=true;setData(null);setError('');request({action:'mine',month}).then(d=>{if(active)setData(d)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[month,version,refreshKey])
  async function run(fn){if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e.message)}finally{setBusy(false)}}
  const current=data?.documents?.find(d=>d.current)
  return <section className="panel" id="own-timesheet-signature" style={{scrollMarginTop:100}}><h2>Eigenen Stundenzettel unterschreiben</h2><p>Nur dein eigener Verwaltungs-Stundenzettel. Die unterschriebene PDF-Datei wird direkt an die Administration übermittelt.</p>{error&&<p role="alert">{error}</p>}{ok&&<p role="status">{ok}</p>}
    <button className="secondary-button" disabled={busy} onClick={()=>{setOk('');setVersion(v=>v+1)}}>Status aktualisieren</button>
    {!data&&!error&&<p>Wird geladen …</p>}{data&&<>{!data.canSign&&!current&&<p>{month>=monthNow()?'Dieser Monat ist noch nicht abgeschlossen. Wähle den letzten abgeschlossenen Monat.':'Für diesen Monat sind keine Verwaltungs-Stundenzettel auf deinem eigenen Konto hinterlegt. Bitte die Verwaltung um Prüfung der Zuordnung.'}</p>}
    {data.canSign&&!current&&<><p>Bitte prüfe genau diese Version des Stundenzettels:</p><div style={{overflowX:'auto'}}><table><thead><tr><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pause</th><th>Stunden</th></tr></thead><tbody>{data.rows.map(r=><tr key={r.date}><td>{r.date}</td><td>{r.start}</td><td>{r.end}</td><td>{r.pauseMinutes} Min.</td><td>{hours(r.netMinutes)}</td></tr>)}</tbody></table></div><p><strong>Gesamt: {hours(data.rows.reduce((s,r)=>s+r.netMinutes,0))}</strong></p><button className="secondary-button" disabled={busy} onClick={()=>run(()=>download({action:'preview',month,revision:data.revision},'HABUN-Vorschau-'+month+'.pdf'))}>PDF zur Prüfung herunterladen</button><SignForm key={data.revision+':'+version} busy={busy} onSubmit={input=>run(async()=>{await request({}, {action:'employee',month,revision:data.revision,...input});setOk('Unterschrieben und an die Administration gesendet.');setVersion(v=>v+1);onSigned?.();window.dispatchEvent(new Event('habun-notice-refresh'))})}/></>}
    {data.documents.map(doc=><Document key={doc.id} doc={doc} onDownload={d=>run(()=>download({action:'download',id:d.id},'HABUN-Stundenzettel-'+d.month+'-'+(d.current?'':'ALTE-VERSION-')+d.revision.slice(0,8)+'.pdf'))}/>)}</>}
  </section>
}
export function AdminTimesheetSignatures({month,employeeUserId='',refreshKey=0,onSigned}){
  const [data,setData]=useState(null),[selected,setSelected]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,setVersion]=useState(0),[ok,setOk]=useState('')
  useEffect(()=>{let active=true;setData(null);setSelected(null);setError('');request({action:'list',month,...(employeeUserId?{employeeUserId}:{})}).then(d=>{if(active)setData(d)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[month,version,employeeUserId,refreshKey])
  async function run(fn){if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e.message)}finally{setBusy(false)}}
  const save=d=>run(()=>download({action:'download',id:d.id},'HABUN-Stundenzettel-'+d.employeeName.replace(/[^\p{L}\p{N} -]/gu,'_')+'-'+d.month+'-'+(d.current?'':'ALTE-VERSION-')+d.revision.slice(0,8)+'.pdf'))
  return <section className="panel"><h2>Unterschriebene Stundenzettel</h2><p>Alle eingereichten Stundenzettel der Mitarbeiter. Zur Prüfung und Weitergabe an die Lohnbuchhaltung.</p><p>Zeitraum: {month}</p><button className="secondary-button" disabled={busy} onClick={()=>setVersion(v=>v+1)}>Aktualisieren</button>{error&&<p role="alert">{error}</p>}{ok&&<p role="status">{ok}</p>}
  {selected&&<section style={{padding:12,border:'1px solid #aaa',borderRadius:8}}><h3>Gegenzeichnen: {selected.employeeName}</h3><button className="secondary-button" onClick={()=>save(selected)}>Zuerst Mitarbeiter-PDF prüfen</button><SignForm key={selected.id} admin busy={busy} onSubmit={input=>run(async()=>{await request({}, {action:'admin',id:selected.id,...input});setOk('Gegengezeichnet und gespeichert.');setSelected(null);setVersion(v=>v+1);onSigned?.();window.dispatchEvent(new Event('habun-notice-refresh'))})}/><button className="secondary-button" disabled={busy} onClick={()=>setSelected(null)}>Abbrechen</button></section>}
  {data?<><p><strong>Unterschrift fehlt / erneute Unterschrift nötig: {data.missing.length}</strong></p>{data.missing.length>0&&<p>{data.missing.map(m=>m.name).join(', ')}</p>}{data.documents.length?data.documents.map(doc=><Document key={doc.id} admin doc={doc} onSelect={setSelected} onDownload={save}/>):<p>Noch keine unterschriebenen Stundenzettel.</p>}</>:!error&&<p>Wird geladen …</p>}</section>
}
