import { expect, test } from 'claude-code/testing'

import { CODEX_DIAG_REL, CODEX_PATH_REL, CODEX_RPC, CODEX_SCRIPT, askCodex, codexArgv, findReply, parseCodexLimits, parseCodexSaved, probeCodexWith, windowLabel } from '../hooks/codex'
import type { CodexChild, CodexIo } from '../hooks/codex'
import { codexMeterText, meterLayout, meterText } from '../hooks/panel'
import { FIND_BIN_SH } from '../hooks/findbin'
import { USAGE_EVERY } from '../hooks/usage'

const HOME = '/home/u'
const FILE = `${HOME}/.claude-progress/.state/codex-usage.json`
const LOCK = `${HOME}/.claude-progress/.state/codex-usage.probe`
const DIAG = `${HOME}/.claude-progress/.state/codex-probe.json`
const NOW = 1800000000000

// What codex app-server answered on Dec 19 (account id left out), and a 5-hour plan's two windows.
const LIMITS = { rateLimits: { limitId: 'codex', primary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1798048917 }, secondary: null, credits: { hasCredits: false, unlimited: false, balance: null }, planType: 'self_serve_business_prolite' } }
const TWO = { rateLimits: { primary: { usedPercent: 42.4, windowDurationMins: 300, resetsAt: 1798000000 }, secondary: { usedPercent: 17, windowDurationMins: 10080, resetsAt: 1798048917 }, planType: 'plus' } }
const REPLY = (result: unknown) => [
  JSON.stringify({ id: 1, result: { userAgent: 'codex' } }),
  JSON.stringify({ method: 'remoteControl/status/changed', params: {} }),
  JSON.stringify({ id: 2, result }),
  JSON.stringify({ method: 'account/updated', params: {} }),
].join('\n') + '\n'

test('findReply: the id 2 reply among other lines, null for an error, undefined while it has not come', () => {
  expect(findReply(REPLY(LIMITS))).toEqual(LIMITS)
  expect(findReply(JSON.stringify({ id: 1, result: {} }))).toBeUndefined()
  expect(findReply('not json\n{"id":2,"error":{"code":-32600,"message":"not logged in"}}')).toBeNull()
})

test('parseCodexLimits: the longest window is the meter, a 5-hour one is kept as five, junk gives null', () => {
  expect(parseCodexLimits(LIMITS)).toEqual({ pct: 1, mins: 10080, resetsAt: 1798048917, plan: 'self_serve_business_prolite' })
  expect(parseCodexLimits(TWO)).toEqual({ pct: 17, mins: 10080, five: 42, resetsAt: 1798048917, plan: 'plus' })
  expect(parseCodexLimits({ rateLimits: { primary: { usedPercent: 250, windowDurationMins: 300 }, planType: '<b>' } })).toEqual({ pct: 100, mins: 300 })
  expect(parseCodexLimits({ rateLimits: { primary: null, secondary: null } })).toBeNull()
  expect(parseCodexLimits(null)).toBeNull()
  expect(parseCodexLimits({})).toBeNull()
  expect(parseCodexSaved('{"pct":3}')).toBeNull()
  expect(parseCodexSaved('{"pct":3,"at":1}')).toEqual({ pct: 3, at: 1 })
})

test('windowLabel and codexMeterText: 7d or 5h from the window, same look as the Claude meter', () => {
  expect(windowLabel(10080)).toBe('7d')
  expect(windowLabel(300)).toBe('5h')
  expect(windowLabel(undefined)).toBe('7d')
  expect(windowLabel(90)).toBe('90m')
  expect(codexMeterText(1, 10080, '')).toBe('Codex 1% ───── 7d')
  expect(codexMeterText(60, 300, 'as of 07:38')).toBe('Codex 60% ━━━── 5h · as of 07:38')
  expect(codexMeterText(60, 300, 'as of 07:38').match(/[;—]/)).toBeNull()
})

test('meterLayout: both on the tab row when they fit, else one line above, else a line each', () => {
  const team = meterText('Team', 32, '').length
  const codex = codexMeterText(1, 10080, '').length
  const both = team + 3 + codex
  expect(meterLayout(24, [team, codex], 24 + 2 + both)).toBe('inline')
  expect(meterLayout(24, [team, codex], 24 + 1 + both)).toBe('line')
  expect(meterLayout(24, [team, codex], both)).toBe('line')
  expect(meterLayout(24, [team, codex], both - 1)).toBe('lines')
  // One meter alone keeps the old rule.
  expect(meterLayout(24, [codex], 24 + 2 + codex)).toBe('inline')
  expect(meterLayout(24, [codex], 10)).toBe('line')
})

