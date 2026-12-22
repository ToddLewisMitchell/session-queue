import { expect, mock, test } from 'claude-code/testing'
import { addPaused, oneQueue, pausedWhy, removeRow, SETTINGS, setLine, withPausedClaims } from './commands'
import { activeQueues, afterIds, afterOthers, isUnbuilt, nextRow, oversize, parseQueue, pausedOf, userTestLabel, userTests, userTestsPath, utf8Bytes, waitProblems, withoutUserTests } from './queues'

// A fake queues/ folder the commands read and write, and the status lines and
// commands the plugin registers.
// Topic files are kept by their last path part, like queue files; `rm` (or
// PowerShell on Windows) deletes one, and `ran` records each command.
function fakeFolder(on: any, files: Record<string, string>, opts: { failWrite?: boolean; platform?: string; failDelete?: boolean; refuseStat?: boolean } = {}) {
  const ran: { argv: readonly string[]; env?: Record<string, string> }[] = []
  const shown: (string | undefined)[] = []
  const registered: string[] = []
  const described: Record<string, string> = {}
  const clock = mock.clock(on)
  on('fs.list', () => ({
    value: Object.keys(files).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: files[e.path.split('/').pop() ?? ''] }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: Object.hasOwn(files, e.path.split('/').pop() ?? '') }))
  // A folder resolves to itself (the engine passes it absolute); a file is one
  // when its name is kept.
  on('fs.stat', (_: unknown, e: { path: string; resolve: boolean }) => {
    if (opts.refuseStat) throw new Error('EACCES')
    if (e.resolve) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: e.path } }
    if (!Object.hasOwn(files, e.path.split('/').pop() ?? '')) throw new Error('ENOENT')
    return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }
  })
  on('session.info', () => ({ value: { platform: opts.platform ?? 'linux' } }))
  on('process.run', (_: unknown, e: { argv: readonly string[]; init?: { env?: Record<string, string> } }) => {
    ran.push({ argv: e.argv, env: e.init?.env })
    const path = e.argv[0] === 'rm' ? e.argv.at(-1)! : (e.init?.env?.SESSION_QUEUE_FILE ?? '')
    if (!opts.failDelete) delete files[path.split('/').pop() ?? '']
    return { value: { exitCode: opts.failDelete ? 1 : 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (opts.failWrite) throw new Error('EACCES')
    files[e.path.split('/').pop() ?? ''] = e.text
    return { value: undefined }
  })
  on('ui.status', (_: unknown, e: { text?: string }) => (shown.push(e.text), { value: undefined }))
  on('command.register', (_: unknown, e: { name: string; description: string }) => {
    registered.push(e.name)
    described[e.name] = e.description
    return { value: { command: e.name } }
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return { shown, registered, described, clock, ran }
}

const run = ($: any, command: string, args = '') => $.command.run({ command, args })

const QUEUE = [
  '# Demo queue',
  '',
  '**Branching.** work on main (chosen 2026-11-01; see the skill\'s Branching section).',
  '',
  '**Pace.** economy (chosen 2026-11-01; parallel runs would conflict; see the skill\'s Pace section).',
  '',
  '**Commits.** approve (chosen 2026-11-01; see the skill\'s Go-ahead, Commits, and Clear section).',
  '',
  '## Checks',
  '- tests',
  '',
  '## Sessions',
  '',
  '| # | Session | Topic file | Status | Model |',
  '|---|---|---|---|---|',
  '| 1 | First | `d/one.md` | **DONE 2026-11-02** (committed abc) | opus |',
  '| 2 | Second | `d/two.md` | IN PROGRESS 2026-11-03 (building; s-1) | opus |',
  '| 3 | Third | `d/three.md` | TODO (after 2) | sonnet |',
  '| 4 | Fourth | `d/four.md` | TODO | opus |',
  '| 5 | Fifth | `d/five.md` | TODO (last) | opus |',
  '| 6 | Sixth | `d/six.md` | DROPPED 2026-11-04 (not needed) | opus |',
  '',
].join('\n')

test('the commands are registered at session start', async ($, on) => {
  const { registered } = fakeFolder(on, { 'queue-demo.md': QUEUE })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(registered).toEqual(['queue', 'queue-pause', 'queue-resume', 'queue-remove', 'queue-parallels', 'queue-autostart', 'queue-autocommit', 'queue-autoclear', 'queue-autoadvance', 'queue-notify', 'queue-pane'])
})

test('/queue shows the open rows, the next row, and the settings', async ($, on) => {
  fakeFolder(on, { 'queue-demo.md': QUEUE })
  const { text } = await run($, 'queue')
  expect(text).toContain('Queue demo · parallels: off · auto-start: off · auto-commit: off · auto-clear: on · auto-advance: off · notify: off')
  expect(text).toContain('next-session runs 4 (Fourth) on opus')
  expect(text).toContain('2  Second: IN PROGRESS 2026-11-03 (building; s-1)')
  expect(text).toContain('5  Fifth: TODO (last)')
  expect(text).not.toContain('First')
  expect(text).not.toContain('Sixth')
})

test('/queue with two queues shows both, or the one named in any case', async ($, on) => {
  fakeFolder(on, { 'queue-a.md': QUEUE, 'queue-b.md': '**Parallels.** auto\n' })
  expect((await run($, 'queue')).text).toContain('Queue b · parallels: auto')
  const one = (await run($, 'queue', 'A')).text
  expect(one).toContain('Queue a ·')
  expect(one).not.toContain('Queue b ·')
  expect((await run($, 'queue', 'c')).text).toBe('No open queue named c. Open: a, b.')
})

test('/queue-parallels replaces an older Pace line with today\'s date', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE }
  const { clock } = fakeFolder(on, files)
  await clock.set(new Date(2026, 10, 20, 12).getTime())
  const { text } = await run($, 'queue-parallels', 'Auto')
  expect(text).toBe('Queue demo: Parallels set to auto.')
  // The old line's own notes stay, its section renamed; the name, value, and date change.
  expect(files['queue-demo.md']).toContain("**Parallels.** auto (chosen 2026-11-20; parallel runs would conflict; see the skill's Parallels section).\n\n**Commits.**")
  expect(files['queue-demo.md']).not.toContain('economy')
  expect(files['queue-demo.md']).not.toContain('**Pace.**')
})

test('a missing line goes where the template puts it', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE }
  fakeFolder(on, files)
  await run($, 'queue-autostart', 'on')
  await run($, 'queue-notify', 'on')
  const text = files['queue-demo.md']!
  const at = (s: string) => text.indexOf(s)
  expect(at('**Pace.**') < at('**Auto-start.** on: start building')).toBe(true)
  expect(at('**Auto-start.**') < at('**Commits.**')).toBe(true)
  expect(at('**Commits.**') < at('**Notify.** on: push a notification')).toBe(true)
  expect(at('**Notify.**') < at('## Checks')).toBe(true)
})

