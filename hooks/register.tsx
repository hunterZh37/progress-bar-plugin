import type { EngineInterface, Register } from 'claude-code'

import { ACTION_TOOL, CHECK_EVERY, actionCommand, addFromClaude, gatePrompt, isGated, tickActions } from './actions'
import { ATTACH_COMMAND, ATTACH_DESCRIPTION, attachFiles } from './attach'
import { countTool, endTurn, orphanTurnRows, sessionRow, setAutoReport, setReportTitle, startTurn, tickTurn, toolEnded, turn, withReportSection } from './auto'
import { autonextCommand, ownJobs, tickAutonext } from './autonext'
import { backfillChat, sayCommand } from './chat'
import { CHAT_READ_TOOL, CHAT_SAY_TOOL, STATIC as CHAT_NOTE, chatContext, chatRead, chatSay, ensureDaemon, ownPrompt, withChatSection } from './groupchat'
import { CHANNEL_EVERY, SEND_TOOL, channelCommand, pollChannel, sendCommand, sendFile } from './channel'
import { inboxCommand } from './inbox'
import { chainable } from './chain'
import { readLocal } from './localhost'
import { claim, every, newOwner, owns, stop } from './owner'
import { CHROME_PREFIX, parseChromeCommand, readChrome, recordChromeCall, recordChromeCommand, resultText } from './chrome'
import { SNIPPET, installedPrev, writeLib } from './setup'
import { resolveHome } from './home'
import { USAGE_CHECK, probeUsage, sessionLogin, setUsageMeter } from './usage'
import { probeCodex, setCodexMeter } from './codex'
import { setHideEmails } from './privacy'
import { macClicks, parseMacClicks } from './mac'
import { checkpointCommand, noteStatusLine, panelCommand, registerPanel, startPanel } from './panel'
import { FILE_FRESH_MS, FRESH_MS, closestFile, pairFile, type PairCandidate, eta, pickMeta, remoteServerWork, setInlineSteps, expandHome, rateLeft, trackJob, lines, parseProgress, parseWatch, readLog, slug, statusScript, watchState, todoAdd, todoClear, todoDone, todoList as listOf } from './render'
import { PROJECTS_REL, gitRootOf, mainRootOf, resolveProject, sessionProject, worktreeCwd } from './project'
import { TX_FIRST, readNewLines } from './txread'
import { LONG_BASH_MS, PROGRESS_TOOL, backgroundNote, backgroundShellIds, endBackground, endShell, endShellsFor, endedTaskIds, liveShells, mirrorTasks, startShell, taskCreated, taskList, taskUpdated, touchShells, writeReport } from './report'
import type { Task } from './report'
import { PROJECT_LINE, pickOwner, routeOf, sessionKeyOf as keyOf } from './route'
import type { Progress, Row, Track } from './render'
import { isDarwin } from './mac'
import { impactLines, parseDone, reportOf, saveDone, summarize, DONE_REL } from './done'
import { aliveTasks, bgLaunch, bgSegs, idleSegs, newScan, phaseOf, reportedBy, scanMore, scanResult, snapOf, toolWhat, waitSegs, watchedJob } from './waiting'
import { PS_ARGVS, addLife, agentOf, aliveRel, jobName, lifeFilesOf, livePidsIn, parseProcs, pickTxBase, pidLife, pidsOf, quietUntilOf, stepQuietUntil, taskProc, type Life, type Proc } from './alive'
import type { BgSnap, BgTask, Job, ScanAcc, TxScan } from './waiting'
import { SESSION_LIVE_MS, SWEEP_EVERY_MS, STALE_FILE_MS, archivePath, forkLinesRel, forkParentOf, parseShellFile, shellProc, shellVerdict, staleProgress, treeOf } from './sweep'

const WATCH = '.watch.json'
// Data files in ~/.claude-progress that are never jobs.
const DATA_FILES = new Set(['inbox', 'actions', 'max-usage', 'channels', 'goal'])
const MAX_LOG = 4 * 1024 * 1024 // bigger logs are read from their last 4 MB

/** A row for one watch file, or null when its log is missing or the job is long over. */
async function watchRow($: EngineInterface, h: string, dir: string, name: string, now: number): Promise<Row | null> {
  let w
  try { w = parseWatch(String(await $.fs.read(`${dir}/${name}`))) } catch { return null }
  if (!w) return null
  const log = expandHome(w.log, h)
  let st
  try { st = await $.fs.stat(log) } catch { return null }
  let text = ''
  try {
    text = st.size > MAX_LOG
      ? (await $.process.run(['tail', '-c', String(MAX_LOG), log])).stdout
      : String(await $.fs.read(log))
  } catch { return null }
  const p = readLog(w, text)
  const alive = w.process ? (await $.process.run(['pgrep', '-f', w.process]).catch(() => ({ exitCode: 1 }))).exitCode === 0 : null
  const state = watchState(p, alive, now - st.mtimeMs, text)
  const finished = state === 'done'
  // A running job shows while its process lives or its log keeps changing; an ended one for FRESH_MS after its last write.
  if (!(alive === true && !finished) && now - st.mtimeMs > FRESH_MS) return null
  // No startedAt: trackRows starts it when first seen, never at the log's last write.
  const startedAt = w.startedAt ?? 0
  const label = w.label ?? name.slice(0, -WATCH.length)
  return { id: `watch:${label}`, description: label, status: 'running', startedAt, tools: 0, lastTool: '', done: p.done, total: p.total, step: p.step, state, eta: w.startedAt ? eta(now - w.startedAt, p.done, p.total) : '', life: { at: st.mtimeMs } }
}

// Subagents and shell jobs write { "done": 3, "total": 8, "step": "..." } to ~/.claude-progress/<slug>.json.
// This module turns them, plus every running subagent, into lines at ~/.claude-progress/.lines/agents-<session>.txt and jobs.txt,
// which the status line script from `/progress-bar setup` prints.

const LIVE = new Set(['pending', 'running', 'waiting'])
const SCRIPT_REL = '.claude/progress-bar/statusline.sh'
const DEMO = 'progress-bar-demo'
const USAGE = [
  'Usage: /progress-bar [setup | demo | action | clear | todo | panel [on|off] | autonext [on|off|ask] | checkpoint [label] | inbox [setup] | channel | send <file> to <name> | say <name> <text> | fold <section> | unfold <section> | toggle <section>]',
  '  action: steps only you can run (list, add, done, skip <reason>, copy, check). While one is open your prompts are held',
  '  autonext: when a job finishes, start (on), suggest (ask, the default) or skip (off) the top ready to-do of its machine',
  '  (no argument): show the bars and open the Status panel\n  panel: open the Status panel. panel on: open it at every session start, with a one-line status line',
  '  checkpoint (or away): save the running jobs. The Status panel shows what happened since once you are back',
  '  inbox: emails that need you (~/.claude-progress/inbox.json). inbox setup: write the example Gmail checker',
  '  channel: an encrypted channel to a collaborator (invite, join, list, read, leave). send <file> to <name>: send them a file',
  '  say <name> <text>: send a short chat line on that channel (the Status panel\'s Chat tab shows the thread)',
  '  setup mac-clicks [off]: click a section header to fold it (macOS)',
  '  sections: todo, running, waiting, done, problems, all',
  '  todo: todo | todo add [name] <text> | todo done <n|text> | todo clear',
].join('\n')
const SECTIONS = ['todo', 'running', 'waiting', 'done', 'problems']

/**
 * What the plugin remembers per agent, saved so a reload keeps it: start, tool count and last tool, plus what its last
 * tool call was about and when it ended, when it began to wait, and the background tasks it started (waiting.ts).
 */
type Seen = { startedAt: number; tools: number; lastTool: string; lastWhat?: string; lastAt?: number; waitSince?: number; bg?: BgTask[] }

const seen = new Map<string, Seen>()
const dirOf = (h: string) => `${h}/.claude-progress`
// A background agent that sits waiting with no tool call seen for this long is over: its report went back before a
// plugin reload, so the reload never saw its SubagentHandback.
const STALE_WAIT_MS = 30 * 60_000
// A waiting agent whose transcript has not changed for this long is abandoned: the background work it waits on ended
// long ago (or was stopped), and its finished notices never reached it, so it would sit in WAITING forever.
export const ABANDONED_WAIT_MS = 6 * 3_600_000
const TRACK_REL = '.state/job-track.json'

/**
 * The session's running agents as this plugin last saw them, saved in .state/agents-<session>.json so a copy loaded
 * by /reload-plugins still shows agents started before it (its $.agent.list may not name them). `file` is the
 * progress file paired with the agent. `files` stamps each paired progress file with this session in the plugin's own
 * state, so a file with no `session` field still routes here after a reload.
 */
export type Known = { description: string; startedAt: number; status: string; lastAt: number; file?: string }
const known = new Map<string, Known>()
const stamped = new Map<string, number>()
export const agentsRel = (key: string) => `.state/agents-${key}.json`
const STAMP_KEEP_MS = 86_400_000
const TRACK_KEEP_MS = 2 * 86_400_000

// The session's in-flight background tasks from the last Stop or SubagentStop, saved beside seen-<session>.json.
let snap: BgSnap | null = null
// Where this session's transcripts are (the main one's path without .jsonl), and each agent's own, from SubagentStop.
let txBase = ''
// The last Stop's transcript_path (a Stop can be skipped by another plugin's hook), when txBase was last checked, and
// when a read of a checked transcript last succeeded (background shells count as alive only while that is recent).
let txHook = ''
let txCheckAt = 0
let txReadAt = 0
const TX_CHECK_MS = 60_000
const SHELL_TRUST_MS = 2 * 60_000
const txOf = new Map<string, string>()
// Each waiting agent's transcript scan, fed only the lines written since the last read (txread.ts).
const scans = new Map<string, ScanAcc>()
// An agent's final report is read from this much of its transcript's end.
const TX_TAIL = TX_FIRST

/** Removes a stopped task from every agent. */
function dropTask(id: string) {
  for (const s of seen.values()) if (s.bg?.some(t => t.id === id)) s.bg = s.bg.filter(t => t.id !== id)
}

/** An agent's transcript path, or '' when no Stop or SubagentStop has named one yet. */
const txPath = (id: string) => txOf.get(id) ?? (txBase ? `${txBase}/subagents/agent-${id}.jsonl` : '')

/** The process list for this poll: one batched ps, run only when something needs it, shared by every row. collect() clears it. */
let procsDone = false
let procsList: Proc[] | null = null
async function procsNow($: EngineInterface, _now: number): Promise<Proc[] | null> {
  if (procsDone) return procsList
  procsDone = true
  procsList = null
  for (const argv of PS_ARGVS) {
    try {
      const r = await $.process.run(argv, { timeoutMs: 5000 })
      if (r.exitCode === 0 && r.stdout.trim()) { procsList = parseProcs(r.stdout); break }
    } catch { /* try the next form */ }
  }
  return procsList
}

// Each agent's background tasks alive at the last poll (explainWaits): a progress file naming the agent counts them as life.
const liveBgOf = new Map<string, BgTask[]>()
// A task launched this recently may not be in ps yet.
const LAUNCH_GRACE_MS = 30_000

