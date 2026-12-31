import { icon, escapeHTML as esc } from '../ui.js'
import { shipArt } from '../ships.js'
import { loadArenas } from '../storage.js'
import { arenas } from '../arena/maps.js'
import { captains, practiceCaptain } from '../arena/captains.js'
import { entries } from '../blood/entries.js'
import { replayBids } from '../blood/event.js'
import { replayRound } from '../arena/competition.js'
import { runLab } from './simulate.js'
import { arenaPlayer } from './arena-viewer.js'
import { motion } from './motion.js'
import { breakdown } from './breakdown.js'

const find = (id) => captains.find((c) => c.id === id)
const badge = (t) =>
  `<span class="badge" style="--team:${t.color}">${shipArt({ color: t.color, accent: '#fff3df', hull: t.hull, pattern: t.hull })}</span>`
const link = (match, n = 0) => (match.blood ? '#blood/' : '#salvage/') + match.teams.join('/') + '/' + n
const sum = (rounds, i) => rounds.reduce((total, r) => total + r.scores[i ^ r.swap], 0)

function standings(matches) {
  return captains
    .map((c) => {
      const series = matches.filter((m) => m.teams.includes(c.id))
      let points = 0,
        wins = 0,
        draws = 0,
        losses = 0
      for (const m of series) {
        const i = m.teams.indexOf(c.id)
        points += m.score[i]
        for (const r of m.rounds) {
          const side = i ^ r.swap
          const delta = r.scores[side] - r.scores[1 - side]
          if (delta === 0) draws++
          else if (delta > 0) wins++
          else losses++
        }
      }
      return { ...c, points, wins, draws, losses }
    })
    .sort((a, b) => b.points - a.points)
}

function strategyLink(c) {
  return `<a class="board" href="${c.bid ? '#blood/' : '#captain/'}${c.id}"><div class="name">${badge(c)}<b>${esc(c.label)}</b>${icon('arrow')}</div><p>${esc(c.strategy)}</p></a>`
}

function captainOptions(selected = 0) {
  return `<optgroup label="Salvage Cup">${captains.map((c, n) => `<option value="${c.id}" ${selected === n ? 'selected' : ''}>${esc(c.label)} · ${esc(c.name)}</option>`).join('')}</optgroup>
    <optgroup label="Blood Cup">${entries.map((c) => `<option value="blood/${c.id}">${esc(c.label)} · Blood</option>`).join('')}</optgroup>`
}

