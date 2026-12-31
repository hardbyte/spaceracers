import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import sharp from 'sharp'

// Run from the repository root after placing the archived collision masks in
// output/retreat. The original artwork and the mask decoder are only needed for import.
const directory = process.argv[2] ?? 'output/retreat'
const maps = [
  {
    id: 'sydney',
    name: 'Sydney Harbour',
    skin: 'sydney.svg',
    mask: 'spacerace-sydney.png',
    sha256: '15e6c932d0cbed0f5004dbd9462d9ef8ca68b659a3091c4a00fdeb350242b6d2',
  },
  {
    id: 'swish',
    name: 'Swish',
    skin: 'testmap_skin.png',
    mask: 'swish.png',
    sha256: '8808aaad005a1b54b6d750e04e80a7a812eebf9239a8533b790760be48e0b8ca',
  },
]

const tolerance = 2.25
const maximumWallPoints = 128

async function readMask(course) {
  const png = await readFile(join(directory, course.mask))
  const checksum = createHash('sha256').update(png).digest('hex')
  if (checksum !== course.sha256) throw new Error(`Unexpected source for ${course.mask}`)
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.channels !== 3) throw new Error('Expected an RGB collision mask')
  const { width, height } = info
  const track = new Uint8Array(width * height)
  const start = new Uint8Array(track.length)
  const finish = new Uint8Array(track.length)
  for (let i = 0; i < track.length; i++) {
    const [red, green, blue] = data.subarray(i * 3, i * 3 + 3)
    // Follow the original map builder's RGB checks, including antialiased pixels.
    track[i] = (red | green | blue) !== 0
    start[i] = red !== 255 && green === 255 && blue !== 255
    finish[i] = red === 255 && green !== 255 && blue !== 255
  }
  return { width, height, track, start, finish }
}

function trace(grid, width, height) {
  const stride = width + 1
  const directions = [1, stride, -1, -stride]
  const edges = new Map()
  const add = (vertex, direction) => {
    edges.set(vertex, (edges.get(vertex) ?? 0) | (1 << direction))
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      if (!grid[index]) continue
      const corner = y * stride + x
      // Each boundary edge has the selected pixel on its right.
      if (y === 0 || !grid[index - width]) add(corner, 0)
      if (x === width - 1 || !grid[index + 1]) add(corner + 1, 1)
      if (y === height - 1 || !grid[index + width]) add(corner + stride + 1, 2)
      if (x === 0 || !grid[index - 1]) add(corner + stride, 3)
    }
  }
  const rings = []
  while (edges.size) {
    const origin = edges.keys().next().value
    let vertex = origin
    let direction = directions.findIndex((_, side) => edges.get(origin) & (1 << side))
    const ring = []
    do {
      ring.push([vertex % stride, Math.floor(vertex / stride)])
      const remaining = edges.get(vertex) & ~(1 << direction)
      if (remaining) edges.set(vertex, remaining)
      else edges.delete(vertex)
      vertex += directions[direction]
      const outgoing = edges.get(vertex)
      // A right turn keeps diagonally touching regions separate.
      direction = [(direction + 1) % 4, direction, (direction + 3) % 4].find((side) => outgoing & (1 << side))
    } while (vertex !== origin)
    rings.push(ring)
  }
  return rings
}

function area(points) {
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i]
    const [nextX, nextY] = points[(i + 1) % points.length]
    sum += x * nextY - y * nextX
  }
  return sum / 2
}

function distanceSquared([x, y], [aX, aY], [bX, bY]) {
  const dx = bX - aX
  const dy = bY - aY
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared ? Math.max(0, Math.min(1, ((x - aX) * dx + (y - aY) * dy) / lengthSquared)) : 0
  return (x - aX - dx * t) ** 2 + (y - aY - dy * t) ** 2
}

// Retain the contour endpoints and bound the geometric error of each simplified segment.
function simplify(points) {
  const keep = new Uint8Array(points.length)
  const last = points.length - 1
  keep[0] = keep[last] = 1
  const pending = [[0, last]]
  while (pending.length) {
    const [first, end] = pending.pop()
    let greatest = tolerance ** 2
    let split = -1
    for (let i = first + 1; i < end; i++) {
      const distance = distanceSquared(points[i], points[first], points[end])
      if (distance > greatest) {
        greatest = distance
        split = i
      }
    }
    if (split !== -1) {
      keep[split] = 1
      pending.push([first, split], [split, end])
    }
  }
  return points.filter((_, index) => keep[index])
}

function splitVertical(ring) {
  const top = ring.reduce((best, point, index) => (point[1] < ring[best][1] ? index : best), 0)
  const bottom = ring.reduce((best, point, index) => (point[1] > ring[best][1] ? index : best), 0)
  const chain = (first, end) => {
    const points = []
    for (let i = first; i !== end; i = (i + 1) % ring.length) points.push(ring[i])
    points.push(ring[end])
    return simplify(points)
  }
  return [chain(top, bottom), chain(bottom, top)]
}

function simplifyRing(ring) {
  return splitVertical(ring).flatMap((chain) => chain.slice(0, -1))
}

function contains(ring, [x, y]) {
  let inside = false
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i]
    const [bx, by] = ring[(i + 1) % ring.length]
    if (ay > y !== by > y && x < ax + ((bx - ax) * (y - ay)) / (by - ay)) {
      inside = !inside
    }
  }
  return inside
}