test('a bad value, an extra word, or an unnamed second queue writes nothing', async ($, on) => {
  const files: Record<string, string> = { 'queue-a.md': QUEUE, 'queue-b.md': QUEUE }
  fakeFolder(on, files)
  expect((await run($, 'queue-autoclear', 'maybe a')).text).toBe('Usage: /queue-autoclear <off|on> [queue]')
  expect((await run($, 'queue-autoclear', 'off a b')).text).toBe('Usage: /queue-autoclear <off|on> [queue]')
  expect((await run($, 'queue-autoclear', 'off')).text).toBe('Two or more queues are active; name one: a, b.')
  expect(files['queue-a.md']).toBe(QUEUE)
  expect(files['queue-b.md']).toBe(QUEUE)
  expect((await run($, 'queue-autoclear', 'B off')).text).toBe('Queue b: Clear set to off.')
  expect(files['queue-a.md']).toBe(QUEUE)
})

test('the same value again changes nothing', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE }
  fakeFolder(on, files)
  await run($, 'queue-autocommit', 'on')
  const once = files['queue-demo.md']
  expect(once).not.toContain('**Commits.**')
  expect((await run($, 'queue-autocommit', 'on')).text).toBe('Queue demo: Auto-commit is already on.')
  expect(files['queue-demo.md']).toBe(once)
})


test('setLine with no settings lines goes before the first heading, or at the end', () => {
  const parallels = SETTINGS[0]!
  expect(setLine('# T\n\n## Sessions\n', parallels, 'auto', '2026-11-20')).toBe(
    "# T\n\n**Parallels.** auto (chosen 2026-11-20; see the skill's Parallels section).\n\n## Sessions\n",
  )
  expect(setLine('# T\n', parallels, 'auto', '2026-11-20')).toBe("# T\n\n**Parallels.** auto (chosen 2026-11-20; see the skill's Parallels section).\n")
})

test('nextRow skips rows after an open row, and last while others are open', () => {
  expect(nextRow(QUEUE)?.id).toBe('4')
  const only = QUEUE.replace('| TODO |', '| DONE |').replace('IN PROGRESS 2026-11-03 (building; s-1)', 'DONE')
  expect(nextRow(only)?.id).toBe('3')
})

test('an inherited key is not a value', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE }
  fakeFolder(on, files)
  expect((await run($, 'queue-parallels', 'constructor')).text).toBe('Usage: /queue-parallels <off|auto> [queue]')
  expect(files['queue-demo.md']).toBe(QUEUE)
})

test('a queue named like a value is still named', async ($, on) => {
  const files: Record<string, string> = { 'queue-on.md': QUEUE, 'queue-b.md': QUEUE }
  fakeFolder(on, files)
  expect((await run($, 'queue-autocommit', 'on on')).text).toBe('Queue on: Auto-commit set to on.')
  expect(files['queue-b.md']).toBe(QUEUE)
})

test('a failed write says so', async ($, on) => {
  fakeFolder(on, { 'queue-demo.md': QUEUE }, { failWrite: true })
  expect((await run($, 'queue-parallels', 'auto')).text).toBe("Couldn't update queues/queue-demo.md; nothing was changed.")
})

test('Windows line endings are kept', () => {
  const crlf = QUEUE.replace(/\n/g, '\r\n')
  const out = setLine(setLine(crlf, SETTINGS[0]!, 'auto', '2026-11-20'), SETTINGS[4]!, 'on', '2026-11-20')
  expect(out.replace(/\r\n/g, '').includes('\n')).toBe(false)
  expect(out).toContain('**Parallels.** auto (chosen 2026-11-20; parallel runs would conflict;')
})

test('nextRow: held rows do not block last; every id after "after" counts', () => {
  const t = (rows: string[]) => ['| # | Session | Topic file | Status | Model |', '|---|---|---|---|---|', ...rows].join('\n') + '\n'
  expect(nextRow(t(['| 5 | Last | `d/l.md` | TODO (last) | opus |', '| 7 | Held | `d/h.md` | TODO (placement not decided) | opus |']))?.id).toBe('5')
  const after = t([
    '| 2 | Two | `d/2.md` | DONE | opus |',
    '| 3 | Three | `d/3.md` | IN PROGRESS 2026-11-19 (building; s) | opus |',
    '| 4 | Four | `d/4.md` | TODO (after 2, 3) | opus |',
    '| 5 | Five | `d/5.md` | TODO | opus |',
  ])
  expect(nextRow(after)?.id).toBe('5')
})

test('nextRow: ids after "before" or a ";" in an after status do not block', () => {
  const t = (rows: string[]) => ['| # | Session | Topic file | Status | Model |', '|---|---|---|---|---|', ...rows].join('\n') + '\n'
  const q = t([
    '| R30 | Thirty | `d/30.md` | DONE | opus |',
    '| R31 | Thirty-one | `d/31.md` | TODO (after R30, before R10, R24 and R15; moved before R10 by the user, 2026-11-19) | opus |',
    '| R10 | Ten | `d/10.md` | TODO (future version, not soon) | opus |',
    '| R24 | Twenty-four | `d/24.md` | TODO | opus |',
  ])
  expect(nextRow(q)?.id).toBe('R31')
  const semi = t([
    '| 1 | One | `d/1.md` | TODO (after 2; 3 is related) | opus |',
    '| 2 | Two | `d/2.md` | DONE | opus |',
    '| 3 | Three | `d/3.md` | TODO | opus |',
  ])
  expect(nextRow(semi)?.id).toBe('1')
})

// --- A queue that waits for another ----------------------------------------

const WAITING = QUEUE.replace('# Demo queue\n', '# Later queue\n\nWaits for `queue-a.md`: starts when it closes.\n')