export function showSalvageMatch(
  root,
  match,
  index,
  { local = false, direct = false, moment, challenge } = {},
) {
  const entry = match.rounds[index]
  const map = challenge?.map ?? (local || direct ? match.map : arenas[entry.arena])
  const teams = match.crews ?? match.teams.map(find)
  const round =
    challenge?.round ??
    (local ? entry : match.blood ? replayBids(entry, teams) : replayRound(map, entry, index % 2))
  const href = (i) =>
    challenge ? challenge.link(i) : direct ? '#command/' + i : local ? '#scrimmage/' + i : link(match, i)
  const score = [0, 1].map((i) => sum(match.rounds, i))
  const [back, label] = challenge
    ? [challenge.back, challenge.label]
    : local
      ? match.demo
        ? ['#choices', 'Fleet choices']
        : ['#arena-lab', 'Race lab']
      : match.blood
        ? ['#blood', 'Blood Cup']
        : ['#cup', 'Salvage Cup']
  root.innerHTML = `<a class="back-link" href="${back}">${icon('back')} ${label}</a>
      <div class="series">
      ${teams
        .map(
          (t) => `<div class="side" style="--team:${t.color}">${badge(t)}
        <div><h1>${esc(t.label)}</h1><small>${esc(match.blood ? t.provider : t.name)}</small></div>
      </div>`,
        )
        .join(
          `<div class="series-score"><span class="eyebrow">${challenge?.kind ?? (direct ? 'Exhibition' : local ? 'Duel' : 'Series')} points</span><strong>${score[0]} <i>–</i> ${score[1]}</strong></div>`,
        )}
      </div>
      <div class="broadcast arena-broadcast">
        <div class="race-picker">
          <div class="row">
            <a href="${href((index + match.rounds.length - 1) % match.rounds.length)}" class="icon-btn" aria-label="Previous round">${icon('left')}</a>
            <h2>${esc(map.name)}</h2>
            <a href="${href((index + 1) % match.rounds.length)}" class="icon-btn" aria-label="Next round">${icon('right')}</a>
          </div>
          <div class="heat-links">${[0, 1].map((n) => `<a class="${entry.swap === n ? 'chosen' : ''}" href="${href(index - entry.swap + n)}">Round ${n + 1}</a>`).join('')}</div>
        </div>
        <div id="replay"></div>
      </div>
      ${breakdown(round, teams)}
      ${
        direct
          ? `<section class="brief"><div><h2>How they played</h2>
        <p>Every 30 seconds, the game clock stopped and both models received the same arena snapshot. Each sent a three-signal route for every ship. The teams swapped stations in the second round. These two rounds sit outside the Cup standings.</p></div>
        <a class="btn" href="../arena/command.json" download>${icon('download')} Recording</a></section>
        <section class="cup-links"><a href="../arena/briefing.txt">Read the briefing ${icon('arrow')}</a><a href="#arena-lab">Open a local match ${icon('arrow')}</a>
        <a href="#salvage/sol/terra/0">Compare their Cup programs ${icon('arrow')}</a></section>`
          : local
            ? '<p class="practice-note">Practice scores stay in this tab and never affect the cup.</p>'
            : `
        <h2>Points by arena</h2>
        <div class="board heat-table">${arenas
          .map((a, i) => {
            const pair = match.rounds.slice(2 * i, 2 * i + 2)
            const totals = [0, 1].map((n) => sum(pair, n))
            return `<div class="course-heat${entry.arena === i ? ' active-heat' : ''}"><b>${esc(a.name)}</b>
            <div class="score-bars"><span>${totals[0]}</span><div class="bars">${totals.map((v, j) => `<div style="background:${teams[j].color};flex:${v}"></div>`).join('')}</div><span>${totals[1]}</span></div>
            <div class="heat-links">${pair.map((r, n) => `<a class="${index === 2 * i + n ? 'chosen' : ''}" href="${href(2 * i + n)}">${icon('play')} ${r.scores[r.swap]} – ${r.scores[1 - r.swap]}</a>`).join('')}</div>
          </div>`
          })
          .join('')}</div>
        ${
          challenge
            ? challenge.links
            : `<div class="cup-links">${match.blood ? teams.map((t) => `<a href="../#salvage/${t.id}">Play against ${esc(t.label)} ${icon('arrow')}</a>`).join('') : ''}<a href="${match.blood ? '#blood-motion' : '#motion'}/${match.teams.join('/')}/${index}">Compare this round with frozen obstacles ${icon('arrow')}</a></div>
        <div class="policy-pair">${teams.map(strategyLink).join('')}</div>`
        }`
      }`
  return arenaPlayer(
    root.querySelector('#replay'),
    map,
    round,
    teams,
    local || challenge?.local ? undefined : { share: href(index), moment },
  )
}

