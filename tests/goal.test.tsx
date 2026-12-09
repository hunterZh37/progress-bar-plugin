import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PANE, cells, fitLabel, rowCol } from '../hooks/panel'
import { DEFAULT_GOAL, GOALS_DIR_REL, GOAL_REL, OTHER, folderName, projectGoal, readGoal, anchorSummary, areaOf, areaSummary, groupByArea, parseGoal, plainTitle } from '../hooks/goal'
import { parseDone } from '../hooks/done'
import { reportBody } from '../hooks/report'
import { draw } from './render'
import { statusScript } from '../hooks/render'

const NOW = 1_800_000_000_000
const HOME = '/home/u'
const DIR = `${HOME}/.claude-progress`
const SCRIPT = `${HOME}/.claude/progress-bar/statusline.sh`
const FLAG = `${DIR}/.state/panel-on`
const props = (w: number) => ({ title: 'Status', isFocused: false, bodyColumns: w, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} } as const)

function world(on: On, files: Record<string, string>, full: string) {
  mock.clock(on, { now: NOW })
  mock.env(on, { HOME })
  on('command.register', () => ({ value: { command: 'progress-bar' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('agent.list', () => ({ value: [] as never }))
  on('fs.list', (_, e) => ({ value: Object.keys(files).filter(f => f.startsWith(`${e.path}/`) && !f.slice(e.path.length + 1).includes('/')).map(f => ({ name: f.slice(e.path.length + 1), kind: 'file' as const, size: 1, mtimeMs: NOW, isLink: false })) }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.write', (_, e) => { files[e.path] = e.text; return { value: undefined } })
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  on('settings.read', () => ({ value: {} as never }))
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv[1]?.endsWith('statusline.sh') ? full : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] as never }))
}

// A person's own goal file, with areas and tags.
const SAMPLE = {
  anchor: 'Make the orders database better',
  areas: [
    { id: 'organizations', name: 'Organizations', tag: 'Orgs', keywords: ['organization', 'duplicate', 'dedupe', 'merge', 'merged', 'ein', 'eins'] },
    { id: 'finances', name: 'Finances', tag: 'Finances', keywords: ['finance', 'financial', 'return', 'returns', 'revenue', 'amended', 'filing'] },
    { id: 'boards', name: 'Boards & people', tag: 'Boards', keywords: ['board', 'boards', 'people', 'person', 'member', 'seat', 'seats'] },
    { id: 'grants', name: 'Grants', tag: 'Grants', keywords: ['grant', 'grants', 'funder', 'recipient'] },
    { id: 'places', name: 'Places', tag: 'Places', keywords: ['place', 'places', 'where', 'serve', 'serves', 'location'] },
    { id: 'causes', name: 'Causes', tag: 'Causes', keywords: ['cause', 'causes', 'label', 'labels', 'classifier', 'lightgbm'] },
    { id: 'answers', name: 'Answer quality', tag: 'Answers', keywords: ['answer', 'answers', 'eval', 'evals', 'search'] },
    { id: 'tools', name: 'Tools', tag: 'Tools', keywords: ['plugin', 'panel', 'setup', 'tools', 'install', 'machine'] },
  ],
}
const G = parseGoal(JSON.stringify(SAMPLE))
const area = (t: Parameters<typeof areaOf>[1]) => areaOf(G, t).name

test('goal.json: a neutral default for a missing or bad file, custom areas kept, old lenses ignored', () => {
  expect(parseGoal('nope')).toBe(DEFAULT_GOAL)
  expect(parseGoal('[]')).toBe(DEFAULT_GOAL)
  expect(DEFAULT_GOAL.anchor).toBe('This project')
  expect(DEFAULT_GOAL.areas).toEqual([])
  expect(G.anchor).toBe('Make the orders database better')
  expect(G.areas.map(a => a.tag)).toEqual(['Orgs', 'Finances', 'Boards', 'Grants', 'Places', 'Causes', 'Answers', 'Tools'])
  const g = parseGoal(JSON.stringify({ anchor: 'Ship the app', areas: [{ name: 'Login', icon: '🔑', keywords: ['Auth'] }, { icon: 'x' }], lenses: [{ id: 'speed', icon: '⏩' }] }))
  expect(g.anchor).toBe('Ship the app')
  // An icon from an older file is read and ignored, the tag defaults to the name's first word.
  expect(g.areas).toEqual([{ id: 'login', name: 'Login', tag: 'Login', keywords: ['auth'] }])
  expect('lenses' in g).toBe(false)
  expect(parseGoal(JSON.stringify({ areas: [{ id: 'search', name: 'Search & filters' }] })).areas[0]!.tag).toBe('Search')
  // No areas: the fallback's (none by default).
  expect(parseGoal('{"anchor":"A"}').areas).toEqual([])
  expect(parseGoal('{"anchor":"A"}', G).areas).toBe(G.areas)
})

test('area inference: a named area wins, else keywords (title counts double), else Other', () => {
  // Today's real jobs and to-dos.
  expect(area({ title: 'Linux grants linked to own filer', why: '$6.3B of Schedule I grants point back at the funder' })).toBe('Grants')
  expect(area({ title: 'Mac label top-ups 2021-23', why: 'Cause labels for orgs added by the 2021-23 IRS load' })).toBe('Causes')
  expect(area({ title: 'Laptop LightGBM label classifier', why: 'Decide more labels without Claude where the API is weak' })).toBe('Causes')
  expect(area({ title: 'Linux board lists past 25 seats', why: 'Recover unpaid board members cut by the 25-person limit' })).toBe('Boards & people')
  expect(area({ title: 'Linux person matcher fix' })).toBe('Boards & people')
  expect(area({ title: 'Laptop tools setup', why: 'Get laptop ready to run data jobs' })).toBe('Tools')
  expect(area({ title: 'Count each org once, merge orgs filed under two EINs' })).toBe('Organizations')
  expect(area({ title: 'One return per org and year, amended returns replace originals' })).toBe('Finances')
  expect(area({ title: "Know where more orgs serve, places beyond today's 77K" })).toBe('Places')
  expect(area({ title: 'Check the app answers stay right on the bigger database, eval rerun' })).toBe('Answer quality')
  // Keywords are whole words: "ein" is not found inside "being".
  expect(area({ title: 'being careful' })).toBe('Other')
  // Whole words or plurals only: "laptop" is not a person.
  expect(area({ title: 'Save a claude setup-token on laptop' })).toBe('Tools')
  expect(areaOf(G, { title: 'nothing to see' })).toBe(OTHER)
  // A named area beats the keywords: by name, id or a name's start, any case.
  expect(area({ area: 'Tools', title: 'Grants for boards' })).toBe('Tools')
  expect(area({ area: 'boards', title: 'x' })).toBe('Boards & people')
  expect(area({ area: 'answer quality', title: 'x' })).toBe('Answer quality')
  expect(area({ area: 'other', title: 'grants' })).toBe('Other')
  // A name that matches none is its own area.
  expect(areaOf(G, { area: 'Billing', title: 'grants' })).toEqual({ id: 'billing', name: 'Billing', tag: 'Billing', keywords: [] })
})

test('grouping by area: the goal\'s order, job-named areas next, Other last, empty areas left out', () => {
  const it = (a: ReturnType<typeof areaOf>, n: string) => ({ area: a, n })
  const [org, , boards, grants] = G.areas
  const billing = areaOf(G, { area: 'Billing' })
  const groups = groupByArea(G, [it(OTHER, 'o'), it(grants!, 'g1'), it(billing, 'b'), it(org!, 'x'), it(grants!, 'g2')])
  expect(groups.map(g => [g.area.name, g.items.map(i => i.n)])).toEqual([['Organizations', ['x']], ['Grants', ['g1', 'g2']], ['Billing', ['b']], ['Other', ['o']]])
  expect(groups.some(g => g.area === boards)).toBe(false)
  expect(areaSummary({ live: 1, done: 2, queued: 0 })).toBe('1 improving, 2 done today')
  expect(areaSummary({ live: 0, done: 0, queued: 3 })).toBe('3 queued')
  expect(anchorSummary(4, 3, 0)).toBe('4 improvements done today · 3 in progress')
  expect(anchorSummary(1, 0, 2)).toBe('1 improvement done today · 2 queued')
  expect(anchorSummary(0, 0, 0)).toBe('Nothing moving yet today')
  expect(plainTitle('Linux grants linked to own filer · all', ['linux'])).toBe('Grants linked to own filer')
  expect(plainTitle('linux: embed.py', ['linux'])).toBe('Embed.py')
  expect(plainTitle('Health care labels', ['linux'])).toBe('Health care labels')
})

test('area travels from progress_report to the done record; an old gains field is dropped without error', () => {
  const body = reportBody({ title: 'T', step: 's', area: ' Grants ', gains: { quality: 'more grants linked' } } as never, { session: '', cwd: '' }, 5)
  expect(body.area).toBe('Grants')
  expect('gains' in body).toBe(false)
  const rec = parseDone(JSON.stringify({ slug: 't', title: 'T', impact: ['x'], finished: 1, machine: 'Mac', kind: 'job', area: 'Grants', gains: { speed: '2x faster', junk: 1 } }))
  expect(rec?.area).toBe('Grants')
  expect(rec && 'gains' in rec).toBe(false)
})

const FULL = [
  '▾ ▶ RUNNING',
  '  ◐ linux-board-seats ██░░ 50.0% · 1/2 · 10m left',
  '  ◐ tidy-up ██░░ 50.0% · 1/2',
  '▾ ✔ DONE',
  '  grants-rematch · finished 10:12',
].join('\n')

test('the List tab: a status line, then TO-DO, RUNNING, WAITING, DONE; two-line rows; DONE folded; no emoji; goal.json read, never written', async ($, on) => {
  const goalText = JSON.stringify(SAMPLE)
  const files: Record<string, string> = {
    [SCRIPT]: statusScript(), [FLAG]: 'on\n', [`${HOME}/${GOAL_REL}`]: goalText,
    [`${DIR}/todo.txt`]: '[linux]\n1. Know where more orgs serve (after linux-board-seats)\n',
    [`${DIR}/linux-board-seats.json`]: JSON.stringify({ done: 1, total: 2, title: 'Linux board lists past 25 seats', why: 'Whole boards, not just 25', gains: { quality: '1.65M more board seats counted' } }),
    [`${DIR}/tidy-up.json`]: JSON.stringify({ done: 1, total: 2, title: 'Tidy up', area: 'Tools' }),
    [`${DIR}/.state/done/grants-rematch.json`]: JSON.stringify({ slug: 'grants-rematch', title: 'Linux grant rematch', impact: ['42K more grants linked to the orgs that got them'], finished: NOW - 60_000, machine: 'linux', kind: 'job' }),
  }
  world(on, files, FULL)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(72) })
  // The person's goal.json is read as it is.
  expect(files[`${HOME}/${GOAL_REL}`]).toBe(goalText)
  const lines = draw((await ui.find({ type: 'Box' })) as never)
  const at = (re: RegExp) => lines.findIndex(l => re.test(l))
  // Level 1: status at a glance, right under the tabs, one blank line after it. No goal name, nothing needs you.
  expect(lines[2]).toBe('2 running · 1 done today')
  expect(lines[3]).toBe('')
  expect(lines.join('\n')).not.toMatch(/orders database|NEEDS YOU/)
  // No emoji anywhere: nothing from U+1F000 up, and none of the old badge glyphs. No lens line, no chips, no machines.
  const all = lines.join('\n')
  expect(all).not.toMatch(/[\u{1F000}-\u{1FFFF}⛔⚙⏱⚡☀✉]/u)
  expect(all).not.toMatch(/today: |quality|machines:|◒/)
  // Level 2: what matters now first. Never two blank lines in a row.
  // LOCALHOST is always last, open, with [+ page] (nothing listens in a test)
  expect(lines.filter(l => /^[▾▸] /.test(l))).toEqual(['▾ TO-DO  1', '▾ RUNNING  2', '▸ DONE TODAY  1', '▾ LOCALHOST  0  [+ page]'])
  expect(all).not.toMatch(/\n\s*\n\s*\n/)
  // Level 3 and 4: the mark, the bold title, a thin bar and the percent, time left after it; then the step (or the
  // count) dim under the title text. No area, no why until the row opens. The title column fits the longest title.
  const col = 'Board lists past 25 seats'.length
  // A row that can be stopped ends with a dim [x].
  expect(lines[at(/Board lists/)]).toBe(`  ◐ ${fitLabel('Board lists past 25 seats', col)}  ━━━━━─────  50%  10m left [x]`)
  expect(lines[at(/Board lists/) + 1]).toBe('    ⎿ 1 of 2 steps')
  expect(lines[at(/Tidy up/) + 1]).toBe('    ⎿ 1 of 2 steps')
  expect(all).not.toMatch(/Boards ·|Whole boards|Tools/)
  const title = (await ui.findAll({ type: 'Text' })).find(t => /^Board lists/.test(t.text ?? '')) as unknown as { props?: { bold?: boolean } }
  expect(title.props?.bold).toBe(true)
  // To-dos keep machines, priority and blockers.
  expect(lines[at(/Know where/)]).toBe('  ⏸  1. Know where more orgs serve')
  // DONE opens to one line per job, outcome first in normal weight, the time dim.
  expect(all).not.toMatch(/Grant rematch|42K/)
  await ui.press({ key: 'h-done' })
  let open = draw((await ui.find({ type: 'Box' })) as never)
  // The time sits at the right edge of the pane.
  expect(open[open.findIndex(l => /42K/.test(l))]).toMatch(/^  ✓ 42K more grants linked to the orgs that got them +10:12$/)
  expect(open.join('\n')).not.toMatch(/Grant rematch/)
  const impact = (await ui.findAll({ type: 'Text' })).find(t => /^42K/.test(t.text ?? '')) as unknown as { props?: { bold?: boolean } }
  expect(!!impact.props?.bold).toBe(false)
  // Opened, a done row adds its title under the area word.
  await ui.press({ key: 'dno-grants-rematch' })
  open = draw((await ui.find({ type: 'Box' })) as never)
  expect(open).toContain('    ⎿ Grants · Grant rematch')
  // The area word is a step brighter than the dim rest of the line.
  const word = (await ui.findAll({ type: 'Text' })).find(t => t.text === 'Grants') as unknown as { props?: { dimColor?: boolean } }
  expect(!!word.props?.dimColor).toBe(false)
  // An opened running row adds the area and why. An old file's gains never show. No badge.
  await ui.press({ key: 'open-linux-board-seats' })
  await ui.press({ key: 'open-tidy-up' })
  open = draw((await ui.find({ type: 'Box' })) as never)
  expect(open[open.findIndex(l => /Board lists/.test(l)) + 1]).toBe('    ⎿ 1 of 2 steps')
  expect(open).toContain('      Boards · Whole boards, not just 25')
  expect(open.join('\n')).not.toMatch(/quality|1\.65M/)
  expect(open[open.findIndex(l => /Tidy up/.test(l)) + 2]).toBe('      Tools')
  expect(open.join('\n')).not.toMatch(/area: |job$|Claude agent|so far/m)
  await ui.unmount()
})