test('/queue-autocommit takes off or on; an older Commits approve line already reads as off', async ($, on) => {
  // Both on `approve`; later waits for a.
  const files: Record<string, string> = { 'queue-a.md': QUEUE, 'queue-later.md': WAITING }
  fakeFolder(on, files)
  expect((await run($, 'queue-autocommit', 'approve')).text).toBe('Usage: /queue-autocommit <off|on> [queue]')
  expect((await run($, 'queue-autocommit', 'off')).text).toBe('Queue a: Auto-commit is already off.')
  expect(files['queue-a.md']).toBe(QUEUE)
  // A waiting queue on approve isn't named as left behind by a change to off.
  await run($, 'queue-autocommit', 'on')
  expect((await run($, 'queue-autocommit', 'off')).text).toBe('Queue a: Auto-commit set to off.')
  // The older line is renamed in place, its section too.
  expect(files['queue-a.md']).toMatch(/^\*\*Auto-commit\.\*\* off \(chosen \d{4}-\d\d-\d\d; see the skill's Auto-start, Auto-commit, and Clear section\)\.$/m)
  expect(files['queue-a.md']).not.toContain('**Commits.**')
  expect(files['queue-later.md']).toBe(WAITING)
})

test('a waiting queue is not active: commands unnamed act on the active one', async ($, on) => {
  const files: Record<string, string> = { 'queue-a.md': QUEUE, 'queue-later.md': WAITING }
  fakeFolder(on, files)
  expect((await run($, 'queue-autoclear', 'off')).text).toBe(
    'Queue a: Clear set to off. Waiting queue later kept Clear as it was; add the name to change it too.',
  )
  expect(files['queue-later.md']).toBe(WAITING)
  // Named, the waiting queue still changes.
  expect((await run($, 'queue-autocommit', 'on later')).text).toBe('Queue later: Auto-commit set to on.')
})

test('/queue shows the waiting queue after the active one, without a next row', async ($, on) => {
  fakeFolder(on, { 'queue-later.md': WAITING, 'queue-a.md': QUEUE })
  const text = (await run($, 'queue')).text
  expect(text.indexOf('Queue a ·') < text.indexOf('Queue later ·')).toBe(true)
  expect(text).toContain('Waits for queue a: next-session runs it once that queue closes')
  expect(text.match(/next-session runs 4/g)?.length).toBe(1)
})

test('a queue whose predecessor closed, or that waits in a loop, is active', async ($, on) => {
  const closed = 'Closed 2026-11-19, a record only.\n' + QUEUE
  const loop = QUEUE.replace('# Demo queue\n', '# A\n\nWaits for `queue-later.md`.\n')
  const files: Record<string, string> = { 'queue-a.md': closed, 'queue-later.md': WAITING }
  fakeFolder(on, files)
  expect((await run($, 'queue-notify', 'on')).text).toBe('Queue later: Notify set to on.')
  files['queue-a.md'] = loop
  expect((await run($, 'queue-notify', 'on')).text).toBe('Two or more queues are active; name one: a, later.')
  // A third queue outside the loop doesn't hide it.
  files['queue-c.md'] = QUEUE
  expect((await run($, 'queue-notify', 'off')).text).toBe('Two or more queues are active; name one: a, later, c.')
})

test('a Waits line in bold or a quote still counts', () => {
  for (const line of ['**Waits for** `queue-a.md`: starts when it closes.', '> Waits for queue-a.md.', 'Waits for `queue-v1.2.md`.'])
    expect(parseQueue('later', 'queues', `# Later\n\n${line}\n`).waitsFor).toBe(line.includes('v1.2') ? 'v1.2' : 'a')
})

// --- A wait on a row of another queue (topic scripdex-findings/cross-queue-deps.md) ---

test('a Waits line can name a row; words after the name are not one', () => {
  const of = (line: string) => {
    const q = parseQueue('later', 'queues', `# Later\n\n${line}\n`)
    return [q.waitsFor, q.waitsForRow]
  }
  expect(of("Waits for queue-a.md X8: starts when it's DONE.")).toEqual(['a', 'X8'])
  expect(of('**Waits for** `queue-v1.2.md` 2b.')).toEqual(['v1.2', '2b'])
  expect(of('Waits for `queue-a.md` row R3, then starts.')).toEqual(['a', 'R3'])
  expect(of('Waits for `queue-a.md`: starts when it closes.')).toEqual(['a', undefined])
  expect(of('Waits for queue-a.md until X closes.')).toEqual(['a', undefined])
  // A word with no digit isn't a row id: the line still waits for the whole queue.
  expect(of('Waits for queue-a.md first: starts when it closes.')).toEqual(['a', undefined])
  expect(of('Waits for queue-a.md too.')).toEqual(['a', undefined])
})

test("an after status splits this queue's ids from another queue's rows", () => {
  expect(afterIds('TODO (after R7 and queue-cross-platform X7)')).toEqual(['R7', 'and'])
  expect(afterOthers('TODO (after R7 and queue-cross-platform X7)')).toEqual([{ queue: 'cross-platform', id: 'X7' }])
  expect(afterOthers('TODO (after `queue-v1.2.md` 3, 4; queue-b 9 is related)')).toEqual([{ queue: 'v1.2', id: '3' }])
  expect(afterIds('TODO (after `queue-v1.2.md` 3, 4; queue-b 9 is related)')).toEqual(['4'])
  expect(afterOthers('TODO (after 2)')).toEqual([])
  expect(afterOthers('TODO (after queue-a and 3)')).toEqual([])
})

const table = (rows: string[]) => ['| # | Session | Topic file | Status | Model |', '|---|---|---|---|---|', ...rows].join('\n') + '\n'
const OTHER = (status: string) => parseQueue('other', 'queues', `# Other\n\n${table([`| X7 | Seven | \`o/7.md\` | ${status} | |`])}`)
const MINE = table(['| 1 | One | `m/1.md` | TODO (after queue-other x7) | |', '| 2 | Two | `m/2.md` | TODO | |'])

test("nextRow waits for another queue's row until it's DONE or DROPPED", () => {
  expect(nextRow(MINE, [OTHER('TODO')])?.id).toBe('2')
  expect(nextRow(MINE, [OTHER('IN PROGRESS 2026-12-11 (building; s)')])?.id).toBe('2')
  expect(nextRow(MINE, [OTHER('**DONE 2026-12-11** (committed a)')])?.id).toBe('1')
  expect(nextRow(MINE, [OTHER('DROPPED 2026-12-11 (no)')])?.id).toBe('1')
  // A closed or unknown queue, or an unknown row, holds nothing.
  expect(nextRow(MINE, [])?.id).toBe('1')
  expect(nextRow(MINE.replace('x7', 'X9'), [OTHER('TODO')])?.id).toBe('1')
})

test('an after status reads `<id> of queue-<name>` too', () => {
  const real = 'TODO (after R7 and X7 of queue-cross-platform.md: validators install the app and test on Word for Mac)'
  expect(afterOthers(real)).toEqual([{ queue: 'cross-platform', id: 'X7' }])
  expect(afterIds(real)).toContain('R7')
  expect(afterIds(real)).not.toContain('X7')
  expect(afterOthers('TODO (last; after W11 of queue-word-add-in.md)')).toEqual([{ queue: 'word-add-in', id: 'W11' }])
  expect(afterOthers('TODO (after `3` of `queue-v1.2.md`, queue-b 9)')).toEqual([{ queue: 'v1.2', id: '3' }, { queue: 'b', id: '9' }])
  expect(afterOthers('TODO (after the rest of queue-a)')).toEqual([])
  // A row id after the queue's name wins.
  expect(afterOthers('TODO (after phase 2 of queue-a X7)')).toEqual([{ queue: 'a', id: 'X7' }])
  expect(afterOthers('TODO (after phase 2 of `queue-a.md` row X7)')).toEqual([{ queue: 'a', id: 'X7' }])
  const mine = MINE.replace('queue-other x7', 'x7 of queue-other.md')
  expect(nextRow(mine, [OTHER('TODO')])?.id).toBe('2')
  expect(nextRow(mine, [OTHER('**DONE 2026-12-11** (committed a)')])?.id).toBe('1')
  const q = parseQueue('mine', 'queues', mine.replace('x7 of', 'X9 of'))
  expect(nextRow(q.text, [OTHER('TODO')])?.id).toBe('1')
  expect(waitProblems(q, [q, OTHER('TODO')])).toEqual(["Row 1 waits for row X9 of queue other, which has no such row, so it doesn't wait"])
})

test('a last row with a note waits like (last), and for the row after it', () => {
  const t = (status: string, two = 'TODO') => table([`| 1 | One | \`m/1.md\` | ${status} | |`, `| 2 | Two | \`m/2.md\` | ${two} | |`])
  for (const status of ['TODO (last)', 'TODO (last: post-release, user 2026-12-10)', 'TODO (last; after X7 of queue-other.md)', 'TODO (last, by the user)']) {
    expect(nextRow(t(status))?.id).toBe('2')
    expect(nextRow(t(status, 'DONE 2026-12-11'))?.id).toBe('1')
  }
  expect(nextRow(t('TODO (last; after X7 of queue-other.md)', 'DONE 2026-12-11'), [OTHER('TODO')])).toBeUndefined()
  // Only the word itself.
  expect(nextRow(t('TODO (lasting fix)'))?.id).toBe('1')
  // A row ordered after the last one, directly or not, doesn't hold it.
  const chain = t('TODO (last: x)', 'TODO (after 1)') + '| 3 | Three | `m/3.md` | TODO (after 2) | |\n'
  expect(nextRow(chain)?.id).toBe('1')
  expect(nextRow(`${chain}| 4 | Four | \`m/4.md\` | TODO | |\n`)?.id).toBe('4')
  // Two last rows don't hold each other.
  expect(nextRow(t('TODO (last: post-release)', 'TODO (last)'))?.id).toBe('1')
})

