import { escapeHTML as esc, icon, time } from '../ui.js'

// All six traces are sampled at the same instant the teams receive their
// observations. The playhead moves independently of the static paths.
function axis(metric, frames) {
  if (metric === 'place')
    return {
      labels: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'],
      height: (s) => (s.place - 1) / 5,
      describe: (s) => 'P' + s.place,
    }
  if (metric === 'energy')
    return {
      labels: ['100%', '75%', '50%', '25%', '0%'],
      height: (s) => 1 - s.energy,
      describe: (s) => Math.round(s.energy * 100) + '%',
    }
  const max = Math.max(200, ...frames.flatMap((f) => f.ships.map((s) => Math.ceil(s.speed / 200) * 200)))
  return {
    labels: Array.from({ length: max / 200 + 1 }, (_, i) => max - i * 200),
    height: (s) => 1 - s.speed / max,
    describe: (s) => Math.round(s.speed) + ' m/s',
  }
}

export function raceTimeline(root, frames, racers, seek, watch) {
  const limit = frames.at(-1).tick
  const winner = frames.at(-1).ships.find((s) => s.place === 1 && s.finished != null)
  // Lead changes can be shorter than a decision interval. Only make a
  // highlight when we observed another leader before the winner took over.
  const beforePass = winner && frames.findLast((f) => f.ships[winner.slot].place !== 1)
  root.innerHTML = `
    <div class="trace-head">
      <div><span class="eyebrow">Race trace</span><output></output></div>
      <div class="trace-controls" role="group" aria-label="Chart metric">
        <button data-metric="place">Position</button>
        <button data-metric="speed">Speed</button>
        <button data-metric="energy">Energy</button>
      </div>
    </div>
    <div class="trace-plot">
      <div class="scale" aria-hidden="true"></div>
      <svg viewBox="0 0 1000 140" preserveAspectRatio="none" aria-hidden="true"></svg>
      <div class="needle"><i></i></div>
      <input type="range" aria-label="Seek on race trace" min="0" max="${limit}" step="1" value="0">
      <div class="times" aria-hidden="true">${[0, 0.25, 0.5, 0.75, 1].map((f) => `<span>${+((f * limit) / 60).toFixed(1)}s</span>`).join('')}</div>
    </div>
    <div class="trace-notes"><span>Select a ship in the standings or drag across the chart.</span>
    ${beforePass ? `<button class="highlight">${icon('play')} Watch ${esc(racers[winner.slot].name)} take the lead</button>` : ''}</div>`
  const $ = (s) => root.querySelector(s)
  const buttons = [...root.querySelectorAll('[data-metric]')]
  const input = $('input'),
    cursor = $('.needle'),
    point = $('.needle i'),
    output = $('output')
  let metric = 'place',
    focused = -1,
    scale,
    tick = 0,
    current
  function plot() {
    scale = axis(metric, frames)
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.metric === metric))
    $('.scale').innerHTML = scale.labels
      .map((v, i) => `<span style="top:${(100 * i) / (scale.labels.length - 1)}%">${v}</span>`)
      .join('')
    const order = racers.map((_, i) => i).sort((a, b) => Number(a === focused) - Number(b === focused))
    $('svg').innerHTML = order
      .map((slot) => {
        const coords = frames.map(
          (f) => `${((1000 * f.tick) / limit).toFixed(2)},${(140 * scale.height(f.ships[slot])).toFixed(2)}`,
        )
        return `<polyline points="${coords.join(' ')}" vector-effect="non-scaling-stroke" stroke="${racers[slot].skin.color}" class="${slot === focused ? 'selected' : ''}"/>`
      })
      .join('')
    root.style.setProperty('--team', racers[focused].skin.color)
  }
  function update(now, ship) {
    tick = now
    current = ship
    if (ship.slot !== focused) {
      focused = ship.slot
      plot()
    }
    cursor.style.left = (tick / limit) * 100 + '%'
    point.style.top = scale.height(ship) * 100 + '%'
    output.textContent = racers[focused].name + ' · ' + scale.describe(ship)
    input.value = tick
    input.setAttribute('aria-valuetext', time(tick) + ' · ' + output.textContent)
  }
  input.oninput = () => seek(input.valueAsNumber)
  for (const b of buttons)
    b.onclick = () => {
      metric = b.dataset.metric
      plot()
      update(tick, current)
    }
  if (beforePass) $('.highlight').onclick = () => watch(Math.max(0, beforePass.tick - 90), winner.slot)
  return update
}