test('no row says "improves": running, waiting and done rows, open or closed, even from files with gains', async ($, on) => {
  const full = [
    '▾ ▶ RUNNING', '  ◐ faster-import ██░░ 50.0% · 1/2',
    '▾ ⏸ WAITING', '  cheaper-gpu · waiting on: faster-import',
    '▾ ✔ DONE', '  sped-up · finished 10:12',
  ].join('\n')
  const files: Record<string, string> = {
    [SCRIPT]: statusScript(), [FLAG]: 'on\n', [`${HOME}/${GOAL_REL}`]: JSON.stringify(SAMPLE),
    [`${DIR}/faster-import.json`]: JSON.stringify({ done: 1, total: 2, title: 'Make the import faster', why: 'Import in 7h instead of 12h, saves $14', gains: { speed: '2x faster' } }),
    [`${DIR}/cheaper-gpu.json`]: JSON.stringify({ title: 'Cut the GPU cost', why: 'cheaper runs' }),
    [`${DIR}/.state/done/sped-up.json`]: JSON.stringify({ slug: 'sped-up', title: 'Sped up labels', impact: ['Labels now finish 3 hours sooner'], gains: { speed: 'labels in 7h' }, finished: NOW - 60_000, machine: 'linux', kind: 'job' }),
  }
  world(on, files, full)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(80) })
  const shown = async () => [...draw((await ui.find({ type: 'Box' })) as never), ...(await ui.findAll({ type: 'Text' })).map(t => t.text ?? '')].join('\n')
  expect(await shown()).not.toMatch(/improves/i)
  await ui.press({ key: 'h-done' })
  for (const b of (await ui.findAll({ type: 'Button' })).filter(b => /^(open-|dno-)/.test(b.key ?? ''))) await ui.press({ key: b.key! })
  const all = await shown()
  expect(all).toMatch(/Labels now finish 3 hours sooner/)
  expect(all).not.toMatch(/improves/i)
  expect(all).not.toMatch(/(speed|cost|quality): /)
  await ui.unmount()
})