/** When the agent's done record was written (done.ts), 0 when none. */
async function doneAtOf($: EngineInterface, h: string, desc: string): Promise<number> {
  if (!h) return 0
  try { return parseDone(String(await $.fs.read(`${h}/${DONE_REL}/${slug(desc)}.json`)))?.finished ?? 0 } catch { return 0 }
}

/**
 * Where each agent row stands (waiting.ts phaseOf) and what its row says. Background tasks are alive by the engine's
 * word first (a newer Stop snapshot, a task notice in its transcript, a TaskStop), then, for a shell the engine still
 * counts, by one batched ps: its shell process gone means it is over. Rows of done agents are removed from `rows`.
 */
async function explainWaits($: EngineInterface, agents: Awaited<ReturnType<EngineInterface['agent']['list']>>, rows: Row[], jobs: Job[], now: number, h = '') {
  const gone = new Set<string>()
  for (const r of rows) {
    const a = agents.find(x => x.id === r.id)
    const s = seen.get(r.id)
    if (!a || !s) continue
    // Tasks past a Monitor's deadline, or missing from a newer snapshot, are over.
    let alive = aliveTasks(s.bg ?? [], snap, now)
    if (a.status !== 'waiting') {
      s.waitSince = undefined
      if (alive.length) r.life = { ...r.life, at: now }
      if (s.bg) s.bg = alive
      liveBgOf.set(r.id, alive)
      if (a.status !== 'pending') { r.phase = 'running'; continue }
    }
    const path = txPath(a.id)
    // Its transcript, read again only when it changed: tasks the engine said ended, ones still running (a reload
    // forgets the ones seen at tool calls), its last call when not seen since a reload, and the progress files it names.
    let scan: TxScan | null = null
    if (a.status === 'waiting' && path) {
      // New lines only, at most two chunks a poll; a slow or failed read keeps the last scan.
      let acc = scans.get(a.id)
      for (let i = 0; i < 2; i++) {
        const r = await readNewLines($, path)
        if (!r) break
        if (r.fresh || !acc) { acc = newScan(); scans.set(a.id, acc) }
        if (r.text) scanMore(acc, r.text)
        if (!r.behind) break
      }
      scan = acc ? scanResult(acc) : null
    }
    if (scan) {
      const ended = new Set(scan.ended)
      alive = alive.filter(t => !ended.has(t.id))
      for (const x of scan.running) {
        const had = alive.find(y => y.id === x.id)
        if (had) { if (!had.cmd && x.cmd) had.cmd = x.cmd; if (!had.at && x.at) had.at = x.at; continue }
        alive.push({ id: x.id, desc: x.desc, kind: x.kind === 'monitor' ? 'monitor' : 'shell', at: x.at ?? 0, cmd: x.cmd })
      }
      if (!s.lastWhat && scan.lastWhat && scan.lastTool === s.lastTool) { s.lastWhat = scan.lastWhat; if (scan.lastAt) s.lastAt = scan.lastAt }
    }
    // A shell the engine still counts, launched a while ago, whose process is gone: over (its notice never came).
    const check = alive.filter(t => t.kind === 'shell' && t.cmd && !(t.at && now - t.at < LAUNCH_GRACE_MS))
    if (check.length) {
      const procs = await procsNow($, now)
      if (procs) {
        const dead = new Set<string>()
        for (const t of check) {
          const p = taskProc(t.cmd!, procs, t.at, now)
          if (!p) dead.add(t.id)
          else if (!t.at) t.at = now - p.ageMs
        }
        alive = alive.filter(t => !dead.has(t.id))
      }
    }
    if (s.bg) s.bg = s.bg.filter(t => alive.some(x => x.id === t.id))
    liveBgOf.set(r.id, alive)
    // A background task it started (a shell, a Monitor) still running is a sign of life for its row.
    if (alive.length) r.life = { ...r.life, at: now }
    if (a.status === 'waiting' && !s.waitSince) {
      // Unknown after a reload: the agent's transcript was last written when its turn ended.
      let at = s.lastAt ?? 0
      if (!at && path) { try { at = (await $.fs.stat(path)).mtimeMs } catch { at = 0 } }
      if (at && !s.lastAt) s.lastAt = at
      s.waitSince = at || now
    }
    const kids = agents.filter(k => k.parentId === a.id && LIVE.has(k.status) && seen.get(k.id)?.lastTool !== 'SubagentHandback').map(k => k.description)
    const lastTool = s.lastTool || scan?.lastTool || ''
    const own = slug(a.description)
    const watching = !!(jobs.find(j => j.name !== own && scan?.files.includes(j.name)) ?? jobs.find(j => j.parent && j.parent === own) ?? watchedJob(a.description, jobs))
    const reported = a.status === 'waiting' && reportedBy(lastTool, s.lastAt ?? 0, await doneAtOf($, h, a.description))
    const phase = phaseOf({ status: a.status, live: alive, kids, watching, reported, lastTool })
    r.phase = phase
    if (phase === 'background') r.wait = bgSegs(alive, now, t => jobName(t.desc, t.cmd), reported)
    else if (phase === 'blocked') r.wait = waitSegs({ desc: a.description, status: a.status, tasks: [], kids, jobs, step: r.step, lastTool: s.lastTool, lastWhat: s.lastWhat ?? '', lastAt: s.lastAt ?? 0, waitSince: s.waitSince ?? 0, files: scan?.files }, now)
    else if (phase === 'idle') r.wait = idleSegs(lastTool, s.lastWhat ?? '')
    else if (phase === 'done') gone.add(r.id)
  }
  if (gone.size) for (let i = rows.length - 1; i >= 0; i--) if (gone.has(rows[i]!.id)) rows.splice(i, 1)
}

/** job-track.json: each job's real start and rate base (render.ts Track). Shared by every session on this machine. */
async function readTracks($: EngineInterface, dir: string): Promise<Record<string, Track>> {
  try {
    const t = JSON.parse(String(await $.fs.read(`${dir}/${TRACK_REL}`))) as Record<string, Track>
    return t && typeof t === 'object' ? t : {}
  } catch { return {} }
}

/** A file's birth time in ms (stat %B on macOS, %W on Linux), or 0 when the system does not keep one. */
async function bornOf($: EngineInterface, path: string): Promise<number> {
  try {
    const r = await $.process.run((await isDarwin($)) ? ['stat', '-f', '%B', path] : ['stat', '-c', '%W', path], { timeoutMs: 3000 })
    const s = Number(r.stdout.trim())
    return r.exitCode === 0 && s > 0 ? s * 1000 : 0
  } catch { return 0 }
}

const gitRoots = new Map<string, { root: string; main: string }>()

/** The project key of a folder (its list, see project.ts): folders sharing a list, and a repo's worktrees, share one. */
async function projectOfCwd($: EngineInterface, h: string, cwd: string, projectsText: string): Promise<string> {
  if (!gitRoots.has(cwd)) { const root = await gitRootOf($, cwd); gitRoots.set(cwd, { root, main: await mainRootOf($, root) }) }
  const g = gitRoots.get(cwd)!
  return resolveProject(cwd, g.main, projectsText, h, worktreeCwd(cwd, g.root, g.main)).key
}

/**
 * The engine's agents plus the ones saved in agents-<session>.json that it no longer names (a copy loaded after they
 * started). A saved agent leaves when the engine lists it finished, when it handed its report back, or when nothing
 * of it (its tool calls, progress file, transcript) moved for ABANDONED_WAIT_MS.
 */
async function withKnown<A extends { id: string; description: string; status: string }>($: EngineInterface, dir: string, agents: A[], now: number): Promise<A[]> {
  const listed = new Set(agents.map(a => a.id))
  for (const a of agents) {
    if (!LIVE.has(a.status)) { known.delete(a.id); continue }
    const k = known.get(a.id)
    known.set(a.id, { description: a.description, startedAt: k?.startedAt ?? seen.get(a.id)?.startedAt ?? now, status: a.status, lastAt: now, file: k?.file })
  }
  const out = [...agents]
  for (const [id, k] of [...known]) {
    if (listed.has(id)) continue
    if (handedBack.has(id) || seen.get(id)?.lastTool === 'SubagentHandback') { known.delete(id); continue }
    let act = Math.max(k.lastAt, seen.get(id)?.lastAt ?? 0)
    for (const p of [k.file ? `${dir}/${k.file}.json` : '', `${dir}/${slug(k.description)}.json`, txPath(id)]) {
      if (!p) continue
      try { act = Math.max(act, (await $.fs.stat(p)).mtimeMs) } catch { /* none */ }
    }
    if (now - act > ABANDONED_WAIT_MS) { known.delete(id); continue }
    k.lastAt = act
    out.push({ id, description: k.description, status: k.status === 'waiting' ? 'waiting' : 'running' } as A)
  }
  return out
}

/** Writes the running agents and the progress files stamped with this session. */
async function saveKnown($: EngineInterface, dir: string, key: string, now: number) {
  for (const [n, at] of stamped) if (now - at > STAMP_KEEP_MS) stamped.delete(n)
  await $.fs.write(`${dir}/${agentsRel(key)}`, JSON.stringify({ agents: Object.fromEntries(known), files: Object.fromEntries(stamped) })).catch(() => undefined)
}

/**
 * Builds the rows: live subagents first, then every other fresh progress file. `shared` holds the ids of the rows
 * that go to the shared jobs.txt; the other file rows belong to this session (see route.ts).
 */
