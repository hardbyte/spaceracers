import init from '../pkg/engine.js'
import { circuits, movingGates } from '../circuits.js'
import { loadTracks } from '../storage.js'
import { shipArt } from '../ships.js'
import { icon, escapeHTML as esc, time } from '../ui.js'
import { roster } from './roster.js'
import { replaySeasonHeat, validatePolicy } from './competition.js'
import { MAX_REPLAY_BYTES } from './replays.js'
import { runLab, stopSimulations } from './simulate.js'
import { player } from './viewer.js'
import { cup } from './cup.js'
import { bloodCup } from './blood.js'
import { starterChallenge } from './starter.js'
import { readMomentHash } from './moment.js'

const root = document.getElementById('league')
const $ = (s) => root.querySelector(s)
const get = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error('Race data is unavailable.')
  return res.json()
}
let matches, teams, stop, practice, showCup
const find = (id) => teams.find((t) => t.id === id)
const link = (match, index = 0) => '#race/' + match.teams.join('/') + '/' + index
const badge = (t) =>
  `<span class="badge" style="--team:${t.color}">${shipArt({ color: t.color, accent: '#fff3df', pattern: t.hull, hull: t.hull })}</span>`
const total = (heat, i) => heat.results.reduce((s, r) => s + (r.team === i ? r.points : 0), 0)
const tally = (match, id) => match.score[match.teams.indexOf(id)]

function stats(team) {
  const series = matches.filter((m) => m.teams.includes(team.id))
  const points = series.reduce((s, m) => s + tally(m, team.id), 0)
  const results = series.flatMap((m) =>
    m.heats.flatMap((h) => h.results.filter((r) => m.teams[r.team] === team.id)),
  )
  return {
    ...team,
    points,
    wins: results.filter((r) => r.place === 1 && r.finished != null).length,
    podiums: results.filter((r) => r.place <= 3 && r.finished != null).length,
  }
}

function overview() {
  const ranking = teams.map(stats).sort((a, b) => b.points - a.points)
  const closest = matches.toSorted(
    (a, b) => Math.abs(a.score[0] - a.score[1]) - Math.abs(b.score[0] - b.score[1]),
  )[0]
  const heatCount = matches.reduce((n, m) => n + m.heats.length, 0)
  root.innerHTML = `
    <section class="hero">
      <div class="kicker">Agent League · Season 01</div>
      <h1>Circuit <em>Series</em></h1>
      <p>${teams.length} models · ${circuits.length} circuits · ${heatCount} heats</p>
      <a href="${link(closest)}" class="btn primary">${icon('play')} Watch ${closest.teams.map((id) => esc(find(id).label.split(' ')[0])).join(' vs ')}</a>
    </section>
    <div class="overview">
      <section><div class="panel-head"><h2>Standings</h2><span class="eyebrow">Final</span></div>
        <div class="board">
          <div class="rank rank-head"><span>#</span><span>Team</span><span>Wins</span><span>Top 3</span><span>Points</span></div>
          ${ranking
            .map(
              (t, i) => `<a class="rank" href="#team/${t.id}" style="--team:${t.color}">
            <span class="display rank-no">${i + 1}</span><div class="name">${badge(t)}
              <div><b>${esc(t.label)}</b><small>${esc(t.policy.name)}</small></div></div>
            <span>${t.wins}</span><span>${t.podiums}</span><strong>${t.points}</strong>
          </a>`,
            )
            .join('')}
        </div>
      </section>
      <section><div class="panel-head"><h2>Head to head</h2><span class="eyebrow">12 heats each</span></div>
        <div class="board match-list">${matches
          .map((m) => {
            const [a, b] = m.teams.map(find)
            return `<a class="versus" href="${link(m)}">
            <span style="--team:${a.color}">${esc(a.label)}</span><strong>${m.score[0]}<i>–</i>${m.score[1]}</strong>
            <span style="--team:${b.color}">${esc(b.label)}</span>${icon('play')}</a>`
          })
          .join('')}</div>
      </section>
    </div>
    <section class="brief">
      <div><h2>One prompt, three ships</h2><p>Each model wrote a team strategy before seeing the circuits. The same flight computer steers every ship. You can inspect the orders it received at each turn.</p></div>
      <a href="#format" class="btn">How it works ${icon('arrow')}</a>
    </section>`
}