test('userTestLabel keeps the ids and the short name', () => {
  expect(userTestLabel("D16, D2 (1. opening the copy): the pane opens at once, and an unsaved file isn't listed twice; details in [a](../a.md)")).toBe('D16, D2 (1. opening the copy)')
  expect(userTestLabel('D1 (export (CSV)): try it')).toBe('D1 (export (CSV))')
  expect(userTestLabel('check the ribbon')).toBe('check the ribbon')
  expect(userTestLabel('x'.repeat(81))).toBe(`${'x'.repeat(79)}…`)
})

test("a queue waiting for a row is active once that row is DONE", () => {
  const later = (row: string) => parseQueue('later', 'queues', `# Later\n\nWaits for queue-a.md ${row}: starts when it's DONE.\n\n${table(['| 1 | One | `l/1.md` | TODO | |'])}`)
  const a = parseQueue('a', 'queues', QUEUE)
  expect(activeQueues([a, later('4')]).map(q => q.name)).toEqual(['a'])
  expect(activeQueues([a, later('1')]).map(q => q.name)).toEqual(['a', 'later'])
  expect(activeQueues([a, later('6')]).map(q => q.name)).toEqual(['a', 'later']) // DROPPED
  expect(activeQueues([a, later('99')]).map(q => q.name)).toEqual(['a', 'later']) // no such row
})

test('waitProblems reports an unknown queue or row, not a closed queue', () => {
  const q = parseQueue('mine', 'queues', `# Mine\n\nWaits for queue-gone.md 3: starts when it's DONE.\n\n${MINE.replace('| TODO |', '| TODO (after queue-old 5, queue-other X9) |')}`)
  const open = [q, OTHER('TODO')]
  expect(waitProblems(q, open, ['mine', 'other', 'old'])).toEqual([
    "Its Waits line waits for queue gone, which doesn't exist, so it doesn't wait",
    "Row 2 waits for row X9 of queue other, which has no such row, so it doesn't wait",
  ])
  expect(waitProblems(q, open)).toContain("Row 2 waits for queue old, which isn't open, so it doesn't wait")
})

test('/queue names the row a queue or row waits for, and reports a bad name', async ($, on) => {
  const later = `# Later\n\nWaits for \`queue-a.md\` 4: starts when it's DONE.\n\n${table([
    '| 1 | One | `l/1.md` | TODO (after queue-a 3 and queue-a 44) | |',
    '| 2 | Two | `l/2.md` | TODO | |',
  ])}`
  fakeFolder(on, { 'queue-a.md': QUEUE, 'queue-later.md': later })
  const text = (await run($, 'queue')).text
  expect(text).toContain('Waits for row 4 of queue a (TODO): next-session runs it once that row is DONE or DROPPED')
  expect(text).toContain('  1  One: TODO (after queue-a 3 and queue-a 44); waits for a 3 (TODO)')
  expect(text).toContain("Row 1 waits for row 44 of queue a, which has no such row, so it doesn't wait")
})

test('the commands describe what they choose', async ($, on) => {
  const { described } = fakeFolder(on, { 'queue-demo.md': QUEUE })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const s of SETTINGS) expect(described[s.command]).not.toContain('line')
  expect(described['queue-autocommit']).toContain('commits on its own')
})