test('goal.json: a custom file is read and never overwritten', async ($, on) => {
  const mine = JSON.stringify({ anchor: 'Ship the app', areas: [{ id: 'login', name: 'Login', tag: 'Login', keywords: ['tidy'] }] })
  const files: Record<string, string> = { [SCRIPT]: statusScript(), [FLAG]: 'on\n', [`${HOME}/${GOAL_REL}`]: mine, [`${DIR}/tidy-up.json`]: JSON.stringify({ done: 1, total: 2, title: 'Tidy up' }) }
  world(on, files, FULL)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(60) })
  await ui.press({ key: 'open-tidy-up' })
  const lines = draw((await ui.find({ type: 'Box' })) as never)
  expect(lines[lines.findIndex(l => /^  ◐ Tidy up/.test(l)) + 2]).toBe('      Login')
  expect(files[`${HOME}/${GOAL_REL}`]).toBe(mine)
  await ui.unmount()
})

const PROJECTS = (): Record<string, string> => ({
  [SCRIPT]: statusScript(), [FLAG]: 'on\n',
  [`${HOME}/${GOAL_REL}`]: JSON.stringify(SAMPLE),
  [`${HOME}/${GOALS_DIR_REL}/desktop-myapp.json`]: JSON.stringify({ anchor: 'Make the orders database better', areas: [{ id: 'login', name: 'Login', tag: 'Login', keywords: ['tidy'] }] }),
  [`${HOME}/Desktop/MyApp/.git`]: '', [`${HOME}/Desktop/agentic-scheduling/.git`]: '',
  [`${DIR}/tidy-up.json`]: JSON.stringify({ done: 1, total: 2, title: 'Tidy up' }),
})

