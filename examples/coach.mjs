import { createInterface } from 'node:readline'

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { team, ships } = JSON.parse(line)
  const orders = ships
    .filter((ship) => ship.team === team)
    .sort((a, b) => a.index - b.index)
    .map((ship, index) => {
      const bend = Math.abs(ship.bend100)
      return {
        pace: bend < 0.18 ? 0.99 : 0.78,
        lane: ship.pad < 150 ? 0 : [-0.32, 0.04, 0.38][index],
        boost: bend < 0.14 && Math.abs(ship.heading) < 0.13 && ship.energy > 0.34 && ship.speed > 280,
        reset: false,
      }
    })
  process.stdout.write(`${JSON.stringify(orders)}\n`)
}