test('/queue-remove deletes the row and its topic file, and names rows after it', async ($, on) => {
  const files: Record<string, string> = {
    'queue-demo.md': QUEUE.replace('## Sessions', 'Session 4 runs before 5.\n\n## Sessions').replace('| TODO (last) |', '| TODO (after 4) |'),
    'four.md': '# Fourth',
  }
  const { ran } = fakeFolder(on, files)
  const { text } = await run($, 'queue-remove', '4')
  expect(text).toContain('Queue demo: removed row 4 (Fourth). Its topic file, queues/d/four.md, was deleted.')
  expect(ran.map(r => r.argv.slice(0, 3))).toEqual([['rm', '-f', '--']])
  expect(ran[0]!.argv[3]).toMatch(/^\/.*\/queues\/d\/four\.md$/)
  expect(files['four.md']).toBeUndefined()
  expect(text).toContain('Row 5 (TODO (after 4)) still names it')
  expect(text).toContain('notes under the table mention it')
  expect(files['queue-demo.md']).not.toContain('Fourth')
  expect(files['queue-demo.md']).toContain('| 3 | Third |')
  expect(files['queue-demo.md']).toContain('| 5 | Fifth |')
})

test('/queue-remove refuses a running row and an unknown id, and deletes DONE and DROPPED rows', async ($, on) => {
  const files = { 'queue-demo.md': QUEUE }
  fakeFolder(on, files)
  expect((await run($, 'queue-remove', '2')).text).toContain('Row 2 (Second) is in progress in session s-1')
  expect((await run($, 'queue-remove', '9')).text).toContain('Queue demo has no row 9. A task folded')
  expect((await run($, 'queue-remove', '')).text).toBe('Usage: /queue-remove <id> [queue]')
  expect(files['queue-demo.md']).toBe(QUEUE)
  expect((await run($, 'queue-remove', '1')).text).toContain('removed row 1 (First)')
  expect((await run($, 'queue-remove', '6')).text).toContain('removed row 6 (Sixth)')
  expect(files['queue-demo.md']).not.toContain('First')
  expect(files['queue-demo.md']).not.toContain('Sixth')
})

test('/queue-remove names a PAUSED row\'s partial work, and needs the queue with two active', async ($, on) => {
  const paused = QUEUE.replace('| 4 | Fourth | `d/four.md` | TODO |', '| 4 | Fourth | `d/four.md` | PAUSED 2026-11-05 (blocked; on branch q/4-four) |')
  const files = { 'queue-a.md': paused, 'queue-b.md': QUEUE }
  fakeFolder(on, files)
  expect((await run($, 'queue-remove', '4')).text).toContain('Two or more queues are active')
  const { text } = await run($, 'queue-remove', 'A 4')
  expect(text).toContain('It was PAUSED 2026-11-05 (blocked; on branch q/4-four); its branch or worktree, if any, is left alone.')
  expect(files['queue-a.md']).not.toContain('Fourth')
  expect(files['queue-b.md']).toBe(QUEUE)
})

test('removeRow: case-insensitive ids, duplicates, folded rows, Windows line endings, and lists of sessions', () => {
  const t = ['| # | Session | Topic file | Status | Model |', '|---|---|---|---|---|', '| R3 | A | `a.md` | TODO | opus |', '| 4 | B | `b.md` | TODO (folded into R3, pending) | opus |', '', 'Sessions 1, 2, and R3 share files.', ''].join('\r\n')
  const r = removeRow(t, 'r3')
  if ('error' in r) throw new Error(r.error)
  expect(r.text).toBe(t.replace('| R3 | A | `a.md` | TODO | opus |\r\n', ''))
  expect(r.others.map(o => o.id)).toEqual(['4'])
  expect(r.notes).toBe(true)
  expect(removeRow(t.replace('| 4 |', '| R3 | C | `c.md` | TODO | opus |\r\n| 4 |'), 'R3')).toEqual({ error: 'duplicate' })
  const n = removeRow(t, '4')
  if ('error' in n) throw new Error(n.error)
  expect(n.notes).toBe(false)
  expect(n.others).toEqual([])
})

test('removeRow takes only the session table; folded tasks and dash ranges are named', async ($, on) => {
  const other = QUEUE.replace('## Checks', '| 4 | not | a | session | row |\n\n## Checks').replace('Sessions 6 and', 'x').replace('## Sessions', 'Sessions 3–4 share files.\n\n## Sessions').replace('| 4 | Fourth |', '| 4 | Fourth + Extra |')
  const files: Record<string, string> = { 'queue-demo.md': other, 'four.md': '# Fourth' }
  fakeFolder(on, files)
  const { text } = await run($, 'queue-remove', '4')
  expect(text).toContain('The tasks folded into it (+ in its Session cell) went with it, and with its topic file.')
  expect(text).toContain('notes under the table mention it')
  expect(files['queue-demo.md']).toContain('| 4 | not | a | session | row |')
  expect(files['queue-demo.md']).not.toContain('Fourth')
})

test('/queue-remove keeps a topic file another row names, in this queue or another (closed ones too)', async ($, on) => {
  const shared = QUEUE.replace('| 5 | Fifth | `d/five.md` |', '| 5 | Fifth | `d/four.md` |')
  const files: Record<string, string> = { 'queue-demo.md': shared, 'four.md': '# Fourth', 'three.md': '# Third' }
  const { ran } = fakeFolder(on, files)
  expect((await run($, 'queue-remove', '4')).text).toContain('Its topic file, queues/d/four.md, was kept: another row in queue demo names it.')
  files['queue-old.md'] = 'Closed 2026-11-01, a record only.\n\n| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 9 | Moved | `./d//three.md` | DROPPED 2026-11-01 (moved) | opus |\n'
  expect((await run($, 'queue-remove', '3')).text).toContain('Its topic file, queues/d/three.md, was kept: another row in queue old names it.')
  expect(ran).toEqual([])
  expect(files['four.md']).toBe('# Fourth')
  expect(files['three.md']).toBe('# Third')
})

test('/queue-remove keeps a topic path outside the queue folder, skips a missing file, and says when a delete fails', async ($, on) => {
  const outside = QUEUE.replace('`d/four.md`', '`../notes/four.md`').replace('| 3 | Third |', '| 3 | Third + Extra |')
  const files: Record<string, string> = { 'queue-demo.md': outside, 'four.md': '# Fourth', 'five.md': '# Fifth' }
  const { ran } = fakeFolder(on, files, { failDelete: true })
  expect((await run($, 'queue-remove', '4')).text).toContain('Its topic file, ../notes/four.md, is outside the queue folder, so it was kept.')
  // Row 3's topic file isn't there: nothing to say about it.
  expect((await run($, 'queue-remove', '3')).text).toBe(
    'Queue demo: removed row 3 (Third + Extra). The tasks folded into it (+ in its Session cell) went with it.',
  )
  expect((await run($, 'queue-remove', '5')).text).toContain("Couldn't delete its topic file, queues/d/five.md; delete it by hand.")
  expect(ran.length).toBe(1)
  expect(files['four.md']).toBe('# Fourth')
})

