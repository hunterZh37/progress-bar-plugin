// The Codex meter's own reading. It runs only while the usage meter is on (usageMeter) and codexMeter is not off.
// Every 30 minutes one session per machine starts `codex app-server`, asks it for the login's rate limits over
// JSON-RPC on stdio (initialize, initialized, account/rateLimits/read), reads lines until the reply to that last
// call, then ends the child. The call costs no model tokens. The result goes to .state/codex-usage.json, the file
// the panel reads. Codex is found even when the session's PATH lacks its folder (hooks/findbin.ts). No codex, not
// logged in, offline or a slow reply keeps the old reading and says nothing in the panel. The reason goes to
// .state/codex-probe.json instead, so a blank meter can be explained. The Codex login's files are never read.
import type { EngineInterface } from 'claude-code'

import { FIND_BIN_SH } from './findbin'
import { claimLock } from './lock'
import { probeDue } from './usage'

export const CODEX_FILE_REL = '.claude-progress/.state/codex-usage.json'
export const CODEX_LOCK_REL = '.claude-progress/.state/codex-usage.probe'
/** Where codex was last found, so the next probe skips the search. */
export const CODEX_PATH_REL = '.claude-progress/.state/codex-path'
/** The last probe's outcome: {"at","ok":true} or {"at","error"} (and the PATH when codex was not found). Never shown. */
export const CODEX_DIAG_REL = '.claude-progress/.state/codex-probe.json'
/** How long the whole exchange may take before the child is ended and the reading kept. */
export const CODEX_TIMEOUT = 20_000

/** pct: the main window's use (the longest one, a week on most plans). mins: that window's length. five: a 5-hour window's use. */
export type CodexReading = { pct: number; at: number; mins?: number; five?: number; resetsAt?: number; plan?: string }

// One shell that finds codex ($1 = the saved path file, $2 = the outcome file), then becomes it (exec), so ending
// the child ends codex. No codex: the outcome file says so and the shell exits 127. Its own stderr is dropped.
export const CODEX_SCRIPT = [
  FIND_BIN_SH,
  'pb_need codex "$1" "$2"',
  'cd "$HOME" 2>/dev/null || cd /',
  'exec "$b" app-server 2>/dev/null',
].join('\n')

/** The argv that starts the probe for the home folder h. */
export const codexArgv = (h: string) => ['/bin/sh', '-c', CODEX_SCRIPT, 'sh', `${h}/${CODEX_PATH_REL}`, `${h}/${CODEX_DIAG_REL}`]

/** The three JSON-RPC lines: the handshake, then the rate limits read. Its reply is the one with id 2. */
export const CODEX_RPC = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'progress-bar', version: '0.1' } } },
  { jsonrpc: '2.0', method: 'initialized' },
  { jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read' },
].map(m => JSON.stringify(m)).join('\n') + '\n'
export const CODEX_REPLY_ID = 2

/** The reply to the rate limits read among whole lines of output, or undefined while it has not come. */
export function findReply(text: string): unknown {
  for (const line of text.split('\n')) {
    if (!line.includes('"id"')) continue
    let m: { id?: unknown; result?: unknown; error?: unknown }
    try { m = JSON.parse(line) } catch { continue }
    if (m && m.id === CODEX_REPLY_ID) return m.error !== undefined ? null : (m.result ?? null)
  }
  return undefined
}

const pctOf = (v: unknown) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.round(Math.min(100, v)) : null)
const minsOf = (v: unknown) => (typeof v === 'number' && isFinite(v) && v > 0 ? Math.round(v) : null)

/** The reading from the reply's result, or null when it has no usable window (logged out, an API key login). */
export function parseCodexLimits(result: unknown): Omit<CodexReading, 'at'> | null {
  const rl = (result as { rateLimits?: unknown } | null)?.rateLimits as { primary?: unknown; secondary?: unknown; planType?: unknown } | null | undefined
  if (!rl || typeof rl !== 'object') return null
  type W = { pct: number; mins: number | null; resetsAt: number | null }
  const win = (w: unknown): W | null => {
    const o = w as { usedPercent?: unknown; windowDurationMins?: unknown; resetsAt?: unknown } | null
    const pct = pctOf(o?.usedPercent)
    if (!o || pct === null) return null
    const r = o.resetsAt
    return { pct, mins: minsOf(o.windowDurationMins), resetsAt: typeof r === 'number' && isFinite(r) && r > 0 ? Math.round(r) : null }
  }
  const ws = [win(rl.primary), win(rl.secondary)].filter((w): w is W => w !== null)
  if (!ws.length) return null
  // The main window is the longest (a week where there is one), like the Claude meter's 7d.
  const main = ws.reduce((a, w) => ((w.mins ?? 0) > (a.mins ?? 0) ? w : a))
  const short = ws.find(w => w !== main && w.mins !== null && w.mins <= 300)
  const t = typeof rl.planType === 'string' ? rl.planType.trim().toLowerCase() : ''
  const plan = /^[a-z][a-z0-9_ -]{0,39}$/.test(t) ? t : ''
  return {
    pct: main.pct,
    ...(main.mins !== null ? { mins: main.mins } : {}),
    ...(short ? { five: short.pct } : {}),
    ...(main.resetsAt !== null ? { resetsAt: main.resetsAt } : {}),
    ...(plan ? { plan } : {}),
  }
}

/** The window's label from its length: 10080 -> "7d", 300 -> "5h", none -> "7d". */
export function windowLabel(mins?: number): string {
  if (!mins || mins <= 0) return '7d'
  if (mins % 1440 === 0) return `${mins / 1440}d`
  if (mins % 60 === 0) return `${mins / 60}h`
  return `${mins}m`
}