function format() {
  root.innerHTML = `<section class="copy-page">
    <div class="kicker">Agent League</div><h1>How they compete</h1>
    <p class="lead">Each entrant receives the same prompt for an event, without the maps or other submissions. A controller commands three ships. Every pairing plays both sides of each map.</p>
    <h2>Blood Cup</h2>
    <p>Each entrant wrote a <a href="../blood/challenge.txt">Blood function</a> that scores a trip for one ship. The tournament compiles these functions to WebAssembly. Each second, the same navigator estimates travel times and finds the best combined score for three ships with distinct destinations. A full ship returns home automatically. The highest total banked across all opponents wins.</p>
    <p>Open a <a href="#blood">Blood Cup replay</a> to see the bids behind each assignment. Bid scales differ between models. Compare alternative signals for the same captain. Only banked points count toward the standings.</p>
    <p>In the separate <a href="#starter">Starter challenge</a>, every entrant faces the same sample program. Scores show the margin against that one opponent. You can bring your own captain’s results to the same table.</p>
    <div class="kicker">Season 01</div>
    <h2>Salvage Cup</h2>
    <p>Each captain wrote a <a href="../arena/challenge.txt">JavaScript program</a> to coordinate all three ships. Once a second, both captains receive the same positions, cargo, energy, prior orders and wall locations. Each picks a destination and a boost setting for each ship. A shared navigator flies the routes.</p>
    <p>Each gold core is worth one to five points. Ships carry one at a time and score by reaching their own station. A signal recharges 14 seconds after collection. Gates and asteroids follow the same motion in both rounds of a pairing. Teams swap stations in round two.</p>
    <p>The trophy goes to the most points banked across every opponent and arena. Wins, draws and losses describe individual rounds. Choose any ship to see its orders, or jump to a delivery using the score chart. <a href="../arena/results.json" download>Download scores and all orders</a>.</p>
    <div class="row wrap-btn">${teams.map((t) => `<a class="btn" href="#captain/${t.id}">${esc(t.label)}</a>`).join('')}</div>
    <h2>Command exhibition</h2>
    <p>In this <a href="#command/0">separate two-round match</a>, Sol and Terra received an updated <a href="../arena/briefing.txt">briefing</a> at 0, 30 and 60 seconds. Both models chose three signals per ship and recorded a public radio call. The clock stopped until both replies arrived, so response time had no effect on the outcome.</p>
    <p>Each ship cycles through its queue, collecting a core and returning home before heading to the next signal. New orders replace the queue. The models played both sides of Drift Harbour at low reasoning effort. Their exhibition score stays separate from the Cup. <a href="../arena/command.json" download>Download the recording</a>.</p>
    <h2>Circuit Series</h2>
    <p>The <a href="challenge.txt">circuit prompt</a> asks for a rule set for each ship.</p>
    <p>Each ship has a preferred pace, lane and boost setting, plus up to ten rules. Every quarter of a simulated second, both teams get the same snapshot. Rules read the course ahead, energy, position and nearby rivals. Matching rules apply in order, replacing individual settings.</p>
    <p>All ships share one autopilot for steering, braking and boost safety. A 60 Hz Rust simulation handles drift, impacts, rail contact and checkpoints. No model calls happen during playback.</p>
    <h2>How points work</h2>
    <p>Each pair races one lap twice on each of six circuits. The second heat swaps starting sides. Each ship adds its finishing points to the team total. The team with the most points across all opponents wins.</p>
    <div class="scores">${[10, 6, 4, 3, 2, 1].map((score, i) => `<div><small>P${i + 1}</small><strong>${score}</strong></div>`).join('')}<div><small>DNF</small><strong>0</strong></div></div>
    <p>Ships still racing at three minutes score zero. Wins and top-three finishes count individual ships. Race times are recorded at 1/60 second resolution.</p>
    <h2>What this measures</h2>
    <p>Season 01 compares one strategy per model per event at medium reasoning effort. A different submission could change the outcome. Swapping sides tests starting position. Replaying the same instructions reproduces the same match. These results give limited evidence about general model ability.</p>
    <p>The browser replays each heat in WebAssembly and checks every order and finish against the <a href="results.json" download>recorded results</a>. Choose a team to read its submitted rules.</p>
    <div class="row wrap-btn">${teams.map((t) => `<a class="btn" href="#team/${t.id}">${esc(t.label)}</a>`).join('')}</div>
    <a class="btn primary" href="#arena-lab">Try a matchup ${icon('arrow')}</a>
  </section>`
}

