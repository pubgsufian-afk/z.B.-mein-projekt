import { focusPortalSection } from './portal-navigation.js'
import { OwnTimesheetSignatures, AdminTimesheetSignatures, previousMonth, requestedTimesheetMonth } from './TimesheetSignatures.jsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { peekCachedJson, refreshCachedJson } from './read-cache.js'
import { TimesheetPagination, TimesheetSummary } from './TimesheetSummary.jsx'
import { pauseDisplay, rollupDailyTimesheetRows } from '../../shared/timesheet-daily-rollup.mjs'
import './timesheet.css'

const REGISTRATIONS_CACHE_KEY = '/api/registrations'
const REGISTRATIONS_CACHE_TTL_MS = 15000

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await response.text()
  let body = {}
  try { body = text ? JSON.parse(text) : {} } catch { body = { message: text } }
  if (!response.ok) throw new Error(body.message || `Die Anfrage ist fehlgeschlagen (${response.status}).`)
  return body
}

async function requestBlob(path, payload, expectedType) {
  const response = await fetch(path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.message || `Die Datei konnte nicht erstellt werden (${response.status}).`)
  }
  const blob = await response.blob()
  const type = String(response.headers.get('content-type') || blob.type || '').toLowerCase()
  if (!type.includes(expectedType.toLowerCase())) throw new Error('Der Server hat keinen gültigen Dateityp geliefert.')
  const disposition = response.headers.get('content-disposition') || ''
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1]
  return { blob, filename: encoded ? decodeURIComponent(encoded) : plain || 'Habun-Stundenzettel' }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = String(filename || 'Habun-Stundenzettel').replace(/[\\/]/g, '-')
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 120000)
}

function berlinDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const get = (type) => parts.find((part) => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

function formatDuration(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} Std.`
}
function formatDate(value) {
  if (!value) return '–'
  const date = new Date(`${value}T12:00:00`)
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date) : value
}
function InlineNotice({ tone = 'info', children }) {
  if (!children) return null
  return <div className={`notice notice-${tone}`} role="status">{children}</div>
}

function fullMonth(month){const [y,m]=month.split('-').map(Number);return {from:month+'-01',to:month+'-'+String(new Date(Date.UTC(y,m,0)).getUTCDate()).padStart(2,'0')}}

function AdminRemark({month,employeeUserId}){
 const [value,setValue]=useState(''),[status,setStatus]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false)
 useEffect(()=>{let active=true;requestJson('/api/timesheet-signatures?'+new URLSearchParams({action:'admin-remark',month,employeeUserId})).then(d=>{if(active){setValue(typeof d.remark==='string'?d.remark:'');setReady(true)}}).catch(e=>{if(active)setStatus(e.message)});return()=>{active=false}},[month,employeeUserId])
 async function save(e){e.preventDefault();setBusy(true);setStatus('');try{const d=await requestJson('/api/timesheet-signatures',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'admin-remark',month,employeeUserId,remark:value})});setValue(typeof d.remark==='string'?d.remark:'');setStatus('Bemerkung gespeichert. Sie erscheint auf den PDF-Druckkopien.')}catch(e){setStatus(e.message)}finally{setBusy(false)}}
 return <section className="panel" style={{padding:16}}><h3>Bemerkung der Administration</h3><p>Für diesen Mitarbeiter und Monat. Unterschriebene Archivoriginale bleiben unverändert.</p><form onSubmit={save} style={{display:'grid',gap:10}}><label>Bemerkung<textarea aria-label="Monatsbemerkung der Administration" style={{width:'100%',boxSizing:'border-box',minHeight:80}} rows={3} maxLength={240} value={value} disabled={!ready||busy} onChange={e=>setValue(e.target.value)}/></label><small>{value.length}/240 Zeichen · Zum Entfernen leer speichern.</small><button className="primary-button" disabled={!ready||busy}>Bemerkung speichern</button></form>{status&&<p role="status">{status}</p>}</section>
}

export default function TimesheetMonthlyPage({session}) {
  const today = berlinDate()
  const initialParams=new URLSearchParams(window.location.search)
  const submittedLink=initialParams.get('section')==='submitted'||initialParams.get('view')==='signed-timesheets'
  const initialMonth = requestedTimesheetMonth() || (submittedLink?previousMonth():null)
  const [from, setFrom] = useState(initialMonth?fullMonth(initialMonth).from:`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(initialMonth?fullMonth(initialMonth).to:today)
  const [employees, setEmployees] = useState([])
  const [userId, setUserId] = useState('')
  const [rows, setRows] = useState([])
  const [suppressedRows, setSuppressedRows] = useState([])
  const [months, setMonths] = useState([])
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const [editor, setEditor] = useState(null)
  const [dayEditor, setDayEditor] = useState(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [signatureRefresh,setSignatureRefresh]=useState(0)
  const [scrollTarget,setScrollTarget]=useState(submittedLink?'submitted-timesheets':'')
  const loadSequence=useRef(0)
  const ownId=String(session?.userId||session?.id||'')
  const canAdmin=['owner','admin'].includes(session?.role)
  const sameMonth=from.slice(0,7)===to.slice(0,7)&&/^\d{4}-(0[1-9]|1[0-2])$/.test(from.slice(0,7))
  const signatureMonth=sameMonth?from.slice(0,7):null
  const completeRange=signatureMonth&&from===fullMonth(signatureMonth).from&&to===fullMonth(signatureMonth).to
  function selectSignatureMonth(month,own=false){const range=fullMonth(month);setFrom(range.from);setTo(range.to);if(own){setUserId(ownId);setScrollTarget('own-timesheet-signature')}}
  useEffect(()=>{if(!scrollTarget)return;const frame=requestAnimationFrame(()=>{if(focusPortalSection(scrollTarget))setScrollTarget('')});return()=>cancelAnimationFrame(frame)},[scrollTarget,completeRange,userId,ownId,editor,dayEditor])

  const dailyRows = useMemo(() => rollupDailyTimesheetRows(rows), [rows])
  const totalMinutes = useMemo(() => dailyRows.reduce((sum, row) => sum + Math.max(0, Number(row.netMinutes) || 0), 0), [dailyRows])
  const selectedEmployee = useMemo(() => employees.find((employee) => String(employee.userId || employee.id || '') === userId) || (userId&&userId===ownId?{userId:ownId,fullName:session?.fullName,location:session?.location}:null), [employees, userId, ownId, session?.fullName,session?.location])
  const safePage = Math.min(page, Math.max(1, Math.ceil(dailyRows.length / pageSize)))
  const visibleRows = useMemo(() => dailyRows.slice((safePage - 1) * pageSize, safePage * pageSize), [dailyRows, pageSize, safePage])

  const loadDirectory = useCallback(async () => {
    try {
      const cached = peekCachedJson(REGISTRATIONS_CACHE_KEY)
      if (cached !== undefined) setEmployees(cached.employees || [])
      const data = await refreshCachedJson(REGISTRATIONS_CACHE_KEY, () => requestJson('/api/registrations'), { ttlMs: REGISTRATIONS_CACHE_TTL_MS })
      setEmployees(data.employees || [])
    } catch (error) { setNotice({ tone: 'error', text: error.message }) }
  }, [])

  const loadTimesheet = useCallback(async () => {
    const seq=++loadSequence.current
    setBusy('load')
    try {
      const params = new URLSearchParams({ from, to })
      if (userId) params.set('userId', userId)
      const data = await requestJson(`/api/timesheets?${params}`)
      if(seq!==loadSequence.current)return
      setRows(data.entries || [])
      setSuppressedRows(data.suppressedEntries || [])
      setMonths(data.months || [])
      setSignatureRefresh(n=>n+1)
    } catch (error) {
      if(seq!==loadSequence.current)return
      setRows([])
      setSuppressedRows([])
      setNotice({ tone: 'error', text: error.message })
    } finally { if(seq===loadSequence.current)setBusy('') }
  }, [from, to, userId])

  useEffect(() => { loadDirectory() }, [loadDirectory])
  useEffect(() => { loadTimesheet() }, [loadTimesheet])
  useEffect(() => { setPage(1) }, [from, pageSize, to, userId])

  function openExisting(row) {
    setDayEditor(null)
    setScrollTarget('timesheet-entry-editor')
    setEditor({
      mode: 'edit', row, id: row.id, employeeUserId: row.employeeUserId, employeeName: row.employeeName,
      date: row.workDate, start: row.start, end: row.end, pauseMinutes: String(row.pauseMinutes || 0),
      location: row.location || '', workArea: row.workArea || '', reason: 'Korrektur im Stundenzettel',
    })
  }
  function openDailyEditor(row) {
    if (row.entries.length === 1) return openExisting(row.entries[0])
    setEditor(null)
    setDayEditor(row)
    setScrollTarget('timesheet-day-editor')
  }
  function openNew() {
    if (!selectedEmployee) {document.getElementById('timesheet-employee-select')?.focus();return setNotice({ tone: 'warning', text: 'Bitte zuerst einen Mitarbeiter auswählen.' })}
    setDayEditor(null)
    setScrollTarget('timesheet-entry-editor')
    setEditor({
      mode: 'new', employeeUserId: String(selectedEmployee.userId || selectedEmployee.id || ''),
      employeeName: selectedEmployee.fullName || 'Mitarbeiter', date: to, start: '07:00', end: '17:00',
      pauseMinutes: '0', location: selectedEmployee.location || '', workArea: '', reason: 'Manueller Stundenzettel-Eintrag',
    })
  }

  async function saveEditor(event) {
    event.preventDefault()
    if (!editor) return
    const pauseMinutes = Number(editor.pauseMinutes)
    if (!Number.isInteger(pauseMinutes) || pauseMinutes < 0) return setNotice({ tone: 'error', text: 'Die Pause muss eine ganze Minute ab 0 sein.' })
    setBusy('save'); setNotice(null)
    try {
      const payload = {
        action: editor.mode === 'edit' ? 'manual-update' : 'manual-create',
        ...(editor.id ? { id: editor.id } : {}),
        employeeUserId: editor.employeeUserId, employeeName: editor.employeeName,
        date: editor.date, start: editor.start, end: editor.end, pauseMinutes,
        location: editor.location, workArea: editor.workArea, reason: editor.reason,
      }
      await requestJson('/api/timesheets', { method: editor.mode === 'edit' ? 'PATCH' : 'POST', body: JSON.stringify(payload) })
      setEditor(null); setNotice({ tone: 'success', text: 'Stundenzettel wurde gespeichert.' }); await loadTimesheet()
    } catch (error) { setNotice({ tone: 'error', text: error.message }) } finally { setBusy('') }
  }

  async function deleteEditor() {
    if (!editor?.id) return
    if (!window.confirm('Diesen Stundenzettel-Eintrag wirklich löschen? Der Dienstplan bleibt unverändert.')) return
    setBusy('delete'); setNotice(null)
    try {
      await requestJson('/api/timesheets', {
        method: 'DELETE',
        body: JSON.stringify({ action: 'manual-delete', id: editor.id, reason: editor.reason || 'Stundenzettel-Eintrag gelöscht' }),
      })
      setEditor(null); setNotice({ tone: 'success', text: 'Stundenzettel-Eintrag wurde gelöscht.' }); await loadTimesheet()
    } catch (error) { setNotice({ tone: 'error', text: error.message }) } finally { setBusy('') }
  }

  async function restoreScheduleRow(row) {
    setDayEditor(null); setEditor(null)
    setBusy(`restore-${row.id}`); setNotice(null)
    try {
      await requestJson('/api/timesheets', {
        method: 'POST',
        body: JSON.stringify({ action: 'restore-schedule', id: row.id, reason: 'Dienstplan im Stundenzettel wieder übernommen' }),
      })
      setNotice({ tone: 'success', text: 'Dienstplan-Eintrag wurde wieder in den Stundenzettel übernommen.' })
      await loadTimesheet()
    } catch (error) { setNotice({ tone: 'error', text: error.message }) } finally { setBusy('') }
  }

  async function exportTimesheet(format) {
    setBusy(`export-${format}`); setNotice(null)
    try {
      const expected = format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf'
      const { blob, filename } = await requestBlob('/api/timesheet-reports', { from, to, userIds: userId ? [userId] : [], format, scope: 'unified' }, expected)
      downloadBlob(blob, filename); setNotice({ tone: 'success', text: 'Stundenzettel wurde erstellt.' })
    } catch (error) { setNotice({ tone: 'error', text: error.message }) } finally { setBusy('') }
  }

  const closedMonths = months.filter((month) => !month.scheduleSyncOpen)

  return <div className="timesheet-page">
    <section className="panel filter-panel timesheet-filter">
      <div className="page-heading"><div><h2>Stundenzettel</h2><p>Der Stundenzettel übernimmt veröffentlichte Dienstplanzeiten. Stempelzeiten werden hier nicht eingerechnet.</p></div></div>
      <div className="filter-grid">
        <label>Von<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
        <label>Bis<input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></label>
        <label>Mitarbeiter<select id="timesheet-employee-select" value={userId} onChange={(event) => setUserId(event.target.value)}><option value="">Alle Mitarbeiter</option>{ownId&&!employees.some(employee=>String(employee.userId||employee.id||'')===ownId)&&<option value={ownId}>{session?.fullName||'Mein Konto'} (ich)</option>}{employees.map((employee) => <option key={employee.userId || employee.id} value={employee.userId || employee.id}>{employee.fullName}</option>)}</select></label>
        <button className="primary-button" type="button" disabled={Boolean(busy)} onClick={()=>{loadTimesheet();setScrollTarget('timesheet-result')}}>{busy === 'load' ? 'Wird geladen …' : 'Zeitraum anzeigen'}</button>
      </div>
      <div className="timesheet-filter-actions">
        <div className="timesheet-action-group" aria-label="Monat und persönliche Unterschrift">
        {ownId&&<button className="primary-button" type="button" onClick={()=>selectSignatureMonth(signatureMonth&&signatureMonth<today.slice(0,7)?signatureMonth:previousMonth(),true)}>Eigenen Stundenzettel unterschreiben</button>}
        <button className="secondary-button" type="button" onClick={()=>selectSignatureMonth(previousMonth())}>Letzter abgeschlossener Monat</button>
        {canAdmin&&<button className="secondary-button" type="button" onClick={()=>{selectSignatureMonth(signatureMonth&&signatureMonth<today.slice(0,7)?signatureMonth:previousMonth());setScrollTarget('submitted-timesheets')}}>Eingereichte Stundenzettel ansehen</button>}
        </div>
        <div className="timesheet-action-group timesheet-export-actions" aria-label="Stundenzettel bearbeiten und exportieren">
        <small>Bearbeiten und Export (ohne Unterschrift)</small>
        <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={openNew}>Eintrag hinzufügen</button>
        <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => exportTimesheet('pdf')}>PDF</button>
        <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => exportTimesheet('xlsx')}>Excel</button>
        </div>
      </div>
    </section>

    {notice && <InlineNotice tone={notice.tone}>{notice.text}</InlineNotice>}
    {closedMonths.length > 0 && <InlineNotice>Bei abgeschlossenen Monaten ändern spätere Dienstplanänderungen den Stundenzettel nicht mehr. Manuelle Korrekturen bleiben möglich.</InlineNotice>}

    {ownId&&userId===ownId&&completeRange&&<OwnTimesheetSignatures key={'own:'+signatureMonth} month={signatureMonth} refreshKey={signatureRefresh} onSigned={()=>setSignatureRefresh(n=>n+1)}/>}
    {canAdmin&&completeRange&&userId&&<AdminRemark key={'remark:'+signatureMonth+':'+userId} month={signatureMonth} employeeUserId={userId}/>}
    {canAdmin&&(!completeRange||!userId)&&<InlineNotice>Für eine Admin-Bemerkung einen Mitarbeiter und den vollständigen Monat auswählen.</InlineNotice>}
    {canAdmin&&signatureMonth&&<AdminTimesheetSignatures key={'submitted:'+signatureMonth+':'+userId} month={signatureMonth} employeeUserId={userId} refreshKey={signatureRefresh}/>}
    {canAdmin&&!signatureMonth&&<InlineNotice>Für die Unterschriften einen einzelnen Kalendermonat auswählen.</InlineNotice>}
    {ownId&&userId===ownId&&!completeRange&&signatureMonth&&<button className="primary-button" type="button" onClick={()=>selectSignatureMonth(signatureMonth,true)}>Vollständigen Monat zum Unterschreiben öffnen</button>}

    <div id="timesheet-result"><TimesheetSummary rows={dailyRows} daily /></div>

    {dayEditor && <section className="panel editor-panel timesheet-editor" id="timesheet-day-editor">
      <div className="page-heading"><div><h2>Einträge vom {formatDate(dayEditor.workDate)} bearbeiten</h2><p>Die Tagesansicht bleibt zusammengefasst. Wähle nur den einzelnen Eintrag aus, den du korrigieren möchtest.</p></div><button type="button" className="secondary-button compact" onClick={() => setDayEditor(null)}>Schließen</button></div>
      <div className="timesheet-card-grid">
        {dayEditor.entries.map((row, index) => <article className="timesheet-card" key={row.id}>
          <header><div><strong>Eintrag {index + 1}</strong><span>{row.start}–{row.end}</span></div></header>
          <div className="timesheet-values">
            <div><span>Pause</span><strong>{pauseDisplay(row.pauseMinutes)}</strong></div>
            <div><span>Arbeitsstunden</span><strong>{formatDuration(row.netMinutes)}</strong></div>
          </div>
          <footer><div className="timesheet-compact-actions"><button className="secondary-button" type="button" onClick={() => openExisting(row)}>Bearbeiten</button>{row.scheduleShiftId && (row.manualOverride || row.source === 'manual') && <button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => restoreScheduleRow(row)}>Dienstplan übernehmen</button>}</div></footer>
        </article>)}
      </div>
    </section>}

    {editor && <section className="panel editor-panel timesheet-editor" id="timesheet-entry-editor">
      <div className="page-heading"><div><h2>{editor.mode === 'edit' ? 'Stundenzettel korrigieren' : 'Stundenzettel-Eintrag hinzufügen'}</h2></div><button type="button" className="secondary-button compact" onClick={() => setEditor(null)}>Schließen</button></div>
      <form className="schedule-form" onSubmit={saveEditor}>
        <div className="form-grid three">
          <label>Datum<input type="date" required value={editor.date} onChange={(event) => setEditor((current) => ({ ...current, date: event.target.value }))} /></label>
          <label>Beginn<input type="time" required value={editor.start} onChange={(event) => setEditor((current) => ({ ...current, start: event.target.value }))} /></label>
          <label>Ende<input type="time" required value={editor.end} onChange={(event) => setEditor((current) => ({ ...current, end: event.target.value }))} /></label>
          <label>Pause in Minuten<input type="number" min="0" step="1" required value={editor.pauseMinutes} onChange={(event) => setEditor((current) => ({ ...current, pauseMinutes: event.target.value }))} /></label>
          <label>Einsatzort<input required value={editor.location} onChange={(event) => setEditor((current) => ({ ...current, location: event.target.value }))} /></label>
          <label>Bereich<input required value={editor.workArea} onChange={(event) => setEditor((current) => ({ ...current, workArea: event.target.value }))} /></label>
        </div>
        <label>Begründung<input required value={editor.reason} onChange={(event) => setEditor((current) => ({ ...current, reason: event.target.value }))} /></label>
        <div className="button-row">
          <button className="primary-button" disabled={busy === 'save' || busy === 'delete'}>{busy === 'save' ? 'Wird gespeichert …' : 'Speichern'}</button>
          {editor.mode === 'edit' && <button type="button" className="secondary-button danger-button" disabled={busy === 'save' || busy === 'delete'} onClick={deleteEditor}>{busy === 'delete' ? 'Wird gelöscht …' : 'Löschen'}</button>}
          {editor.mode === 'edit' && editor.row?.scheduleShiftId && (editor.row.manualOverride || editor.row.source === 'manual') && <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => restoreScheduleRow(editor.row)}>Dienstplan übernehmen</button>}
          <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => setEditor(null)}>Schließen</button>
        </div>
      </form>
    </section>}

    <section className="panel">
      <div className="page-heading"><div><h2>Arbeitstage</h2><p>{dailyRows.length} Tage · Gesamt {formatDuration(totalMinutes)}</p></div></div>

      {dailyRows.length > 0 && <TimesheetPagination page={safePage} pageSize={pageSize} totalRows={dailyRows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />}

      <div className="timesheet-mobile-list">
        {dailyRows.length === 0 && <div className="timesheet-empty">Für den ausgewählten Zeitraum sind keine Stundenzettel-Einträge vorhanden.</div>}
        {visibleRows.map((row) => <article className="timesheet-mobile-card" key={`mobile-${row.id}`}>
          <header><strong>{row.employeeName}</strong><span>{formatDate(row.workDate)}</span></header>
          <div className="timesheet-values">
            <div><span>Beginn</span><strong>{row.start}</strong></div>
            <div><span>Ende</span><strong>{row.end}</strong></div>
            <div><span>Pause</span><strong>{pauseDisplay(row.pauseMinutes)}</strong></div>
            <div><span>Arbeitsstunden</span><strong>{formatDuration(row.netMinutes)}</strong></div>
          </div>
          <footer>
            <span>{row.entryCount > 1 ? `${row.entryCount} Dienstplan-Einträge zusammengefasst` : '1 Dienstplan-Eintrag'}</span>
            <div className="timesheet-compact-actions">
              <button className="secondary-button compact" type="button" onClick={() => openDailyEditor(row)}>Bearbeiten</button>
            </div>
          </footer>
        </article>)}
      </div>

      <div className="table-scroll timesheet-desktop-table"><table><thead><tr><th>Mitarbeiter</th><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pause</th><th>Arbeitsstunden</th><th></th></tr></thead><tbody>
        {dailyRows.length === 0 && <tr><td colSpan="7">Für den ausgewählten Zeitraum sind keine Stundenzettel-Einträge vorhanden.</td></tr>}
        {visibleRows.map((row) => <tr key={row.id}>
          <td>{row.employeeName}</td><td>{formatDate(row.workDate)}</td><td>{row.start}</td><td>{row.end}</td><td>{pauseDisplay(row.pauseMinutes)}</td><td>{formatDuration(row.netMinutes)}</td><td><button className="secondary-button compact" type="button" onClick={() => openDailyEditor(row)}>Bearbeiten</button></td>
        </tr>)}
      </tbody></table></div>
      {dailyRows.length > 0 && <TimesheetPagination page={safePage} pageSize={pageSize} totalRows={dailyRows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />}
    </section>

    {suppressedRows.length > 0 && <section className="panel timesheet-suppressed-section">
      <div className="page-heading"><div><h2>Gelöschte Dienstplan-Einträge</h2><p>Diese Einträge wurden nur aus dem Stundenzettel entfernt. Der Dienstplan selbst blieb unverändert.</p></div></div>
      <div className="timesheet-card-grid">
        {suppressedRows.map((row) => <article className="timesheet-card" key={`suppressed-${row.id}`}>
          <header><div><strong>{row.employeeName}</strong><span>{formatDate(row.workDate)} · {row.start}–{row.end}</span></div></header>
          <div className="timesheet-values">
            <div><span>Pause</span><strong>{row.pauseMinutes} Min.</strong></div>
            <div><span>Dauer</span><strong>{formatDuration(row.netMinutes)}</strong></div>
            <div className="timesheet-wide-value"><span>Bereich</span><strong>{row.workArea || '–'}</strong></div>
            <div className="timesheet-wide-value"><span>Einsatzort</span><strong>{row.location || '–'}</strong></div>
          </div>
          <footer><span>Gelöscht aus Stundenzettel</span><button className="secondary-button" type="button" disabled={Boolean(busy)} onClick={() => restoreScheduleRow(row)}>Dienstplan übernehmen</button></footer>
        </article>)}
      </div>
    </section>}
  </div>
}