async function collect($: EngineInterface): Promise<{ rows: Row[]; now: number; shared: Set<string> }> {
  procsDone = false
  const h = await resolveHome($)
  const dir = dirOf(h)
  const now = await $.clock.now()
  const key = await sessionKeyOf($)
  if (h && !seenLoaded) {
    seenLoaded = true
    try {
      const saved = JSON.parse(String(await $.fs.read(`${dir}/.state/seen-${key}.json`))) as Record<string, { startedAt: number; tools: number; lastTool: string }>
      for (const [id, v] of Object.entries(saved)) if (!seen.has(id)) seen.set(id, v)
    } catch { /* first run */ }
    try {
      const b = JSON.parse(String(await $.fs.read(`${dir}/.state/bg-${key}.json`))) as { snap?: BgSnap; txBase?: string }
      if (!snap && b.snap && Array.isArray(b.snap.tasks)) snap = b.snap
      // A saved path is only a candidate: resolveTx keeps it when it is still this session's newest transcript.
      if (!txBase && typeof b.txBase === 'string') { txBase = b.txBase; txCheckAt = 0 }
    } catch { /* none yet */ }
    try {
      const k = JSON.parse(String(await $.fs.read(`${dir}/${agentsRel(key)}`))) as { agents?: Record<string, Known>; files?: Record<string, number> }
      for (const [id, v] of Object.entries(k.agents ?? {})) {
        if (v && typeof v.description === 'string' && typeof v.startedAt === 'number' && !known.has(id)) known.set(id, { ...v, lastAt: typeof v.lastAt === 'number' ? v.lastAt : 0 })
      }
      for (const [n, at] of Object.entries(k.files ?? {})) if (typeof at === 'number' && !stamped.has(n)) stamped.set(n, at)
    } catch { /* none yet */ }
  }
  let agents: Awaited<ReturnType<typeof $.agent.list>> = []
  try { agents = await $.agent.list() } catch { agents = [] }
  agents = await withKnown($, dir, agents, now)
  const rows: Row[] = []
  const liveIds: string[] = []
  // Fresh progress files, so an agent whose file name differs a little from its description still finds its own.
  const loose: string[] = []
  if (h) {
    try {
      for (const f of await $.fs.list(dir)) {
        if (f.kind !== 'file' || !f.name.endsWith('.json') || f.name.endsWith(WATCH) || now - f.mtimeMs > FILE_FRESH_MS) continue
        const n = f.name.slice(0, -5)
        if (!DATA_FILES.has(n)) loose.push(n)
      }
    } catch { /* none */ }
  }
  const exact = new Set(agents.filter(a => LIVE.has(a.status)).map(a => slug(a.description)))
  const claimed = new Set<string>()
  const kept: { a: (typeof agents)[number]; s: { startedAt: number; tools: number; lastTool: string } }[] = []
  for (const a of agents) {
    if (!LIVE.has(a.status)) continue
    const s = seen.get(a.id) ?? { startedAt: known.get(a.id)?.startedAt ?? now, tools: 0, lastTool: '' }
    seen.set(a.id, s)
    liveIds.push(a.id)
    // An agent that handed its report back is finished, even while the harness still lists it as waiting.
    ownJobs.add(slug(a.description))
    if (s.lastTool === 'SubagentHandback') continue
    if (a.status === 'waiting' && s.tools === 0 && now - s.startedAt > STALE_WAIT_MS) continue
    if (a.status === 'waiting') {
      const tp = txPath(a.id)
      let last = 0
      try { if (tp) last = (await $.fs.stat(tp)).mtimeMs } catch { last = 0 }
      if (last && now - last > ABANDONED_WAIT_MS) continue
    }
    kept.push({ a, s })
  }
  // Each agent's progress file: named after its description, else a close name (closestFile), else the one fresh
  // file of this session created since it started whose name or title shares its words (pairFile).
  const fileOf = new Map<string, string>()
  const pairs: Record<string, string> = {}
  // A file named exactly after a running agent's description, or the one paired with it before a reload, is its own
  // even when stale or missing session and startedAt.
  const onDisk = async (n: string) => !!h && (loose.includes(n) || (await $.fs.exists(`${dir}/${n}.json`).catch(() => false)))
  for (const { a } of kept) {
    const own = slug(a.description)
    const before = known.get(a.id)?.file
    const name = before && !claimed.has(before) && (await onDisk(before)) ? before
      : (await onDisk(own)) ? own
      : closestFile(a.description, loose.filter(n => !exact.has(n) && !claimed.has(n) && !sessionRow(n)))
    if (name) { fileOf.set(a.id, name); claimed.add(name) }
    // Paired by pairFile before a reload: it may not pair again, as the start it compares with can be later now.
    if (name && name === before && name !== own) pairs[own] = name
  }
  if (h && kept.some(k => !fileOf.has(k.a.id))) {
    let sid = ''
    try { sid = await $.session.id() } catch { sid = '' }
    const cands: PairCandidate[] = []
    for (const n of loose) {
      if (exact.has(n) || claimed.has(n) || sessionRow(n)) continue
      try {
        const raw = JSON.parse(String(await $.fs.read(`${dir}/${n}.json`))) as Record<string, unknown>
        const born = typeof raw.startedAt === 'number' ? raw.startedAt : await bornOf($, `${dir}/${n}.json`)
        cands.push({ name: n, title: typeof raw.title === 'string' ? raw.title : '', session: typeof raw.session === 'string' ? raw.session : '', born })
      } catch { /* half written */ }
    }
    for (const { a, s } of kept) {
      if (fileOf.has(a.id)) continue
      const name = pairFile({ description: a.description, startedAt: s.startedAt }, cands.filter(c => !claimed.has(c.name)), sid)
      if (name) { fileOf.set(a.id, name); claimed.add(name); pairs[slug(a.description)] = name }
    }
  }
  if (h) await $.fs.write(`${dir}/.state/pairs-${key}.json`, JSON.stringify(pairs)).catch(() => undefined)
  for (const { a } of kept) {
    const k = known.get(a.id)
    const f = fileOf.get(a.id)
    if (k && f) { k.file = f; stamped.set(f, now) }
  }
  if (h) await saveKnown($, dir, key, now)
  for (const { a, s } of kept) {
    let p: Progress | null = null
    const name = fileOf.get(a.id)
    if (h && name) {
      try {
        const text = String(await $.fs.read(`${dir}/${name}.json`))
        p = parseProgress(text)
        const raw = JSON.parse(text) as Record<string, unknown>
        if (raw && typeof raw === 'object') agentFiles.set(a.id, raw)
      } catch { p = null }
    }
    // A progress file restarted for a new task (report.ts isNewTask) counts time from then, not from the agent's start.
    const began = p?.startedAt && p.startedAt > s.startedAt ? p.startedAt : s.startedAt
    const row: Row = { id: a.id, description: a.description, status: a.status, startedAt: began, tools: s.tools, lastTool: s.lastTool, done: p?.done ?? null, total: p?.total ?? null, step: p?.step ?? '' }
    // Signs of life: its progress file (written, a quiet window, a heartbeat file) and its own transcript written.
    const life = new Map<string, Life>()
    if (h && name) addLife(life, 'r', await fileLife($, h, `${dir}/${name}.json`, agentFiles.get(a.id)))
    const tp = txPath(a.id)
    if (tp) { try { addLife(life, 'r', { at: (await $.fs.stat(tp)).mtimeMs }) } catch { /* none yet */ } }
    if (life.has('r')) row.life = life.get('r')
    rows.push(row)
  }
  const shared = new Set<string>()
  if (!h) { await explainWaits($, agents, rows, [], now); return { rows, now, shared } }
  const used = new Set([...rows.map(r => slug(r.description)), ...claimed])
  let projectsText = ''
  try { projectsText = String(await $.fs.read(`${h}/${PROJECTS_REL}`)) } catch { projectsText = '' }
  let project = ''
  try { const sp = await sessionProject($, h); project = sp.cwd ? sp.key : '' } catch { project = '' }
  // Remember this session's agents (start time, tools) so a plugin reload keeps them, and claim their progress files.
  // The claims file's first line names this session's project, so other sessions know where a cwd-owned job shows.
  try {
    // Every live agent, the finished ones too, so a reload still knows which ones handed their report back.
    const live = Object.fromEntries(liveIds.map(id => [id, seen.get(id)!]))
    await $.fs.write(`${dir}/.state/seen-${key}.json`, JSON.stringify(live))
    await $.fs.write(`${dir}/.state/claims-${key}.txt`, [`${PROJECT_LINE}${project}`, ...used].join('\n'))
    if (snap || txBase) await $.fs.write(`${dir}/.state/bg-${key}.json`, JSON.stringify({ snap, txBase }))
  } catch { /* next poll */ }
  // Progress files another open session's agent already shows are skipped here, so no bar appears twice.
  const live = new Map<string, string>()
  let stateFiles: Awaited<ReturnType<typeof $.fs.list>> = []
  try { stateFiles = await $.fs.list(`${dir}/.state`) } catch { stateFiles = [] }
  for (const f of stateFiles) {
    if (!f.name.startsWith('claims-') || f.name === `claims-${key}.txt` || now - f.mtimeMs > 30_000) continue
    const other = f.name.slice(7, -4)
    live.set(other, '')
    try {
      for (const n of String(await $.fs.read(`${dir}/.state/${f.name}`)).split('\n')) {
        if (n.startsWith(PROJECT_LINE)) live.set(other, n.slice(PROJECT_LINE.length).trim())
        else if (n) used.add(n)
      }
    } catch { /* gone */ }
  }
  const projects = new Map<string, string>()
  const jobs: Job[] = []
  const fileNow = new Map<string, FileJob>()
  let files: Awaited<ReturnType<typeof $.fs.list>> = []
  try { files = await $.fs.list(dir) } catch { files = [] }
  for (const f of files) {
    if (f.kind === 'file' && f.name.endsWith(WATCH)) {
      const r = await watchRow($, h, dir, f.name, now)
      if (r) rows.push(r)
      if (r?.state === 'running') jobs.push({ name: r.description, title: '', pct: r.done !== null && r.total ? (100 * r.done) / r.total : null, parent: '' })
      continue
    }
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    const name = f.name.slice(0, -5)
    // A shell file whose process still runs stays however long ago its file was written (its session may be gone).
    if (used.has(name) || (now - f.mtimeMs > FILE_FRESH_MS && !liveShellFiles.has(`${dir}/${f.name}`))) continue
    let text = ''
    try { text = String(await $.fs.read(`${dir}/${f.name}`)) } catch { continue }
    const p = parseProgress(text)
    // Only progress files count: inbox.json and other data files have no done/total or step.
    if (!p || DATA_FILES.has(name) || (p.done === null && !p.step)) continue
    let raw: unknown = null
    try { raw = JSON.parse(text) } catch { raw = null }
    // Stopped from the panel's [x]: it leaves RUNNING for DONE as "stopped by you", recorded once.
    if (raw && typeof raw === 'object' && (raw as Record<string, unknown>).stopped === true) {
      const r0 = raw as Record<string, unknown>
      const k = `${name}@stopped@${String(r0.stoppedAt ?? '')}`
      if (!recordedAt.has(k) && !name.startsWith('shell-')) {
        recordedAt.add(k)
        const row: Row = { id: `file:${name}`, description: name, status: 'running', startedAt: p.startedAt ?? 0, tools: 0, lastTool: '', done: p.done, total: p.total, step: p.step }
        await recordJob($, h, name, { row, raw: { ...r0, impact: ['stopped by you', ...impactLines(r0.impact)].join('\n') } }, now)
      }
      continue
    }
    // The agent the file names (progress_report records it), when this session's engine lists it.
    const ag = agentOf(raw)
    const agState = ag ? agents.find(a => a.id === ag)?.status : undefined
    // Its agent finished (or handed its report back) and nothing else of it lives: the job is over, not stuck. It goes
    // to DONE once and its file to the archive. A file whose pid, heartbeat or quiet window still lives stays.
    if (ag && !name.startsWith('shell-') && ((agState && !LIVE.has(agState)) || handedBack.has(ag) || seen.get(ag)?.lastTool === 'SubagentHandback')) {
      const pids = pidsOf(raw)
      const procs = pids.length ? await procsNow($, now) : null
      const pidsLive = pids.length > 0 && (!procs || livePidsIn(pids, procs, f.mtimeMs, now).size > 0)
      let beat = 0
      for (const lf of lifeFilesOf(raw)) { try { beat = Math.max(beat, (await $.fs.stat(expandHome(lf, h))).mtimeMs) } catch { /* none */ } }
      if (!pidsLive && !((quietUntilOf(raw) ?? 0) > now) && !(beat > f.mtimeMs && now - beat < 60_000)) {
        const row: Row = { id: `file:${name}`, description: name, status: 'running', startedAt: p.startedAt ?? 0, tools: 0, lastTool: '', done: p.done, total: p.total, step: p.step }
        const k = `${name}@agent-ended@${ag}`
        if (!recordedAt.has(k)) { recordedAt.add(k); await recordJob($, h, name, { row, raw: raw as Record<string, unknown> }, now).catch(() => undefined) }
        await archive($, dir, 'jobs', f.name, now)
        continue
      }
    }
    // A file paired with one of this session's agents is this session's, with or without its own `session`, and so is
    // one naming a live agent of this session: an agent resumed across a restart keeps the old session id in its file.
    const owner0 = pickOwner(raw)
    const owner = (!owner0.session && stamped.has(name)) || (agState && LIVE.has(agState)) ? { ...owner0, session: key } : owner0
    if (owner.cwd && !projects.has(owner.cwd)) projects.set(owner.cwd, await projectOfCwd($, h, owner.cwd, projectsText))
    const route = routeOf(owner, { key, project }, live, c => projects.get(c) ?? '')
    if (route === 'skip') continue
    const id = `file:${name}`
    if (route === 'shared') shared.add(id)
    const row: Row = { id, description: name, status: 'running', startedAt: p.startedAt ?? 0, tools: 0, lastTool: '', done: p.done, total: p.total, step: p.step }
    // A shell row's file is rewritten by this plugin every poll, so its write says nothing. It is alive while this
    // copy runs it and has read the session's checked transcript lately without finding its finished notice.
    if (name.startsWith('shell-')) {
      if ((liveShells.has(`${dir}/${f.name}`) && now - txReadAt < SHELL_TRUST_MS) || liveShellFiles.has(`${dir}/${f.name}`)) row.life = { at: now }
    } else {
      const l = await fileLife($, h, `${dir}/${f.name}`, raw, f.mtimeMs)
      if (l.at || l.until) row.life = l
    }
    rows.push(row)
    if (raw && typeof raw === 'object') fileNow.set(name, { row, raw: raw as Record<string, unknown> })
    const m = pickMeta(raw)
    const pct = p.done !== null && p.total ? (100 * p.done) / p.total : null
    if (pct === null || pct < 100) jobs.push({ name, title: m.title ?? '', pct, parent: m.parent ? slug(m.parent) : '' })
  }
  await explainWaits($, agents, rows, jobs, now, h)
  await trackRows($, dir, rows, now)
  await recordFinished($, h, dir, fileNow, now)
  return { rows, now, shared }
}