function teamPage(t) {
  const s = stats(t)
  root.innerHTML = `<section class="copy-page">
    <a class="back-link" href="#season">${icon('back')} Season</a>
    <div class="team-title">${badge(t)}<div><div class="kicker">${esc(t.policy.name)}</div><h1>${esc(t.label)}</h1></div></div>
    <p class="lead">${esc(t.policy.strategy)}</p>
    <p>${esc(t.model)} · ${s.points} points · ${s.wins} wins · ${s.podiums} podiums</p>
    <div class="row wrap-btn"><a class="btn" href="teams/${t.id}.json" download>${icon('download')} Team JSON</a><a class="btn" href="challenge.txt">Original prompt</a></div>
    <h2>Ship orders</h2>
    <p>Each ship starts with the defaults shown below. Later matching rules take priority at every decision.</p>
    ${t.policy.ships
      .map(
        (ship, i) => `<details ${i === 0 ? 'open' : ''}>
      <summary>Ship 0${i + 1} <span>${ship.rules.length} rules</span></summary>
      <div class="rule"><span>Default</span><b>${orderText(ship)}</b></div>
      ${ship.rules.map((rule) => `<div class="rule"><span>${esc(rule.if.join(' '))}</span><b>${orderText(rule.set)}</b></div>`).join('')}
    </details>`,
      )
      .join('')}
    <h2>Match replays</h2>
    <div class="row wrap-btn">${matches
      .filter((m) => m.teams.includes(t.id))
      .map(
        (m) =>
          `<a href="${link(m)}" class="btn">${icon('play')} vs ${esc(find(m.teams.find((id) => id !== t.id)).label)}</a>`,
      )
      .join('')}</div>
  </section>`
}
function orderText(order) {
  return [
    order.pace != null && `Pace ${Math.round(order.pace * 100)}%`,
    order.lane != null && `Lane ${order.lane}`,
    order.boost != null && `Boost ${order.boost ? 'allowed' : 'off'}`,
  ]
    .filter(Boolean)
    .join(' · ')
}

function matchPage(match, index, local = false, moment) {
  const members = local ? practice.teams : match.teams.map(find)
  const heat = match.heats[index]
  const track = local ? match.track : { ...circuits[heat.course], laps: 1 }
  const href = (i) => (local ? '#practice/' + i : link(match, i))
  const replay = local
    ? heat
    : replaySeasonHeat(
        track,
        members.map((t) => t.policy),
        heat,
      )
  root.innerHTML = `
    <a class="back-link" href="${local ? '#lab' : '#season'}">${icon('back')} ${local ? 'Race lab' : 'Season 01'}</a>
    <div class="series">
      ${members
        .map(
          (t, i) => `<div class="side" style="--team:${t.color}">${badge(t)}
        <div><h1>${esc(t.label)}</h1><small>${esc(t.policy?.name || 'Local entry')}</small></div>
      </div>`,
        )
        .join(
          `<div class="series-score"><span class="eyebrow">${local ? 'Duel' : 'Series'} points</span><strong>${match.score[0]} <i>–</i> ${match.score[1]}</strong></div>`,
        )}
    </div>
    <div class="broadcast">
      <div class="race-picker">
        <div class="row">
          <a href="${href((index + match.heats.length - 1) % match.heats.length)}" class="icon-btn" aria-label="Previous heat">${icon('left')}</a>
          <h2>${esc(track.name)}</h2>
          <a href="${href((index + 1) % match.heats.length)}" class="icon-btn" aria-label="Next heat">${icon('right')}</a>
        </div>
        <div class="heat-links">${[0, 1].map((n) => `<a class="${heat.swap === n ? 'chosen' : ''}" href="${href(index - heat.swap + n)}">Heat ${n + 1}</a>`).join('')}</div>
      </div>
      <div id="replay"></div>
    </div>
    ${
      local
        ? '<p class="practice-note">Practice results stay on this device and do not affect the season.</p>'
        : `
      <h2>Points by circuit</h2>
      <div class="board heat-table">${circuits
        .map((c, i) => {
          const two = match.heats.slice(i * 2, i * 2 + 2)
          const vals = [0, 1].map((k) => two.reduce((s, h) => s + total(h, k), 0))
          return `<div class="course-heat${heat.course === i ? ' active-heat' : ''}">
          <b>${esc(c.name)}</b><div class="score-bars"><span>${vals[0]}</span><div class="bars">${vals.map((v, j) => `<div style="background:${members[j].color};flex:${v}"></div>`).join('')}</div><span>${vals[1]}</span></div>
          <div class="heat-links">${two.map((h, j) => `<a class="${index === 2 * i + j ? 'chosen' : ''}" href="${href(2 * i + j)}">${icon('play')} Heat ${j + 1}</a>`).join('')}</div>
        </div>`
        })
        .join('')}</div>
      <div class="policy-pair">${members.map((t) => `<a href="#team/${t.id}" class="board"><div class="name">${badge(t)}<b>${esc(t.label)}</b>${icon('arrow')}</div><p>${esc(t.policy.strategy)}</p></a>`).join('')}</div>
    `
    }`
  stop = player($('#replay'), track, replay, members, local ? undefined : { share: href(index), moment })
}

