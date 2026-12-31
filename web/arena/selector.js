import { choices } from './choices.js'

export const modelID = 'gpt-6-luna'
const probability = (n) => Number.isFinite(n) && n >= 0 && n <= 1
const integer = (n) => Number.isSafeInteger(n) && n >= 0

export function localTurn(options) {
  return {
    source: options.length === 1 ? 'forced' : 'offline',
    choice: options[0].value,
    confidence: null,
    probabilities: [],
    latencyMs: null,
    inputTokens: null,
  }
}

// A recording stores the decision, never arbitrary option text or provider metadata.
// Reconstruct the permitted alternatives from the exact snapshot during playback.
export function checkTurn(options, turn, model) {
  const source = options.length === 1 ? 'forced' : model === 'offline' ? 'offline' : 'api'
  const choice = options.find((o) => o.value === turn?.choice)
  if (!choice || source !== turn.source) throw Error('Unexpected fleet choice or source.')
  if (source !== 'api') {
    if (
      choice !== options[0] ||
      turn.confidence !== null ||
      turn.latencyMs !== null ||
      turn.inputTokens !== null ||
      !Array.isArray(turn.probabilities) ||
      turn.probabilities.length
    )
      throw Error('A local order cannot contain model results.')
    return localTurn(options)
  }
  const { confidence, probabilities, latencyMs, inputTokens } = turn
  if (!probability(confidence) || !integer(latencyMs) || !integer(inputTokens))
    throw Error('Invalid Decisions confidence, latency or token count.')
  if (!Array.isArray(probabilities) || probabilities.length !== options.length)
    throw Error('The decision must score every plan.')
  const scores = options.map(({ value }) => {
    const row = probabilities.find((p) => p?.value === value)
    if (!row || !probability(row.probability)) throw Error('Invalid plan probability.')
    return { value, probability: row.probability }
  })
  if (Math.abs(scores.reduce((n, p) => n + p.probability, 0) - 1) > 0.001)
    throw Error('The plan probabilities must sum to one.')
  return { source, choice: choice.value, confidence, probabilities: scores, latencyMs, inputTokens }
}

export function verifySelector(map, round) {
  if (round.selector === undefined) return
  const { model, version, turns } = round.selector ?? {}
  if (
    version !== 1 ||
    ![modelID, 'offline'].includes(model) ||
    round.briefings !== undefined ||
    !Array.isArray(turns) ||
    turns.length !== map.seconds
  )
    throw Error('Invalid fleet selector recording.')
  const team = round.swap
  round.selector = {
    version,
    model,
    turns: turns.map((raw, second) => {
      const options = choices({ team, map, state: round.frames[second * 10] })
      const turn = checkTurn(options, raw, model)
      const plan = options.find((o) => o.value === turn.choice)
      const orders = round.decisions[second][team]
      if (
        plan.orders.some(({ target, boost }, i) => orders[i].target !== target || orders[i].boost !== boost)
      )
        throw Error('The chosen plan differs from the ship orders.')
      return { ...turn, options }
    }),
  }
}