/**
 * A progress file's signs of life (alive.ts): its last write, the quiet window it announces (`quietUntil`, or an active
 * step's `expect_minutes`), the last write of each file it names (`heartbeat`, `output_file`, `transcript`), the
 * transcript and running background tasks of the subagent it names (`agent`), and its processes (`pid`, `pids`).
 */
async function fileLife($: EngineInterface, h: string, path: string, raw: unknown, mtime?: number): Promise<Life> {
  const out = new Map<string, Life>()
  let m = mtime ?? 0
  if (!m) { try { m = (await $.fs.stat(path)).mtimeMs } catch { m = 0 } }
  addLife(out, 'f', { at: m || undefined, until: quietUntilOf(raw) })
  addLife(out, 'f', { until: stepQuietUntil(raw, m) })
  for (const f of lifeFilesOf(raw)) {
    try { addLife(out, 'f', { at: (await $.fs.stat(expandHome(f, h))).mtimeMs }) } catch { /* not there yet */ }
  }
  const ag = agentOf(raw)
  if (ag) {
    const tp = txPath(ag)
    if (tp) { try { addLife(out, 'f', { at: (await $.fs.stat(tp)).mtimeMs }) } catch { /* none yet */ } }
    // Its background tasks alive at the last check (explainWaits), not every task it ever started.
    if (liveBgOf.get(ag)?.length) addLife(out, 'f', { at: await $.clock.now() })
  }
  const pids = pidsOf(raw)
  if (pids.length) {
    // The poll's one batched ps. A pid whose process started after the file was written is a reused one.
    const now = await $.clock.now()
    const procs = await procsNow($, now)
    if (procs) addLife(out, 'f', pidLife(pids, livePidsIn(pids, procs, m, now), now))
  }
  return out.get('f') ?? {}
}

/**
 * Checks where this session's transcript is, at most every minute: the last Stop's transcript_path, the saved path,
 * and this session's file under its config folder (CLAUDE_CONFIG_DIR, else ~/.claude) for its folder, else for any
 * project folder. Only a file named after this session's id that exists counts, and the newest wins, so a path saved
 * while the session ran under another config or project folder (an old copy that never sees new events) is dropped.
 */
async function resolveTx($: EngineInterface, h: string, now: number) {
  if (!h || now - txCheckAt < TX_CHECK_MS) return
  txCheckAt = now
  let sid = ''
  try { sid = await $.session.id() } catch { sid = '' }
  // A base with no main transcript yet but a subagents folder still counts, below any real transcript.
  const mtimeOf = async (b: string) => {
    try { return (await $.fs.stat(`${b}.jsonl`)).mtimeMs } catch { /* not written yet */ }
    return (await $.fs.exists(`${b}/subagents`).catch(() => false)) ? 1 : 0
  }
  const cands: { base: string; mtime: number }[] = []
  for (const b of new Set([txHook, txBase].filter(Boolean))) cands.push({ base: b, mtime: await mtimeOf(b) })
  if (sid) {
    let root = `${h}/.claude/projects`
    try { const { dir } = await sessionLogin($, h); if (dir) root = `${dir}/projects` } catch { /* default login */ }
    let own = ''
    try { own = `${root}/${(await $.session.cwd()).replace(/[^A-Za-z0-9]/g, '-')}/${sid}` } catch { own = '' }
    const m = own ? await mtimeOf(own) : 0
    if (own) cands.push({ base: own, mtime: m })
    // The session moved folders: look for its id in every project folder of this login.
    if (!m) {
      try {
        for (const d of await $.fs.list(root)) if (d.kind === 'dir') { const b = `${root}/${d.name}/${sid}`; const t = await mtimeOf(b); if (t) cands.push({ base: b, mtime: t }) }
      } catch { /* no projects folder */ }
    }
  }
  const before = txBase
  txBase = pickTxBase(cands, sid)
  if (txBase !== before) { scans.clear(); txReadAt = 0 }
}

/**
 * Real elapsed time and time left for every row with a count: a progress file without its own startedAt starts at
 * the file's birth (else when first seen), never at its last write. Time left comes from the rate (rateLeft).
 */
async function trackRows($: EngineInterface, dir: string, rows: Row[], now: number) {
  const counted = rows.filter(r => r.done !== null || !r.startedAt)
  if (!counted.length) return
  const tracks = await readTracks($, dir)
  let changed = false
  for (const r of counted) {
    const k = slug(r.description)
    const prev = tracks[k]
    const born = !prev && r.id.startsWith('file:') && !r.startedAt ? await bornOf($, `${dir}/${k}.json`) : 0
    const t = trackJob(prev, now, r.done, born)
    if (t !== prev) { tracks[k] = t; changed = true }
    // A start the job reported, or its file's birth, can average a rate. First seen cannot (it was already part done),
    // and an agent's start is the agent's, not its count's.
    const base = r.startedAt || (t.start < t.at ? t.start : 0)
    if (!r.startedAt) r.startedAt = t.start
    const left = rateLeft(t, now, r.done, r.total, r.step, /^(file|watch):/.test(r.id) && base ? base : undefined)
    if (left) r.eta = left
  }
  for (const [k, t] of Object.entries(tracks)) if (now - t.seen > TRACK_KEEP_MS) { delete tracks[k]; changed = true }
  if (changed) await $.fs.write(`${dir}/${TRACK_REL}`, JSON.stringify(tracks)).catch(() => undefined)
}

// ---- Done records (done.ts): a job's or agent's impact, kept after its progress file is gone ----

type FileJob = { row: Row; raw: Record<string, unknown> }
// Progress-file jobs this session showed last poll, and the ones already recorded at 100% (by slug and start).
let filesBefore = new Map<string, FileJob>()
const recordedAt = new Set<string>()
// Each live agent's progress file as last read, for its title, why and impact once it is done.
const agentFiles = new Map<string, Record<string, unknown>>()
// Agents whose SubagentHandback was recorded: a later SubagentStop keeps that report.
const handedBack = new Set<string>()

const strOf = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** A done record for a progress-file job. */
async function recordJob($: EngineInterface, h: string, name: string, j: FileJob, now: number) {
  let session = strOf(j.raw.session)
  if (!session) { try { session = await $.session.id() } catch { session = undefined } }
  await saveDone($, h, {
    slug: name, title: strOf(j.raw.title) ?? '', why: strOf(j.raw.why), impact: impactLines(j.raw.impact), step: j.row.step || undefined,
    area: strOf(j.raw.area),
    started: j.row.startedAt || undefined, finished: now, session, kind: 'job',
  }).catch(() => undefined)
}

/**
 * A job counts as finished when its file is gone since the last poll, or when it first reports done == total.
 * A file that is still there but no longer shown (stale, or another session's now) is not a finish.
 * Shell command rows (shell-*) are not tasks and keep no record.
 */
async function recordFinished($: EngineInterface, h: string, dir: string, now: Map<string, FileJob>, at: number) {
  for (const [name, j] of now) {
    const r = j.row
    const k = `${name}@${r.startedAt}`
    if (r.done !== null && r.total !== null && r.done >= r.total && !recordedAt.has(k) && !name.startsWith('shell-')) {
      recordedAt.add(k)
      await recordJob($, h, name, j, at)
    }
  }
  for (const [name, j] of filesBefore) {
    if (now.has(name) || name.startsWith('shell-')) continue
    if (await $.fs.exists(`${dir}/${name}.json`).catch(() => true)) continue
    const k = `${name}@${j.row.startedAt}`
    // Already recorded at 100%: record again only to pick up an impact written since.
    if (recordedAt.has(k) && !impactLines(j.raw.impact).length) continue
    recordedAt.add(k)
    await recordJob($, h, name, j, at)
  }
  filesBefore = now
  if (recordedAt.size > 500) recordedAt.clear()
}

/**
 * A done record for an agent: its final report as a short impact (done.ts summarize), unless its progress file named
 * an impact, or a progress_report with impact recorded it in the last 30 minutes.
 */
async function recordAgent($: EngineInterface, agentId: string, report: string, txPathOf = '') {
  const h = await resolveHome($)
  if (!h) return
  let desc = ''
  try { desc = (await $.agent.list()).find(a => a.id === agentId)?.description ?? '' } catch { desc = '' }
  if (!desc && txPathOf) {
    try { desc = String((JSON.parse(String(await $.fs.read(txPathOf.replace(/\.jsonl$/, '.meta.json')))) as { description?: unknown }).description ?? '') } catch { desc = '' }
  }
  if (!desc) return
  const key = slug(desc)
  const raw = agentFiles.get(agentId) ?? {}
  const now = await $.clock.now()
  let impact = impactLines(raw.impact)
  if (!impact.length) {
    try {
      const prev = parseDone(String(await $.fs.read(`${h}/${DONE_REL}/${key}.json`)))
      if (prev && prev.impact.length && prev.kind === 'job' && now - prev.finished < 30 * 60_000) impact = prev.impact
    } catch { /* none */ }
  }
  if (!impact.length) impact = summarize(report)
  let session = ''
  try { session = await $.session.id() } catch { session = '' }
  await saveDone($, h, {
    slug: key, title: strOf(raw.title) ?? desc, why: strOf(raw.why), impact, step: strOf(raw.step), area: strOf(raw.area),
    started: Math.max(seen.get(agentId)?.startedAt ?? 0, typeof raw.startedAt === 'number' ? raw.startedAt : 0) || undefined, finished: now, session: session || undefined, kind: 'agent',
  }).catch(() => undefined)
}