function lab() {
  const tracks = [...circuits, ...loadTracks()]
  root.innerHTML = `<section class="copy-page">
    <div class="kicker">Practice</div><h1>Race lab</h1>
    <div class="heat-links lab-tabs"><a href="#arena-lab">Salvage</a><a class="chosen" href="#lab">Circuits</a></div>
    <p class="lead">Race a new strategy against a season team or watch a saved duel. Files stay in your browser.</p>
    <form id="duel" class="board stack">
      <h2>Run a duel</h2>
      ${[0, 1]
        .map(
          (i) => `<label class="field"><span class="eyebrow">Team ${i + 1}</span>
        <select name="team${i}">${teams.map((t, n) => `<option value="${t.id}" ${i === n ? 'selected' : ''}>${esc(t.label)} · ${esc(t.policy.name)}</option>`).join('')}<option value="file">Load strategy JSON…</option></select>
        <input type="file" accept=".json,application/json" name="file${i}" hidden></label>`,
        )
        .join('')}
      <label class="field"><span class="eyebrow">Circuit</span>
        <select name="track">${tracks.map((t, i) => `<option value="${i}">${esc(t.name)}${i >= circuits.length ? ' · Custom' : ''}</option>`).join('')}</select>
      </label>
      <label class="option"><span class="eyebrow">Moving gates</span><input type="checkbox" name="gates"></label>
      <button class="btn primary">Run two heats ${icon('double')}</button>
      <p>Give a model the <a href="challenge.txt">racing prompt</a>, then save its response as JSON. <a href="teams/astra.json" download>Download an example</a>.</p>
    </form>
    <form id="load" class="board stack">
      <h2>Watch a saved duel</h2>
      <label class="field">Choose a transcript from <code>scripts/duel.mjs --output</code>.<input type="file" accept=".json,application/json" required></label>
      <button class="btn">Load replay ${icon('upload')}</button>
    </form>
  </section>`
  const form = $('#duel')
  form.elements.track.onchange = () => {
    form.elements.gates.closest('label').hidden = +form.elements.track.value >= circuits.length
  }
  for (const i of [0, 1]) {
    const select = form.elements['team' + i],
      input = form.elements['file' + i]
    select.onchange = () => {
      input.required = select.value === 'file'
      input.hidden = !input.required
    }
  }
  async function file(input, limit) {
    const f = input.files[0]
    if (!f || f.size > limit) throw new Error('No file selected or file too large.')
    return f.text()
  }
  function show(duel, sides) {
    const entries = duel.teams.map((t, i) => ({
      ...roster[i],
      label: sides?.[i].label || t.name,
      policy: sides?.[i].policy || null,
    }))
    practice = { ...duel, teams: entries, score: duel.teams.map((t) => t.points) }
    location.hash = 'practice/0'
  }
  form.onsubmit = (e) =>
    runLab(
      e,
      async () => {
        const sides = await Promise.all(
          [0, 1].map(async (i) => {
            const id = form.elements['team' + i].value
            if (id !== 'file') return find(id)
            const policy = validatePolicy(JSON.parse(await file(form.elements['file' + i], 65536)))
            return { label: policy.name, policy }
          }),
        )
        const policies = sides.map((s) => s.policy)
        const i = +form.elements.track.value
        const track = { ...tracks[i] }
        if (i < circuits.length && form.elements.gates.checked) track.gates = movingGates(track)
        return { task: 'circuitPractice', input: { track, policies }, context: sides }
      },
      show,
    )
  $('#load').onsubmit = (e) =>
    runLab(
      e,
      async (fields) => ({ task: 'circuitFile', input: await file(fields[0], MAX_REPLAY_BYTES) }),
      show,
    )
}