test('CODEX_SCRIPT and CODEX_RPC: finds codex, becomes it, three lines with the read as id 2', () => {
  // Found with the shared lookup (tests/findbin_test.py runs it), the saved path and outcome files as $1 and $2.
  expect(CODEX_SCRIPT.startsWith(FIND_BIN_SH)).toBe(true)
  expect(CODEX_SCRIPT).toContain('pb_need codex "$1" "$2"')
  expect(CODEX_SCRIPT.endsWith('exec "$b" app-server 2>/dev/null')).toBe(true)
  expect(codexArgv(HOME)).toEqual(['/bin/sh', '-c', CODEX_SCRIPT, 'sh', `${HOME}/${CODEX_PATH_REL}`, DIAG])
  const lines = CODEX_RPC.trimEnd().split('\n').map(l => JSON.parse(l))
  expect(lines.map(l => l.method)).toEqual(['initialize', 'initialized', 'account/rateLimits/read'])
  expect(lines[2].id).toBe(2)
  expect(CODEX_RPC.endsWith('\n')).toBe(true)
})

/** A fake codex app-server: answers in `pieces` once the lines are sent, then exits or stays silent. */
function fakeChild(pieces: string[], o: { hang?: boolean } = {}) {
  const sent: string[] = []
  let closed = false
  const queue = [...pieces]
  const child: CodexChild = {
    send: async t => { sent.push(t) },
    read: async () => {
      const t = queue.shift()
      if (t !== undefined) return { text: t }
      if (o.hang) return new Promise(() => undefined)
      return { exit: true }
    },
    close: async () => { closed = true },
  }
  return { child, sent, isClosed: () => closed }
}
const quick = { sleep: (ms: number) => new Promise<void>(r => (ms < 1000 ? r() : undefined)) }
const never = { sleep: () => new Promise<void>(() => undefined) }

test('askCodex: sends the three lines, joins a reply split across pieces, stops at id 2', async () => {
  const text = REPLY(LIMITS)
  const cut = text.indexOf('"id":2') + 10
  const f = fakeChild([text.slice(0, cut), text.slice(cut)])
  expect(await askCodex(f.child, never)).toEqual(LIMITS)
  expect(f.sent).toEqual([CODEX_RPC])
})

test('askCodex: an exit (no codex, logged out) or a silent child past the time gives null', async () => {
  expect(await askCodex(fakeChild([]).child, never)).toBeNull()
  expect(await askCodex(fakeChild([JSON.stringify({ id: 1, result: {} }) + '\n'], { hang: true }).child, quick, 5)).toBeNull()
})

/** A fake machine: files, the lock folder's time, and the codex child the probe opens. */
function world(files: Record<string, string>, o: { pieces?: string[]; lockAt?: number; noCodex?: boolean }) {
  const ran: string[][] = []
  const opened: string[][] = []
  const dirs = new Map<string, number>()
  if (o.lockAt !== undefined) dirs.set(LOCK, o.lockAt)
  let kid: ReturnType<typeof fakeChild> | null = null
  const io: CodexIo = {
    now: async () => NOW,
    read: async p => { const t = files[p]; if (t === undefined) throw new Error('ENOENT'); return t },
    write: async (p, t) => { files[p] = t },
    mtime: async p => { const m = dirs.get(p); if (m === undefined) throw new Error('ENOENT'); return m },
    run: async argv => {
      ran.push(argv)
      let exitCode = 0
      if (argv[0] === 'mkdir' && argv[1] === LOCK) { if (dirs.has(LOCK)) exitCode = 1; else dirs.set(LOCK, NOW) }
      if (argv[0] === 'rmdir') dirs.delete(argv[1]!)
      return { exitCode }
    },
    open: async argv => {
      opened.push(argv)
      kid = fakeChild(o.noCodex ? [] : (o.pieces ?? [REPLY(LIMITS)]))
      return kid.child
    },
    sleep: () => new Promise<void>(() => undefined),
  }
  return { io, ran, opened, closed: () => kid?.isClosed() ?? false }
}

