import { escapeHTML as esc, icon, time } from '../ui.js'

const TICKS_PER_SECOND = 60

function percent(value) {
  if (!Number.isFinite(value) || value < 0 || value > 1) return null
  if (value > 0 && value < 0.001) return '<0.1%'
  if (value < 1 && value > 0.999) return '>99.9%'
  return `${Number((value * 100).toFixed(1))}%`
}

function sourceLabel(model, source) {
  if (model === 'offline' || source === 'offline') {
    return source === 'forced' ? 'Offline reference pilot · One distinct plan' : 'Offline reference pilot'
  }
  if (source === 'forced') return 'One distinct plan · Selected automatically'
  return model === 'gpt-6-luna' && source === 'api' ? 'OpenAI Decisions · GPT-6 Luna' : 'Recorded selection'
}

function plan(option, station, probability) {
  const order = (i) => {
    const command = option.orders?.[i]
    const target = command?.target
    const destination =
      target === -1 ? 'Home station' : Number.isInteger(target) && target >= 0 ? `Signal ${target + 1}` : '—'
    return `<li data-choice-slot="${i * 2 + station}"><span>Ship ${i + 1}</span><b>${destination}</b>
      ${typeof command?.boost === 'boolean' ? `<small>Boost ${command.boost ? 'on' : 'off'}</small>` : ''}</li>`
  }
  return `<div class="choice-plan-heading"><h3>${esc(option.description || option.value)}</h3>
      ${probability === null ? '' : `<span class="choice-odds">${esc(probability)} selection probability</span>`}</div>
    <ol class="choice-orders">${[0, 1, 2].map(order).join('')}</ol>`
}

export function choicePanel(root, { selector, swap }, teams, seek) {
  const { model, turns } = selector ?? {}
  if (!turns?.length) {
    root.hidden = true
    return () => {}
  }

  const station = swap === 1 ? 1 : 0
  const last = turns.length - 1
  root.hidden = false
  root.innerHTML = `<header class="choice-head">
      <div><h2>Fleet choices</h2><p>${esc(teams[0].label)} · Station ${station + 1}</p></div>
      <div class="choice-navigation" role="group" aria-label="Decision navigation">
        <button type="button" data-choice-prev aria-label="Previous decision" title="Previous decision">${icon('left')}</button>
        <input type="range" min="0" max="${last}" step="1" value="0" aria-label="Decision time">
        <button type="button" data-choice-next aria-label="Next decision" title="Next decision">${icon('right')}</button>
        <span class="choice-time" data-choice-time></span>
      </div>
    </header>
    <p class="choice-source" data-choice-source></p>
    <article class="choice-current" aria-label="Chosen plan">
      <p class="choice-label">Chosen plan</p><div data-choice-plan></div>
    </article>
    <details class="choice-alternatives">
      <summary></summary><ul class="choice-list"></ul>
    </details>`
  const $ = (query) => root.querySelector(query)
  const previous = $('[data-choice-prev]')
  const next = $('[data-choice-next]')
  const slider = $('input')
  const clock = $('[data-choice-time]')
  const source = $('[data-choice-source]')
  const chosen = $('[data-choice-plan]')
  const alternatives = $('details')
  const summary = $('summary')
  const list = $('.choice-list')
  let active = -1

  const go = (index) => seek(index * TICKS_PER_SECOND)
  previous.onclick = () => go(active - 1)
  next.onclick = () => go(active + 1)
  slider.oninput = () => go(slider.valueAsNumber)
  slider.disabled = last === 0

  function update(tick) {
    if (!Number.isFinite(tick)) return
    const index = Math.max(0, Math.min(last, Math.floor(tick / TICKS_PER_SECOND)))
    if (index === active) return
    active = index
    const turn = turns[index]
    const entries = turn.options ?? []
    const selected = entries.find((entry) => entry.value === turn.choice)
    const others = entries.filter((entry) => entry.value !== turn.choice)
    const live = model === 'gpt-6-luna' && turn.source === 'api'
    const probabilities = new Map(
      live ? turn.probabilities?.map(({ value, probability }) => [value, probability]) : [],
    )
    const confidence = live ? percent(turn.confidence) : null
    const meta = [sourceLabel(model, turn.source)]
    if (confidence !== null) meta.push(`Choice confidence ${confidence}`)
    if (live && Number.isFinite(turn.latencyMs) && turn.latencyMs >= 0) {
      meta.push(`${Math.round(turn.latencyMs)} ms request latency`)
    }

    const shownTime = time(index * TICKS_PER_SECOND).slice(0, 5)
    previous.disabled = index === 0
    next.disabled = index === last
    slider.value = String(index)
    slider.setAttribute('aria-valuetext', `${shownTime}, decision ${index + 1} of ${turns.length}`)
    clock.textContent = shownTime
    source.textContent = meta.join(' · ')
    chosen.innerHTML = selected
      ? plan(selected, station, percent(probabilities.get(selected.value)))
      : '<p>No plan recorded.</p>'
    alternatives.hidden = others.length === 0
    summary.textContent = `${others.length} alternative ${others.length === 1 ? 'plan' : 'plans'}`
    list.innerHTML = others
      .map((option) => `<li>${plan(option, station, percent(probabilities.get(option.value)))}</li>`)
      .join('')
  }

  update(0)
  return update
}
