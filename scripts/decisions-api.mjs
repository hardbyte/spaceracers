import { fieldObservation } from './observation.mjs'
import { checkTurn, modelID } from '../web/arena/selector.js'

const instructions = [
  'You captain three salvage ships. Choose one coordinated fleet plan for the next second. Maximize your banked points by full time.',
  'Empty ships pick up a core within 150 m. Carry one at a time. Bank within 360 m of home. Unbanked cargo scores zero. Each signal recharges in 14 s. Avoid racing a rival to a core you will lose.',
  'Pilots steer automatically, cruise up to 740 m/s and can boost to 980 m/s. Boost consumes 34% energy/s and otherwise recovers 17%/s.',
  'Use metres and seconds. Ship rows: [x,y,vx,vy,cargo,energyPercent,banked,previousSignalOrZero]. Signals: [number,x,y,points,readyIn]. Walls: [x1,y1,x2,y2,radius,dx,dy,period,phase]. They slide by (dx,dy) times sin(2π(elapsed/period+phase)).',
].join(' ')

export function decisionRequest({ map, state, team }, options) {
  return {
    model: modelID,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: instructions },
          { type: 'input_json', data: fieldObservation(map, state, team, 1) },
        ],
      },
    ],
    questions: [
      {
        name: 'fleet',
        type: 'choice',
        instructions:
          'Which plan gives the fleet the best chance of maximizing points? Orders are for ships 1, 2 and 3 in that order. S means signal.',
        choices: options.map(({ value, description, orders }) => ({
          value,
          description:
            description +
            ' Orders: ' +
            orders
              .map(
                ({ target, boost }) =>
                  (target === -1 ? 'Home' : 'S' + (target + 1)) + (boost ? ' with boost' : ''),
              )
              .join(', ') +
            '.',
        })),
      },
    ],
  }
}

export async function decide(request, options, apiKey, post = fetch) {
  if (!apiKey?.trim()) throw Error('A personal OPENAI_API_KEY is required for a live match.')
  const start = performance.now()
  // One attempt per budgeted turn. Never forward a key to a redirect, log a
  // provider error body, or silently replace a refusal with a local strategy.
  const response = await post('https://api.openai.com/v1/decisions', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (!response.ok) throw Error('Decisions API returned HTTP ' + response.status + '. No automatic retry.')
  const payload = await response.json()
  const answer = payload?.answers?.[0]
  if (answer?.type === 'refusal') throw Error('The Decisions API declined this choice.')
  if (payload?.answers?.length !== 1 || answer?.type !== 'choice' || answer.name !== 'fleet')
    throw Error('Expected one fleet choice from the Decisions API.')
  return checkTurn(
    options,
    {
      source: 'api',
      choice: answer.choice,
      confidence: answer.confidence,
      probabilities: answer.probabilities,
      latencyMs: Math.round(performance.now() - start),
      inputTokens: payload.usage?.input_tokens,
    },
    modelID,
  )
}
