export const hulls = ['Valkyrie', 'Needle', 'Manta', 'Pulsar']
export const patterns = ['Vector', 'Twin stripe', 'Chevron', 'Stealth']
export const colors = [
  '#fff3df',
  '#ff621e',
  '#f43854',
  '#ffc637',
  '#bcf54d',
  '#19e3c2',
  '#37b9ff',
  '#8872ef',
  '#ed64cf',
  '#293957',
]
export const defaultSkin = { hull: 0, color: colors[0], accent: colors[1], pattern: 0 }

export function validSkin(s) {
  return (
    s &&
    Number.isInteger(s.hull) &&
    hulls[s.hull] &&
    Number.isInteger(s.pattern) &&
    patterns[s.pattern] &&
    [s.color, s.accent].every((v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) &&
    (s.insignia === undefined || (typeof s.insignia === 'string' && /^[0-9a-f]{16}$/i.test(s.insignia)))
  )
}

// Portable ship designs contain no pilot name, asset URLs or markup.
export function designCode(skin) {
  if (!validSkin(skin)) throw Error('Invalid ship design')
  const { hull, pattern, color, accent, insignia } = skin
  return ['SR1', String(hull) + pattern, color.slice(1), accent.slice(1), insignia]
    .filter(Boolean)
    .join('-')
    .toUpperCase()
}

export function readDesign(code) {
  const parts = /^sr1-([0-3])([0-3])-([0-9a-f]{6})-([0-9a-f]{6})(?:-([0-9a-f]{16}))?$/.exec(
    code.trim().toLowerCase(),
  )
  if (!parts) return null
  const [, hull, pattern, color, accent, insignia] = parts
  return {
    hull: +hull,
    pattern: +pattern,
    color: '#' + color,
    accent: '#' + accent,
    ...(insignia ? { insignia } : {}),
  }
}

export function pixels(mask) {
  const bits = []
  for (const digit of mask) for (let bit = 8; bit; bit >>= 1) bits.push((parseInt(digit, 16) & bit) !== 0)
  return bits
}

export function insigniaPath(mask) {
  return pixels(mask)
    .map((on, i) => (on ? `M${i % 8} ${i >> 3}h1v1h-1Z` : ''))
    .join('')
}

export function bots(count) {
  return ['Nova', 'Icarus', 'Vega', 'Echo', 'Juno', 'Io', 'Sol'].slice(0, count).map((name, i) => ({
    name,
    bot: true,
    connected: true,
    skin: {
      hull: (i + 1) % 4,
      color: colors[[6, 2, 4, 7, 3, 5, 8][i]],
      accent: colors[i % 2 ? 0 : 9],
      pattern: i % 4,
    },
  }))
}

// One set of inked vector parts for the hangar, lobby and rasterized race sprites.
// Local origin is the centre of mass and the nose points along the positive X axis.
const wings = [
  'M-59-15 -68-54 -49-54 28-19 36-8Z',
  'M-47-12 -77-45 -33-41 29-26 54-19 21-8Z',
  'M-54-10 -43-28 -62-53 -29-61 1-47 25-24 30-7Z',
  'M-60-11 -72-41 -58-53 8-41 47-22 51-10Z',
]
const fins = [
  'M-63-31 -77-57 -63-58 -25-31Z',
  'M-67-33 -75-44 27-27 38-22 -35-27Z',
  'M-41-37 -55-57 -31-60 -4-46 -29-47Z',
  'M-63-32 -71-44 -53-50 8-39 -19-33Z',
]
const noses = [
  'M-47-16 -21-24 17-19 77-4 80 0H-50Z',
  'M-47-14 -22-20 33-13 84-3 85 0H-49Z',
  'M-48-17 -7-31 30-23 63-9 70 0H-48Z',
  'M-46-21 13-25 64-12 73-5 73 0H-48Z',
]

export function shipArt(skin) {
  const { hull: h, color: body, accent, pattern, insignia } = validSkin(skin) ? skin : defaultSkin
  const decal = [
    'M-42-13 -14-19 9-17 -27-9 -37-3H-47Z',
    'M-32-17 -25-18 -36-2H-44ZM-18-18 -11-17 -21-4H-29Z',
    'M-41-13 -35-15 -19-7 -24 0H-36L-30-6Z',
    'M-41-9H-31L-34-6H-44Z',
  ][pattern]
  const half = `
    <path fill="#314663" d="M-61 0V-21L-35-32 2-20 30 0"/>
    <path fill="${body}" d="${wings[h]}"/>
    <path fill="${accent}" stroke="none" d="M-46-41 -13-28 -30-24 -54-32Z"/>
    <path fill="#15203a" opacity=".34" stroke="none" d="M-43-17 -53-30 -11-26 12-16Z"/>
    <path fill="${accent}" d="${fins[h]}"/>
    <path fill="#263652" d="M-65-28H-31L-13-17 -28-7H-65Z"/>
    <path fill="${body}" d="M-59-26H-28L-9-19 -17-13H-59Z"/>
    <path stroke="none" fill="#0a1428" d="M-53-23H-34L-30-21H-53ZM-53-20H-36L-34-18H-53Z"/>
    <path fill="#77f2ff" d="M-67-24H-61V-10H-67Z"/>
    <path fill="#fff" stroke="none" d="M-67-21H-64V-12H-67Z"/>
    <path fill="${body}" d="${noses[h]}"/>
    <path fill="${accent}" stroke="none" d="${decal}"/>
    <path fill="#0b1833" stroke="none" opacity=".2" d="M-45-2 -13-10 9-14 50-7 69 0H-48Z"/>
    <path stroke="none" fill="${accent}" d="M26-10 60-5 71 0H28L18-4Z"/>
    <path d="M-35-4 -25-6M34-10 42-9" stroke-width="1.4"/>
    <path d="M-42-16 -30-19 -17-18M-53-30 -37-29" stroke="#fff" opacity=".7" stroke-width="1.6"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-94 -71 188 142" fill="none" stroke="#071329" stroke-width="2.3" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
    ${half}<g transform="scale(1,-1)">${half}</g>
    <path fill="#283d60" fill-opacity=".21" stroke="none" d="M-45 0H72L20 14 -22 21 -54 26 -49 15Z"/>
    <path fill="#283655" d="M-23 0 -8-12 14-12 34-5 38 0 34 5 14 12 -8 12Z"/>
    <path fill="#0d203e" d="M-15 0 -5-9 10-9 25-4 29 0 24 6 9 9 -5 9Z"/>
    <path stroke="none" fill="#51c7f5" d="M-11 0 -4-7H10L23-3 2-4Z"/>
    <path stroke="none" fill="#fff8e6" d="M-8-2 -4-7H9Z"/>
    <path d="M3-8 -2 0 3 8M-51 0H-31" stroke-width="3"/>
    <path stroke="#fff" opacity=".65" stroke-width="1.6" d="M39-2 61-2"/>
    ${
      insignia
        ? `<g transform="translate(-38 0) rotate(90) scale(2) translate(-4 -4)" stroke="none">
      <rect x="-1.25" y="-1.25" width="10.5" height="10.5" rx="1.8" fill="#071329" stroke="${accent}" stroke-width=".65"/>
      <path class="ship-insignia" d="${insigniaPath(insignia)}" fill="#fff3df"/></g>`
        : ''
    }
  </svg>`
}

export function sprite(skin) {
  const img = new Image(376, 284)
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(shipArt(skin))
  return img
}