/** The saved reading, or null. */
export function parseCodexSaved(text: string): CodexReading | null {
  try {
    const j = JSON.parse(text) as CodexReading
    return j && typeof j.pct === 'number' && typeof j.at === 'number' ? j : null
  } catch { return null }
}

/** A running `codex app-server`: what to send, the next piece of output (or its exit), and the end. */
export type CodexChild = {
  send: (text: string) => Promise<void>
  read: () => Promise<{ text?: string; exit?: boolean }>
  close: () => Promise<void>
}

/** What a probe needs from the machine, so tests can stand in for it. */
export type CodexIo = {
  now: () => Promise<number>
  read: (path: string) => Promise<string>
  write: (path: string, text: string) => Promise<void>
  mtime: (path: string) => Promise<number>
  run: (argv: string[], timeoutMs: number) => Promise<{ exitCode: number }>
  open: (argv: string[]) => Promise<CodexChild>
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
}

export function codexEngineIo($: EngineInterface): CodexIo {
  return {
    now: () => $.clock.now(),
    read: async p => String(await $.fs.read(p)),
    write: async (p, t) => { await $.fs.write(p, t) },
    mtime: async p => (await $.fs.stat(p)).mtimeMs,
    run: async (argv, timeoutMs) => $.process.run(argv, { timeoutMs }),
    sleep: (ms, signal) => $.clock.sleep(ms, signal ? { signal } : undefined),
    open: async argv => {
      const { token } = await $.process.open({ argv })
      return {
        send: async text => { await $.process.send({ token, text }) },
        read: async () => {
          const p = await $.process.read({ token })
          if ('exit' in p) return { exit: true }
          return 'text' in p && p.stream === 'stdout' ? { text: p.text } : {}
        },
        close: async () => { await $.process.close({ token }) },
      }
    },
  }
}

/**
 * Sends the three lines and reads whole lines until the reply with id 2. Its result, or null when the child ends,
 * errs or the time runs out first. The child is not closed here.
 */
export async function askCodex(child: CodexChild, io: Pick<CodexIo, 'sleep'>, timeoutMs = CODEX_TIMEOUT): Promise<unknown> {
  let timedOut = false
  // The timer stops once the exchange is over, so no sleep outlives it.
  const stop = new AbortController()
  const timer: Promise<{ text?: string; exit?: boolean }> = io.sleep(timeoutMs, stop.signal).then(() => { timedOut = true; return { exit: true } }, () => ({ exit: true }))
  try {
    await Promise.race([child.send(CODEX_RPC), timer])
    if (timedOut) return null
    let buf = ''
    for (;;) {
      const p = await Promise.race([child.read(), timer])
      if (timedOut || p.exit) return null
      if (!p.text) continue
      buf += p.text
      // Only whole lines: a reply may come in pieces.
      const end = buf.lastIndexOf('\n')
      if (end < 0) continue
      const r = findReply(buf.slice(0, end))
      if (r !== undefined) return r
      buf = buf.slice(end + 1)
      if (buf.length > 4_000_000) return null
    }
  } catch { return null } finally { stop.abort() }
}

let probing = false
let codexOn = false

/** Turns the Codex meter on or off: usageMeter on and codexMeter not off. Off: no probe runs and the meter hides. */
export function setCodexMeter(on: boolean) { codexOn = on }
/** True when the Codex meter is on. */
export const codexMeterOn = () => codexOn

/** Takes a fresh Codex reading when it is due. One session machine-wide: the lock folder's time is the last start. */
export async function probeCodex($: EngineInterface, h: string): Promise<boolean> {
  if (!codexOn) return false
  return probeCodexWith(codexEngineIo($), h)
}

export async function probeCodexWith(io: CodexIo, h: string): Promise<boolean> {
  if (!h || probing) return false
  probing = true
  let child: CodexChild | null = null
  try {
    const file = `${h}/${CODEX_FILE_REL}`
    const lock = `${h}/${CODEX_LOCK_REL}`
    let saved: CodexReading | null = null
    try { saved = parseCodexSaved(await io.read(file)) } catch { saved = null }
    let lockAt: number | null = null
    try { lockAt = await io.mtime(lock) } catch { lockAt = null }
    if (!probeDue(saved, lockAt, await io.now())) return false
    if (!(await claimLock(io, lock, lockAt))) return false
    const diag = `${h}/${CODEX_DIAG_REL}`
    const started = await io.now()
    const note = async (error: string) => {
      // The shell's own "codex not found" (written during this probe) is the better reason: keep it.
      try {
        const d = JSON.parse(await io.read(diag)) as { at?: unknown; error?: unknown }
        if (typeof d.error === 'string' && typeof d.at === 'number' && d.at >= started - 1000) return
      } catch { /* none yet */ }
      await io.write(diag, JSON.stringify({ at: await io.now(), error })).catch(() => undefined)
    }
    try { child = await io.open(codexArgv(h)) } catch { await note('codex could not start'); return false }
    const reply = await askCodex(child, io)
    if (reply === null || reply === undefined) { await note('no reply (codex not found, ended, errored or too slow)'); return false }
    const r = parseCodexLimits(reply)
    if (!r) { await note('no usable window (not logged in, or an API key login)'); return false }
    const at = await io.now()
    await io.write(file, JSON.stringify({ ...r, at }))
    await io.write(diag, JSON.stringify({ at, ok: true })).catch(() => undefined)
    return true
  } catch { return false } finally {
    if (child) await child.close().catch(() => undefined)
    probing = false
  }
}