// Clipping a concave wall can produce multiple polygons. Connect the edge
// crossings in sorted pairs, then walk the resulting separate boundaries.
function clip(ring, axis, limit, keepLow) {
  const other = 1 - axis
  const next = new Map()
  const crossings = []
  const inside = (point) => (keepLow ? point[axis] < limit : point[axis] > limit)
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    const keepA = inside(a)
    const keepB = inside(b)
    if (keepA && keepB) {
      next.set(a, b)
    } else if (keepA !== keepB) {
      const intersection = []
      intersection[axis] = limit
      intersection[other] = a[other] + ((b[other] - a[other]) * (limit - a[axis])) / (b[axis] - a[axis])
      crossings.push({ intersection, exit: keepA })
      if (keepA) next.set(a, intersection)
      else next.set(intersection, b)
    }
  }
  crossings.sort((a, b) => a.intersection[other] - b.intersection[other])
  for (let i = 0; i < crossings.length; i += 2) {
    const a = crossings[i]
    const b = crossings[i + 1]
    if (a.exit === b.exit) throw new Error('Contour intersects itself at a wall partition')
    if (a.exit) next.set(a.intersection, b.intersection)
    else next.set(b.intersection, a.intersection)
  }

  const pieces = []
  while (next.size) {
    const origin = next.keys().next().value
    let point = origin
    const piece = []
    do {
      piece.push(point)
      const previous = point
      point = next.get(point)
      next.delete(previous)
    } while (point !== origin)
    pieces.push(piece)
  }
  return pieces
}

function partition(ring) {
  if (ring.length <= maximumWallPoints) return [ring]
  const coordinates = ring.map((point) => point[1]).sort((a, b) => a - b)
  const limit = Math.floor(coordinates[Math.floor(coordinates.length / 2)]) + 0.5
  const pieces = [true, false].flatMap((low) => clip(ring, 1, limit, low))
  if (pieces.some((piece) => piece.length >= ring.length)) throw new Error('Wall partition did not converge')
  return pieces.flatMap(partition)
}

function getLayout(track, width, height) {
  const rings = trace(track, width, height).sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)))
  const [main, ...smaller] = rings
  const [right, left] = splitVertical(main)
  const padding = 16
  // Cut the outside of the main course into two solid polygons. The connecting
  // edges continue beyond the playfield, so they never cross the passage.
  const close = (chain, x, firstY, lastY) => [
    ...chain,
    [chain.at(-1)[0], lastY],
    [x, lastY],
    [x, firstY],
    [chain[0][0], firstY],
  ]
  const islands = smaller.filter((ring) => area(ring) < -2 && contains(main, ring[0])).map(simplifyRing)
  const walls = [
    close(right, width + padding, -padding, height + padding),
    close(left, -padding, height + padding, -padding),
    ...islands,
  ]
    .flatMap(partition)
    .filter((wall) => wall.length >= 3 && Math.abs(area(wall)) > 2)
    .map((wall) => wall.map((point) => point.map((value) => Number(value.toFixed(3)))))
  // Keep the uncut outline for the chart. Drawing each wall partition
  // separately would show seams across the mainland.
  return { walls, outline: [right.concat(left), ...islands] }
}

function object(points, id, kind) {
  const classAttribute = kind ? ` name="${kind}" type="${kind}"` : ''
  const coordinates = points.map((point) => point.join(',')).join(' ')
  return `  <object id="${id}"${classAttribute} x="0" y="0">\n   <polygon points="${coordinates}"/>\n  </object>`
}

for (const course of maps) {
  const { width, height, track, start, finish } = await readMask(course)
  const { walls, outline } = getLayout(track, width, height)
  if (course.id === 'sydney') {
    const chart = 'web/classic-assets/sydney.svg'
    const source = await readFile(chart, 'utf8')
    const coast = outline.map((ring) => 'M' + ring.map((p) => p.join(',')).join(' ') + 'Z').join('')
    const marker = /<path id="water" d="[^"]*"/
    if (!marker.test(source)) throw new Error('Sydney chart has no water outline')
    await writeFile(chart, source.replace(marker, '<path id="water" d="' + coast + '"'))
  }
  const largestRegion = (grid) =>
    simplifyRing(trace(grid, width, height).sort((a, b) => area(b) - area(a))[0])
  const startZone = largestRegion(start)
  const finishZone = largestRegion(finish)
  const objects = [
    ...walls.map((wall, i) => object(wall, i + 1)),
    object(startZone, walls.length + 1, 'start'),
    object(finishZone, walls.length + 2, 'finish'),
  ]
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Imported from the original SpaceRace collision mask. See NOTICES.txt. -->
<map version="1.8" tiledversion="1.8.2" orientation="orthogonal" renderorder="right-down" width="${width}" height="${height}" tilewidth="1" tileheight="1" infinite="0" nextlayerid="2" nextobjectid="${objects.length + 1}">
 <properties>
  <property name="name" value="${course.name}"/>
  <property name="skin" value="${course.skin}"/>
  <property name="ship" value="spaceship.png"/>
 </properties>
 <objectgroup id="1" name="Collision and race zones">
${objects.join('\n')}
 </objectgroup>
</map>
`
  await writeFile(`web/classic-assets/maps/${course.id}.tmx`, xml)
  console.log(
    `${course.name}: ${walls.length} walls, ${walls.reduce((sum, wall) => sum + wall.length, 0)} wall points`,
  )
}
