import { Round } from './competition.js'

export function freezeArena(map) {
  const round = new Round(map)
  try {
    const { walls } = round.observe()
    return {
      ...round.map,
      walls: round.map.walls.map((wall, index) => ({ ...wall, ...walls[index], travel: [0, 0] })),
    }
  } finally {
    round.free()
  }
}
