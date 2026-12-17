import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

const path = 'frontend/src/App.jsx'
let source = await readFile(path, 'utf8')
const start = source.indexOf('function AttendancePage({ session }) {')
const end = source.indexOf('\nfunction EmployeesPage', start)
assert.ok(start >= 0 && end > start, 'AttendancePage wurde nicht gefunden')

const block = source.slice(start, end)
if (block.includes('state.autoCheckoutAt') && block.includes('window.setTimeout')) {
  console.log('sparse attendance auto-checkout UI already applied')
  process.exit(0)
}

const marker = `  useEffect(() => { load() }, [load])`
assert.ok(block.includes(marker), 'AttendancePage initial load marker wurde nicht gefunden')

const addition = `
  useEffect(() => {
    const deadline = state.autoCheckoutAt ? new Date(state.autoCheckoutAt) : null
    const open = ['working', 'paused'].includes(String(state.rawPhase || state.phase || ''))
    if (!open || !deadline || !Number.isFinite(deadline.getTime())) return undefined
    // One bounded retry covers an in-flight status read or a failed connection.
    const delay = Math.max(0, deadline.getTime() - Date.now() + 500)
    let cancelled = false
    let timer = window.setTimeout(async () => {
      if (document.hidden || cancelled) return
      await load()
      if (!cancelled) timer = window.setTimeout(async () => {
        if (!document.hidden && !cancelled) await load()
      }, 15000)
    }, Math.min(delay, 2147483647))
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [state.autoCheckoutAt, state.rawPhase, state.phase, load])`

source = source.slice(0, start) + block.replace(marker, marker + addition) + source.slice(end)
await writeFile(path, source)
console.log('sparse attendance auto-checkout UI applied')