async function paneIn($: Engine, on: On, files: Record<string, string>, cwd: string) {
  world(on, files, FULL)
  on('session.cwd', () => ({ value: cwd }))
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(60) })
  await ui.press({ key: 'open-tidy-up' })
  const lines = draw((await ui.find({ type: 'Box' })) as never)
  await ui.unmount()
  return lines
}

test('goals are per project: a project with no goals/<slug>.json shows its folder name, never another project goal', async ($, on) => {
  const files = PROJECTS()
  const lines = await paneIn($, on, files, `${HOME}/Desktop/agentic-scheduling/src`)
  expect(lines[2]).toBe('2 running · 1 done today')
  expect(lines.join('\n')).not.toMatch(/orders database/)
  // No area known: the opened card names none (no "Other").
  expect(lines.join('\n')).not.toMatch(/Other|Login/)
  expect(Object.keys(files).filter(f => /goals?[/.]/.test(f)).sort()).toEqual([`${HOME}/${GOAL_REL}`, `${HOME}/${GOALS_DIR_REL}/desktop-myapp.json`])
})

test('goals are per project: goals/<slug>.json heads its own project, with its areas, and is never overwritten', async ($, on) => {
  const files = PROJECTS()
  const mine = files[`${HOME}/${GOALS_DIR_REL}/desktop-myapp.json`]
  const lines = await paneIn($, on, files, `${HOME}/Desktop/MyApp`)
  expect(lines[lines.findIndex(l => /^  ◐ Tidy up/.test(l)) + 2]).toBe('      Login')
  expect(files[`${HOME}/${GOALS_DIR_REL}/desktop-myapp.json`]).toBe(mine)
})

