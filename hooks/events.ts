// The events log: ~/.claude-progress/events.jsonl, one JSON object per line. The overnight recap shows what finished,
// failed or warned in it, and auto-next (autonext.ts) starts the next to-do on each "<job> done" success.
// events.py (below) is written by `/progress-bar setup` beside group.py. group.py imports it to log done, stuck and
// problem rows once each.
// tests/group_test.py runs this exact text. Keep it free of backticks and dollar-brace.

import type { Ev, Level } from '../types'

export const EVENTS_REL = '.claude-progress/events.jsonl'
export const LEVELS: Level[] = ['error', 'warning', 'success', 'info']

/** Parses events.jsonl (its last 400 lines), newest first. Bad lines are skipped, an unknown level reads as info. */
export function parseEvents(raw: string): Ev[] {
  const out: Ev[] = []
  for (const l of raw.split('\n').slice(-400)) {
    if (!l.trim()) continue
    try {
      const e = JSON.parse(l) as Record<string, unknown>
      if (!e || typeof e.ts !== 'number' || typeof e.title !== 'string') continue
      const level = LEVELS.includes(e.level as Level) ? (e.level as Level) : 'info'
      out.push({
        ts: e.ts, level, source: typeof e.source === 'string' ? e.source : '', title: e.title,
        ...(typeof e.detail === 'string' && e.detail ? { detail: e.detail } : {}),
      })
    } catch { /* a bad line */ }
  }
  return out.sort((a, b) => b.ts - a.ts)
}

export const EVENTS_PY = String.raw`#!/usr/bin/env python3
"""progress-bar events log. Written by /progress-bar setup beside group.py. Safe to edit or delete.

~/.claude-progress/events.jsonl holds one JSON object per line:
  {"ts": 1767225600, "level": "error", "source": "nightly-import", "title": "Nightly import crashed",
   "detail": "optional, newlines allowed"}
Levels: error, warning, success, info. Only the newest 2,000 lines are kept.
The Status panel's overnight recap shows what finished, failed or warned since the checkpoint, and auto-next
starts the next to-do on each "<job> done" success.

  events.py add <level> <source> <title> [detail]   append one event

group.py imports this file. It logs done, stuck and problem rows once each.
"""
import json, os, re, sys, time
try:
    import fcntl
except ImportError:  # Windows: no lock
    fcntl = None

HOME = os.path.expanduser('~')
ROOT = os.environ.get('PROGRESS_DIR') or os.path.join(HOME, '.claude-progress')
EVENTS = os.path.join(ROOT, 'events.jsonl')
STATE = os.path.join(ROOT, '.state')
SENT = os.path.join(STATE, 'events-sent.json')
CAP = 2000
LEVELS = ('error', 'warning', 'success', 'info')


def slugify(n):
    return re.sub(r'[^a-z0-9]+', '-', n.lower()).strip('-')


def _load(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default


def _save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f)
    os.replace(tmp, path)


def emit(level, source, title, detail='', ts=None):
    """Appends one event and keeps the newest CAP lines."""
    ev = {'ts': int(ts or time.time()), 'level': level if level in LEVELS else 'info', 'source': source, 'title': title}
    if detail:
        ev['detail'] = detail[:2000]
    os.makedirs(STATE, exist_ok=True)
    with open(EVENTS, 'a+', encoding='utf-8') as f:
        if fcntl:
            try:
                _lock(f)
            except TimeoutError:
                return  # a stuck holder: skip this one line rather than hold up the caller
        f.write(json.dumps(ev, ensure_ascii=False) + '\n')
        f.flush()
        f.seek(0)
        lines = f.readlines()
        if len(lines) > CAP:
            f.seek(0)
            f.truncate()
            f.writelines(lines[-CAP:])
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_UN)


def sent():
    return _load(SENT, {})


LOCK_WAIT = 1.5


def _lock(f):
    """An exclusive lock, waited for at most LOCK_WAIT seconds, else TimeoutError. A holder that hangs (a paused
    process, a busy machine) must never hold up a status line: the event is simply logged on a later render."""
    end = time.time() + LOCK_WAIT
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if time.time() >= end:
                raise TimeoutError('events lock busy')
            time.sleep(0.05)


class _sent_lock:
    """Several status lines refresh every second. The lock stops each one sending the same event."""
    def __enter__(self):
        os.makedirs(os.path.dirname(SENT), exist_ok=True)
        self.f = open(SENT + '.lock', 'w')
        if fcntl:
            try:
                _lock(self.f)
            except Exception:
                self.f.close()
                raise
        return self

    def __exit__(self, *a):
        self.f.close()


def once(key, level, source, title, detail='', ts=None):
    """emit() unless an event with this key was sent in the last 2 days. True when sent."""
    with _sent_lock():
        s = sent()
        now = time.time()
        s = {k: v for k, v in s.items() if now - v < 2 * 86400}
        if key in s:
            return False
        s[key] = now
        _save(SENT, s)
    emit(level, source, title, detail, ts)
    return True


def forget(key):
    with _sent_lock():
        s = sent()
        if s.pop(key, None) is not None:
            _save(SENT, s)


def titles():
    """job slug -> (title, why, parent) from titles.txt: <job id><TAB><title><TAB><why><TAB><parent>."""
    out = {}
    try:
        with open(os.path.join(ROOT, 'titles.txt'), encoding='utf-8') as f:
            for l in f:
                if not l.strip() or l.startswith('#'):
                    continue
                c = [x.strip() for x in l.rstrip('\n').split('\t')] + ['', '', '']
                if c[0]:
                    out[slugify(c[0])] = tuple(c[1:4])
    except Exception:
        pass
    return out


def nice(name):
    """A job's short title (its progress file, else titles.txt), else its name. The part before " · "."""
    slug = slugify(name)
    p = _load(os.path.join(ROOT, slug + '.json'), {})
    t = p.get('title') if isinstance(p, dict) and isinstance(p.get('title'), str) else ''
    t = t or titles().get(slug, ('',))[0] or name
    return t.split(' · ')[0]


if __name__ == '__main__':
    a = sys.argv[1:]
    if a[:1] == ['add'] and len(a) >= 4:
        emit(a[1], a[2], a[3], *a[4:5])
    else:
        print(__doc__)
        sys.exit(2)
`
