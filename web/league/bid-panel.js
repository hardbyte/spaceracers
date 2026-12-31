import { commandWithBids } from '../arena/bidding.js'
import { escapeHTML as esc, icon, time } from '../ui.js'

const TURN_TICKS = 60
const FRAMES_PER_TURN = 10
const ALTERNATIVES = 3
const DASH = '—'

const boost = (allowed) => (allowed ? 'Allowed' : 'Off')
const seconds = (tenths) => `${(tenths / 10).toFixed(1)} s`
const signal = (index) => `Signal ${index + 1}`

function fleetMarkup({ label }, station) {
  const ships = Array.from({ length: 3 }, (_, ship) => {
    const slot = ship * 2 + station
    return `<button type="button" class="bid-ship" data-bid-ship="${slot}" aria-pressed="false">
        <span>Ship ${ship + 1}</span><strong></strong><small></small>
      </button>`
  })
  return `<section class="bid-fleet" data-bid-fleet="${station}" aria-label="${esc(label)} fleet">
      <button type="button" class="bid-fleet-button" aria-pressed="false">
        <strong>${esc(label)}</strong><small></small>
      </button>
      <div class="bid-ships">${ships.join('')}</div>
    </section>`
}

function replayBids(bid, input, recorded) {
  if (typeof bid !== 'function') return null
  const bids = [[], [], []]
  try {
    const orders = commandWithBids(bid, input, (entry) => bids[entry.ship].push(entry))
    if (
      orders.some(
        ({ target, boost }, ship) => target !== recorded[ship].target || boost !== recorded[ship].boost,
      )
    )
      return null
  } catch {
    return null
  }
  return bids.map((entries) =>
    entries.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || a.target - b.target),
  )
}

function explain({ cargo, entries, fleetBids, orders, ship, assigned, hasBid }) {
  if (cargo && orders[ship].target === -1)
    return `Returning ${cargo} ${cargo === 1 ? 'point' : 'points'} to the station.`
  if (!entries)
    return hasBid ? 'Bids could not verify the recorded orders.' : 'Bid scores unavailable for this captain.'
  const [top] = entries
  if (!top) return 'This ship had no positive bids.'
  if (assigned?.score === top.score) return 'This signal matched the ship’s highest bid.'

  const other = orders.findIndex(({ target }, index) => index !== ship && target === top.target)
  if (other >= 0) {
    const winner = fleetBids[other].find(({ target }) => target === top.target)
    if (winner?.score > top.score)
      return `Ship ${other + 1} bid higher for ${signal(top.target)} (${winner.score} vs ${top.score}).`
    return `The best fleet assignment gave ${signal(top.target)} to Ship ${other + 1}.`
  }
  return 'The fleet assignment maximized the combined bid score.'
}