/** Folds or unfolds status line sections; the grouped status line shows a folded one as "▸ NAME (count)". */
async function fold($: EngineInterface, arg: string): Promise<string> {
  const [verb, what = ''] = arg.split(/\s+/)
  const h = await resolveHome($)
  if (!h) return 'No home folder found.'
  const file = `${dirOf(h)}/.state/folded.txt`
  let cur = new Set<string>()
  try { cur = new Set(String(await $.fs.read(file)).split(/\s+/).filter(Boolean)) } catch { /* none folded */ }
  const targets = what === 'all' ? SECTIONS : SECTIONS.filter(x => x === what || (what === 'to-do' && x === 'todo'))
  if (!targets.length) return USAGE
  for (const t of targets) {
    if (verb === 'fold' || (verb === 'toggle' && !cur.has(t))) cur.add(t)
    else cur.delete(t)
  }
  await $.fs.write(file, [...cur].join('\n'))
  return cur.size ? `Folded: ${[...cur].join(', ')}.` : 'All sections open.'
}

let sessionKey = ''
let seenLoaded = false
async function sessionKeyOf($: EngineInterface): Promise<string> {
  if (!sessionKey) { try { sessionKey = keyOf(await $.session.id()) } catch { sessionKey = 'main' } }
  return sessionKey
}

// Each session writes its own subagents to agents-<session>.txt, so two open sessions never overwrite each other.
// Job files that name this session (or its project) go to jobs-<session>.txt. Job files that name no owner are the
// same for every session, so they go to one shared jobs.txt.
// Background shells end when the transcript shows their finished notice. Stop hooks don't always list background
// tasks, so a row could otherwise stay "running in the background" long after the command ended. Checked every 30 s.
let shellCheckAt = 0
// Background task ids the main transcript reports finished, from its lines read so far.
const mainEnded = new Set<string>()
async function endFinishedShells($: EngineInterface) {
  const now = await $.clock.now()
  const h = await resolveHome($)
  await resolveTx($, h, now)
  if (!txBase || now - shellCheckAt < 30_000) return
  // This session's shell rows this copy does not run (started before a /reload-plugins): cleared once they finished.
  const orphans = new Map<string, string>()
  if (h) {
    let sid = ''
    try { sid = await $.session.id() } catch { sid = '' }
    try {
      for (const f of await $.fs.list(dirOf(h))) {
        const path = `${dirOf(h)}/${f.name}`
        if (f.kind !== 'file' || !f.name.startsWith('shell-') || !f.name.endsWith('.json') || liveShells.has(path)) continue
        try {
          const r = JSON.parse(String(await $.fs.read(path))) as { session?: unknown; taskId?: unknown; step?: unknown; title?: unknown }
          if (sid && r.session === sid && typeof r.taskId === 'string' && r.taskId) {
            orphans.set(path, r.taskId)
            // An older build called "Run the backfill on the AWS server" a server: it is a background job.
            if (r.step === 'serving' && typeof r.title === 'string' && remoteServerWork(r.title)) await $.fs.write(path, JSON.stringify({ ...r, step: 'running in the background' })).catch(() => undefined)
          }
        } catch { /* half written */ }
      }
    } catch { /* none */ }
  }
  const ids = [...backgroundShellIds(), ...orphans.values()]
  if (!ids.length) return
  shellCheckAt = now
  // Only the main transcript's new lines (it grows past 200 MB): every finished notice seen so far is kept.
  const r = await readNewLines($, `${txBase}.jsonl`)
  if (!r) return
  if (r.fresh) mainEnded.clear()
  for (const id of endedTaskIds(r.text.replace(/\\n/g, '\n'))) mainEnded.add(id)
  if (mainEnded.size > 2000) for (const id of [...mainEnded].slice(0, mainEnded.size - 2000)) mainEnded.delete(id)
  txReadAt = now
  const done = new Set(ids.filter(id => mainEnded.has(id)))
  if (!done.size) return
  // A task whose shell is gone but whose work goes on (an orphaned child, seen by its pid): its row stays until the
  // process ends, which the ghost sweep sees (sweep.ts). A live job is never hidden.
  for (const id of await orphanBacked($, now, done)) done.delete(id)
  if (!done.size) return
  await endShellsFor($, done)
  for (const [path, id] of orphans) if (done.has(id)) await $.process.run(['rm', '-f', path]).catch(() => undefined)
}

/**
 * Of the given task ids, those whose shell is over but whose work goes on: a pid the ghost sweep recorded for it (its
 * command's process, a child) is still alive, orphaned to pid 1 when its shell was killed. Their rows stay until the
 * process ends, which the sweep sees (sweep.ts). A live job is never hidden.
 */
async function orphanBacked($: EngineInterface, now: number, ids: ReadonlySet<string>): Promise<string[]> {
  const over = [...liveShells].filter(([, s]) => s.taskId && ids.has(s.taskId))
  if (!over.length) return []
  procsDone = false
  const procs = await procsNow($, now)
  // No process list: the task's own notice stands (it is over as far as anything can tell).
  if (!procs) return []
  const out: string[] = []
  for (const [path, s] of over) {
    let sf
    try { sf = parseShellFile(JSON.parse(s.body)) } catch { continue }
    // A pid recorded for it, or a process running its command (an orphaned child whose shell was killed).
    if (livePidsIn(sf.pids, procs, now, now).size || shellProc(sf, procs, now, now)) { out.push(s.taskId!); liveShellFiles.add(path) }
  }
  return out
}

/** The session's transcript: from the last Stop, else its folder under this login's config dir. */
async function transcriptFile($: EngineInterface, h: string): Promise<string> {
  if (txBase) return `${txBase}.jsonl`
  try {
    const { dir } = await sessionLogin($, h)
    return `${dir || `${h}/.claude`}/projects/${(await $.session.cwd()).replace(/[^A-Za-z0-9]/g, '-')}/${await $.session.id()}.jsonl`
  } catch { return '' }
}

// This copy's claim on the session (owner.ts): a copy another one replaced writes nothing.
let owner = newOwner(0)
const ownsSession = async ($: EngineInterface) => owns($, owner, await resolveHome($), await sessionKeyOf($))

// This session's turn rows the current turn does not own (an older build lost track of one when the session's folder
// changed mid-turn, or a copy before a /reload-plugins left one): removed, checked every 30 s.
let sweepAt = 0
async function sweepTurnRows($: EngineInterface) {
  const now = await $.clock.now()
  if (now - sweepAt < 30_000) return
  sweepAt = now
  const h = await resolveHome($)
  if (!h) return
  let sid = ''
  try { sid = await $.session.id() } catch { return }
  const dir = dirOf(h)
  const found: { name: string; session: string; bar: boolean }[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.startsWith('working-') || !f.name.endsWith('.json')) continue
    try { const r = JSON.parse(String(await $.fs.read(`${dir}/${f.name}`))) as { session?: unknown; total?: unknown }; found.push({ name: f.name, session: typeof r.session === 'string' ? r.session : '', bar: r.total !== undefined }) } catch { /* half written */ }
  }
  for (const path of orphanTurnRows(found, dir, sid, turn.shown ? turn.path : '')) await $.process.run(['rm', '-f', path]).catch(() => undefined)
}

// Ghost rows (sweep.ts): every shell file checked against the process list, every SWEEP_EVERY_MS.
let sweptAt = 0
// Shell files a process of which ran at the last sweep (their rows are alive, whoever started them).
const liveShellFiles = new Set<string>()

/** Keys of the open sessions: those whose claims file was written lately, and this one. */
async function openSessions($: EngineInterface, dir: string, now: number): Promise<Set<string>> {
  const out = new Set<string>([await sessionKeyOf($)])
  try {
    for (const f of await $.fs.list(`${dir}/.state`)) {
      if (f.kind === 'file' && f.name.startsWith('claims-') && f.name.endsWith('.txt') && now - f.mtimeMs < SESSION_LIVE_MS) out.add(f.name.slice(7, -4))
    }
  } catch { /* none */ }
  return out
}

/** Moves a swept file to the archive (never deletes it). */
async function archive($: EngineInterface, dir: string, kind: 'shells' | 'jobs', name: string, now: number) {
  const to = archivePath(dir, kind, name, now)
  await $.process.run(['mkdir', '-p', to.slice(0, to.lastIndexOf('/'))], { timeoutMs: 3000 }).catch(() => undefined)
  await $.process.run(['mv', '-f', `${dir}/${name}`, to], { timeoutMs: 3000 }).catch(() => undefined)
}

/**
 * Ends or archives shell rows whose process is gone and progress files whose owner is gone (sweep.ts), so no row stays
 * running without a live backing. A shell row with a live process is kept whoever owns it.
 */
async function sweepGhosts($: EngineInterface) {
  const now = await $.clock.now()
  if (now - sweptAt < SWEEP_EVERY_MS) return
  sweptAt = now
  const h = await resolveHome($)
  if (!h) return
  const dir = dirOf(h)
  const me = await sessionKeyOf($)
  let files: Awaited<ReturnType<typeof $.fs.list>> = []
  try { files = await $.fs.list(dir) } catch { return }
  const shells = files.filter(f => f.kind === 'file' && f.name.startsWith('shell-') && f.name.endsWith('.json'))
  const old = files.filter(f => f.kind === 'file' && !f.name.startsWith('shell-') && f.name.endsWith('.json') && !f.name.endsWith(WATCH) && !DATA_FILES.has(f.name.slice(0, -5)) && now - f.mtimeMs > STALE_FILE_MS)
  if (!shells.length && !old.length) { liveShellFiles.clear(); return }
  procsDone = false
  const procs = await procsNow($, now)
  const open = await openSessions($, dir, now)
  const live = new Set<string>()
  for (const f of shells) {
    const path = `${dir}/${f.name}`
    let raw: unknown
    try { raw = JSON.parse(String(await $.fs.read(path))) } catch { continue }
    const sf = parseShellFile(raw)
    const mine = liveShells.has(path)
    const v = shellVerdict(sf, { mine, ownerKey: sf.session ? keyOf(sf.session) : '', me, openSessions: open, procs, writtenAt: f.mtimeMs, now })
    if (v === 'live') {
      live.add(path)
      // Keep the pids it runs as, so an orphaned child still counts after its shell is gone.
      const s = liveShells.get(path)
      const p = procs ? shellProc(sf, procs, f.mtimeMs, now) : null
      if (s && p) {
        const pids = treeOf(p.pid, procs!)
        try {
          const body = JSON.parse(s.body) as Record<string, unknown>
          if (JSON.stringify(body.pids) !== JSON.stringify(pids)) { s.body = JSON.stringify({ ...body, pids }); await $.fs.write(path, s.body).catch(() => undefined) }
        } catch { /* keep the old body */ }
      }
    } else if (v === 'end') await endShell($, path)
    else if (v === 'archive') { liveShells.delete(path); await archive($, dir, 'shells', f.name, now) }
  }
  liveShellFiles.clear()
  for (const p of live) liveShellFiles.add(p)
  for (const f of old) {
    let raw: unknown
    try { raw = JSON.parse(String(await $.fs.read(`${dir}/${f.name}`))) } catch { continue }
    const p = parseProgress(JSON.stringify(raw))
    if (!p || (p.done === null && !p.step)) continue
    const owner = pickOwner(raw)
    let lifeAt = 0
    for (const lf of lifeFilesOf(raw)) { try { lifeAt = Math.max(lifeAt, (await $.fs.stat(expandHome(lf, h))).mtimeMs) } catch { /* none */ } }
    const pids = pidsOf(raw)
    const livePids = pids.length && procs ? livePidsIn(pids, procs, f.mtimeMs, now).size : pids.length ? 1 : 0
    if (staleProgress({ ownerKey: owner.session ? keyOf(owner.session) : '', me, openSessions: open, writtenAt: f.mtimeMs, lifeAt, until: quietUntilOf(raw) ?? 0, livePids, now })) await archive($, dir, 'jobs', f.name, now)
  }
}

