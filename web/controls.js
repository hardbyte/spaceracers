import { profile } from './storage.js'
import { icon } from './ui.js'
import { clamp } from './graphics.js'
import { aim, easyLane, stick } from './steering.js'

export function showTouch() {
  return (
    profile.touch === 'on' ||
    (profile.touch === 'auto' && (matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints > 0))
  )
}

const mappings = {
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  Space: 'boost',
  ShiftLeft: 'boost',
  KeyR: 'reset',
}

// A drag can begin on the pad or on clear playfield. Keep one steering
// pointer captured while another finger can use Brake or Boost.
function steering(root, signal) {
  const pad = root.querySelector('[data-steer]')
  if (!pad) return
  const lane = pad.dataset.steer === 'lane'
  const field = root.querySelector('#world, .classic-stage canvas')
  let active,
    vector,
    slowing = false
  function render(x, y) {
    pad.style.setProperty('--dx', x + 'px')
    pad.style.setProperty('--dy', y + 'px')
    const angle = lane ? x / 100 : Math.hypot(x, y) > 6 ? Math.atan2(x, -y) : 0
    pad.style.setProperty('--bearing', angle + 'rad')
  }
  function move(e) {
    if (active?.id !== e.pointerId) return
    const { x, y, reach } = active
    const dx = e.clientX - x
    const dy = lane ? 0 : e.clientY - y
    vector = stick(dx, dy, reach)
    const f = reach / Math.max(reach, Math.hypot(dx, dy))
    render(dx * f, dy * f)
  }
  function begin(e) {
    if (
      active ||
      e.button !== 0 ||
      root.querySelector('.arena-map, .shade:not([hidden]), .classic-results:not([hidden])')
    )
      return
    const rect = pad.getBoundingClientRect()
    if (!rect.width) return
    e.preventDefault()
    const onPad = e.currentTarget === pad
    const centre = rect.left + rect.width / 2
    // In Easy steer, even an off-centre grab should launch straight.
    // Pressing either end of the pad selects that side immediately.
    const grab =
      lane &&
      onPad &&
      pad.dataset.assist === 'on' &&
      Math.abs(e.clientX - centre) <= pad.querySelector('.steer-thumb').offsetWidth / 2
    e.currentTarget.setPointerCapture(e.pointerId)
    active = {
      id: e.pointerId,
      x: onPad && !grab ? centre : e.clientX,
      y: onPad ? rect.top + rect.height / 2 : e.clientY,
      reach: lane ? Math.min(62, rect.width / 2 - 26) : Math.max(19, rect.height / 2 - 15),
    }
    slowing = false
    pad.classList.add('held')
    move(e)
  }
  function clear(brake = false) {
    slowing = brake
    active = vector = null
    pad.classList.remove('held')
    render(0, 0)
  }
  function end(e) {
    if (active?.id === e.pointerId) clear(e.type === 'pointerup' && !lane)
  }
  for (const area of [pad, field]) {
    area.addEventListener('pointerdown', begin, { signal })
    area.addEventListener('pointermove', move, { signal })
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
      area.addEventListener(type, end, { signal })
  }
  return {
    clear,
    get held() {
      return Boolean(active)
    },
    drive(ship, assist, boost) {
      if (active) {
        const assisted = pad.dataset.assist === 'on'
        if (!lane) return aim(ship, vector, assisted && !boost)
        if (assist && assisted) {
          const [turn, throttle] = assist(easyLane(vector))
          return { turn, throttle }
        }
        return { turn: vector.x, throttle: 1 - Math.abs(vector.x) * 0.45 }
      }
      if (slowing) {
        const forward = ship.vx * Math.cos(ship.angle) + ship.vy * Math.sin(ship.angle)
        if (forward > 15) return { turn: 0, throttle: -Math.min(1, forward / 120) }
        slowing = false
      }
    },
  }
}