test('/queue-remove deletes on Windows through PowerShell, the path in a variable', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE, 'four.md': '# Fourth' }
  const { ran } = fakeFolder(on, files, { platform: 'windows' })
  expect((await run($, 'queue-remove', '4')).text).toContain('was deleted.')
  expect(ran[0]!.argv).toEqual(['powershell', '-NoProfile', '-NonInteractive', '-Command', 'Remove-Item -LiteralPath $env:SESSION_QUEUE_FILE'])
  expect(ran[0]!.env?.SESSION_QUEUE_FILE).toMatch(/^\/.*\/queues\/d\/four\.md$/)
})

test('/queue-remove matches another row\'s spelling in case only where names ignore case', async ($, on) => {
  const other = '| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 9 | Moved | `D/Four.md` | TODO | opus |\n'
  const linux: Record<string, string> = { 'queue-demo.md': QUEUE, 'queue-b.md': other, 'four.md': '# Fourth' }
  fakeFolder(on, linux)
  expect((await run($, 'queue-remove', 'demo 4')).text).toContain('was deleted.')
})

test('/queue-remove on a Mac keeps a file another row names in other case', async ($, on) => {
  const other = '| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 9 | Moved | `D/Four.md` | TODO | opus |\n'
  const mac: Record<string, string> = { 'queue-demo.md': QUEUE, 'queue-b.md': other, 'four.md': '# Fourth' }
  fakeFolder(on, mac, { platform: 'macos' })
  expect((await run($, 'queue-remove', 'demo 4')).text).toContain('was kept: another row in queue b names it.')
})

test('/queue-remove says so when it cannot look at a topic file that is there', async ($, on) => {
  const files: Record<string, string> = { 'queue-demo.md': QUEUE, 'four.md': '# Fourth' }
  const { ran } = fakeFolder(on, files, { refuseStat: true })
  expect((await run($, 'queue-remove', '4')).text).toContain("Couldn't delete its topic file, queues/d/four.md; delete it by hand.")
  expect(ran).toEqual([])
})

// --- Picking a queue, and pausing one ---------------------------------------

// A queue with nothing in progress: its row 2 paused on a blocker.
const STOPPED = QUEUE.replace('IN PROGRESS 2026-11-03 (building; s-1)', 'PAUSED 2026-11-03 (blocked; branch q/2-second)')

// An engine stand-in for the dialog: answers with `answer`, or rejects (dismissed).
const asker = (answer: string | Error, kind = 'composer') => {
  const asked: { question: string; options: readonly string[] }[] = []
  const ask = async (question: string, o: { options: readonly string[] }) => {
    asked.push({ question, options: o.options })
    if (answer instanceof Error) throw answer
    return answer
  }
  return { asked, ask: { dialog: ask, origin: { kind }, question: 'Which queue?' } }
}

test('two to four active queues are offered in a dialog where the user typed the command', async () => {
  const queues = ['a', 'b', 'c'].map(n => parseQueue(n, 'queues', QUEUE))
  const { asked, ask } = asker('b')
  expect(((await oneQueue(queues, undefined, ask)) as any).name).toBe('b')
  expect(asked).toEqual([{ question: 'Which queue?', options: ['a', 'b', 'c'] }])
  // From the phone too.
  expect(((await oneQueue(queues, undefined, asker('c', 'bridge').ask)) as any).name).toBe('c')
  // A name typed under Other, in any case; an unknown one is named back.
  expect(((await oneQueue(queues, undefined, asker(' A ').ask)) as any).name).toBe('a')
  expect(await oneQueue(queues, undefined, asker('zed').ask)).toBe('No open queue named zed. Open: a, b, c.')
})

test('without a dialog the reply lists the queues', async () => {
  const reply = 'Two or more queues are active; name one: a, b.'
  const two = ['a', 'b'].map(n => parseQueue(n, 'queues', QUEUE))
  // Dismissed, sent by a plugin or the SDK, no ask given, or an engine without the dialog.
  expect(await oneQueue(two, undefined, asker(new Error('dismissed')).ask)).toBe(reply)
  for (const kind of ['plugin', 'sdk']) {
    const { asked, ask } = asker('a', kind)
    expect(await oneQueue(two, undefined, ask)).toBe(reply)
    expect(asked).toEqual([])
  }
  expect(await oneQueue(two, undefined)).toBe(reply)
  expect(await oneQueue(two, undefined, {
        dialog: () => {
          throw new TypeError('$.ui.ask is not a function')
        },
        origin: { kind: 'composer' },
        question: 'q',
      })).toBe(reply)
  // One or none offered (a loop of Waits lines leaves none): no dialog.
  const none = asker('a')
  expect(await oneQueue(two, undefined, none.ask, [])).toBe('Two or more queues are active; name one: .')
  expect(none.asked).toEqual([])
  // More than the dialog holds.
  const five = ['a', 'b', 'c', 'd', 'e'].map(n => parseQueue(n, 'queues', QUEUE))
  const { asked, ask } = asker('a')
  expect(await oneQueue(five, undefined, ask)).toBe('Two or more queues are active; name one: a, b, c, d, e.')
  expect(asked).toEqual([])
})

test('a Paused line under the title counts; a note or a row status does not', () => {
  for (const [line, date, why] of [
    ['Paused 2026-12-03: blocked on the signing cert.', '2026-12-03', 'blocked on the signing cert'],
    ['**Paused 2026-12-03.**', '2026-12-03', ''],
    ['> Paused: waiting on review', undefined, 'waiting on review'],
    ['Paused 2026-12-03', '2026-12-03', ''],
  ] as const)
    expect(pausedOf(QUEUE.replace('# Demo queue\n', `# Demo queue\n\n${line}\n`))).toEqual({ date, why })
  for (const line of ['Paused rows resume from their notes.', 'PAUSED 2026-12-03: x', 'Paused.', 'Not paused: x'])
    expect(pausedOf(QUEUE.replace('# Demo queue\n', `# Demo queue\n\n${line}\n`))).toBeUndefined()
  // STOPPED's PAUSED row isn't a Paused line, nor is one below the title's lines.
  expect(pausedOf(STOPPED)).toBeUndefined()
  expect(pausedOf(QUEUE.replace('## Checks\n', '## Checks\nPaused: waiting on a vendor reply\n'))).toBeUndefined()
  // A bold label's closing stars aren't part of the reason.
  expect(pausedOf(QUEUE.replace('# Demo queue\n', '# Demo queue\n\n**Paused:** switched to docs\n'))).toEqual({ date: undefined, why: 'switched to docs' })
})

