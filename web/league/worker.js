import init from '../pkg/engine.js'
import { practiceCaptain } from '../arena/captains.js'
import { playRound, replaySalvage } from '../arena/competition.js'
import { selectorMatch } from '../arena/selector-match.js'
import { practiceDuel, replayDuel } from './replays.js'
import { checkChallengeRound, verifyChallenge } from '../blood/challenge.js'
import { loadCaptain } from '../blood/runtime.js'

async function run(task, input) {
  switch (task) {
    case 'challengeFile': {
      const data = verifyChallenge(JSON.parse(input))
      const total = 2 * data.moving.matches.reduce((n, match) => n + match.rounds.length, 0)
      let done = 0
      self.postMessage({ progress: { done, total } })
      const crews = await Promise.all(data.models.map(([id]) => loadCaptain(id)))
      for (const { arenas, matches } of [data.moving, data.frozen]) {
        for (const [i, match] of matches.entries()) {
          for (const round of match.rounds) checkChallengeRound(round, [crews[i], {}], arenas[round.arena])
          done += match.rounds.length
          self.postMessage({ progress: { done, total } })
        }
      }
      return data
    }
    case 'arenaPractice': {
      const { map, ids } = input
      const crews = await Promise.all(ids.map(practiceCaptain))
      return { map, rounds: [0, 1].map((swap) => playRound(map, crews, swap, true)) }
    }
    case 'arenaChoices': {
      const opponent = await practiceCaptain(input.id)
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