test('projectGoal and folderName: a project with no file is its folder, no areas', () => {
  expect(folderName('/Users/a/Desktop/agentic-scheduling/')).toBe('agentic-scheduling')
  expect(projectGoal('x')).toEqual({ anchor: 'x', areas: [] })
  expect(projectGoal('')).toEqual(DEFAULT_GOAL)
  expect(projectGoal('').anchor).toBe('This project')
  expect(areaOf(projectGoal('x'), { title: 'Fix the board seats' })).toBe(OTHER)
  expect(parseGoal('{"anchor":"A"}', projectGoal('x')).areas).toEqual([])
})

test('readGoal: no project and no goal.json is the neutral default, and nothing is written', async ($, on) => {
  const files: Record<string, string> = {}
  world(on, files, FULL)
  expect(await readGoal($ as never, HOME)).toBe(DEFAULT_GOAL)
  expect(files).toEqual({})
})

test('readGoal: a slug that is not plain (a projects.txt path) reads no file outside goals/', async ($, on) => {
  const files: Record<string, string> = { [`${HOME}/x.json`]: JSON.stringify({ anchor: 'Outside' }) }
  world(on, files, FULL)
  expect((await readGoal($ as never, HOME, { slug: '../../x', root: '/w/proj' })).anchor).toBe('proj')
  expect((await readGoal($ as never, HOME, { slug: 'sub/x', root: '/w/proj' })).anchor).toBe('proj')
})

