import init from '../pkg/engine.js'
import { captains } from '../arena/captains.js'
import { playRound, replaySalvage } from '../arena/competition.js'
import { selectorMatch } from '../arena/selector-match.js'
import { practiceDuel, replayDuel } from './replays.js'

async function run(task, input) {
  switch (task) {
    case 'arenaPractice': {
      const { map, ids } = input
      const crews = ids.map((id) => captains.find((c) => c.id === id))
      return { map, rounds: [0, 1].map((swap) => playRound(map, crews, swap, true)) }
    }
    case 'arenaChoices': {
      const opponent = captains.find((c) => c.id === input.id)
      const record = await selectorMatch(input.map, opponent)
      return replaySalvage(JSON.stringify(record))
    }
    case 'arenaFile':
      return replaySalvage(input)
    case 'circuitPractice':
      return practiceDuel(input.track, input.policies)
    case 'circuitFile':
      return replayDuel(input)
    default:
      throw new Error('Unknown practice mode.')
  }
}

self.onmessage = async ({ data: { task, input } }) => {
  try {
    await init()
    self.postMessage({ result: await run(task, input) })
  } catch (error) {
    self.postMessage({ error: error.message || String(error) })
  }
}