// The session this one is a background fork of (sweep.ts forkParentOf): '' none, null not looked up yet.
let forkParent: string | null = null
async function forkParentKey($: EngineInterface, h: string): Promise<string> {
  if (forkParent !== null) return forkParent
  forkParent = ''
  try {
    const pid = (await $.process.run(['/bin/sh', '-c', 'echo $PPID'], { timeoutMs: 3000 })).stdout.trim()
    if (!/^\d+$/.test(pid)) return forkParent
    const { dir } = await sessionLogin($, h)
    let kind = ''
    try { kind = String((JSON.parse(String(await $.fs.read(`${dir || `${h}/.claude`}/sessions/${pid}.json`))) as { kind?: unknown }).kind ?? '') } catch { kind = '' }
    if (kind !== 'bg') return forkParent
    const cmd = (await $.process.run(['ps', '-ww', '-o', 'command=', '-p', pid], { timeoutMs: 3000 })).stdout
    forkParent = forkParentOf(cmd, kind, keyOf)
  } catch { forkParent = '' }
  return forkParent
}

async function poll($: EngineInterface) {
  if (!(await ownsSession($))) return
  await endFinishedShells($).catch(() => undefined)
  await sweepGhosts($).catch(() => undefined)
  await touchShells($)
  await tickTurn($, await resolveHome($), backgroundNote(await $.clock.now())).catch(() => undefined)
  await sweepTurnRows($).catch(() => undefined)
  const { rows, now, shared } = await collect($)
  const home = await resolveHome($)
  if (!home) return
  await sessionKeyOf($)
  const agents = rows.filter(r => !r.id.startsWith('file:'))
  const mine = rows.filter(r => r.id.startsWith('file:') && !shared.has(r.id))
  const jobs = rows.filter(r => shared.has(r.id))
  // Chrome status refreshes on every poll too, so it shows after a reload or a /chrome switch.
  void Promise.all([sessionProject($, home), transcriptFile($, home)]).then(([p, tx]) => readChrome($, home, sessionKey, p.slug, tx)).catch(() => undefined)
  // The project's localhost servers, listed under the panel's job list (read at most every 10 s).
  void sessionProject($, home).then(p => readLocal($, p.root, p.cwd, home, p.slug)).catch(() => undefined)
  const base = `${dirOf(home)}/.lines`
  try { await $.fs.write(`${base}/agents-${sessionKey}.txt`, lines(agents, now).join('\n')) } catch { /* next poll */ }
  try { await $.fs.write(`${base}/jobs-${sessionKey}.txt`, lines(mine, now).join('\n')) } catch { /* next poll */ }
  try { await $.fs.write(`${base}/jobs.txt`, lines(jobs, now).join('\n')) } catch { /* next poll */ }
  // A background fork's agents and jobs also show in the session it was forked from, where the person looks.
  const parent = await forkParentKey($, home)
  if (parent && parent !== sessionKey) { try { await $.fs.write(`${dirOf(home)}/${forkLinesRel(sessionKey, parent)}`, [...lines(agents, now), ...lines(mine, now)].join('\n')) } catch { /* next poll */ } }
  // Signs of life beyond the numbers, for group.py's stuck mark (alive.ts).
  const life: Record<string, Life> = {}
  for (const r of rows) if (r.life && (r.life.at || r.life.until)) life[slug(r.description)] = r.life
  try { await $.fs.write(`${dirOf(home)}/${aliveRel(sessionKey)}`, JSON.stringify(life)) } catch { /* next poll */ }
}

async function statusLineCommand($: EngineInterface): Promise<string | undefined> {
  try {
    const v = (await $.settings.read({ key: 'statusLine' })) as { type?: string; command?: string } | undefined
    return v && v.type === 'command' && typeof v.command === 'string' ? v.command : undefined
  } catch { return undefined }
}

const snippet = SNIPPET

/** Plain `/progress-bar`: the bars as text, and the Status panel opens beside the chat once the script is installed. */
async function showAndOpen($: EngineInterface): Promise<string> {
  const text = await show($)
  const h = await resolveHome($)
  if (h && (await $.fs.exists(`${h}/${SCRIPT_REL}`).catch(() => false))) {
    let note = 'Status panel opened.'
    try { note = await panelCommand($, h, '') } catch { /* the text still shows */ }
    return `${text}\n${note}`
  }
  return text
}

async function show($: EngineInterface) {
  const { rows, now } = await collect($)
  const h = await resolveHome($)
  const current = await statusLineCommand($)
  const installed = h ? await $.fs.exists(`${h}/${SCRIPT_REL}`).catch(() => false) : false
  const wired = !!current && current.includes(SCRIPT_REL)
  const bars = rows.length ? lines(rows, now).join('\n') : 'No running jobs. Try `/progress-bar demo`.'
  const setup = wired
    ? 'Status line: on.'
    : installed
      ? `Status line: script installed, not in settings yet. Add to ~/.claude/settings.json:\n  ${snippet}`
      : 'Status line: off. Run `/progress-bar setup`.'
  return `${bars}\n\n${setup}`
}

/** The merged settings with the status line pointing at the plugin's script, unless a settings file already does. */
export function withStatusLine<S extends Record<string, unknown>>(s: S): S {
  const cur = s.statusLine as { command?: unknown } | undefined
  if (cur && typeof cur.command === 'string' && cur.command.includes(SCRIPT_REL)) return s
  return { ...s, statusLine: { type: 'command', command: `~/${SCRIPT_REL}`, refreshInterval: 1 } }
}

/** The status line command the settings files hold (highest precedence first), before this plugin adds its own. */
async function ownStatusLine($: EngineInterface): Promise<string | undefined> {
  for (const source of ['policy', 'flag', 'local', 'project', 'user'] as const) {
    try {
      const v = (await $.settings.read({ source })).statusLine as { type?: string; command?: string } | undefined
      if (v && v.type === 'command' && typeof v.command === 'string') return v.command
    } catch { /* next source */ }
  }
  return undefined
}

/**
 * First run and every session start: writes the status line script, group.py and the rest, chaining a status line
 * the person already had (as setup does). The settings.read hook then points the status line at it, so nothing
 * needs setting up by hand.
 */
async function ensureInstalled($: EngineInterface) {
  const h = await resolveHome($)
  if (!h) return
  const path = `${h}/${SCRIPT_REL}`
  const current = await ownStatusLine($)
  const prev = await chainable($, h, current) ?? await installedPrev($, h, path)
  const script = statusScript(prev)
  let old = ''
  try { old = String(await $.fs.read(path)) } catch { old = '' }
  if (old !== script) {
    await $.fs.write(path, script)
    await $.process.run(['chmod', '+x', path]).catch(() => undefined)
  }
  await writeLib($, h)
}

async function setup($: EngineInterface) {
  const h = await resolveHome($)
  if (!h) return 'Could not find your home folder ($HOME is unset).'
  const current = await ownStatusLine($) ?? await statusLineCommand($)
  const path = `${h}/${SCRIPT_REL}`
  const prev = await chainable($, h, current) ?? await installedPrev($, h, path)
  await $.fs.write(path, statusScript(prev))
  await writeLib($, h)
  await $.process.run(['chmod', '+x', path]).catch(() => undefined)
  const chain = prev ? `\nIt runs your current status line after the bars: ${prev}` : ''
  const done = current?.includes(SCRIPT_REL)
    ? 'Your settings already point at it.'
    : `Add this to ~/.claude/settings.json (replacing any "statusLine" there):\n  ${snippet}`
  return `Wrote ${path}, with group.py, events.py and checkpoint.py beside it.${chain}\n${done}\n"refreshInterval": 1 redraws the status line every second.`
}




/** Rewrites an installed script and group.py with this version's, keeping the chained command. No-op when not installed. */
async function refreshInstalled($: EngineInterface) {
  const h = await resolveHome($)
  const path = `${h}/${SCRIPT_REL}`
  if (!h || !(await $.fs.exists(path).catch(() => false))) return
  await $.fs.write(path, statusScript(await installedPrev($, h, path)))
  await writeLib($, h)
}

/** `/progress-bar panel [on|off]`: the panel runs the installed script, so it needs setup first. */
async function panel($: EngineInterface, arg: string): Promise<string> {
  const h = await resolveHome($)
  if (h && arg !== 'off' && !(await $.fs.exists(`${h}/${SCRIPT_REL}`).catch(() => false))) return 'The Status panel draws the status line script. Run `/progress-bar setup` first.'
  if (arg === 'on') await refreshInstalled($)
  return panelCommand($, h, arg)
}

/** `/progress-bar setup mac-clicks [off]`: also refreshes group.py, which draws the header links. */
async function setupMacClicks($: EngineInterface, mode: 'on' | 'off') {
  const h = await resolveHome($)
  if (!h) return 'Could not find your home folder ($HOME is unset).'
  const text = await macClicks($, h, mode)
  if (mode === 'on' && text.startsWith('Click to fold is on')) await writeLib($, h)
  return text
}

/** `/progress-bar todo ...`: list, add, done, clear in this session's project list (project.ts). */
async function todo($: EngineInterface, rest: string): Promise<string> {
  const h = await resolveHome($)
  if (!h) return 'Could not find your home folder ($HOME is unset).'
  const proj = await sessionProject($, h)
  const file = proj.path
  let text = ''
  try { text = String(await $.fs.read(file)) } catch { /* none yet */ }
  const todoList = (t: string) => {
    const l = listOf(t)
    return l.startsWith('No to-dos.') ? `No to-dos for ${proj.slug}. Add one with /progress-bar todo add [name] <text>` : l
  }
  const [verb = '', ...more] = rest.split(/\s+/)
  const arg = rest.slice(verb.length).trim()
  switch (verb.toLowerCase()) {
    case '':
    case 'list':
      return todoList(text)
    case 'add': {
      if (!arg || /^\[[^\]]+\]$/.test(arg)) return 'Usage: /progress-bar todo add [name] <text>'
      const r = todoAdd(text, arg)
      await $.fs.write(file, r.text)
      return `Added to [${r.heading}].\n${todoList(r.text)}`
    }
    case 'done': {
      if (!more.length) return 'Usage: /progress-bar todo done <n|text>'
      const r = todoDone(text, arg)
      if (!r) return `No open to-do matches "${arg}".\n${todoList(text)}`
      await $.fs.write(file, r.text)
      return `Done: ${r.item.text}`
    }
    case 'clear': {
      const r = todoClear(text)
      if (r.removed) await $.fs.write(file, r.text)
      return r.removed ? `Removed ${r.removed} done item${r.removed === 1 ? '' : 's'}.` : 'Nothing done to clear.'
    }
    default:
      return USAGE
  }
}

