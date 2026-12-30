import { profile } from './storage.js'
import { icon } from './ui.js'
import { clamp } from './graphics.js'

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
export function controls(root, signal, toggle) {
  const keys = new Set(),
    fingers = new Map()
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
    clear() {
      keys.clear()
      fingers.clear()
      root.querySelectorAll('.held').forEach((b) => b.classList.remove('held'))
    },
    read() {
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
      return {
        turn: Number(down.has('right')) - Number(down.has('left')) || clamp(stick, -1, 1),
        throttle: Number(down.has('up')) - Number(down.has('down')) || trigger,
        boost: down.has('boost') || pressed(0),
        reset: down.has('reset') || pressed(3),
      }
    },
  }
}

export function touchPad(touch) {
  const touchButton = (key, label, body) =>
    `<button aria-label="${label}" data-control="${key}">${body}</button>`
  return touch
    ? `<div class="touch-controls">
      <div>${touchButton('left', 'Turn left', icon('left'))}${touchButton('right', 'Turn right', icon('right'))}</div>
      <div>${touchButton('boost', 'Boost', icon('bolt'))}${touchButton('down', 'Brake', 'Brake')}${touchButton('up', 'Thrust', 'Thrust')}</div>
    </div>`
    : ''
}
