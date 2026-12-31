import { icon, toast } from '../ui.js'
import { roster } from './roster.js'
import { entries } from '../blood/entries.js'

const teams = new Set(roster.map((team) => team.id))
const entrants = new Set(entries.map((team) => team.id))
const isIndex = (value) => Number.isSafeInteger(value) && value >= 0
const readIndex = (text) => (/^(0|[1-9]\d*)$/.test(text) && isIndex(Number(text)) ? Number(text) : null)

function isReplayRoute(route) {
  if (typeof route !== 'string') return false
  const [page, a, b, round, ...extra] = route.split('/')
  if (page === '#command') return b === undefined && readIndex(a) !== null
  if (page === '#starter')
    return (a === 'moving' || a === 'frozen') && entrants.has(b) && readIndex(round) !== null && !extra.length
  const blood = page === '#blood' || page === '#blood-motion'
  const allowed = blood ? entrants : teams
  return (
    (page === '#race' || page === '#salvage' || page === '#motion' || blood) &&
    allowed.has(a) &&
    allowed.has(b) &&
    a !== b &&
    readIndex(round) !== null &&
    extra.length === 0
  )
}

function isMoment(route, moment) {
  return (
    isIndex(moment.tick) &&
    isIndex(moment.ship) &&
    (moment.view === 'map' || moment.view === (route.startsWith('#race/') ? 'chase' : 'follow'))
  )
}

export function readMomentHash(hash) {
  const at = hash.indexOf('?')
  if (at < 0) return { route: hash, moment: null }
  const route = hash.slice(0, at)
  if (!isReplayRoute(route)) return { route: hash, moment: null }
  const fields = new URLSearchParams(hash.slice(at + 1))
  const moment = {
    tick: readIndex(fields.get('tick')),
    ship: readIndex(fields.get('ship')),
    view: fields.get('view'),
  }
  return { route, moment: fields.size === 3 && isMoment(route, moment) ? moment : null }
}

export function validateMoment(route, moment, lastTick, shipCount) {
  if (!isReplayRoute(route) || !moment || !isMoment(route, moment)) return null
  return moment.tick <= lastTick && moment.ship < shipCount ? moment : null
}

export function momentLink(href, route, { tick, ship, view }) {
  if (!Number.isFinite(tick) || tick < 0) return null
  const moment = { tick: Math.round(tick), ship, view }
  if (!isReplayRoute(route) || !isMoment(route, moment)) return null
  const url = new URL(href)
  url.username = url.password = url.search = ''
  url.hash = `${route}?${new URLSearchParams(moment)}`
  return url.href
}

export const momentButton = `<button type="button" class="moment-copy">${icon('copy')} Copy moment</button>`
export const momentFallback = `<label class="moment-link" hidden>Copy the moment link manually<input type="text" aria-label="Replay moment link" readonly></label>`

export function bindMomentCopy(root, route, current) {
  const button = root.querySelector('.moment-copy')
  if (!button) return
  const fallback = root.querySelector('.moment-link')
  const input = fallback.querySelector('input')
  let attempt = 0
  button.onclick = async () => {
    const url = momentLink(location.href, route, current())
    if (!url) return
    const id = ++attempt
    try {
      await navigator.clipboard.writeText(url)
      if (!button.isConnected || id !== attempt) return
      fallback.hidden = true
      toast('Moment link copied')
    } catch {
      if (!button.isConnected || id !== attempt) return
      fallback.hidden = false
      input.value = url
      input.focus()
      input.select()
    }
  }
}
