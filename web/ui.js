const paths = {
  salvage: '<path d="m12 2 8 8-8 12L4 10Zm0 0-3 8 3 12 3-12Zm-8 8h16"/>',
  flag: '<path d="m4 21 3-18m0 1c5-4 8 4 15 0l-2 11c-6 3-10-4-15 0"/><path fill="currentColor" stroke="none" d="M7 4q2-1 4 0l-1 5-4-1Zm7 1 4 1-1 5-4-1Zm-4 4 4 1-1 5-4-1Zm7 2 4-1-1 5-4 1Z"/>',
  people:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1M16 5a3 3 0 0 1 0 6m2 4q4 1 4 5"/>',
  ship: '<path d="m12 2 10 18-10-4-10 4L12 2Zm0 14v-5m-3 9-1 2m7-2 1 2"/>',
  track:
    '<path d="m5 10 9-6a5.2 5.2 0 0 1 7 7l-5 8q-2 3-5 0l-2-3H5q-6-2 0-6Z"/><path d="M11 6.5 14 11m-3-2 2-1"/>',
  sound: '<path d="M3 9h4l5-4v14l-5-4H3ZM16 9q3 3 0 6m3-9q6 6 0 12"/>',
  muted: '<path d="M3 9h4l5-4v14l-5-4H3ZM16 9l6 6m0-6-6 6"/>',
  settings:
    '<path d="m10 2-.6 2.6-2.1 1.2-2.6-.7L2 9.4l2 1.9v2L2 15l2.7 4.3 2.6-.7 2.1 1.2L10 22h4l.6-2.4 2.1-1.2 2.6.7L22 15l-2-1.8v-2l2-1.9-2.7-4.2-2.6.7-2.1-1.2L14 2Z"/><circle cx="12" cy="12" r="3.3"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  right: '<path d="m9 5 7 7-7 7"/>',
  double: '<path d="m4 5 7 7-7 7m9-14 7 7-7 7" stroke-width="3"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  edit: '<path d="m4 15-1 6 6-1L21 8l-5-5L4 15Zm9-9 5 5"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="m5 5 14 14M5 19 19 5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 6 0 0 1 16 0"/>',
  refresh: '<path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/>',
  trophy: '<path d="M6 3h12v6a6 6 0 0 1-12 0ZM5 5H2v3q0 4 5 4m12-7h3v3q0 4-5 4m-5 3v5m-5 1h10"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  play: '<path d="m7 4 13 8-13 8Z" fill="currentColor"/>',
  bolt: '<path d="M14 2 4 14h7l-1 8 10-12h-7Z" fill="currentColor"/>',
  clock: '<circle cx="12" cy="13.5" r="8"/><path d="M10 2h4m-2 4V2m0 12 3-4m3-3 2-2"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 4V3H3v12h1"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  full: '<path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/>',
  save: '<path d="M4 3h13l4 4v14H3V3Zm4 0v6h8V3m0 18v-7H8v7"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3m4 0-1 15H6L5 6m5 5v5m4-5v5"/>',
  upload: '<path d="M4 16v5h16v-5M12 16V3m-5 5 5-5 5 5"/>',
  download: '<path d="M4 16v5h16v-5M12 3v13m-5-5 5 5 5-5"/>',
  undo: '<path d="M4 10h10a6 6 0 1 1 0 12H9M9 5l-5 5 5 5"/>',
  redo: '<path d="M20 10H10a6 6 0 1 0 0 12h5m0-17 5 5-5 5"/>',
  move: '<path d="M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/>',
  music:
    '<path d="M9 18V5l12-2v13"/><ellipse cx="6" cy="18" rx="3" ry="2.5"/><ellipse cx="18" cy="16" rx="3" ry="2.5"/>',
}

export function icon(name) {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${paths[name] || ''}</svg>`
}

export function escapeHTML(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  )
}

export function time(ticks) {
  if (ticks == null) return '—'
  const ms = Math.round((ticks * 1000) / 60)
  return (
    [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map((n) => String(n).padStart(2, '0')).join(':') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  )
}

let hideToast
export function toast(message) {
  const el = document.getElementById('toast')
  el.textContent = message
  el.classList.add('shown')
  clearTimeout(hideToast)
  hideToast = setTimeout(() => el.classList.remove('shown'), 3600)
}
