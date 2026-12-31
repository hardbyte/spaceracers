import { parentPort, workerData } from 'node:worker_threads'
import { initEngine } from './duel.mjs'
import { playRound } from '../web/arena/competition.js'
import { captain } from '../web/blood/runtime.js'

try {
  await initEngine()
  const { map, sides } = workerData
  const rounds = [0, 1].map((swap) => {
    const crews = sides.map(({ name, bytes }) => {
      try {
        const { command } = captain(bytes)
        return {
          command(observation) {
            try {
              return command(observation)
            } catch (error) {
              throw new Error(
                `${name}, round ${swap + 1}, tick ${observation.state.tick}: ${error.message}`,
                {
                  cause: error,
                },
              )
            }
          },
        }
      } catch (error) {
        throw new Error(`${name}: ${error.message}`, { cause: error })
      }
    })
    return playRound(map, crews, swap)
  })
  parentPort.postMessage({ rounds })
} catch (error) {
  parentPort.postMessage({ error: error.message })
}
