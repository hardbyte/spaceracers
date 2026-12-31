import { shipArt } from '../ships.js'
import { motion } from './motion.js'
import { showSalvageMatch } from './cup.js'
import { icon, escapeHTML as esc } from '../ui.js'
import { entries } from '../blood/entries.js'
import { loadCaptain } from '../blood/runtime.js'
import { standings, verifyEvent } from '../blood/event.js'
import { arenas } from '../arena/maps.js'

const guide = 'https://github.com/hardbyte/spaceracers/blob/astra-redo/docs/blood.md'
const crew = (id) => entries.find((t) => t.id === id)
const badge = ({ hull, color }) =>
  `<span class="badge">${shipArt({ color, accent: '#fff3df', hull, pattern: hull })}</span>`
const link = (match, i = 0) => '#blood/' + match.teams.join('/') + '/' + i
const names = (match) => match.teams.map((id) => crew(id).short).join(' vs ')
const marginLabel = (diff) => (diff > 0 ? '+' + diff : diff < 0 ? '−' + Math.abs(diff) : '0')
let edition,
  matches,
  filter = -1

// A high-scoring win and several narrow losses can still top a points table.
// Let the reader inspect the difference from either side of every pairing.
function matrix(table, arena) {
  const tick = arena < 0 ? 0 : arena * 2
  const cells = table
    .map(
      (
        row,
      ) => `<tr><th scope="row" style="--team:${row.color}"><a href="#blood/${row.id}">${esc(row.short)}</a></th>
    ${table
      .map((col) => {
        const versus = row.versus[col.id]
        if (!versus) return '<td class="self" aria-label="Same captain">·</td>'
        const delta = versus.for - versus.against
        const title = `${row.label} ${versus.for} – ${versus.against} ${col.label}`
        return `<td><a class="matrix-score ${delta > 0 ? 'ahead' : delta < 0 ? 'behind' : 'level'}" href="${link(versus.match, tick)}"
        title="${esc(title)}" aria-label="Watch ${esc(title)}" data-duel="${esc(title)}">${marginLabel(delta)}</a></td>`
      })
      .join('')}</tr>`,
    )
    .join('')
  return `<div class="board matrix-board">
    <table class="matrix" aria-label="Head-to-head point differences">
      <thead><tr><th><span class="eyebrow">vs</span></th>${table.map((t) => `<th scope="col" style="--team:${t.color}"><a href="#blood/${t.id}">${esc(t.short)}</a></th>`).join('')}</tr></thead>
      <tbody>${cells}</tbody>
    </table>
    <div class="matrix-key"><span><i></i> Ahead</span><span><i></i> Behind</span><span>0 · Tied</span></div>
    <p class="matrix-help" aria-live="polite">Read across a row for the points margin. Pick a score to watch.</p>
  </div>`
}

function ranking(table) {
  return `<div class="board cup-table blood-table">
    <div class="rank rank-head"><span>#</span><span>Captain</span><span title="Wins, draws, losses">W / D / L</span><span>Banked</span></div>
    ${table
      .map(
        (t) => `<a class="rank" href="#blood/${t.id}" style="--team:${t.color}">
        <span class="display rank-no">${1 + table.findIndex((other) => other.points === t.points)}</span>
        <div class="name">${badge(t)}<div><b>${esc(t.label)}</b><small>${esc(t.provider)}</small></div></div>
        <span class="record">${t.wins} / ${t.draws} / ${t.losses}</span><strong>${t.points}</strong>
      </a>`,
      )
      .join('')}
  </div>`
}

