// The usage meter's own reading. Off by default: it runs only when the person turns on usageMeter in /config. Then
// every 30 minutes one session per login asks Claude for the login's 7-day and 5-hour use: a tiny Haiku call whose stream carries a rate_limit_event, run on the default login with no API key, no
// tools, no MCP, no settings and no saved session. The result goes to .state/max-usage.json, the file the panel reads.
// Any failure (offline, not logged in, an API key in use) keeps the old reading and says nothing. A /login to another
// account (claude auth status shows another email than the reading's) takes a new reading at once.
import type { EngineInterface } from 'claude-code'

import { FIND_BIN_SH } from './findbin'
import { claimLock } from './lock'

export const USAGE_EVERY = 30 * 60_000 // a reading older than this is refreshed
export const USAGE_CHECK = 5 * 60_000 // how often a session looks at the reading's age
export const USAGE_FILE_REL = '.claude-progress/.state/max-usage.json'
export const USAGE_LOCK_REL = '.claude-progress/.state/max-usage.probe'

/**
 * Which login this session uses: '' for the default ~/.claude, else a short key from CLAUDE_CONFIG_DIR
 * (~/.claude-personal -> "claude-personal"). Each login gets its own reading, so a session on a second
 * subscription shows that subscription's use, not the default login's.
 */
export function loginKey(configDir: string, home: string): string {
  const d = configDir.trim().replace(/\/+$/, '')
  if (!d || d === `${home}/.claude` || d === '~/.claude') return ''
  const base = d.split('/').pop() ?? ''
  return base.replace(/^\./, '').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40)
}
export const usageFileRel = (key: string) => (key ? `.claude-progress/.state/max-usage-${key}.json` : USAGE_FILE_REL)
export const usageLockRel = (key: string) => (key ? `.claude-progress/.state/max-usage-${key}.probe` : USAGE_LOCK_REL)

/** This session's login: CLAUDE_CONFIG_DIR from the session's own environment, the dir only when it is not the default. */
export async function sessionLogin($: EngineInterface, home: string): Promise<{ key: string; dir: string }> {
  let dir = ''
  try { dir = String((await $.env.get('CLAUDE_CONFIG_DIR')) ?? '').trim() } catch { dir = '' }
  const key = loginKey(dir, home)
  return { key, dir: key ? dir : '' }
}

// email: the login (claude auth status) the reading was taken under. A different email now means another account
// logged in since, so the reading is stale whatever its age.
export type UsageReading = { pct: number; at: number; five?: number; plan?: string; email?: string }

/** Where claude was last found, shared by the usage probe and the Connectors check. */
export const CLAUDE_PATH_REL = '.claude-progress/.state/claude-path'
/** Written only when the usage probe finds no claude, with the PATH it searched. Never shown. */
export const USAGE_DIAG_REL = '.claude-progress/.state/usage-probe.json'

// One shell: a fresh empty folder, the session's login ($2 = its CLAUDE_CONFIG_DIR, empty for the default ~/.claude),
// no API key, and a guard so a probe never starts another probe. "auth" prints the plan (claude auth status has no
// secrets), "probe" prints the stream. claude is found even when the session's PATH lacks its folder ($3 = the saved
// path file, $4 = where "claude not found" is written), see hooks/findbin.ts.
export const PROBE_SCRIPT = [
  '[ -n "$PB_USAGE_PROBE" ] && exit 0',
  'PB_USAGE_PROBE=1; export PB_USAGE_PROBE',
  'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CONFIG_DIR',
  'if [ -n "$2" ]; then CLAUDE_CONFIG_DIR="$2"; export CLAUDE_CONFIG_DIR; fi',
  FIND_BIN_SH,
  'pb_need claude "$3" "$4"',
  'd=$(mktemp -d) || exit 1',
  'cd "$d" || exit 1',
  'if [ "$1" = auth ]; then "$b" auth status --json </dev/null 2>/dev/null',
  'else "$b" -p --model haiku --output-format stream-json --verbose --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence "Reply with: ok" </dev/null 2>/dev/null',
  'fi',
  'c=$?; cd /; rmdir "$d" 2>/dev/null; exit $c',
].join('\n')