export function controls(root, signal, toggle) {
  const keys = new Set(),
    fingers = new Map()
  const pad = steering(root, signal)
  let menuHeld = false,
    allowGamepad = true
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.target.closest('select,textarea,input,[contenteditable=true]') && e.code !== 'Escape') return
      if (['Escape', 'KeyP'].includes(e.code)) {
        if (!e.repeat) toggle()
        e.preventDefault()
        return
      }
      if (!mappings[e.code]) return
      if (e.code === 'Space' && e.target.closest('.shade button,.orders-bar button')) return
      e.preventDefault()
      keys.add(e.code)
    },
    { signal },
  )
  document.addEventListener('keyup', (e) => keys.delete(e.code), { signal })
  const readButton = (b) => {
    const release = (e) => {
      fingers.delete(e.pointerId)
      b.classList.remove('held')
    }
    b.addEventListener(
      'pointerdown',
      (e) => {
        e.preventDefault()
        b.setPointerCapture(e.pointerId)
        fingers.set(e.pointerId, b.dataset.control)
        b.classList.add('held')
      },
      { signal },
    )
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'])
      b.addEventListener(ev, release, { signal })
  }
  root.querySelectorAll('[data-control]').forEach(readButton)
  return {
    get steering() {
      return pad?.held
    },
    clear() {
      keys.clear()
      fingers.clear()
      pad?.clear()
      root.querySelectorAll('.held').forEach((b) => b.classList.remove('held'))
    },
    read(ship, assist) {
      const down = new Set([...Array.from(keys, (k) => mappings[k]), ...fingers.values()])
      let gamepad
      if (allowGamepad) {
        try {
          gamepad = navigator.getGamepads?.().find((p) => p?.mapping === 'standard')
        } catch {
          allowGamepad = false
        } // Embedded pages may disallow the Gamepad API.
      }
      const pressed = (n) => gamepad?.buttons[n]?.pressed || false
      if (pressed(9) && !menuHeld) toggle()
      menuHeld = pressed(9)
      const axis = gamepad?.axes[0] || 0
      const stick = Math.abs(axis) < 0.12 ? 0 : axis
      const trigger = (gamepad?.buttons[7]?.value || 0) - (gamepad?.buttons[6]?.value || 0)
      const boost = down.has('boost') || pressed(0)
      const drag = pad?.drive(ship, assist, boost)
      return {
        turn: Number(down.has('right')) - Number(down.has('left')) || clamp(stick, -1, 1) || drag?.turn || 0,
        throttle: Number(down.has('up')) - Number(down.has('down')) || trigger || drag?.throttle || 0,
        boost,
        reset: down.has('reset') || pressed(3),
      }
    },
  }
}

export function touchPad(touch, mode = 'arena', style = profile.steering) {
  if (!touch) return ''
  const touchButton = (key, label, body) =>
    `<button aria-label="${label}" data-control="${key}">${body}</button>`
  const group = mode === 'classic' ? 'classic-controls' : 'touch-controls'
  if (style === 'buttons') {
    const brake = touchButton('down', 'Brake', 'Brake')
    const boost = touchButton('boost', 'Boost', icon('bolt'))
    return `<div class="${group}">
      <div>${touchButton('left', 'Turn left', icon('left'))}${touchButton('right', 'Turn right', icon('right'))}</div>
      <div>${mode === 'classic' ? brake + boost : boost + brake}${touchButton('up', 'Thrust', 'Thrust')}</div>
    </div>`
  }
  const lane = mode === 'chase'
  const assist = (lane || mode === 'classic') && style === 'drag'
  const label = lane ? 'Hold to fly and slide to steer' : 'Drag in the direction you want to fly'
  return `<div class="${group} drag-controls">
    <div class="steer-pad" role="group" aria-label="${label}" data-steer="${lane ? 'lane' : 'aim'}" data-assist="${assist ? 'on' : 'off'}">
      <span class="steer-track" aria-hidden="true">${icon('left')}${icon('right')}</span>
      <span class="steer-thumb">${icon('ship')}<b>${lane ? 'Hold' : 'Drag'}</b></span>
    </div>
    <div class="pedals">${touchButton('down', 'Brake', 'Brake')}${touchButton('boost', 'Boost', icon('bolt') + 'Boost')}</div>
  </div>`
}
