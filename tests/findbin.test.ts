import { expect, test } from 'claude-code/testing'
import type { EngineInterface } from 'claude-code'

import { CLAUDE_WRAP_SH, runClaude } from '../hooks/connectors'
import { FIND_BIN_SH } from '../hooks/findbin'
import { CLAUDE_PATH_REL } from '../hooks/usage'

// The shell lookup itself is run for real by tests/findbin_test.py. These cover how the Connectors check uses it.
const HOME = '/home/u'
const OPTS = { cwd: HOME, timeoutMs: 90_000 }

function fake(direct: 'ok' | 'missing' | 'throws') {
  const ran: string[][] = []
  const $ = {
    process: {
      run: async (argv: string[]) => {
        ran.push(argv)
        if (argv[0] === 'claude') {
          if (direct === 'throws') throw new Error('spawn claude ENOENT')
          if (direct === 'missing') return { exitCode: 127, stdout: '', stderr: '' }
        }
        return { exitCode: 0, stdout: argv[0] === 'claude' ? 'direct' : 'found', stderr: '' }
      },
    },
  } as unknown as EngineInterface
  return { $, ran }
}

test('runClaude: claude on the PATH runs directly, nothing else', async () => {
  const f = fake('ok')
  expect((await runClaude(f.$, HOME, ['mcp', 'list'], OPTS)).stdout).toBe('direct')
  expect(f.ran).toEqual([['claude', 'mcp', 'list']])
})

test('runClaude: claude missing from a short PATH is found by the shared lookup, with the args kept', async () => {
  for (const how of ['missing', 'throws'] as const) {
    const f = fake(how)
    expect((await runClaude(f.$, HOME, ['auth', 'status', '--json'], OPTS)).stdout).toBe('found')
    expect(f.ran[1]).toEqual(['/bin/sh', '-c', CLAUDE_WRAP_SH, 'sh', `${HOME}/${CLAUDE_PATH_REL}`, 'auth', 'status', '--json'])
  }
  expect(CLAUDE_WRAP_SH.startsWith(FIND_BIN_SH)).toBe(true)
  expect(CLAUDE_WRAP_SH.endsWith('pb_need claude "$1" ""\nshift\nexec "$b" "$@"')).toBe(true)
})