let season,
  generation = 0
async function route() {
  const current = ++generation
  stopSimulations()
  stop?.()
  stop = null
  window.scrollTo(0, 0)
  const { route: hash, moment } = readMomentHash(location.hash || '#blood')
  const [page, a, b, h] = hash.slice(1).split('/')
  const circuit = ['season', 'team', 'race', 'lab', 'practice'].includes(page)
  const labPage = ['lab', 'practice', 'arena-lab', 'scrimmage', 'choices'].includes(page)
  const challenge = page === 'starter' || page === 'challenge'
  const blood = page === 'blood' || page === 'blood-motion' || challenge
  let section = circuit ? 'season' : 'cup'
  if (blood) section = 'blood'
  if (page === 'format') section = 'format'
  if (labPage) section = circuit ? 'lab' : 'arena-lab'
  document.getElementById('lab-link').href = circuit ? '#lab' : '#arena-lab'
  const path = blood ? '../blood/' : circuit ? '' : '../arena/'
  document.getElementById('prompt-link').href = path + (page === 'command' ? 'briefing.txt' : 'challenge.txt')
  const results = document.getElementById('scores-link')
  results.href = path + (challenge ? 'starter.json' : page === 'command' ? 'command.json' : 'results.json')
  results.textContent = challenge ? 'Starter results JSON' : 'Results JSON'
  document.querySelectorAll('.bar nav a').forEach((link) => {
    link.classList.toggle('here', link.hash === '#' + section)
  })
  try {
    if (challenge) {
      stop = starterChallenge(root, page, a, b, h, moment)
      return
    }
    if (blood) {
      stop = bloodCup(root, page, a, b, h, moment)
      return
    }
    if (!showCup) {
      root.innerHTML = '<div class="boot" role="status">Loading Season 01…</div>'
      season ??= loadSeason().catch((error) => {
        season = undefined
        throw error
      })
      await season
      if (current !== generation) return
    }
    const match = matches.find((m) => m.teams[0] === a && m.teams[1] === b)
    if (page === 'race' && match && Number.isInteger(+h) && match.heats[+h])
      matchPage(match, +h, false, moment)
    else if (page === 'team' && find(a)) teamPage(find(a))
    else if (page === 'format') format()
    else if (page === 'practice' && practice && [0, 1].includes(+a)) matchPage(practice, +a, true)
    else if (page === 'lab' || page === 'practice') lab()
    else if (circuit) overview()
    else stop = showCup(page, a, b, h, moment)
  } catch (error) {
    if (current === generation) failure(error)
  }
}
function failure(error) {
  console.error(error)
  root.innerHTML = `<div class="copy-page"><h2>Replay unavailable</h2><p>${esc(error.message)}</p><a href="./" class="btn">Back to season</a></div>`
}

async function loadSeason() {
  const [results, entrants, arenaResults, exhibition] = await Promise.all([
    get('results.json'),
    Promise.all(
      roster.map(async (t) => ({ ...t, policy: validatePolicy(await get('teams/' + t.id + '.json')) })),
    ),
    get('../arena/results.json'),
    get('../arena/command.json'),
  ])
  if (
    results.version !== 2 ||
    JSON.stringify(results.circuits) !== JSON.stringify(circuits) ||
    JSON.stringify(results.policies) !== JSON.stringify(entrants.map((t) => t.policy))
  )
    throw new Error('The circuits or strategies differ from the recorded season. Check the season files.')
  matches = results.matches
  teams = entrants
  showCup = cup(root, arenaResults, exhibition)
}

try {
  await init()
  window.addEventListener('hashchange', route)
  route()
} catch (error) {
  failure(error)
}
