import { expect, test } from 'claude-code/testing'

import { claimLock } from '../hooks/lock'
import type { LockIo } from '../hooks/lock'
import { USAGE_EVERY } from '../hooks/usage'

const STATE = '/home/u/.claude-progress/.state'
const LOCK = `${STATE}/codex-usage.probe`
const NOW = 1800000000000
const STALE = NOW - 40 * 60_000

/** A shared fake folder tree: each path and its time. mkdir and rmdir behave as on disk, one at a time. */
function disk(init: Record<string, number>) {
  const dirs = new Map<string, number>(Object.entries(init))
  const run = (argv: string[]): number => {
    const [cmd, a, b] = argv
    if (cmd === 'mkdir' && a === '-p') { if (!dirs.has(b!)) dirs.set(b!, NOW); return 0 }
    if (cmd === 'mkdir') { if (dirs.has(a!)) return 1; dirs.set(a!, NOW); return 0 }
    if (cmd === 'rmdir') {
      if (!dirs.has(a!) || [...dirs.keys()].some(k => k.startsWith(`${a}/`))) return 1
      dirs.delete(a!)
      return 0
    }
    return 0
  }
  return { dirs, run }
}

/**
 * Sessions on one machine, each a separate process: read the lock's time, skip a lock under 30 minutes old, else
 * claim. Every disk step of every session waits for its turn, and `pick` says whose turn comes next, so any
 * interleaving can be played. Returns which sessions won the claim (each winner probes).
 */
async function race(n: number, init: Record<string, number>, pick: (step: number, ready: number) => number) {
  const d = disk(init)
  const waiting = new Map<number, () => void>()
  const io = (id: number): LockIo => {
    const turn = () => new Promise<void>(r => { waiting.set(id, r) })
    return {
      now: async () => NOW,
      mtime: async p => { await turn(); const t = d.dirs.get(p); if (t === undefined) throw new Error('ENOENT'); return t },
      run: async argv => { await turn(); return { exitCode: d.run(argv) } },
    }
  }
  const session = async (s: LockIo) => {
    let at: number | null = null
    try { at = await s.mtime(LOCK) } catch { at = null }
    if (at !== null && NOW - at < USAGE_EVERY) return false
    return claimLock(s, LOCK, at)
  }
  const won: boolean[] = []
  let left = n
  for (let id = 0; id < n; id++) void session(io(id)).then(r => { won[id] = r; left-- }, () => { won[id] = false; left-- })
  for (let step = 0; ; step++) {
    for (let i = 0; i < 50; i++) await Promise.resolve()
    if (!left) break
    const ready = [...waiting.keys()].sort()
    if (!ready.length) throw new Error('stuck')
    const id = ready[pick(step, ready.length) % ready.length]!
    const go = waiting.get(id)!
    waiting.delete(id)
    go()
  }
  return { winners: won.filter(Boolean).length, dirs: d.dirs }
}

test('claimLock: two sessions that both see a stale lock never both probe, in every interleaving', async () => {
  const bad: string[] = []
  for (let s = 0; s < 1 << 12; s++) {
    const r = await race(2, { [STATE]: NOW, [LOCK]: STALE }, step => (s >> step) & 1)
    if (r.winners !== 1) bad.push(`schedule ${s.toString(2).padStart(12, '0')}: ${r.winners} probes`)
  }
  expect(bad.slice(0, 3)).toEqual([])
})

test('claimLock: three sessions, stale lock or none, exactly one probes', async () => {
  const inits: Record<string, number>[] = [{ [STATE]: NOW, [LOCK]: STALE }, { [STATE]: NOW }, {}]
  for (const init of inits) {
    const bad: number[] = []
    for (let s = 0; s < 3 ** 8; s++) {
      const r = await race(3, init, step => Math.floor(s / 3 ** Math.min(step, 7)) % 3)
      if (r.winners !== 1) bad.push(r.winners)
    }
    expect(bad.slice(0, 3)).toEqual([])
  }
})

test('claimLock: a fresh lock taken after the stale one is never removed by a late session', async () => {
  const d = disk({ [STATE]: NOW, [LOCK]: STALE })
  const io: LockIo = { now: async () => NOW, mtime: async p => { const t = d.dirs.get(p); if (t === undefined) throw new Error('ENOENT'); return t }, run: async argv => ({ exitCode: d.run(argv) }) }
  expect(await claimLock(io, LOCK, STALE)).toBe(true)
  expect(d.dirs.get(LOCK)).toBe(NOW)
  // A session that read the stale time before the takeover comes in late: it loses and the fresh lock stays.
  expect(await claimLock(io, LOCK, STALE)).toBe(false)
  expect(d.dirs.get(LOCK)).toBe(NOW)
})

test('claimLock: a takeover whose session died midway is taken over after 2 minutes, not before', async () => {
  const MARK = `${LOCK}.${STALE}`
  const io = (d: ReturnType<typeof disk>): LockIo => ({ now: async () => NOW, mtime: async p => { const t = d.dirs.get(p); if (t === undefined) throw new Error('ENOENT'); return t }, run: async argv => ({ exitCode: d.run(argv) }) })
  const recent = disk({ [STATE]: NOW, [LOCK]: STALE, [MARK]: NOW - 30_000 })
  expect(await claimLock(io(recent), LOCK, STALE)).toBe(false)
  expect(recent.dirs.get(LOCK)).toBe(STALE)
  const dead = disk({ [STATE]: NOW, [LOCK]: STALE, [MARK]: NOW - 5 * 60_000 })
  expect(await claimLock(io(dead), LOCK, STALE)).toBe(true)
  expect(dead.dirs.get(LOCK)).toBe(NOW)
  expect(dead.dirs.has(`${MARK}.${NOW - 5 * 60_000}`)).toBe(true)
})
