import { escapeHTML as esc, time } from '../ui.js'

// The models' public instructions are strings in a data file. Never render
// them as HTML or run model output as code.
export function radioLog(root, { briefings, swap }, teams, seek, follow) {
  let active = -1
  root.innerHTML = `<div class="radio-head"><h2>Fleet radio</h2>
    <div role="group" aria-label="Jump to a briefing">${briefings
      .map(
        ({ tick }, i) =>
          `<button type="button" data-turn="${i}" aria-label="Briefing at ${tick / 60} seconds">${time(tick).slice(0, 5)}</button>`,
      )
      .join('')}</div>
    </div>
    <div class="dispatches">${teams
      .map(
        (team, i) => `<article style="--team:${team.color}">
      <h3>${esc(team.label)}</h3><blockquote></blockquote>
      <div>${[0, 1, 2]
        .map(
          (n) => `<button data-ship="${n * 2 + (i ^ swap)}">
        <span>Ship ${n + 1}</span><b></b><small></small></button>`,
        )
        .join('')}</div>
    </article>`,
      )
      .join('')}</div>
    <p>Each ship visits these signals in order, returning home after each pickup. Choose a ship to follow its flight.</p>`
  const turns = [...root.querySelectorAll('[data-turn]')]
  const cards = [...root.querySelectorAll('article')]
  for (const b of turns) b.onclick = () => seek(briefings[+b.dataset.turn].tick)
  for (const b of root.querySelectorAll('[data-ship]')) b.onclick = () => follow(+b.dataset.ship)
  return (tick) => {
    const index = briefings.findLastIndex((b) => b.tick <= tick)
    if (index === active) return
    active = index
    turns.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)))
    cards.forEach((card, i) => {
      const { radio, ships } = briefings[index].plans[i ^ swap]
      card.querySelector('blockquote').textContent = radio
      card.querySelectorAll('button').forEach((b, n) => {
        b.querySelector('b').textContent = ships[n].route.map((k) => 'S' + k).join(' → ')
        b.querySelector('small').textContent = ships[n].boost ? 'Boost on' : 'Boost off'
      })
    })
  }
}
