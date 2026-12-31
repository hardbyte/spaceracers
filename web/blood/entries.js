// Each of these captains was submitted independently. Display text is editorial.
// The full identifier is the requested CLI model, including effort where applicable.
export const entries = [
  {
    id: 'astra',
    label: 'Astra 6.3',
    short: 'Astra',
    model: 'gpt-6.3-astra',
    provider: 'OpenAI',
    color: '#ff833d',
    hull: 0,
    strategy:
      'Astra shifts from points per trip to the value of one last delivery. A ship already close to a target gets an extra reason to stay.',
  },
  {
    id: 'sol',
    label: 'Sol 6.2',
    short: 'Sol',
    model: 'gpt-6.2-sol',
    provider: 'OpenAI',
    color: '#45d6f5',
    hull: 1,
    strategy:
      'Sol estimates the chances of beating a rival and getting home on time. It trusts rivals’ orders less when a core is still recharging.',
  },
  {
    id: 'terra',
    label: 'Terra 6.1',
    short: 'Terra',
    model: 'gpt-6.1-terra',
    provider: 'OpenAI',
    color: '#b9ec5f',
    hull: 2,
    strategy:
      'Terra adds four seconds to the cost of a trip. It discounts crowded signals and stops bidding when less than a second of safety margin remains.',
  },
  {
    id: 'luna',
    label: 'Luna',
    short: 'Luna',
    model: 'gpt-6-luna',
    provider: 'OpenAI',
    color: '#dcadff',
    hull: 3,
    strategy:
      'Luna budgets a full recharge if a rival is already on course to collect first. It permits boost whenever the ship has charge.',
    correction:
      'Blood removed the old “let mut” syntax. We changed it to “let” in the score declaration. All calculations are unchanged.',
  },
  {
    id: 'opus55',
    label: 'Opus 5.5',
    short: 'Opus',
    model: 'claude-opus-5-5-medium',
    provider: 'Anthropic',
    color: '#ff8093',
    hull: 2,
    strategy:
      'Opus holds back two seconds plus an eighth of the projected trip for delays. It always permits boost and gives extra weight to core value in the final 30 seconds.',
  },
  {
    id: 'neon',
    label: 'Gemini 4 Neon',
    short: 'Neon',
    model: 'gemini-4-neon-medium',
    provider: 'Google',
    color: '#ffce4d',
    hull: 1,
    strategy:
      'Neon estimates the time left after banking and the risk of a contested pickup. Even when a delivery is out of reach, it may deny a rival the core.',
  },
  {
    id: 'carbon',
    label: 'Gemini 4 Carbon',
    short: 'Carbon',
    model: 'gemini-4-carbon-medium',
    provider: 'Google',
    color: '#76ebd4',
    hull: 0,
    strategy:
      'Carbon estimates how soon a ship could divert if beaten to a pickup. It values the time saved for the next trip and discounts long waits at a recharging signal.',
  },
]
