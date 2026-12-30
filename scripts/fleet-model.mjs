import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPlan } from '../web/arena/command.js'

function schema(signals) {
  const object = (properties) => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  })
  const triple = (items) => ({ type: 'array', minItems: 3, maxItems: 3, items })
  return object({
    radio: { type: 'string' },
    ships: triple(
      object({
        route: triple({ type: 'integer', minimum: 1, maximum: signals }),
        boost: { type: 'boolean' },
      }),
    ),
  })
}

export function parseModel(spec) {
  const match = /^(codex|claude):([a-z0-9][a-z0-9_.-]{0,79})$/i.exec(spec)
  if (!match) throw new Error('Use codex:MODEL or claude:MODEL for each captain.')
  return { provider: match[1].toLowerCase(), model: match[2] }
}

// Run the installed CLI as a fresh, noninteractive session outside the repo.
// Use its normal signed-in profile without forwarding API key variables.
function invoke(provider, args, prompt, cwd) {
  const pass = [
    'HOME',
    'PATH',
    'USER',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'SystemRoot',
    'WINDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'USERPROFILE',
    'TEMP',
    'TMP',
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
  ]
  const env = Object.fromEntries(pass.filter((key) => process.env[key]).map((key) => [key, process.env[key]]))
  return new Promise((resolve, reject) => {
    const child = execFile(
      provider,
      args,
      { cwd, env, timeout: 150_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const issue =
            error.code === 'ENOENT'
              ? 'CLI was not found'
              : error.killed
                ? 'invocation timed out or exceeded the output limit'
                : /login|authenticat|sign in|expired/i.test(stderr + stdout)
                  ? 'check your CLI sign-in'
                  : /limit|quota|usage/i.test(stderr + stdout)
                    ? 'check your usage limit'
                    : 'check CLI version, model access and login'
          reject(new Error(`${provider} failed (${issue}). No automatic retry.`))
        } else resolve({ stdout, stderr })
      },
    )
    child.stdin.on('error', () => {}) // Early CLI exit is reported by the callback.
    child.stdin.end(prompt)
  })
}

export async function requestPlan(spec, prompt, map) {
  const { provider, model } = parseModel(spec)
  const dir = await mkdtemp(join(tmpdir(), 'spaceracers-command-'))
  const shape = JSON.stringify(schema(map.nodes.length))
  try {
    if (provider === 'codex') {
      await writeFile(join(dir, 'shape.json'), shape)
      const { stderr } = await invoke(
        provider,
        [
          'exec',
          '--ephemeral',
          '--ignore-user-config',
          '--no-read-memories',
          '--no-subagents',
          '--web-search',
          'disabled',
          '--skip-git-repo-check',
          '--sandbox',
          'read-only',
          '--color',
          'never',
          '--model',
          model,
          '--effort',
          'low',
          '--output-schema',
          'shape.json',
          '--output-last-message',
          'orders.json',
          '-',
        ],
        prompt,
        dir,
      )
      const value = JSON.parse(await readFile(join(dir, 'orders.json'), 'utf8'))
      const tokens = /tokens used\s+([0-9,]+)/i.exec(stderr)?.[1]
      return { plan: checkPlan(value, map), tokens: tokens ? Number(tokens.replaceAll(',', '')) : undefined }
    }
    const { stdout } = await invoke(
      provider,
      [
        '--print',
        '--model',
        model,
        '--effort',
        'low',
        '--tools',
        '',
        '--disable-slash-commands',
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--output-format',
        'json',
        '--json-schema',
        shape,
      ],
      prompt,
      dir,
    )
    const result = JSON.parse(stdout)
    if (result.is_error || !result.structured_output)
      throw new Error('Claude returned no structured orders. Check model access and sign-in.')
    return { plan: checkPlan(result.structured_output, map) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