test('a paused queue is not active while another is; with every one paused, all are', () => {
  const paused = addPaused(STOPPED, 'Paused 2026-12-03: blocked.')
  const a = parseQueue('a', 'queues', STOPPED)
  const b = parseQueue('b', 'queues', paused)
  expect(activeQueues([a, b])).toEqual([a])
  const a2 = parseQueue('a', 'queues', paused)
  expect(activeQueues([a2, b])).toEqual([a2, b])
  // A paused queue with a session running in it still counts.
  const running = parseQueue('c', 'queues', addPaused(QUEUE, 'Paused 2026-12-03.'))
  expect(activeQueues([a, running])).toEqual([a, running])
})

test('withPausedClaims pauses only claims at scope or discussion', () => {
  const two = QUEUE.replace('(building; s-1)', '(scope; s-1)')
  expect(withPausedClaims(two, '2026-12-11')).toBe(QUEUE.replace('IN PROGRESS 2026-11-03 (building; s-1)', 'PAUSED 2026-12-11 (queue set aside; no partial work)'))
  expect(withPausedClaims(QUEUE, '2026-12-11')).toBe(QUEUE)
  expect(isUnbuilt('**IN PROGRESS 2026-11-03 (discussion; s-1)**'.replace(/\*\*/g, ''))).toBe(true)
  expect(isUnbuilt('IN PROGRESS 2026-11-03 (waiting for approval; s-1)')).toBe(false)
  expect(isUnbuilt('TODO (scope later)')).toBe(false)
})

test('a name typed under Other must be one the dialog offered', async () => {
  const a = parseQueue('a', 'queues', STOPPED)
  const b = parseQueue('b', 'queues', STOPPED)
  const c = parseQueue('c', 'queues', STOPPED)
  expect(await oneQueue([a, b, c], undefined, asker('c').ask, [a, b])).toBe("Queue c isn't one to pick here. Two or more queues are active; name one: a, b.")
})

test('the reason comes from the first PAUSED row', () => {
  expect(pausedWhy(STOPPED)).toBe('blocked (row 2)')
  expect(pausedWhy(STOPPED.replace('(blocked; branch', '(waiting on API (v2) keys; branch'))).toBe('waiting on API (v2) keys (row 2)')
  expect(pausedWhy(STOPPED.replace('(blocked; branch q/2-second)', '(waiting on API (v2) keys)'))).toBe('waiting on API (v2) keys (row 2)')
  expect(pausedWhy(QUEUE.replace('| 4 | Fourth | `d/four.md` | TODO |', '| 4 | Fourth | `d/four.md` | PAUSED 2026-11-05 |'))).toBe('row 4 paused')
  expect(pausedWhy(QUEUE)).toBe('')
})

test('addPaused puts the line under the title, keeping Windows line endings', () => {
  expect(addPaused('# T\n\nBody\n', 'Paused 2026-12-03.')).toBe('# T\n\nPaused 2026-12-03.\n\nBody\n')
  expect(addPaused('# T\r\nBody\r\n', 'Paused 2026-12-03.')).toBe('# T\r\n\r\nPaused 2026-12-03.\r\n\r\nBody\r\n')
  expect(addPaused('Body\n', 'Paused 2026-12-03.')).toBe('Paused 2026-12-03.\n\nBody\n')
  // A `# ` line below the settings isn't the title: the line goes at the top, where it's read.
  const low = addPaused('**Pace.** off\n\n# notes\n', 'Paused 2026-12-03.')
  expect(low).toBe('Paused 2026-12-03.\n\n**Pace.** off\n\n# notes\n')
  expect(pausedOf(low)).toEqual({ date: '2026-12-03', why: '' })
})