test('probeCodexWith: a stale reading is replaced, the child is ended, a fresh one runs nothing', async () => {
  const files: Record<string, string> = { [FILE]: JSON.stringify({ pct: 9, at: NOW - 3 * 3_600_000 }) }
  const w = world(files, {})
  expect(await probeCodexWith(w.io, HOME)).toBe(true)
  expect(JSON.parse(files[FILE]!)).toEqual({ pct: 1, mins: 10080, resetsAt: 1798048917, plan: 'self_serve_business_prolite', at: NOW })
  expect(w.opened).toEqual([codexArgv(HOME)])
  expect(JSON.parse(files[DIAG]!)).toEqual({ at: NOW, ok: true })
  expect(w.closed()).toBe(true)
  const again = world(files, {})
  expect(await probeCodexWith(again.io, HOME)).toBe(false)
  expect(again.opened.length + again.ran.length).toBe(0)
})

test('probeCodexWith: another session probing in the last 30 min runs nothing, an older lock is taken over', async () => {
  const files: Record<string, string> = {}
  const a = world(files, { lockAt: NOW - 5 * 60_000 })
  expect(await probeCodexWith(a.io, HOME)).toBe(false)
  expect(a.opened.length).toBe(0)
  expect(files[FILE]).toBeUndefined()
  const b = world(files, { lockAt: NOW - USAGE_EVERY - 1 })
  expect(await probeCodexWith(b.io, HOME)).toBe(true)
  expect(JSON.parse(files[FILE]!).pct).toBe(1)
})

test('probeCodexWith: no codex, logged out or an error reply keeps the old reading and says nothing', async () => {
  const old = JSON.stringify({ pct: 9, at: NOW - 3 * 3_600_000 })
  const files: Record<string, string> = { [FILE]: old }
  const gone = world(files, { noCodex: true })
  expect(await probeCodexWith(gone.io, HOME)).toBe(false)
  expect(files[FILE]).toBe(old)
  expect(gone.closed()).toBe(true)
  // The lock holds, so the next 30 minutes start no codex.
  expect(await probeCodexWith(world(files, { lockAt: NOW }).io, HOME)).toBe(false)
  const err = world(files, { pieces: ['{"id":2,"error":{"code":-1,"message":"not logged in"}}\n'] })
  expect(await probeCodexWith(err.io, HOME)).toBe(false)
  expect(files[FILE]).toBe(old)
  const none = world(files, { pieces: [REPLY({ rateLimits: { primary: null, secondary: null } })] })
  expect(await probeCodexWith(none.io, HOME)).toBe(false)
  expect(files[FILE]).toBe(old)
})

test('probeCodexWith: each failure leaves its reason in codex-probe.json, the shell\'s "codex not found" is kept', async () => {
  const old = JSON.stringify({ pct: 9, at: NOW - 3 * 3_600_000 })
  const files: Record<string, string> = { [FILE]: old }
  expect(await probeCodexWith(world(files, { noCodex: true }).io, HOME)).toBe(false)
  expect(JSON.parse(files[DIAG]!).error).toMatch(/^no reply/)
  delete files[DIAG]
  expect(await probeCodexWith(world(files, { pieces: [REPLY({ rateLimits: { primary: null, secondary: null } })] }).io, HOME)).toBe(false)
  expect(JSON.parse(files[DIAG]!)).toEqual({ at: NOW, error: 'no usable window (not logged in, or an API key login)' })
  // The shell found no codex and said so during this probe (with the PATH it searched): that reason stays.
  const notFound = JSON.stringify({ at: NOW, error: 'codex not found', path: '/usr/bin:/bin' })
  const w = world(files, { noCodex: true })
  const open = w.io.open
  w.io.open = async argv => { files[argv[5]!] = notFound; return open(argv) }
  expect(await probeCodexWith(w.io, HOME)).toBe(false)
  expect(files[DIAG]).toBe(notFound)
  // An old "not found" from an earlier probe is replaced by this one's reason.
  files[DIAG] = JSON.stringify({ at: NOW - 3_600_000, error: 'codex not found', path: '/usr/bin' })
  expect(await probeCodexWith(world(files, { noCodex: true }).io, HOME)).toBe(false)
  expect(JSON.parse(files[DIAG]!).error).toMatch(/^no reply/)
  expect(files[FILE]).toBe(old)
  expect(`${HOME}/${CODEX_DIAG_REL}`).toBe(DIAG)
})