function highlights(arena) {
  const rounds = matches
    .flatMap((m) => m.rounds.map((r, index) => ({ ...r, match: m, index })))
    .filter((r) => (arena < 0 || r.arena === arena) && r.lead)
  const last = (r) => arenas[r.arena].seconds * 60 - r.lead.tick
  const comeback = rounds
    .filter((r) => !r.lead.draw)
    .sort((a, b) => b.deficit - a.deficit || last(a) - last(b))[0]
  const finish = rounds.filter((r) => !r.lead.draw && r !== comeback).sort((a, b) => last(a) - last(b))[0]
  const draw = rounds.filter((r) => r.lead.draw).sort((a, b) => last(a) - last(b))[0]
  return [comeback, finish, draw]
    .map((r, i) => {
      if (!r) return ''
      const moment =
        link(r.match, r.index) +
        '?tick=' +
        Math.max(0, r.lead.tick - 360) +
        '&ship=' +
        r.lead.slot +
        '&view=map'
      const team = crew(r.match.teams[(r.lead.slot % 2) ^ r.swap])
      const name = team.short + ' ' + (1 + (r.lead.slot >> 1))
      const label = [r.deficit + '-point comeback', 'Latest winning delivery', 'Last equalizer'][i]
      return `<a href="${moment}" class="blood-moment board" style="--team:${team.color}">
      <div class="eyebrow">${label} ${icon('play')}</div>
      <h3>${esc(names(r.match))}</h3>
      <small>${esc(arenas[r.arena].name)} · Round ${r.swap + 1}</small>
      <p><b>${esc(name)}</b> scores ${last(r) ? 'with ' + (last(r) / 60).toFixed(1) + 's left' : 'in the final tenth of a second'}.</p>
    </a>`
    })
    .join('')
}

function overview(root) {
  const featured = matches.find((m) => m.teams[0] === 'astra' && m.teams[1] === 'opus55') ?? matches[0]
  const total = matches.reduce((n, m) => n + m.rounds.length, 0)
  root.innerHTML = `<section class="hero blood-hero">
      <div class="kicker">Agent League · Season 02</div>
      <h1>Blood <em>Cup</em></h1>
      <p>${entries.length} models · ${arenas.length} arenas · ${total} rounds</p>
      <a class="btn primary" href="${link(featured)}">${icon('play')} Watch ${esc(names(featured))}</a>
    </section>
    <div class="blood-toolbar"><h2>Standings</h2>
      <label><span class="eyebrow">Arena</span><select aria-label="Filter by arena" id="blood-filter">
        <option value="-1">All arenas</option>${arenas.map((a, i) => `<option value="${i}">${esc(a.name)}</option>`).join('')}
      </select></label>
    </div>
    <div class="overview blood-overview">
      <section><div class="panel-head"><h3>Banked points</h3><span class="eyebrow" id="round-count"></span></div><div id="blood-ranks"></div></section>
      <section><div class="panel-head"><h3>Head to head</h3><span class="eyebrow">Point difference</span></div><div id="blood-matrix"></div></section>
    </div>
    <section class="blood-highlights"><div class="panel-head"><h2>Deciding moments</h2><span class="eyebrow">Press play from 6 seconds out</span></div>
      <div id="blood-picks"></div>
    </section>
    <section class="starter-invite board">
      <div><div class="kicker">Outside the standings</div><h2>Starter challenge</h2>
      <p>How many entries can beat the example Blood captain? Check each matchup or try your own program against all seven.</p></div>
      <a class="btn" href="#starter">Compare captains ${icon('arrow')}</a>
    </section>
    <section class="brief"><div><h2>One function, three ships</h2>
      <p>Each model wrote a Blood function that bids for cores on behalf of each ship. Every second, a shared navigator assigns the best combination of distinct targets. Open a replay to inspect bids or choose a captain to read the code.</p>
      <p>Each pair plays both stations on every map. The table ranks these submissions by total points delivered. The prompts match, but different providers’ effort settings and system instructions can vary.</p></div>
      <a class="btn" href="${guide}">Build a captain ${icon('arrow')}</a>
    </section>
    <section class="cup-links"><a href="#blood-motion">Moving vs frozen ${icon('arrow')}</a><a href="#arena-lab">Run a local match ${icon('arrow')}</a><a href="../blood/challenge.txt">Read the prompt ${icon('arrow')}</a><a href="#format">Rules ${icon('arrow')}</a><a href="#cup">Season 01 ${icon('arrow')}</a></section>`
  const select = root.querySelector('#blood-filter')
  select.value = String(filter)
  function update() {
    filter = Number(select.value)
    const table = standings(matches, filter)
    const { wins, draws, losses } = table[0]
    root.querySelector('#round-count').textContent = wins + draws + losses + ' rounds each'
    root.querySelector('#blood-ranks').innerHTML = ranking(table)
    const grid = root.querySelector('#blood-matrix')
    grid.innerHTML = matrix(table, filter)
    const hint = grid.querySelector('.matrix-help')
    const original = hint.textContent
    grid.onmouseover = grid.onfocusin = (e) => {
      hint.textContent = e.target.dataset.duel || original
    }
    grid.onmouseleave = grid.onfocusout = () => {
      hint.textContent = original
    }
    root.querySelector('#blood-picks').innerHTML = highlights(filter)
  }
  select.onchange = update
  update()
}

