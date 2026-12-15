import { subscribeDataRefresh } from './data-refresh.js'
import { visibleRefresh } from './visible-refresh.js'
import { useState,useEffect,useCallback,useRef } from 'react'
import './portal-messages.css'
const url='/api/portal-notifications'
async function loadNotice(body,query=''){
 const r=await fetch(url+query,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})})
 if(!r.ok)throw Error('Benachrichtigungen konnten nicht geladen werden.')
 return r.json()
}
export function NotificationsBell({onClick,accountId}){
 const [count,setCount]=useState(0)
 useEffect(()=>{
   let active=true;setCount(0)
   const refresh=()=>loadNotice(undefined,'?countOnly=1').then(data=>{if(active)setCount(Number(data.unreadCount)||0)}).catch(()=>{})
   const stop=visibleRefresh(refresh, 15 * 60 * 1000)
   const unsubscribe=subscribeDataRefresh(({reason})=>{if(reason==='push' && !document.hidden)refresh()})
   window.addEventListener('habun-notice-refresh',refresh)
   return()=>{active=false;stop();unsubscribe();window.removeEventListener('habun-notice-refresh',refresh)}
 },[accountId])
 return <button type="button" className="portal-bell" aria-label={'Benachrichtigungen'+(count?' ('+count+' ungelesen)':'')} onClick={onClick}><svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" strokeLinecap="round" strokeLinejoin="round"/></svg>{count>0&&<span className="portal-bell-count">{count>99?'99+':count}</span>}</button>
}
export function NotificationsPage({onNavigate}){
 const [items,setItems]=useState([]),[count,setCount]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false),[scope,setScope]=useState('all'),[page,setPage]=useState(1),[hasMore,setHasMore]=useState(false),[loading,setLoading]=useState(true)
 const sequence=useRef(0)
 const refresh=useCallback(async()=>{const seq=++sequence.current;try{const data=await loadNotice(undefined,'?'+new URLSearchParams({scope,page:String(page)}));if(seq!==sequence.current)return;setItems(data.notifications||[]);setCount(data.unreadCount||0);setHasMore(Boolean(data.hasMore));setError('')}catch(e){if(seq===sequence.current)setError(e.message)}finally{if(seq===sequence.current)setLoading(false)}},[scope,page])
 useEffect(()=>{setItems([]);setLoading(true);const stop=visibleRefresh(refresh);return()=>{sequence.current++;stop()}},[refresh])
 async function mark(body,target){setBusy(true);try{await loadNotice(body);window.dispatchEvent(new Event('habun-notice-refresh'));await refresh();if(target){const next=new URL(target,window.location.origin);const view=next.searchParams.get('view');const month=next.searchParams.get('month');if(next.origin!==window.location.origin){setError('Dieses Ziel kann nicht geöffnet werden.');return}if(!onNavigate(view||'overview',{notification:true,month:/^\d{4}-(0[1-9]|1[0-2])$/.test(month||'')?month:undefined})){setError('Der verknüpfte Bereich ist für dieses Konto nicht verfügbar. Die Mitteilung bleibt im Archiv.')}}}catch(e){setError(e.message)}finally{setBusy(false)}}
 const choose=value=>{setScope(value);setPage(1)}
 return <section className="panel portal-notices"><div className="page-heading"><div><h2>Meine Benachrichtigungen</h2><p>{count} ungelesen · Alle Portal-Mitteilungen bleiben hier gespeichert, auch nach dem Lesen.</p></div></div>
 <div className="portal-message-actions notice-tabs" role="group" aria-label="Benachrichtigungsansicht">{[['all','Alle'],['unread','Ungelesen'],['archive','Archiv (gelesen)']].map(([value,label])=><button key={value} type="button" className={scope===value?'primary-button compact':'secondary-button compact'} aria-pressed={scope===value} disabled={busy} onClick={()=>choose(value)}>{label}</button>)}</div>
 <div className="portal-message-actions notice-tools"><button type="button" className="secondary-button compact" disabled={busy} onClick={refresh}>Aktualisieren</button><button type="button" className="secondary-button compact" disabled={busy||!count} onClick={()=>mark({action:'read-all'})}>Alle als gelesen markieren</button></div>
 {error&&<p role="alert">{error}</p>}
 {loading&&<p>Mitteilungen werden geladen …</p>}
 {items.length===0&&!error&&!loading&&<p>{scope==='archive'?'Keine gelesenen Mitteilungen im Archiv.':scope==='unread'?'Keine ungelesenen Mitteilungen.':'Keine Mitteilungen vorhanden.'}</p>}
 {items.map(n=><article key={n.id} className={'portal-notice-entry'+(!n.readAt?' unread':'')}><div><strong>{n.title}</strong>{!n.readAt&&<span className="portal-new">Neu</span>}<p>{n.body}</p><small>{new Date(n.createdAt).toLocaleString('de-DE')}{n.readAt?' · Gelesen':''}</small></div><div className="portal-message-actions"><button type="button" className="secondary-button compact" disabled={busy} onClick={()=>mark({action:'read',id:n.id},n.url)}>Öffnen</button>{!n.readAt&&<button type="button" className="secondary-button compact" disabled={busy} onClick={()=>mark({action:'read',id:n.id})}>Gelesen</button>}</div></article>)}
 {(page>1||hasMore)&&<div className="portal-message-actions"><button type="button" className="secondary-button compact" disabled={busy||page===1} onClick={()=>setPage(p=>p-1)}>Neuere Mitteilungen</button><small>Seite {page}</small><button type="button" className="secondary-button compact" disabled={busy||!hasMore} onClick={()=>setPage(p=>p+1)}>Ältere Mitteilungen</button></div>}
 </section>
}