test('/queue-pause sets a named queue aside; unnamed commands then reach the other, and /queue-resume undoes it', async ($, on) => {
  const files: Record<string, string> = { 'queue-word.md': STOPPED, 'queue-cross.md': STOPPED }
  fakeFolder(on, files)
  // A reason can't be typed: it might start with another queue's name.
  expect((await run($, 'queue-pause', 'word cross is blocked')).text).toBe('Usage: /queue-pause [queue]')
  expect(files['queue-word.md']).toBe(STOPPED)
  expect((await run($, 'queue-pause', 'cross')).text).toBe(
    'Queue cross paused. Unnamed commands and next-session now go to queue word. next-session cross or /queue-resume cross resumes it.',
  )
  expect(files['queue-cross.md']).toMatch(/^# Demo queue\n\nPaused \d{4}-\d\d-\d\d: blocked \(row 2\)\.\n\n\*\*Branching/)
  expect((await run($, 'queue-autoclear', 'off')).text).toBe('Queue word: Clear set to off.')
  expect((await run($, 'queue-pause', 'cross')).text).toMatch(/^Queue cross is paused already \(\d{4}-\d\d-\d\d: blocked \(row 2\)\)\.$/)
  // /queue: the active one first, the paused one marked.
  const view = (await run($, 'queue')).text
  expect(view.indexOf('Queue word ·') < view.indexOf('Queue cross ·')).toBe(true)
  // A bare next-session runs word's row; cross's needs its name.
  expect(view).toContain('next-session runs 2 (Second)')
  expect(view).toContain('next-session cross runs 2 (Second)')
  expect(view).toMatch(/Paused \d{4}-\d\d-\d\d: blocked \(row 2\); next-session cross or \/queue-resume cross resumes it/)
  // Unnamed, the one paused queue resumes, its file as it was.
  expect((await run($, 'queue-resume')).text).toBe(
    'Queue cross resumed. Queues word and cross are both active now, so unnamed commands ask which; /queue-pause <queue> sets one aside.',
  )
  expect(files['queue-cross.md']).toBe(STOPPED)
  expect((await run($, 'queue-resume')).text).toBe('No queue is paused.')
  expect((await run($, 'queue-resume', 'word')).text).toBe("Queue word isn't paused.")
})

test('the only open queue paused still gets unnamed commands', async ($, on) => {
  const files: Record<string, string> = { 'queue-a.md': STOPPED }
  fakeFolder(on, files)
  expect((await run($, 'queue-pause')).text).toBe(
    'Queue a paused. No other queue is active, so unnamed commands still reach it. next-session a or /queue-resume a resumes it.',
  )
  expect((await run($, 'queue-notify', 'on')).text).toBe('Queue a: Notify set to on.')
})

test('/queue-pause refuses a queue with a session in progress, and has nothing to pause once all are', async ($, on) => {
  const files: Record<string, string> = { 'queue-a.md': QUEUE, 'queue-b.md': STOPPED }
  fakeFolder(on, files)
  expect((await run($, 'queue-pause', 'a')).text).toBe(
    "Queue a has row 2 (Second) in progress, so it wasn't paused. Pause it once that session stops (/queue-pause a).",
  )
  expect(files['queue-a.md']).toBe(QUEUE)
  // A claim with nothing built is paused with its queue.
  files['queue-c.md'] = QUEUE.replace('(building; s-1)', '(scope; s-1)')
  expect((await run($, 'queue-pause', 'c')).text).toBe(
    'Queue c paused. Row 2 (Second), claimed by s-1 with nothing built, is PAUSED too; if that session is still open, tell it. Queues a and b are still active, so unnamed commands ask which. next-session c or /queue-resume c resumes it.',
  )
  expect(files['queue-c.md']).toMatch(/^Paused \d{4}-\d\d-\d\d: queue set aside \(row 2\)\.$/m)
  expect(files['queue-c.md']).toMatch(/\| PAUSED \d{4}-\d\d-\d\d \(queue set aside; no partial work\) \| opus \|/)
  delete files['queue-c.md']
  // Unnamed with two active (no dialog from here): the list.
  expect((await run($, 'queue-pause')).text).toBe('Two or more queues are active; name one: a, b.')
  // A paused queue with a session running still takes unnamed commands.
  files['queue-a.md'] = addPaused(QUEUE, 'Paused 2026-12-03.')
  expect((await run($, 'queue-pause')).text).toBe(
    'Queue b paused. Unnamed commands and next-session now go to queue a. next-session b or /queue-resume b resumes it.',
  )
  expect((await run($, 'queue-pause')).text).toBe('No queue to pause: a and b are paused or waiting already.')
  // With every queue paused and none running, all are active again.
  files['queue-a.md'] = addPaused(STOPPED, 'Paused 2026-12-03.')
  files['queue-b.md'] = STOPPED
  expect((await run($, 'queue-pause', 'b')).text).toBe(
    'Queue b paused. Every queue is paused now, so unnamed commands ask which. next-session b or /queue-resume b resumes it.',
  )
  expect((await run($, 'queue-pause')).text).toBe('No queue to pause: a and b are paused or waiting already.')
  // Two paused: resume asks which (the list here).
  expect((await run($, 'queue-resume')).text).toBe('Two or more queues are paused; name one: a, b.')
})

test('/queue-pause on a waiting queue says it was already set aside', async ($, on) => {
  const files: Record<string, string> = { 'queue-a.md': STOPPED, 'queue-later.md': STOPPED.replace('# Demo queue\n', '# Later\n\nWaits for `queue-a.md`.\n') }
  fakeFolder(on, files)
  expect((await run($, 'queue-pause', 'later')).text).toBe(
    "Queue later paused. It waits for queue a anyway, so unnamed commands didn't reach it before either. /queue-resume later resumes it.",
  )
})

test('userTests reads the unticked lines of the User tests section only', () => {
  const text = [
    '| 1 | First | `d/one.md` | **DONE 2026-12-01** (committed abc; ok; user test pending) | |',
    '',
    '## User tests',
    '- [ ] 1 (First): open the report in Word for Windows; details in `d/one.md`',
    '- [x] 0 (Zero): passed',
    '* [ ] 2 (Second): check the ribbon\r',
    '',
    '## History',
    '- [ ] not a test',
  ].join('\n')
  expect(userTests(text)).toEqual(['1 (First): open the report in Word for Windows; details in `d/one.md`', '2 (Second): check the ribbon'])
  expect(userTests('- [ ] no section')).toEqual([])
  // A user-tests file: every unticked line counts, with no heading needed.
  expect(userTests('# User tests: demo\n\n- [ ] 3 (Third): try it\n- [x] 4 (Four): passed\n', false)).toEqual(['3 (Third): try it'])
})

test('/queue lists the open user tests from the user-tests file, then an older section', async ($, on) => {
  fakeFolder(on, {
    'queue-demo.md': `${QUEUE}\n## User tests\n- [ ] 1 (First): try it by hand\n`,
    'user-tests.md': '# User tests: demo\n\n- [ ] 2 (Second): check the ribbon\n',
  })
  const { text } = await run($, 'queue')
  expect(text).toContain('User tests to run (2), in full in queues/demo/user-tests.md and queues/queue-demo.md:\n  - 2 (Second)\n  - 1 (First)')
})

test('withoutUserTests drops the User tests section only', () => {
  expect(withoutUserTests('# Q\n\n| 1 |\n\n## User tests\n- [ ] 1 (First): try it\n\n## History\n- x\n')).toBe('# Q\n\n| 1 |\n\n## History\n- x\n')
  expect(withoutUserTests('# Q\n\n## User tests\n- [ ] 1 (First): try it\n')).toBe('# Q\n\n')
  expect(withoutUserTests('# Q\n')).toBe('# Q\n')
})

test('the user-tests file sits in the queue\'s own folder', () => {
  expect(userTestsPath('demo')).toBe('demo/user-tests.md')
})

test('/queue lists the open user tests', async ($, on) => {
  fakeFolder(on, { 'queue-demo.md': `${QUEUE}\n## User tests\n- [ ] 1 (First): try it by hand\n` })
  const { text } = await run($, 'queue')
  expect(text).toContain('User tests to run (1), in full in queues/queue-demo.md:\n  - 1 (First)')
  expect(text).not.toContain('try it by hand')
  expect(text).not.toContain('Queue file is')
})

test('oversize names the byte and line limits a queue file passes', () => {
  expect(utf8Bytes('aé€😀')).toBe(1 + 2 + 3 + 4)
  expect(oversize('a\n'.repeat(500))).toBeUndefined()
  expect(oversize('x'.repeat(12 * 1024))).toBeUndefined()
  expect(oversize('x'.repeat(12 * 1024 + 1))).toBe('12.0 KB (limit about 12 KB)')
  expect(oversize('a\n'.repeat(501))).toBe('501 lines (limit about 500)')
  expect(oversize('x\n'.repeat(7000))).toBe('13.7 KB (limit about 12 KB), 7000 lines (limit about 500)')
})

test('/queue warns when the queue file is past its size limit', async ($, on) => {
  fakeFolder(on, { 'queue-demo.md': `${QUEUE}\n${'note '.repeat(2600)}\n` })
  const { text } = await run($, 'queue')
  expect(text).toMatch(/Queue file is 1\d\.\d KB \(limit about 12 KB\): roll it over/)
})