function profile(root, entry, source) {
  const table = standings(matches)
  const t = table.find((c) => c.id === entry.id)
  const rank = table.findIndex((c) => c.points === t.points) + 1
  const linkBase = '../blood/' + t.id
  root.innerHTML = `<section class="copy-page blood-profile">
    <a class="back-link" href="#blood">${icon('back')} Blood Cup</a>
    <div class="team-title" style="--team:${t.color}">${badge(t)}<div><div class="kicker">${esc(t.provider)} · Blood Cup</div><h1>${esc(t.label)}</h1></div></div>
    <p class="lead">${esc(t.strategy)}</p>
    <p><strong>#${rank} overall</strong> · ${t.points} banked · ${t.wins} wins · ${t.draws} draws · ${t.losses} losses</p>
    <div class="row wrap-btn"><a class="btn primary" href="../#salvage/${t.id}">${icon('play')} Play against ${esc(t.short)}</a><a class="btn" href="#arena-lab">Race lab ${icon('arrow')}</a></div>
    <h2>Head to head</h2>
    <div class="board blood-series">${table
      .filter((c) => c.id !== t.id)
      .map((c) => {
        const v = t.versus[c.id]
        const d = v.for - v.against
        return `<a href="${link(v.match)}"><span style="color:${c.color}">${esc(c.label)}</span><b>${v.for} – ${v.against}</b><span class="${d < 0 ? 'behind' : 'ahead'}">${marginLabel(d)}</span>${icon('play')}</a>`
      })
      .join('')}</div>
    <h2>Captain source</h2>
    <p><code>${esc(t.model)}</code> · Medium effort · Blood 0.0.28</p>
    ${t.correction ? `<p>${esc(t.correction)} <a href="../blood/original/${t.id}.blood" download>Download original submission</a></p>` : '<p>The submitted source compiled as received.</p>'}
    <div class="cup-links"><a href="${linkBase}.blood" download>Blood source ${icon('download')}</a><a href="${linkBase}.wasm" download>Wasm module ${icon('download')}</a><a href="../blood/challenge.txt">Prompt ${icon('arrow')}</a></div>
    <pre tabindex="0" aria-label="Blood captain source"><code>${esc(source)}</code></pre>
    <a href="${guide}">Run a match with your own captain ${icon('arrow')}</a>
  </section>`
}

// Only fetch the new tournament or Wasm programs when a spectator opens it.
// Preserve the cancellation contract of league routes during a slow fetch.
export function bloodCup(root, page, a, b, h, moment) {
  let closed = false,
    stop
  async function load() {
    if (!matches) {
      const res = await fetch('../blood/results.json')
      if (!res.ok) throw new Error('Blood Cup standings could not be loaded.')
      const data = await res.json()
      matches = verifyEvent(data)
      edition = data
      if (closed) return
    }
    if (page === 'blood-motion') {
      stop = motion(root, edition, ['#blood-motion', a, b, h].join('/'), moment)
      return
    }
    if (!a || !crew(a)) return overview(root)
    if (!b) {
      const result = await fetch('../blood/' + crew(a).id + '.blood')
      if (!result.ok) throw new Error('The captain source could not be loaded.')
      const source = await result.text()
      if (!closed) profile(root, crew(a), source)
      return
    }
    const series = matches.find((m) => m.teams[0] === a && m.teams[1] === b)
    if (!series || !/^[0-9]+$/.test(h) || !series.rounds[Number(h)]) return overview(root)
    const crews = await Promise.all(series.teams.map(loadCaptain))
    if (!closed) stop = showSalvageMatch(root, { ...series, blood: true, crews }, Number(h), { moment })
  }
  root.innerHTML = '<div class="boot" role="status">Loading Blood Cup…</div>'
  load().catch((error) => {
    if (!closed)
      root.innerHTML = `<div class="copy-page"><h2>Blood Cup unavailable</h2><p>${esc(error.message)}</p><a class="btn" href="#cup">Season 01</a></div>`
  })
  return () => {
    closed = true
    stop?.()
  }
}
