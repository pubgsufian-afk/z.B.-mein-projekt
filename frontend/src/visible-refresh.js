// Keep the foreground interval, suspend polling while the app is hidden.
export function visibleRefresh(refresh, interval = 45000) {
  let last = -Infinity
  function update() {
    if (document.hidden || performance.now() - last < 500) return
    last = performance.now()
    refresh()
  }
  update()
  const timer = setInterval(update, interval)
  window.addEventListener('focus', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    clearInterval(timer)
    window.removeEventListener('focus', update)
    document.removeEventListener('visibilitychange', update)
  }
}