/** 7-day and 5-hour use in whole percent from a stream-json run, or null when the run was not on the login. */
export function parseProbe(stdout: string): { seven: number; five: number | null } | null {
  let source: unknown = undefined
  let win: { seven_day?: { utilization?: unknown }; five_hour?: { utilization?: unknown } } | undefined
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue
    let ev: { type?: unknown; subtype?: unknown; apiKeySource?: unknown; rate_limit_info?: { unifiedWindows?: typeof win } }
    try { ev = JSON.parse(line) } catch { continue }
    if (ev.type === 'system' && ev.subtype === 'init') source = ev.apiKeySource
    else if (ev.type === 'rate_limit_event' && ev.rate_limit_info?.unifiedWindows) win = ev.rate_limit_info.unifiedWindows
  }
  // Only a subscription login has these windows. An API key never counts.
  if (source !== 'none' || !win) return null
  const pct = (v: unknown) => (typeof v === 'number' && isFinite(v) && v >= 0 ? Math.round(Math.min(1, v) * 100) : null)
  const seven = pct(win.seven_day?.utilization)
  return seven === null ? null : { seven, five: pct(win.five_hour?.utilization) }
}

/** "Team", "Max", "Pro", "Enterprise" from claude auth status --json, else '', and the login's email ('' when unknown). */
export function parsePlan(stdout: string): { loggedIn: boolean; plan: string; email: string } {
  try {
    const j = JSON.parse(stdout) as { loggedIn?: unknown; subscriptionType?: unknown; email?: unknown }
    const t = typeof j.subscriptionType === 'string' ? j.subscriptionType.trim().toLowerCase() : ''
    const plan = /^[a-z][a-z0-9_ -]{0,19}$/.test(t) ? t.split(/[_ -]+/).map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ') : ''
    const e = typeof j.email === 'string' ? j.email.trim() : ''
    return { loggedIn: j.loggedIn !== false, plan, email: /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(e) ? e : '' }
  } catch { return { loggedIn: true, plan: '', email: '' } }
}

/** The saved reading, or null. */
export function parseSaved(text: string): UsageReading | null {
  try {
    const j = JSON.parse(text) as UsageReading
    return typeof j.pct === 'number' && typeof j.at === 'number' ? j : null
  } catch { return null }
}

/** True when the reading is missing or older than 30 minutes and no other session has started a probe in that time. */
export function probeDue(saved: UsageReading | null, lockAt: number | null, now: number): boolean {
  if (saved && now - saved.at < USAGE_EVERY) return false
  return lockAt === null || now - lockAt >= USAGE_EVERY
}

/** A probe started this recently is still running: a login change waits for it instead of starting another. */
export const LOGIN_LOCK_MS = 3 * 60_000

/**
 * True when the saved reading belongs to another account than the one logged in now: its email differs, or it has
 * none (taken before readings kept one). Unknown either side of a logged-in email never counts as a change.
 */
export function loginChanged(saved: UsageReading | null, email: string): boolean {
  return !!saved && !!email && saved.email !== email
}

/** What a probe needs from the machine, so tests can stand in for it. */
export type ProbeIo = {
  now: () => Promise<number>
  read: (path: string) => Promise<string>
  write: (path: string, text: string) => Promise<void>
  mtime: (path: string) => Promise<number>
  run: (argv: string[], timeoutMs: number) => Promise<{ exitCode: number; stdout: string }>
}

export function engineIo($: EngineInterface): ProbeIo {
  return {
    now: () => $.clock.now(),
    read: async p => String(await $.fs.read(p)),
    write: async (p, t) => { await $.fs.write(p, t) },
    mtime: async p => (await $.fs.stat(p)).mtimeMs,
    run: async (argv, timeoutMs) => $.process.run(argv, { timeoutMs }),
  }
}