async function demo($: EngineInterface) {
  const h = await resolveHome($)
  if (!h) return 'Could not find your home folder ($HOME is unset).'
  const path = `${dirOf(h)}/${DEMO}.json`
  const startedAt = await $.clock.now()
  const total = 20
  let done = 0
  const write = () => $.fs.write(path, JSON.stringify({ done, total, step: `demo step ${done}`, startedAt }))
  await write()
  const tick = $.clock.every(1000, async () => {
    done += 1
    if (done > total) {
      tick.cancel()
      await $.process.run(['rm', '-f', path]).catch(() => undefined)
      return
    }
    await write()
    await poll($)
  })
  await poll($)
  return `Demo job started: ${path} counts to ${total} over 20 s, then deletes itself.`
}

async function clear($: EngineInterface) {
  const h = await resolveHome($)
  if (!h) return 'Could not find your home folder ($HOME is unset).'
  const now = await $.clock.now()
  const dir = dirOf(h)
  const stale: string[] = []
  for (const [sub, maxAge] of [['', FILE_FRESH_MS], ['/.lines', 2 * 60_000]] as const) {
    let files: Awaited<ReturnType<typeof $.fs.list>> = []
    try { files = await $.fs.list(dir + sub) } catch { files = [] }
    for (const f of files) {
      if (f.kind !== 'file' || !/\.(json|txt)$/.test(f.name) || now - f.mtimeMs <= maxAge) continue
      // A watch file is written once; it is stale only when its job no longer shows.
      if (sub === '' && f.name.endsWith(WATCH) && (await watchRow($, h, dir, f.name, now))) continue
      stale.push(`${dir}${sub}/${f.name}`)
    }
  }
  if (stale.length) await $.process.run(['rm', '-f', ...stale]).catch(() => undefined)
  return stale.length ? `Removed ${stale.length} stale file${stale.length === 1 ? '' : 's'}.` : 'Nothing stale.'
}

// Set when the settings.read hook runs on a merged read. Another plugin's hook that answers first skips it.
let hookApplied = false
const HOOK_CHECK_MS = 15_000

