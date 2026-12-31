import { shipArt } from '../ships.js'
import { escapeHTML as esc, icon } from '../ui.js'
import { entries } from '../blood/entries.js'
import { captain, loadCaptain } from '../blood/runtime.js'
import { challengeStandings, replayChallenge, verifyChallenge } from '../blood/challenge.js'
import { showSalvageMatch } from './cup.js'
import { runLab } from './simulate.js'

const repo = 'https://github.com/hardbyte/spaceracers/blob/astra-redo/'
const guide = repo + 'docs/blood.md#challenge-every-captain'
const source = repo + 'blood/template/captain.blood'
const hero = {
  id: 'challenger',
  label: 'Starter',
  short: 'Starter',
  provider: 'Blood template',
  color: '#fff0bc',
  hull: 3,
}
const label = (local) => (local ? 'Local challenge' : 'Starter challenge')
const path = (local, kind) => (local ? '#challenge' : '#starter') + (kind === 'frozen' ? '/frozen' : '')
const link = (local, kind, id, index) => [local ? '#challenge' : '#starter', kind, id, index].join('/')
const entry = (id) => entries.find((t) => t.id === id)
const margin = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0')

let starter, imported
const filters = { starter: -1, challenge: -1 }

function comparison(rows, local, kind, arena) {
  const maximum = Math.max(1, ...rows.map((r) => Math.abs(r.points - r.against)))
  const opponent = local ? 'your captain' : 'the starter'
  const index = Math.max(0, arena * 2)
  const scores = rows
    .map(({ id, points, against, wins, draws, losses }) => {
      const t = entry(id)
      const diff = points - against
      const style = diff > 0 ? 'positive' : diff < 0 ? 'negative' : 'even'
      const width = (Math.abs(diff) * 50) / maximum
      const badge = shipArt({ hull: t.hull, color: t.color, accent: '#fff3df', pattern: t.hull })
      return `<tr data-challenge-id="${id}" style="--team:${t.color}">
      <th scope="row"><a href="#blood/${id}"><span class="badge">${badge}</span>${esc(t.label)}</a></th>
      <td class="challenge-record">${wins} / ${draws} / ${losses}</td>
      <td class="challenge-score">${points} <span>–</span> ${against}</td>
      <td class="challenge-diff ${style}">
        <div class="challenge-scale" aria-hidden="true"><i style="width:${width}%"></i></div>
        <strong data-margin>${margin(diff)}</strong>
      </td>
      <td><a class="challenge-go" href="${link(local, kind, id, index)}" aria-label="Watch ${esc(t.label)} vs ${opponent}">${icon('play')}</a></td>
    </tr>`
    })
    .join('')
  return `<div class="board"><table class="challenge-table" aria-label="Points against ${opponent}">
    <thead><tr><th scope="col">Captain</th><th scope="col" class="challenge-record">W / D / L</th><th scope="col">Points</th><th scope="col">Margin</th><th scope="col" aria-label="Replay"></th></tr></thead>
    <tbody>${scores}</tbody></table></div>
    <p class="challenge-note">Each score lists the Cup captain first. A positive margin means it outscored ${opponent}. Pick a play button to watch both sides of a matchup.</p>`
}

function loadForm(root) {
  root.insertAdjacentHTML(
    'beforeend',
    `<section class="challenge-load">
    <div><div class="kicker">Bring your own fleet</div><h2>Challenge every captain</h2>
    <p>Compile a <a href="${source}">Blood captain</a>, then run the full schedule on your machine. <a href="${guide}">Build guide ${icon('arrow')}</a></p>
    <pre><code>npm run blood:challenge -- captain.wasm --output challenge.json</code></pre></div>
    <form class="board">
      <label>Choose a challenge recording<input type="file" accept=".json,application/json" required></label>
      <p>Your file stays in this tab. The browser replays the orders and checks every score.</p>
      <button class="btn" type="submit">Load challenge ${icon('arrow')}</button>
    </form></section>`,
  )
  root.querySelector('.challenge-load form').onsubmit = (e) =>
    runLab(
      e,
      async (fields) => {
        const file = fields[0].files[0]
        if (!file || file.size > 1024 * 1024) throw Error('Choose a challenge JSON file up to 1 MiB.')
        return { task: 'challengeFile', input: await file.text() }
      },
      (data) => {
        imported = data
        filters.challenge = -1
        if (location.hash === '#challenge') overview(root, data, true, 'moving')
        else location.hash = '#challenge'
      },
    )
}

