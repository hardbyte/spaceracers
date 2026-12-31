import { defaultSkin, validSkin } from './ships.js'
import { validate, validateArena } from './pkg/engine.js'
import { toast } from './ui.js'

const prefix = 'spaceracers.v2.'
function get(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(prefix + key)) ?? fallback
  } catch {
    return fallback
  }
}

function set(key, value) {
  try {
    localStorage.setItem(prefix + key, JSON.stringify(value))
    return true
  } catch {
    toast('Browser storage is full or unavailable. Changes will only last this session.')
    return false
  }
}

const defaults = {
  name: 'Pilot',
  skin: defaultSkin,
  music: 0.34,
  sfx: 0.68,
  muted: false,
  camera: 'chase',
  reduced: globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  touch: 'auto',
  steering: 'drag',
}
export const profile = { ...defaults, ...get('profile', {}) }
if (!['drag', 'direct', 'buttons'].includes(profile.steering)) profile.steering = defaults.steering
if (!validSkin(profile.skin)) profile.skin = defaultSkin
if (typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 20)
  profile.name = defaults.name
export const saveProfile = () => set('profile', profile)
export const player = () => ({ name: profile.name, skin: profile.skin })

function loadMaps(key, validator) {
  const tracks = get(key, [])
  return Array.isArray(tracks)
    ? tracks.flatMap((t) => {
        try {
          return [JSON.parse(validator(JSON.stringify(t)))]
        } catch {
          return []
        }
      })
    : []
}
export const loadTracks = () => loadMaps('tracks', validate)
export const loadArenas = () => loadMaps('arenas', validateArena)
export const saveTracks = (tracks) => set('tracks', tracks)
export const saveArenas = (maps) => set('arenas', maps)

// Records are keyed on geometry and lap count so editing a track cannot
// silently carry over a ghost that took a different route.
function recordKey(track) {
  const { points, width, laps, boosts } = track
  return (
    'trial.' + JSON.stringify([points, width, laps, boosts, ...(track.gates?.length ? [track.gates] : [])])
  )
}
export function record(track) {
  const best = get(recordKey(track), null)
  return best && Number.isInteger(best.tick) && Array.isArray(best.frames) ? best : null
}
export function saveRecord(track, tick, frames) {
  return set(recordKey(track), { tick, frames })
}
