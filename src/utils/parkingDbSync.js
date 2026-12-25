import { PARKING_CHANGED_EVENT, PARKING_OCCUPANCY_CHANGED_EVENT } from '../api/wookParkingManagementApi.js'

/** Refresh current DB state on mount, cross-page changes, focus and a non-overlapping poll. */
export function startParkingDbSync(refresh, {
  target = window, visibilityTarget = document,
  setTimer = setTimeout, clearTimer = clearTimeout, intervalMs = 10_000,
} = {}) {
  let stopped = false
  let running = false
  let queued = false
  let timer = null
  async function request() {
    if (stopped) return
    if (running) { queued = true; return }
    if (timer != null) clearTimer(timer)
    running = true
    try { await refresh() } catch { /* The owning store exposes query errors. */ }
    finally {
      running = false
      if (!stopped) {
        if (queued) { queued = false; void request() }
        else timer = setTimer(request, intervalMs)
      }
    }
  }
  function onVisibility() { if (visibilityTarget.visibilityState !== 'hidden') void request() }
  target.addEventListener(PARKING_CHANGED_EVENT, request)
  target.addEventListener(PARKING_OCCUPANCY_CHANGED_EVENT, request)
  target.addEventListener('focus', request)
  visibilityTarget.addEventListener('visibilitychange', onVisibility)
  void request()
  return () => {
    stopped = true
    if (timer != null) clearTimer(timer)
    target.removeEventListener(PARKING_CHANGED_EVENT, request)
    target.removeEventListener(PARKING_OCCUPANCY_CHANGED_EVENT, request)
    target.removeEventListener('focus', request)
    visibilityTarget.removeEventListener('visibilitychange', onVisibility)
  }
}
