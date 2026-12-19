// The probe lock, shared by the usage meter and the Codex meter: a folder whose time is when the last probe
// started, so one session machine-wide probes. mkdir is the claim, as only one session can make a folder.
//
// Taking over a stale lock is the hard part. Removing it and making it again are two steps, so a session that saw
// the stale lock could remove the fresh one another session just made, and both would probe. So a takeover first
// makes a marker folder named after the stale lock's time (`codex-usage.probe.<ms>`). Only one session can make
// that marker, and the name belongs to that one stale lock only: the fresh lock that replaces it has another time,
// so a late session that saw the stale time loses at the marker and never touches the fresh lock.
export type LockIo = {
  now: () => Promise<number>
  mtime: (path: string) => Promise<number>
  run: (argv: string[], timeoutMs: number) => Promise<{ exitCode: number }>
}

// A takeover takes milliseconds. A marker this old whose lock still has the stale time means its session died in
// the middle, so another session may take over from it (with a marker named after both times).
export const TAKEOVER_STUCK = 2 * 60_000

/** Claims the lock. lockAt is the lock's time as read before deciding to probe, or null when there was none. */
export async function claimLock(io: LockIo, lock: string, lockAt: number | null): Promise<boolean> {
  const ok = async (argv: string[]) => (await io.run(argv, 5000).catch(() => ({ exitCode: 1 }))).exitCode === 0
  const dir = lock.slice(0, lock.lastIndexOf('/'))
  await ok(['mkdir', '-p', dir])
  if (lockAt !== null) {
    let marker = `${lock}.${Math.floor(lockAt)}`
    for (let tries = 1; !(await ok(['mkdir', marker])); tries++) {
      if (tries >= 3) return false
      let markerAt: number, nowAt: number
      try { markerAt = await io.mtime(marker); nowAt = await io.mtime(lock) } catch { return false }
      if (Math.floor(nowAt) !== Math.floor(lockAt) || (await io.now()) - markerAt < TAKEOVER_STUCK) return false
      marker = `${marker}.${Math.floor(markerAt)}`
    }
    await ok(['rmdir', lock])
    // Markers from takeovers over an hour ago are no longer needed.
    await ok(['find', dir, '-maxdepth', '1', '-type', 'd', '-name', `${lock.slice(dir.length + 1)}.*`, '-mmin', '+60', '-delete'])
  }
  return ok(['mkdir', lock])
}
