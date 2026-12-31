import { designCode, readDesign, pixels, insigniaPath, shipArt } from './ships.js'
import { icon } from './ui.js'

const blank = '0000000000000000'
const stencils = {
  Spark: '18185affff5a1818',
  Wings: '0081c3e77e3c1800',
  Heart: '0066ffff7e3c1800',
  Bolt: '060c183e7c183060',
}

export function encodePixels(bits) {
  let word = ''
  for (let i = 0; i < 64; i += 4) {
    let n = 0
    for (let j = i; j < i + 4; j++) n = 2 * n + Number(bits[j])
    word += n.toString(16)
  }
  return word
}

export function drawInsignia(modal, skin, apply) {
  const $ = (selector) => modal.querySelector(selector)
  const grid = $('.pixel-grid')
  const history = [skin.insignia?.toLowerCase() || blank]
  let index = 0,
    focus = 0,
    stroke
  let bits = pixels(history[index])
  grid.innerHTML = bits
    .map(
      (_, i) =>
        `<button type="button" aria-label="Row ${1 + (i >> 3)}, column ${1 + (i % 8)}" tabindex="${i ? -1 : 0}"></button>`,
    )
    .join('')
  const cells = [...grid.children]
  const presets = $('.stencils')
  presets.innerHTML = Object.entries(stencils)
    .map(
      ([
        name,
        mask,
      ]) => `<button class="icon-btn" data-mask="${mask}" aria-label="${name} stencil" title="${name}">
  <svg viewBox="0 0 8 8" aria-hidden="true"><path fill="currentColor" d="${insigniaPath(mask)}"/></svg></button>`,
    )
    .join('')
  function design() {
    const mask = encodePixels(bits)
    const draft = { ...skin }
    if (mask === blank) delete draft.insignia
    else draft.insignia = mask
    return draft
  }
  function paint() {
    cells.forEach((b, i) => b.setAttribute('aria-pressed', String(bits[i])))
    $('.stamp-preview').innerHTML = shipArt(design())
    $('#stamp-undo').disabled = index === 0
    $('#stamp-redo').disabled = index === history.length - 1
    $('#stamp-clear').disabled = !bits.some(Boolean)
  }
  function commit() {
    const mask = encodePixels(bits)
    if (mask !== history[index]) {
      history.splice(++index, Infinity, mask)
      if (history.length > 65) {
        history.shift()
        index--
      }
    }
    paint()
  }
  function select(i) {
    cells[focus].tabIndex = -1
    focus = i
    cells[i].tabIndex = 0
    cells[i].focus({ preventScroll: true })
  }
  function point(e) {
    const rect = grid.getBoundingClientRect()
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * 8)
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * 8)
    return x < 0 || x > 7 || y < 0 || y > 7 ? null : { x, y }
  }
  grid.onkeydown = (e) => {
    if (stroke) return
    const delta = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -8, ArrowDown: 8 }[e.key]
    if (!delta) return
    e.preventDefault()
    select((focus + delta + 64) % 64)
  }
  grid.onclick = (e) => {
    // Pointer strokes have already committed. Keyboard and AT activation use click.
    if (e.detail !== 0 || stroke) return
    const i = cells.indexOf(e.target)
    if (i < 0) return
    bits[i] = !bits[i]
    commit()
  }
  grid.onpointerdown = (e) => {
    if (stroke || e.button !== 0) return
    const p = point(e)
    if (!p) return
    e.preventDefault()
    grid.setPointerCapture(e.pointerId)
    const i = p.y * 8 + p.x
    select(i)
    stroke = { id: e.pointerId, on: !bits[i], ...p }
    bits[i] = stroke.on
    paint()
  }
  grid.onpointermove = (e) => {
    if (!stroke || e.pointerId !== stroke.id) return
    const p = point(e)
    if (!p) return
    // Interpolate fast swipes, keeping an entire stroke as one undo step.
    const dx = p.x - stroke.x,
      dy = p.y - stroke.y
    const steps = Math.max(Math.abs(dx), Math.abs(dy))
    if (!steps) return
    for (let i = 1; i <= steps; i++) {
      const x = stroke.x + Math.round((dx * i) / steps),
        y = stroke.y + Math.round((dy * i) / steps)
      bits[y * 8 + x] = stroke.on
    }
    Object.assign(stroke, p)
    paint()
  }
  grid.onlostpointercapture = (e) => {
    if (e.pointerId !== stroke?.id) return
    stroke = null
    commit()
  }
  presets.onclick = (e) => {
    const mask = e.target.closest('button')?.dataset.mask
    if (!mask) return
    bits = pixels(mask)
    commit()
  }
  $('#stamp-clear').onclick = () => {
    bits = pixels(blank)
    commit()
  }
  $('#stamp-undo').onclick = () => {
    bits = pixels(history[--index])
    paint()
  }
  $('#stamp-redo').onclick = () => {
    bits = pixels(history[++index])
    paint()
  }
  $('#stamp-use').onclick = () => {
    apply(design())
    modal.close()
  }
  paint()
}

export function studio() {
  return `<div class="insignia-studio stack">
    <p class="muted">Draw on the grid or choose a stencil. Start on a painted square to erase.</p>
    <div class="insignia-work">
      <div class="pixel-grid" role="group" aria-label="Eight by eight pixel grid"></div>
      <div class="stamp-samples">
        <div class="stamp-preview" aria-hidden="true"></div>
        <div class="stencils" role="group" aria-label="Stencils"></div>
      </div>
    </div>
    <div class="stamp-tools">
      <button class="btn" id="stamp-undo">Undo</button><button class="btn" id="stamp-redo">Redo</button>
      <button class="btn" id="stamp-clear">Clear</button>
    </div>
    <button class="btn primary" id="stamp-use">${icon('check')} Apply design</button>
  </div>`
}

export function designDialog(modal, dialog, skin, apply) {
  const current = designCode(skin)
  dialog(
    'Ship code',
    `<form class="stack">
    <label class="field"><span class="eyebrow">Current design</span>
    <input readonly type="text" id="share-design" value="${current}"></label>
    <button type="button" class="btn" id="copy-design">${icon('copy')}Copy code</button>
    <label class="field"><span class="eyebrow">Import another design</span>
    <input name="design" type="text" required spellcheck="false" autocomplete="off" placeholder="Paste an SR1 code" maxlength="60"></label>
    <p class="muted" role="status">A code includes the hull, colours, livery and insignia.</p>
    <button class="btn primary">Preview design ${icon('arrow')}</button>
  </form>`,
  )
  const form = modal.querySelector('form')
  const status = form.querySelector('[role=status]')
  const output = form.querySelector('#share-design')
  output.onfocus = () => output.select()
  form.querySelector('#copy-design').onclick = async () => {
    try {
      await navigator.clipboard.writeText(current)
      status.textContent = 'Design code copied.'
    } catch {
      output.select()
      status.textContent = 'Copy the selected code to share your design.'
    }
  }
  form.onsubmit = (e) => {
    e.preventDefault()
    const skin = readDesign(form.elements.design.value)
    if (!skin) {
      status.textContent = 'Check the code. It should start with SR1 and include both colours.'
      form.elements.design.select()
      return
    }
    apply(skin)
    modal.close()
  }
}
