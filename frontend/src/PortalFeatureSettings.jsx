import { useState } from 'react'
import './portal-feature-settings.css'

// Central feature switches ("Funktionen") for owner/admin inside the general settings.
export default function PortalFeatureSettings({ features, onSaved }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const enabled = features?.timeOffRequests === true

  async function toggle() {
    const next = !enabled
    const question = next
      ? 'Funktion „Wunschfreie Tage“ wieder aktivieren? Mitarbeiter und Admins sehen den Menüpunkt danach wieder.'
      : 'Funktion „Wunschfreie Tage“ deaktivieren? Der Menüpunkt wird für alle ausgeblendet; vorhandene Anträge bleiben gespeichert.'
    if (!window.confirm(question)) return
    setBusy(true); setNotice(null)
    try {
      const response = await fetch('/api/portal-features', {
        method: 'PUT', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeOffRequests: next }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.message || 'Die Einstellung konnte nicht gespeichert werden.')
      onSaved?.(data.features)
      setNotice({ tone: 'success', text: next ? 'Wunschfreie Tage sind wieder aktiviert.' : 'Wunschfreie Tage sind deaktiviert. Vorhandene Daten bleiben erhalten.' })
    } catch (error) { setNotice({ tone: 'error', text: error.message }) }
    finally { setBusy(false) }
  }

  return <section className="panel portal-feature-settings" aria-labelledby="portal-feature-settings-title" data-portal-feature-settings>
    <div className="page-heading"><div><h2 id="portal-feature-settings-title">Funktionen</h2><p>Portalbereiche zentral ein- oder ausschalten. Gespeicherte Daten werden dabei nie gelöscht.</p></div></div>
    {notice && <div className={`notice notice-${notice.tone}`} role="status"><span>{notice.text}</span></div>}
    <div className="portal-feature-row">
      <div>
        <strong>Wunschfreie Tage (Freiwünsche)</strong>
        <small>{enabled
          ? 'Aktiv: Mitarbeiter können freie Tage beantragen, Admins entscheiden.'
          : 'Deaktiviert: Menüpunkt für Mitarbeiter und Admins ausgeblendet, keine neuen Anträge oder Entscheidungen möglich. Dienstfrei-Einträge im Dienstplan bleiben unverändert.'}</small>
      </div>
      <span className={`portal-feature-state ${enabled ? 'on' : 'off'}`}>{enabled ? 'Aktiv' : 'Deaktiviert'}</span>
      <button type="button" className={enabled ? 'secondary-button compact' : 'primary-button compact'} role="switch" aria-checked={enabled} disabled={busy || !features} onClick={toggle}>
        {busy ? 'Wird gespeichert …' : enabled ? 'Deaktivieren' : 'Aktivieren'}
      </button>
    </div>
  </section>
}