export function cup(root, data, exhibition) {
  if (data.version !== 2 || JSON.stringify(data.arenas) !== JSON.stringify(arenas))
    throw new Error('The arenas differ from the recorded cup. Check the season files.')
  const { matches } = data
  const commanders = exhibition.teams.map((spec) => {
    const captain = captains.find((c) => c.model === spec.split(':')[1])
    if (!captain) throw new Error('Unknown command exhibition model.')
    return { ...captain, name: 'Fleet command' }
  })
  const table = standings(matches)
  let practice
  const $ = (selector) => root.querySelector(selector)
  function overview() {
    const rounds = matches.reduce((n, m) => n + m.rounds.length, 0)
    const featured = matches.find((m) => m.teams.includes('astra') && m.teams.includes('sol')) || matches[0]
    root.innerHTML = `<section class="hero cup-hero">
      <div class="kicker">Agent League · Season 01</div>
      <h1>Salvage <em>Cup</em></h1>
      <p>${captains.length} models · ${arenas.length} arenas · ${rounds} rounds</p>
      <a href="${link(featured)}" class="btn primary">${icon('play')} Watch ${featured.teams.map((id) => esc(find(id).label.split(' ')[0])).join(' vs ')}</a>
    </section>
    <div class="blood-invitation"><div><span class="eyebrow">New competition</span><h2>Blood Cup</h2></div>
      <p>Watch Anthropic, Google and OpenAI captains compete for salvage. Follow the bids behind every order.</p>
      <a href="#blood" class="btn">See standings ${icon('arrow')}</a></div>
    <div class="overview">
      <section><div class="panel-head"><h2>Standings</h2><span class="eyebrow">Final</span></div>
        <div class="board cup-table">
          <div class="rank rank-head"><span>#</span><span>Captain</span><span title="Wins, draws, losses">W / D / L</span><span>Banked</span></div>
          ${table
            .map(
              (t, i) => `<a class="rank" href="#captain/${t.id}" style="--team:${t.color}">
            <span class="display rank-no">${i + 1}</span><div class="name">${badge(t)}
              <div><b>${esc(t.label)}</b><small>${esc(t.name)}</small></div></div>
            <span class="record">${t.wins} / ${t.draws} / ${t.losses}</span><strong>${t.points}</strong></a>`,
            )
            .join('')}
        </div>
      </section>
      <section><div class="panel-head"><h2>Head to head</h2><span class="eyebrow">${arenas.length * 2} rounds each</span></div>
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
    <section class="brief command-feature">
      <div><div class="kicker">Exhibition · ${esc(exhibition.map.name)}</div>
      <h2>Models at the helm</h2><p>In the Cup, programs written by the models fly the ships. Here, Sol and Terra took command themselves. Follow their radio calls and see the routes they chose as the score changed.</p></div>
      <a href="#command/0" class="btn">${icon('play')} Watch Sol vs Terra</a>
    </section>
    <section class="cup-links"><a href="#motion">Moving vs frozen ${icon('arrow')}</a><a href="#choices">Fleet choices ${icon('arrow')}</a><a href="#arena-lab">Try a matchup ${icon('arrow')}</a><a href="../#salvage">Pilot a ship ${icon('arrow')}</a><a href="#season">See circuit standings ${icon('arrow')}</a><a href="#format">How scoring works ${icon('arrow')}</a></section>`
  }
  function captain(id) {
    const c = table.find((t) => t.id === id)
    if (!c) return overview()
    const series = matches.filter((m) => m.teams.includes(c.id))
    root.innerHTML = `<section class="copy-page">
      <a class="back-link" href="#cup">${icon('back')} Salvage Cup</a>
      <div class="team-title">${badge(c)}<div><div class="kicker">${esc(c.name)}</div><h1>${esc(c.label)}</h1></div></div>
      <p class="lead">${esc(c.strategy)}</p>
      <p>${esc(c.model)} · ${c.points} points · ${c.wins} wins · ${c.draws} draws · ${c.losses} losses</p>
      <div class="row wrap-btn">
        <a class="btn" href="../arena/captains/${c.id}.js">${icon('track')} Controller source</a>
        <a class="btn" href="../arena/challenge.txt">Original prompt</a>
      </div>
      <h2>Points by arena</h2>
      <div class="board cup-results">${arenas
        .map((a, i) => {
          const points = series.reduce(
            (v, m) =>
              v +
              sum(
                m.rounds.filter((r) => r.arena === i),
                m.teams.indexOf(c.id),
              ),
            0,
          )
          return `<div><b>${esc(a.name)}</b><strong>${points} pts</strong></div>`
        })
        .join('')}</div>
      <h2>Watch a match</h2>
      <div class="row wrap-btn">${series.map((m) => `<a href="${link(m)}" class="btn">${icon('play')} vs ${esc(find(m.teams.find((id) => id !== c.id)).label)}</a>`).join('')}</div>
      <a class="btn primary" href="#team/${c.id}">Circuit strategy ${icon('arrow')}</a>
    </section>`
  }
  function matchPage(match, index, local = false, moment) {
    if (!match || !Number.isInteger(index) || !match.rounds[index]) return overview()
    const direct = match === exhibition
    return showSalvageMatch(root, direct ? { ...match, crews: commanders } : match, index, {
      local,
      direct,
      moment,
    })
  }
  function choiceLab() {
    const maps = [...arenas, ...loadArenas()]
    root.innerHTML = `<section class="copy-page">
    <a class="back-link" href="#arena-lab">${icon('back')} Race lab</a>
    <div class="kicker">Practice · Three ships</div>
    <h1>Fleet choices</h1>
    <p class="lead">What should the whole fleet do next? Every second, the navigator suggests up to four plans. Compare where each plan sends the three ships and when it allows them to boost.</p>
    <form class="board stack" id="choice-lab">
      <h2>Try it offline</h2>
      <p>The reference pilot always takes the nearby plan. It runs in your browser with no model calls. Open the alternatives below the replay to inspect the other routes.</p>
      <label class="field"><span class="eyebrow">Opponent</span>
      <select name="opponent">${captainOptions()}</select></label>
      <label class="field"><span class="eyebrow">Arena</span>
      <select name="arena">${maps.map((m, i) => `<option value="${i}">${esc(m.name)}${i >= arenas.length ? ' · Custom' : ''}</option>`).join('')}</select></label>
      <button class="btn primary">Run offline demo ${icon('double')}</button>
    </form>
    <h2>Let Luna choose</h2>
    <p>Preview the call limit with <code>npm run decisions</code> in a local checkout. A live match uses a personal OpenAI API key on your computer. When there is only one distinct plan, the pilot takes it automatically.</p>
    <p>Open the JSON in <a href="#arena-lab">Race lab</a> to see the choice probabilities, confidence and latency for each request. The probabilities describe which plan Luna favoured. They do not predict the winner.</p>
    <a class="btn" href="https://github.com/hardbyte/spaceracers/blob/astra-redo/docs/agent-protocol.md#decisions-api" target="_blank" rel="noopener">Runner guide ${icon('arrow')}</a>
    </section>`
    $('#choice-lab').onsubmit = (e) =>
      runLab(
        e,
        async (fields) => {
          const id = fields.opponent.value
          return {
            task: 'arenaChoices',
            input: { map: maps[Number(fields.arena.value)], id },
            context: await practiceCaptain(id),
          }
        },
        (result, rival) => {
          practice = {
            ...result,
            demo: true,
            crews: [{ label: 'Nearby', name: 'Offline reference', hull: 3, color: '#e4a6ff' }, rival],
          }
          location.hash = 'scrimmage/0'
        },
      )
  }
  function lab() {
    const maps = [...arenas, ...loadArenas()]
    root.innerHTML = `<section class="copy-page">
      <div class="kicker">Practice</div><h1>Race lab</h1>
      <div class="heat-links lab-tabs"><a href="#arena-lab" class="chosen">Salvage</a><a href="#lab">Circuits</a><a href="#choices">Fleet choices</a></div>
      <p class="lead">Pick two captains and an arena. Play both sides of the same map, including any you built in the <a href="../#salvage">game</a>.</p>
      <form id="field-duel" class="board stack">
        <h2>Play a series</h2>
        ${[0, 1]
          .map(
            (i) => `<label class="field"><span class="eyebrow">Captain ${i + 1}</span>
          <select name="side${i}">${captainOptions(i)}</select>
          </label>`,
          )
          .join('')}
        <label class="field"><span class="eyebrow">Arena</span>
          <select name="arena">${maps.map((m, i) => `<option value="${i}">${esc(m.name)}${i >= arenas.length ? ' · Custom' : ''}</option>`).join('')}</select>
        </label>
        <button class="btn primary">Run two rounds ${icon('double')}</button>
      </form>
      <form id="load-field" class="board stack">
        <h2>Watch a saved series</h2>
        <p>Write a <a href="https://github.com/hardbyte/spaceracers/blob/astra-redo/docs/blood.md">Blood captain</a> or a <a href="../arena/challenge.txt">Season 01 controller</a>. Run a local duel and open its JSON recording here. Command recordings include fleet radio. Load a <a href="#choices">Decisions recording</a> to inspect the alternatives. Files stay in this tab.</p>
        <code>node scripts/blood-duel.mjs my.wasm astra --map 1 --output duel.json</code>
        <label class="field">Choose a Salvage recording<input type="file" accept=".json,application/json" required></label>
        <button class="btn">Load recording ${icon('upload')}</button>
      </form>
      <p>Have a full Blood challenge recording? <a href="#starter">Compare your captain against the field ${icon('arrow')}</a></p>
    </section>`
    function show(result, crews) {
      practice = {
        ...result,
        crews: crews ?? result.teams.map((label, i) => ({ ...captains[i], label, name: 'Local captain' })),
      }
      location.hash = 'scrimmage/0'
    }
    $('#field-duel').onsubmit = (e) =>
      runLab(
        e,
        async (fields) => {
          const map = maps[+fields.arena.value]
          const ids = [fields.side0.value, fields.side1.value]
          if (ids[0] === ids[1]) throw new Error('Choose two different captains.')
          const crews = await Promise.all(ids.map(practiceCaptain))
          if (crews[0].label === crews[1].label) {
            crews.forEach((c, i) => {
              crews[i] = {
                ...c,
                label: c.label + (c.bid ? ' · Blood' : ' · S01'),
                short: c.bid ? 'Blood' : 'S01',
                color: c.bid ? '#ed9efe' : '#49ebdf',
              }
            })
          }
          return { task: 'arenaPractice', input: { map, ids }, context: crews }
        },
        show,
      )
    $('#load-field').onsubmit = (e) =>
      runLab(
        e,
        async (fields) => {
          const file = fields[0].files[0]
          if (!file || file.size > 524288) throw new Error('Choose a recording up to 512 KiB.')
          return { task: 'arenaFile', input: await file.text() }
        },
        show,
      )
  }
  return (page, a, b, h, moment) => {
    if (page === 'motion') return motion(root, data, ['#motion', a, b, h].join('/'), moment)
    if (page === 'command') return matchPage(exhibition, Number(a || 0), false, moment)
    if (page === 'salvage')
      return matchPage(
        matches.find((m) => m.teams[0] === a && m.teams[1] === b),
        +h,
        false,
        moment,
      )
    if (page === 'choices') return choiceLab()
    if (page === 'captain') return captain(a)
    if (page === 'scrimmage' && practice) return matchPage(practice, +a, true)
    if (page === 'arena-lab' || page === 'scrimmage') return lab()
    overview()
  }
}