// Seven finished jobs with long impacts and a long title, for the width and DONE checks.
const LONG = (): Record<string, string> => {
  const out: Record<string, string> = {
    [SCRIPT]: statusScript(), [FLAG]: 'on\n',
    [`${DIR}/linux-board-seats.json`]: JSON.stringify({ done: 1, total: 2, title: 'Linux board lists past 25 seats and a very long title that goes on', why: 'Whole boards, not just the first 25 members, so people search and board links see everyone' }),
  }
  for (let i = 0; i < 7; i++) {
    out[`${DIR}/.state/done/job-${i}.json`] = JSON.stringify({ slug: `job-${i}`, title: `Finished job number ${i} with a fairly long plain title`, impact: [`Impact ${i}: 1.65M more board seats (about 270K a year), so big boards show everyone in people search`], finished: NOW - (i + 1) * 60_000, machine: 'Mac', kind: 'job' })
  }
  return out
}

test('real-terminal widths: at 52, 72 and 100 columns no collapsed line is wider than the pane', async ($, on) => {
  world(on, LONG(), FULL)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const w of [52, 72, 100]) {
    const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(w) })
    const lines = draw((await ui.find({ type: 'Box' })) as never)
    // Every line, second lines included, fits: one Text per part, each cut so the parts never wrap apart.
    for (const l of lines) expect([w, l, cells(l) <= w]).toEqual([w, l, true])
    // Bars and percents line up at the right: every percent ends in the same column.
    const pct = lines.filter(l => /\d%/.test(l)).map(l => l.indexOf('%'))
    expect(new Set(pct).size).toBe(1)
    await ui.unmount()
  }
})

test('DONE shows the latest 5, then "+N more" opens the rest', async ($, on) => {
  world(on, LONG(), FULL)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(72) })
  const done = async () => (await ui.findAll({ type: 'Button' })).filter(b => /^dno-/.test(b.key ?? '')).length
  expect(await done()).toBe(0)
  expect((await ui.find({ type: 'Button', key: 'h-done' }))?.text).toBe('▸ DONE TODAY  8')
  await ui.press({ key: 'h-done' })
  expect(await done()).toBe(5)
  expect((await ui.find({ type: 'Button', key: 'done-more' }))?.text).toBe('    +3 more')
  await ui.press({ key: 'done-more' })
  expect(await done()).toBe(8)
  expect((await ui.find({ type: 'Button', key: 'done-more' }))?.text).toBe('    show fewer')
  await ui.unmount()
})

test('narrow pane: every plain row still fits at 30 columns', async ($, on) => {
  world(on, LONG(), FULL)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ plugin: 'progress-bar', surface: 'terminal', component: 'Pane', requestId: PANE, props: props(30) })
  const lines = draw((await ui.find({ type: 'Box' })) as never)
  const rows = lines.filter(l => /[━─]{3}/.test(l) && /%/.test(l))
  expect(rows.length).toBe(2)
  for (const r of rows) expect(cells(r)).toBeLessThanOrEqual(30)
  // Every top row and child row (4 deeper) fits from 30 columns, time note included.
  for (let w = 30; w <= 120; w++) for (const ind of [0, 4]) expect(ind + 4 + rowCol(w, ind) + 17 + 14).toBeLessThanOrEqual(Math.max(w, 38 + ind))
  expect(rowCol(30)).toBe(3)
  // The four full tab names fit in 30 columns. A badge that makes them too wide switches to the short ones.
  expect(lines[0]).toBe('List  Connectors  GitHub  Chat')
  await ui.unmount()
})