let probing = false
let meterOn = false

/** Turns the usage meter on or off (the usageMeter option, off by default). Off: no probe runs and the meter hides. */
export function setUsageMeter(on: boolean) { meterOn = on }
/** True when the usageMeter option is on. */
export const usageMeterOn = () => meterOn

/** Takes a fresh reading when it is due. One session machine-wide: the lock folder's time is the last start. */
export async function probeUsage($: EngineInterface, h: string): Promise<boolean> {
  if (!meterOn) return false
  const login = h ? await sessionLogin($, h) : { key: '', dir: '' }
  return probeWith(engineIo($), h, login)
}

/** The login record a /login rewrites: ~/.claude.json for the default login, <dir>/.claude.json for another. Only its time is read. */
export const loginRecord = (h: string, dir: string) => (dir ? `${dir.replace(/\/+$/, '')}/.claude.json` : `${h}/.claude.json`)

export async function probeWith(io: ProbeIo, h: string, login: { key: string; dir: string } = { key: '', dir: '' }): Promise<boolean> {
  if (!h || probing) return false
  probing = true
  try {
    const t = await io.now()
    const file = `${h}/${usageFileRel(login.key)}`
    const lock = `${h}/${usageLockRel(login.key)}`
    let saved: UsageReading | null = null
    try { saved = parseSaved(await io.read(file)) } catch { saved = null }
    let lockAt: number | null = null
    try { lockAt = await io.mtime(lock) } catch { lockAt = null }
    const run = (what: string) => io.run(['/bin/sh', '-c', PROBE_SCRIPT, 'sh', what, login.dir, `${h}/${CLAUDE_PATH_REL}`, `${h}/${USAGE_DIAG_REL}`], 90_000).catch(() => ({ stdout: '' }))
    let auth: ReturnType<typeof parsePlan> | null = null
    let changed = false
    if (!probeDue(saved, lockAt, t)) {
      // A fresh reading: still another account's when a /login happened since. Ask claude auth status only when
      // the login record changed after the reading, or the reading predates kept emails.
      // A stale reading another session is probing for: that probe brings this login's reading.
      if (!saved || t - saved.at >= USAGE_EVERY) return false
      let recAt = 0
      try { recAt = await io.mtime(loginRecord(h, login.dir)) } catch { recAt = 0 }
      if (saved.email !== undefined && recAt <= saved.at) return false
      auth = parsePlan((await run('auth')).stdout)
      changed = auth.loggedIn ? loginChanged(saved, auth.email) : true
      if (!changed) {
        if (saved.email === undefined) await io.write(file, JSON.stringify({ ...saved, email: auth.email }))
        return false
      }
      if (lockAt !== null && t - lockAt < LOGIN_LOCK_MS) return false
    }
    if (!(await claimLock(io, lock, lockAt))) return false
    // The other account's reading goes as soon as the change is seen, so it never shows under this login.
    const drop = async () => { if (changed) await io.run(['rm', '-f', file], 5000).catch(() => undefined) }
    auth ??= parsePlan((await run('auth')).stdout)
    if (!auth.loggedIn) { await drop(); return false }
    if (!changed) changed = loginChanged(saved, auth.email)
    const r = parseProbe((await run('probe')).stdout)
    if (!r) { await drop(); return false }
    // The plan is this login's own: an old reading's plan is kept only for the same account.
    const plan = auth.plan || (changed ? '' : saved?.plan)
    const next: UsageReading = { pct: r.seven, at: await io.now(), ...(r.five !== null ? { five: r.five } : {}), ...(plan ? { plan } : {}), email: auth.email }
    await io.write(file, JSON.stringify(next))
    return true
  } catch { return false } finally { probing = false }
}