export const register: Register = (on, options) => {
  registerPanel(on)
  // Zero setup: on by default, off from /config (progress-bar.statusLine, progress-bar.openPanel).
  const autoStatusLine = options?.statusLine !== false
  const autoPanel = options?.openPanel !== false
  // Off unless turned on in /config: the meter costs a small Claude call every 30 minutes.
  const usageMeter = options?.usageMeter === true
  setUsageMeter(usageMeter)
  // The Codex meter rides on the usage meter: on with it unless codexMeter is off. Its reading costs no tokens.
  const codexMeter = usageMeter && options?.codexMeter !== false
  setCodexMeter(codexMeter)
  // Off by default: account emails show masked in the panel and the Chrome part.
  setHideEmails(options?.hideEmails === true)
  // On by default: a running row lists its step checklist under it without opening its card.
  setInlineSteps(options?.inlineSteps !== false)
  // On by default: Claude is told once to report multi-step work, and a long busy turn shows as a row (auto.ts).
  const autoReport = options?.autoReport !== false
  setAutoReport(autoReport)

  // Group chat (off by default, on from /config): this session reads and posts in the machine's group chat. The
  // collaborator's new lines are attached to the person's own next prompt as fenced, quoted data (hooks/groupchat.ts).
  const groupChat = options?.groupChat === true
  // Agent link (off by default): only this lets the plugin install and start the agent daemon (agentd.py setup --auto).
  const agentLink = options?.agentLink === true
  // One prompt.compose hook (a second without a matcher is refused): the report note, then the group chat section.
  if (autoReport || groupChat) {
    on('prompt.compose', async ($, e, next) => {
      const r = await next(e)
      let sections = r.sections
      if (autoReport) sections = withReportSection(sections, e.traits)
      if (groupChat) sections = withChatSection(sections, CHAT_NOTE, e.traits)
      return { ...r, sections }
    })
  }
  if (groupChat) {
    on('tool.call', { tool: 'mcp__progress-bar__chat_read' }, async ($, e) => {
      return { result: await chatRead($, (e as unknown as { lines?: unknown }).lines) }
    })
    on('tool.call', { tool: 'mcp__progress-bar__chat_say' }, async ($, e) => {
      return { result: await chatSay($, await sessionKeyOf($), (e as unknown as { text?: unknown }).text) }
    })
  }

  // The main session's turns: one that runs long with several tool calls shows as a working row until it ends.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) await startTurn($, await resolveHome($), e.text).catch(() => undefined)
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) { await endTurn($, await resolveHome($)).catch(() => undefined); void poll($).catch(() => undefined) }
    return r
  })

  // The status line points at the plugin's script, unless a settings file already does. A status line the person
  // had is chained inside the script (its prev= line), so it still prints below the bars.
  if (autoStatusLine) {
    on('settings.read', async ($, e, next) => {
      const s = await next(e)
      if (!e.source) hookApplied = true
      return e.source ? s : withStatusLine(s)
    })
  }

  // progress_report: a bar with this session's id and folder filled in.
  on('tool.call', { tool: 'mcp__progress-bar__progress_report' }, async ($, e) => {
    const i = e as unknown as Record<string, unknown>
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    // A list may arrive as JSON text. Anything else passes through, so writeReport can say it was not a list.
    const listArg = (v: unknown) => { if (typeof v !== 'string') return v; try { return JSON.parse(v) as unknown } catch { return v } }
    // The model reports this turn itself, so the turn's fallback row goes.
    if (!e.agentId && i.finished !== true) turn.reported = true
    // This session's own job names the work: its title titles the turn row of a later turn that does not report.
    if (!e.agentId) { if (i.finished === true) setReportTitle('', 0); else if (str(i.title) || str(i.label)) setReportTitle(str(i.title) || str(i.label) || '', await $.clock.now()) }
    // The calling subagent's id goes in the file, so its transcript keeps the row alive however the file is named.
    const text = await writeReport($, await resolveHome($), { agent: e.agentId, title: str(i.title) ?? '', label: str(i.label), done: num(i.done), total: num(i.total), step: str(i.step), why: str(i.why), parent: str(i.parent), slug: str(i.slug), impact: str(i.impact), area: str(i.area), finished: i.finished === true, expectMinutes: num(i.expect_minutes) ?? (typeof i.expect_minutes === 'string' ? num(Number(i.expect_minutes)) : undefined), heartbeat: str(i.heartbeat), steps: listArg(i.steps), stepStates: listArg(i.step_states) })
    await poll($).catch(() => undefined)
    return { result: text }
  })

  // The main session's own task list shows as one bar, with no skill needed. Subagents already have their lines.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId && !('deny' in r && r.deny)) {
      const todos = (e as unknown as { todos?: Task[] }).todos
      if (Array.isArray(todos)) { turn.taskBar = await mirrorTasks($, await resolveHome($), todos).catch(() => false); await poll($).catch(() => undefined) }
    }
    return r
  })
  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId && !('deny' in r && r.deny) && !r.isError) {
      taskCreated(e as unknown as { subject?: unknown; activeForm?: unknown }, r.result)
      turn.taskBar = await mirrorTasks($, await resolveHome($), taskList()).catch(() => false)
      await poll($).catch(() => undefined)
    }
    return r
  })
  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId && !('deny' in r && r.deny) && !r.isError) {
      taskUpdated(e as unknown as { taskId?: unknown; status?: unknown; subject?: unknown; activeForm?: unknown })
      turn.taskBar = await mirrorTasks($, await resolveHome($), taskList()).catch(() => false)
      await poll($).catch(() => undefined)
    }
    return r
  })

  // A main-session Bash command running over a minute, or in the background, shows as a working row.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.agentId) return next(e)
    const h = await resolveHome($)
    if (!h) return next(e)
    const b = e as unknown as { command?: unknown; description?: unknown; run_in_background?: unknown }
    const description = typeof b.description === 'string' ? b.description : ''
    const command = typeof b.command === 'string' ? b.command : ''
    let over = false
    let path = ''
    void $.clock.sleep(LONG_BASH_MS).then(async () => { if (!over) { path = await startShell($, h, description, command); void poll($).catch(() => undefined) } }).catch(() => undefined)
    let r
    try { r = await next(e) } finally { over = true }
    if (path) await endShell($, path)
    const taskId = !('deny' in r && r.deny) ? (r.result as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId : undefined
    if (typeof taskId === 'string' && taskId) { await startShell($, h, description, command, taskId); void poll($).catch(() => undefined) }
    return r
  })

  // At each stop, background shells the session no longer lists as running are over.
  on('classic.Stop', async ($, e, next) => {
    const i = e as unknown as { background_tasks?: { id: string; status?: string }[]; transcript_path?: unknown }
    const running = i.background_tasks
    if (Array.isArray(running)) {
      // A task the session lists as over whose orphaned work still runs keeps its row (orphanBacked).
      const listed = new Set(running.filter(t => !t.status || /running|pending/.test(t.status)).map(t => t.id))
      const over = new Set(backgroundShellIds().filter(id => !listed.has(id)))
      const keep = over.size ? await orphanBacked($, await $.clock.now(), over).catch(() => [] as string[]) : []
      await endBackground($, [...running, ...keep.map(id => ({ id, status: 'running' }))]).catch(() => undefined)
    }
    if (typeof i.transcript_path === 'string' && i.transcript_path.endsWith('.jsonl')) { txHook = i.transcript_path.slice(0, -6); txBase = txHook; txCheckAt = 0 }
    snap = snapOf(running, await $.clock.now()) ?? snap
    return next(e)
  })

  // A subagent's turn ended: the session's in-flight tasks then, and where its transcript is.
  on('classic.SubagentStop', async ($, e, next) => {
    const i = e as unknown as { agent_id?: unknown; agent_transcript_path?: unknown; background_tasks?: unknown }
    if (typeof i.agent_id === 'string' && typeof i.agent_transcript_path === 'string' && i.agent_transcript_path) txOf.set(i.agent_id, i.agent_transcript_path)
    snap = snapOf(i.background_tasks, await $.clock.now()) ?? snap
    // Its turn ended: record its final report as its impact, unless its SubagentHandback was recorded already.
    const id = typeof i.agent_id === 'string' ? i.agent_id : ''
    const tx = typeof i.agent_transcript_path === 'string' ? i.agent_transcript_path : ''
    if (id && tx && !handedBack.has(id)) {
      try {
        // The report is at the end: its last 4 MB, never the whole transcript.
        const rep = reportOf((await $.process.run(['tail', '-c', String(TX_TAIL), tx], { timeoutMs: 3000 })).stdout)
        if (rep.text) await recordAgent($, id, rep.text, tx)
      } catch { /* no transcript */ }
    }
    return next(e)
  })

  // Every call: the key guard and subagent tracking below, then Claude in Chrome's browser and Google account from
  // the call's own result (chrome.ts). One unmatched tool.call hook only.
  on('tool.call', async ($, e, next) => {
    const r = await (async () => {
      // The channel's private keys never reach the model: a Read, Grep or Bash call naming that folder is refused.
      const i = e as unknown as { file_path?: unknown; path?: unknown; command?: unknown }
      const text = [i.file_path, i.path, i.command].filter(x => typeof x === 'string').join(' ')
      if (/(^|[\s/"'])\.claude-progress\/channel\/keys(\/|\b)|channel\/keys\/(enc|sign)\.pem/.test(text)) return { deny: 'progress-bar: the secure channel private keys stay private. Nothing may read them.' }
      const input = e as unknown as Record<string, unknown>
      const stopped = e.tool === 'TaskStop' ? String(input.task_id ?? input.shell_id ?? '') : ''
      if (!e.agentId) {
        const call = countTool(String(e.tool), toolWhat(input), typeof input.description === 'string' ? input.description : '')
        let r
        // The step names this call only while it runs: it ends (or is refused, or throws) and the step moves on.
        try { r = await next(e) } finally { toolEnded(call) }
        if (stopped && !('deny' in r && r.deny)) dropTask(stopped)
        // The turn's row shows (or updates) as soon as it is due, not only at the next poll.
        await tickTurn($, await resolveHome($)).catch(() => undefined)
        return r
      }
      const s = seen.get(e.agentId) ?? { startedAt: await $.clock.now(), tools: 0, lastTool: '' }
      s.tools += 1
      s.lastTool = String(e.tool)
      s.lastWhat = toolWhat(input)
      seen.set(e.agentId, s)
      const r = await next(e)
      // When its last call ended, and a background task it started (a background Bash, a Monitor).
      s.lastAt = await $.clock.now()
      if (!('deny' in r && r.deny)) {
        const t = bgLaunch(String(e.tool), input, r.result, s.lastAt)
        if (t) s.bg = [...(s.bg ?? []).filter(x => x.id !== t.id), t]
        if (stopped) dropTask(stopped)
        // The agent's final report: what it changed, kept in its done record.
        // SubagentHandback is not in this build's typed tool list, so compare it as a plain string: a typed `===`
        // narrows `e` to never and hides agentId.
        const agentId = e.agentId
        if (String(e.tool) === 'SubagentHandback' && typeof input.message === 'string' && input.message.trim()) {
          handedBack.add(agentId)
          if (known.delete(agentId)) { const h = await resolveHome($); if (h) await saveKnown($, dirOf(h), await sessionKeyOf($), await $.clock.now()) }
          await recordAgent($, agentId, input.message).catch(() => undefined)
        }
      }
      return r
    })()
    if (String(e.tool).startsWith(CHROME_PREFIX) && !('deny' in r && r.deny)) {
      const h = await resolveHome($)
      await recordChromeCall($, h, await sessionKeyOf($), String(e.tool), e as unknown as Record<string, unknown>, r.result).catch(() => undefined)
      await readChrome($, h, await sessionKeyOf($), (await sessionProject($, h)).slug).catch(() => undefined)
    }
    return r
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'progress-bar', description: 'Show live progress bars, or set up the status line', argumentHint: '[setup [mac-clicks [off]] | demo | action [list|add|done|skip <reason>] | clear | todo | panel [on|off] | autonext [on|off|ask] | checkpoint [label] | inbox [setup] | channel | send <file> to <name> | say <name> <text> | fold <section>]' })
    await $.command.register({ name: ATTACH_COMMAND, description: ATTACH_DESCRIPTION, immediate: true }).catch(() => undefined)
    await $.tool.register(SEND_TOOL).catch(() => undefined)
    if (groupChat) {
      await $.tool.register(CHAT_READ_TOOL).catch(() => undefined)
      await $.tool.register(CHAT_SAY_TOOL).catch(() => undefined)
    }
    await $.tool.register(ACTION_TOOL).catch(() => undefined)
    await $.tool.register(PROGRESS_TOOL).catch(() => undefined)
    // The status line script and group.py are written on the first run and follow the plugin version after that.
    // With the status line turned off in /config, only a script that is already installed is refreshed.
    await (autoStatusLine ? ensureInstalled($) : refreshInstalled($)).catch(() => undefined)
    // The settings.read hook can be skipped by another plugin's hook that answers first: then the panel offers
    // "Turn on status line" with the reason on the List tab. The engine's merge runs around load, so check a bit later.
    if (autoStatusLine) {
      void $.clock.sleep(HOOK_CHECK_MS)
        .then(async () => noteStatusLine($, await resolveHome($), hookApplied, await ownStatusLine($)))
        .catch(() => undefined)
    }
    // This copy now owns the session: a copy /reload-plugins replaced sees the claim at its next tick and stops.
    stop(owner)
    owner = newOwner(await $.clock.now())
    await claim($, owner, await resolveHome($), await sessionKeyOf($), await $.clock.now())
    const tick = (ms: number, fn: () => unknown) => every($, owner, ms, fn, () => ownsSession($))
    void poll($).catch(() => undefined)
    tick(5000, () => { void poll($).catch(() => undefined); void tickAutonext($).catch(() => undefined) })
    await startPanel($, await resolveHome($), autoPanel, tick)
    const home = await resolveHome($)
    void backfillChat($, home).then(() => pollChannel($, home)).catch(() => undefined)
    tick(CHANNEL_EVERY, () => pollChannel($, home))
    // Agent link, only when turned on in /config: set the daemon up once a channel exists, checked every minute until
    // it is. Off (the default), the plugin never installs or starts a service.
    if (agentLink) {
      void ensureDaemon($).catch(() => undefined)
      tick(60_000, () => ensureDaemon($))
    }
    // Action needed: checks every 30 s, and the in-app pane for actions not shown in the last 10 min.
    void tickActions($, home).catch(() => undefined)
    tick(CHECK_EVERY, () => tickActions($, home))
    // Usage meter: a fresh reading when the saved one is over 30 min old, one session per machine.
    if (usageMeter) {
      void probeUsage($, home).catch(() => undefined)
      tick(USAGE_CHECK, () => probeUsage($, home))
    }
    // Codex meter: the same 30 min age and 5 min check, one session per machine, skipped when codex is not there.
    if (codexMeter) {
      void probeCodex($, home).catch(() => undefined)
      tick(USAGE_CHECK, () => probeCodex($, home))
    }
    return next(e)
  })

  // The session ends: this copy's timers stop. (A /clear goes on in the same process, so its timers keep running.)
  on('session.end', async ($, e, next) => {
    if (e.reason !== 'clear') {
      stop(owner)
      // Closed: other sessions stop counting it as open at once, so their ghost sweep takes over its rows (sweep.ts).
      const h = await resolveHome($)
      if (h) await $.process.run(['rm', '-f', `${dirOf(h)}/.state/claims-${await sessionKeyOf($)}.txt`, ...(forkParent ? [`${dirOf(h)}/${forkLinesRel(await sessionKeyOf($), forkParent)}`] : [])], { timeoutMs: 3000 }).catch(() => undefined)
    }
    await endTurn($, await resolveHome($)).catch(() => undefined)
    return next(e)
  })

  // Action needed: the model asks the person to run a step only they can do.
  on('tool.call', { tool: 'mcp__progress-bar__action_add' }, async ($, e) => {
    const i = e as unknown as { title?: unknown; command?: unknown; why?: unknown; check?: unknown; global?: unknown }
    const s = (v: unknown) => (typeof v === 'string' ? v : '')
    return { result: await addFromClaude($, await resolveHome($), { title: s(i.title), command: s(i.command), why: s(i.why), check: s(i.check), global: i.global === true }) }
  })

  // /chrome's output row as it is stored: the browser it picked, or not connected. Watched only, never changed.
  on('session.append', async ($, e, next) => {
    const r = await next(e)
    try {
      if (!e.agentId && e.message.type !== 'assistant') {
        const cmd = parseChromeCommand(resultText(e.message.content), e.door === 'command' || e.door === 'notice')
        if (cmd) {
          const h = await resolveHome($)
          await recordChromeCommand($, h, await sessionKeyOf($), cmd)
          await readChrome($, h, await sessionKeyOf($), (await sessionProject($, h)).slug)
        }
      }
    } catch { /* not Chrome's */ }
    return r
  })

  // The gate: while an action is open, the person's prompts are held (slash commands always pass).
  // Group chat, only when turned on: the collaborator's new lines ride only on the person's own prompt, as fenced
  // quoted data, so a chat line never starts a turn or a tool call by itself. A toast tells the person what was attached.
  // One prompt.submit hook (a second without a matcher is refused).
  on('prompt.submit', async ($, e, next) => {
    if (isGated(e)) {
      const drop = await gatePrompt($, await resolveHome($), e.text)
      if (drop !== null) return { drop }
    }
    if (!groupChat || !ownPrompt(e as never)) return next(e)
    const block = await chatContext($, await sessionKeyOf($)).catch(() => '')
    if (!block) return next(e)
    const n = block.split('\n').filter(l => l.startsWith('> ')).length
    try { void Promise.resolve($.ui.toast(`Group chat: ${n} new line${n === 1 ? '' : 's'} from your collaborator attached as quoted data (Chat tab)`)).catch(() => undefined) } catch { /* no toast */ }
    return next({ ...e, context: [...(e.context ?? []), block] })
  })

  // "send this to <name>": the model calls channel_send. The engine's permission prompt asks the person first.
  on('tool.call', { tool: 'mcp__progress-bar__channel_send' }, async ($, e) => {
    const input = e as unknown as { file?: unknown; to?: unknown }
    const text = await sendFile($, await resolveHome($), String(input.file ?? ''), String(input.to ?? '').toLowerCase())
    return { result: text }
  })

  // /attach, or its chord bound to command:attach: the picker runs in the background so the prompt stays live.
  // No text: nothing goes to the model, and the files land in the draft at the cursor.
  on('command.run', { command: ATTACH_COMMAND }, async ($) => {
    void attachFiles($).catch(() => undefined)
    return {}
  })

  on('command.run', { command: 'progress-bar' }, async ($, e) => {
    const raw = (e.args ?? '').trim()
    const arg = raw.toLowerCase()
    const text =
      arg === '' ? await showAndOpen($)
      : arg === 'setup' ? await setup($)
      : arg.startsWith('setup ') && parseMacClicks(arg.slice(6)) ? await setupMacClicks($, parseMacClicks(arg.slice(6))!)
      : arg === 'demo' ? await demo($)
      : arg === 'clear' ? await clear($)
      : /^panel\b/.test(arg) ? await panel($, arg.slice(5).trim())
      : /^actions?\b/.test(arg) ? await actionCommand($, await resolveHome($), raw.replace(/^\S+\s*/, ''))
      : /^autonext\b/.test(arg) ? await autonextCommand($, arg.slice(8))
      : /^todo\b/.test(arg) ? await todo($, raw.slice(4).trim())
      : /^(checkpoint|away)\b/.test(arg) ? await checkpointCommand($, await resolveHome($), raw.replace(/^\S+\s*/, ''))
      : /^inbox\b/.test(arg) ? await inboxCommand($, await resolveHome($), arg.slice(5))
      : /^channel\b/.test(arg) ? await channelCommand($, await resolveHome($), raw.slice(7))
      : /^send\b/.test(arg) ? await sendCommand($, await resolveHome($), raw.slice(4))
      : /^say\b/.test(arg) ? await sayCommand($, await resolveHome($), raw.slice(3))
      : /^(fold|unfold|toggle)\b/.test(arg) ? await fold($, arg)
      : USAGE
    return { text }
  })
}