export function bidPanel(root, map, { frames, swap, decisions }, teams, seek) {
  if (!root) return () => {}
  if (!decisions?.length || !teams.some(({ bid }) => typeof bid === 'function')) {
    root.hidden = true
    return () => {}
  }

  const last = decisions.length - 1
  const metrics = ['Bid', 'Core pts', 'Outbound', 'Cooldown', 'Return', 'Boost']
  const alternatives = Array.from(
    { length: ALTERNATIVES },
    () =>
      `<tr data-bid-alternative>${Array.from({ length: metrics.length + 1 }, () => '<td></td>').join('')}</tr>`,
  )
  root.classList.add('bid-panel')
  root.hidden = false
  root.innerHTML = `<header class="bid-head">
      <h2>Fleet bids</h2>
      <div class="bid-step" role="group" aria-label="Decision time">
        <button type="button" data-bid-prev aria-label="Previous second" title="Previous second">${icon('left')}</button>
        <span data-bid-time></span>
        <button type="button" data-bid-next aria-label="Next second" title="Next second">${icon('right')}</button>
      </div>
    </header>
    <p class="bid-snapshot" hidden></p>
    <div class="bid-fleets">${teams.map((team, index) => fleetMarkup(team, index ^ swap)).join('')}</div>
    <article class="bid-order" aria-label="Selected ship’s order">
      <h3 data-bid-destination></h3>
      <p data-bid-reason></p>
      <dl class="bid-metrics">${metrics.map((label) => `<div><dt>${label}</dt><dd></dd></div>`).join('')}</dl>
    </article>
    <details class="bid-alternatives">
      <summary>Top alternative bids</summary>
      <table aria-label="Top alternative bids"><thead><tr>
        ${['Signal', ...metrics].map((label) => `<th scope="col">${label}</th>`).join('')}
      </tr></thead><tbody>${alternatives.join('')}</tbody></table>
    </details>`

  const $ = (selector) => root.querySelector(selector)
  const fleets = [0, 1].map((station) => $(`[data-bid-fleet="${station}"]`))
  const fleetButtons = fleets.map((fleet) => fleet.querySelector('.bid-fleet-button'))
  const ships = Array.from({ length: 6 }, (_, slot) => $(`[data-bid-ship="${slot}"]`))
  const previous = $('[data-bid-prev]')
  const next = $('[data-bid-next]')
  const clock = $('[data-bid-time]')
  const snapshot = $('.bid-snapshot')
  const destination = $('[data-bid-destination]')
  const reason = $('[data-bid-reason]')
  const orderCard = $('.bid-order')
  const summary = $('.bid-alternatives summary')
  const metricValues = [...orderCard.querySelectorAll('dd')]
  const rows = [...root.querySelectorAll('[data-bid-alternative]')]
  const lastShip = [0, 1]
  let active = -1
  let slot = swap
  let broadcastSlot
  let frame
  let orders
  let bids

  function renderSelection() {
    const station = slot % 2
    const ship = slot >> 1
    const team = teams[station ^ swap]
    const fleetBids = bids[station]
    const entries = fleetBids?.[ship]
    const order = orders[station][ship]
    const { cargo } = frame.ships[slot]
    const assigned = entries?.find(({ target }) => target === order.target)
    const others = entries?.filter(({ target }) => target !== order.target) ?? []

    fleetButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === station)))
    ships.forEach((button, index) => button.setAttribute('aria-pressed', String(index === slot)))
    orderCard.style.setProperty('--bid-team', team.color)
    destination.textContent = `Ship ${ship + 1} · ${order.target < 0 ? (cargo ? 'Bank' : 'Return home') : signal(order.target)}`
    reason.textContent = explain({
      cargo,
      entries,
      fleetBids,
      orders: orders[station],
      ship,
      assigned,
      hasBid: typeof team.bid === 'function',
    })
    const value = order.target < 0 ? cargo : map.nodes[order.target].value
    const values = [
      assigned?.score ?? DASH,
      value || DASH,
      assigned ? seconds(assigned.eta) : DASH,
      assigned ? seconds(assigned.ready) : DASH,
      assigned ? seconds(assigned.back) : DASH,
      boost(order.boost),
    ]
    metricValues.forEach((cell, index) => {
      cell.textContent = values[index]
    })

    summary.textContent =
      others.length > 0
        ? 'Top alternative bids'
        : entries
          ? 'Top alternative bids · none'
          : 'Top alternative bids · unavailable'
    for (const [index, row] of rows.entries()) {
      const entry = others[index]
      const values = entry
        ? [
            entry.target + 1,
            entry.score,
            entry.value,
            seconds(entry.eta),
            seconds(entry.ready),
            seconds(entry.back),
            boost(entry.boost),
          ]
        : []
      row.setAttribute('aria-hidden', String(!entry))
      Array.from(row.cells).forEach((cell, col) => {
        cell.textContent = values[col] ?? DASH
      })
    }
  }

  function select(selected) {
    slot = selected
    lastShip[slot % 2] = slot
    renderSelection()
  }

  previous.onclick = () => seek((active - 1) * TURN_TICKS)
  next.onclick = () => seek((active + 1) * TURN_TICKS)
  fleetButtons.forEach((button, station) => {
    button.onclick = () => select(lastShip[station])
    fleets[station].style.setProperty('--bid-team', teams[station ^ swap].color)
  })
  ships.forEach((button, selected) => {
    button.onclick = () => select(selected)
  })

  function update(tick, selectedSlot) {
    if (!Number.isFinite(tick)) return
    const second = Math.max(0, Math.min(last, Math.floor(tick / TURN_TICKS)))
    if (second !== active) {
      active = second
      frame = frames[second * FRAMES_PER_TURN]
      orders = decisions[second]
      bids = [0, 1].map((team) =>
        replayBids(teams[team ^ swap].bid, { team, map, state: frame }, orders[team]),
      )
      previous.disabled = second === 0
      next.disabled = second === last
      clock.textContent = time(second * TURN_TICKS).slice(0, 5)
      snapshot.hidden = second !== last
      if (second === last)
        snapshot.textContent = `Last orders at ${clock.textContent}. The points below exclude deliveries in the final second.`

      fleetButtons.forEach((button, station) => {
        button.querySelector('small').textContent = `${frame.scores[station]} banked`
      })
      ships.forEach((button, index) => {
        const order = orders[index % 2][index >> 1]
        const { banked, cargo } = frame.ships[index]
        button.querySelector('strong').textContent =
          order.target < 0 ? (cargo ? 'Bank' : 'Home') : signal(order.target)
        button.querySelector('small').textContent = `${banked} banked`
      })
    } else if (selectedSlot === broadcastSlot) {
      return
    }

    if (
      Number.isInteger(selectedSlot) &&
      selectedSlot >= 0 &&
      selectedSlot < 6 &&
      selectedSlot !== broadcastSlot
    ) {
      broadcastSlot = selectedSlot
      select(selectedSlot)
    } else {
      renderSelection()
    }
  }

  update(0)
  return update
}