function overview(root, data, local, kind) {
  const name = local ? 'challenge' : 'starter'
  const opponent = local ? 'your captain' : 'the starter'
  root.innerHTML = `<a class="back-link" href="${local ? '#starter' : '#blood'}">${icon('back')} ${local ? 'Back to starter' : 'Blood Cup'}</a>
    <section class="challenge-head">
      <div><div class="kicker">Blood Cup · Exhibition</div>
      <h1>${local ? 'Local' : 'Starter'} <em>challenge</em></h1>
      <p>${local ? 'Every Cup entry faced your captain. These results are private to this tab.' : 'Seven entries faced the same sample Blood program. It bids on value per trip, favours its existing route and discounts pickups a rival will reach first.'}</p></div>
      <div class="challenge-counts" aria-live="polite"></div>
    </section>
    <div class="blood-toolbar challenge-filter"><div class="switch" role="group" aria-label="Obstacle motion">
      ${['moving', 'frozen'].map((k) => `<button type="button" data-kind="${k}">${k === 'moving' ? 'Moving' : 'Frozen'}</button>`).join('')}
    </div>
    <label><span class="eyebrow">Arena</span><select aria-label="Filter by arena">
      <option value="-1">All arenas</option>${data[kind].arenas.map((a, i) => `<option value="${i}">${esc(a.name)}</option>`).join('')}
    </select></label></div>
    <div class="challenge-results"></div>
    <div class="cup-links"><a href="#blood">Cup standings ${icon('arrow')}</a>${local ? '<a href="#starter">Starter comparison</a>' : `<a href="${source}">Starter source ${icon('arrow')}</a><a href="../blood/starter.wasm" download>Starter Wasm ${icon('download')}</a><a href="../blood/starter.json" download>Recordings ${icon('download')}</a>`}</div>`
  const selector = root.querySelector('select')
  const modes = root.querySelectorAll('[data-kind]')
  selector.value = String(filters[name])
  function update() {
    filters[name] = Number(selector.value)
    for (const button of modes) {
      const selected = button.dataset.kind === kind
      button.classList.toggle('chosen', selected)
      button.setAttribute('aria-pressed', String(selected))
    }
    const rows = challengeStandings(data[kind], filters[name])
    root.querySelector('.challenge-counts').innerHTML =
      `<span>Captains against ${opponent}</span>` +
      ['Ahead', 'Tied', 'Behind']
        .map((word, i) => {
          const count = rows.filter((r) => Math.sign(r.points - r.against) === 1 - i).length
          return `<div><strong>${count}</strong>${word}</div>`
        })
        .join('')
    root.querySelector('.challenge-results').innerHTML = comparison(rows, local, kind, filters[name])
  }
  selector.onchange = update
  for (const button of modes) {
    button.onclick = () => {
      if (button.dataset.kind === kind) return
      // Changing the obstacle filter must preserve focus, the selected file and an active import.
      kind = button.dataset.kind
      history.replaceState(history.state, '', path(local, kind))
      update()
    }
  }
  update()
  if (!local) loadForm(root)
}

async function challenger(local) {
  if (local) return { ...hero, label: 'Your captain', short: 'Yours', provider: 'Local recording' }
  const response = await fetch('../blood/starter.wasm')
  if (!response.ok) throw Error('Cannot load the starter captain.')
  return { ...hero, ...captain(await response.arrayBuffer()) }
}

export function starterChallenge(root, page, variant, id, heat, moment) {
  const local = page === 'challenge'
  const kind = variant === 'frozen' ? 'frozen' : 'moving'
  const other = kind === 'moving' ? 'frozen' : 'moving'
  let closed = false,
    dispose
  async function show() {
    if (local && !imported) {
      root.innerHTML = `<a class="back-link" href="#starter">${icon('back')} Back to starter</a><h1>Local challenge</h1><p>Choose the recording again to view this local challenge.</p>`
      loadForm(root)
      return
    }
    if (!local && !starter) {
      const response = await fetch('../blood/starter.json')
      if (!response.ok) throw Error('Cannot load starter results.')
      starter = verifyChallenge(await response.json())
    }
    if (closed) return
    const data = local ? imported : starter
    const schedule = data[kind]
    const match = schedule.matches.find((m) => m.teams[0] === id)
    const index = Number(heat)
    if (!match || !/^(0|[1-9]\d*)$/.test(heat) || !match.rounds[index])
      return overview(root, data, local, kind)
    const crews = await Promise.all([loadCaptain(id), challenger(local)])
    if (closed) return
    const record = match.rounds[index]
    const map = schedule.arenas[record.arena]
    const challenge = {
      local,
      kind,
      map,
      round: replayChallenge(record, crews, map),
      link: (i) => link(local, kind, id, i),
      back: path(local, kind),
      label: label(local),
      links: `<div class="cup-links"><a href="${link(local, other, id, index)}">Watch with ${other} obstacles ${icon('arrow')}</a>
      <a href="#blood/${id}">${esc(entry(id).label)} source ${icon('arrow')}</a>
      <a href="../#salvage/${id}">Play against ${esc(entry(id).short)} ${icon('arrow')}</a></div>`,
    }
    dispose = showSalvageMatch(root, { ...match, crews, blood: true }, index, { challenge, moment })
  }
  root.innerHTML = '<div class="boot" role="status">Loading challenge…</div>'
  show().catch((error) => {
    if (!closed)
      root.innerHTML = `<div class="copy-page"><h2>Challenge unavailable</h2><p>${esc(error.message)}</p><a href="#blood" class="btn">Back to Blood Cup</a></div>`
  })
  return () => {
    closed = true
    dispose?.()
  }
}
