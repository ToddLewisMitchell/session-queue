import type { EngineInterface } from 'claude-code'

// Reads the open queue files (`queues/queue-<name>.md`), their settings lines,
// and their session tables. Shared by the status line, the clear before
// next-session, the context attached at next-session, the slash commands, and
// the commit guard.

const QUEUE = /^queue-(.+)\.md$/
// A closed queue has a line starting "Closed <date>, a record only." under its
// title. Anchoring to the line start skips a successor's "Successor to ...
// (closed ..., a record only)" and any row or note that mentions both words.
const CLOSED = /^Closed\b[^\n]*\brecord only\b/im
// How much of a queue file `openQueues` reads first to find that line, and
// the size from which it does: an open queue is short (SKILL.md keeps it under
// about 500 lines and 12 KB, `MAX_BYTES`), so a smaller file is read once, whole.
const HEAD = 2048
const HEAD_FROM = 32_768
// A queue that runs after another has a line starting "Waits for
// `queue-<name>.md`" under its title (markup such as `**` or `> ` allowed). It
// isn't active while that queue is open. With a row id after the name
// (`Waits for queue-<name>.md <id>: starts when it's DONE.`), it waits only
// for that row (topic scripdex-findings/cross-queue-deps.md, 2026-12-11). The
// id has a digit (`ROW_ID`) and ends at a `:`, `,`, `;`, or the line's end, so
// "Waits for queue-a.md until ..." or "... first: ..." still waits for the
// whole queue.
const WAITS = /^[>*_\s]*Waits for[*_]*\s+`?queue-([^`\s]+?)\.md\b`?(?:[ \t]+(?:row[ \t]+)?`?((?=[\w.-]*\d)[\w-]+(?:\.[\w-]+)*)`?(?=[ \t]*[:,;]|[ \t]*\.?[ \t]*\r?$))?/im
// A queue set aside while the user works in another has a line starting
// "Paused <date>: <why>." under its title (`/queue-pause`, or the skill's offer
// on switching queues). The capital P, and a date or a colon after it, keep a
// note such as "Paused rows resume ..." from counting. It isn't active while
// another open queue is neither paused nor waiting (`activeQueues`).
const PAUSED_BODY = String.raw`^[>*_ \t]*Paused[*_]*(?:[ \t]+(\d{4}-\d{2}-\d{2})[*_]*[ \t]*(?:[:.][ \t]*([^\r\n]*?))?|[ \t]*:[ \t]*([^\r\n]*?))[ \t]*\r?$`
const PAUSED_LINE = new RegExp(PAUSED_BODY, 'm')

// Only the lines under the title count: up to the first settings line, `##`
// heading, or table row, so a note lower down isn't taken for one.
export const pausedHead = (text: string) => text.slice(0, /^(?:\*\*[\w-]+\.\*\*|## |\|)/m.exec(text)?.index ?? text.length)

// The Paused line's date and reason, as `/queue` shows them, or undefined.
export function pausedOf(text: string): { date: string | undefined; why: string } | undefined {
  const m = PAUSED_LINE.exec(pausedHead(text))
  if (!m) return undefined
  const why = (m[2] ?? m[3] ?? '').replace(/^[*_]+\s*/, '').replace(/[*_]+$/, '').replace(/\.$/, '').trim()
  return { date: m[1], why }
}

// The queue text without its Paused line (and one blank line after it), for
// `/queue-resume`; unchanged when it has none.
const PAUSED_BLOCK = new RegExp(`${PAUSED_BODY}(?:\n[ \t]*\r?(?=\n))?\n?`, 'm')
export function withoutPaused(text: string) {
  const head = pausedHead(text)
  return head.replace(PAUSED_BLOCK, '') + text.slice(head.length)
}

// A settings line's value: the first word after `**<Name>.**`, lowercased.
export function settingValue(text: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^\\*\\*${escaped}\\.\\*\\*[ \\t]*([\\w-]+)`, 'mi').exec(text)?.[1]?.toLowerCase()
}

// Settings lines renamed since older queues were written: each new name's
// older one, and the new value each older value reads as, on either line (a
// copied `**Auto-commit.** auto` is on). A queue keeps its older line until the
// setting is changed (`setLine` in commands.ts) or the next `next-session`
// renames it (SKILL.md, workflow 3, step 1).
export const RENAMED: Record<string, { from: string; values: Record<string, string> }> = {
  // Parallels `ask` (and Pace `balanced`) is gone: its offers were unreliable.
  Parallels: { from: 'Pace', values: { economy: 'off', balanced: 'off', speed: 'auto', ask: 'off' } },
  'Auto-start': { from: 'Go-ahead', values: { auto: 'on', ask: 'off' } },
  'Auto-commit': { from: 'Commits', values: { auto: 'on', ask: 'off', approve: 'off' } },
}

// A setting's value: its own line's, else its older line's read as the value
// it became (undefined for an older value that isn't one).
export function readSetting(text: string, name: string): string | undefined {
  const v = settingValue(text, name)
  const r = RENAMED[name]
  if (!r) return v
  if (v !== undefined) return Object.hasOwn(r.values, v) ? r.values[v] : v
  const old = settingValue(text, r.from)
  return old !== undefined && Object.hasOwn(r.values, old) ? r.values[old] : undefined
}

// A topic file's path from the table, when it's a relative path inside the
// queue folder (no `/x`, `\\x`, `C:x`, or `..`); else undefined.
export function insideQueueFolder(file: string | undefined) {
  if (!file || /^(?:[\\/]|[A-Za-z]:)/.test(file) || file.split(/[\\/]/).includes('..')) return undefined
  return file
}

// Whether a Clear line's value turns the clear on: `on`, an older queue's
// `auto`, or no line. Any other word (`off`, a typo) leaves it off, so a hand
// edit never clears a conversation the user meant to keep.
const clearOn = (v: string | undefined) => v === undefined || v === 'on' || v === 'auto'

// Auto-advance's default weekly percentage, when the line says `on` alone.
export const DEFAULT_PERCENT = 80

// The weekly percentage the Auto-advance line gives when it's on (advance.ts):
// the first `<n>%` after `on` on that line, else the default. Undefined when
// it's off or missing.
export function advancePercent(text: string): number | undefined {
  const line = /^\*\*Auto-advance\.\*\*[ \t]*([^\r\n]*)/im.exec(text)?.[1]
  if (!line || !/^on\b/i.test(line)) return undefined
  const n = Number(/\b(\d{1,3})\s*%/.exec(line)?.[1] ?? DEFAULT_PERCENT)
  return Math.min(100, Math.max(1, n))
}

// The branch a Base line names: its first word, backticks taken off and case
// kept (git's branch names are case-sensitive). `none`, `off`, or no line is
// no base.
export function baseOf(text: string): string | undefined {
  const b = /^\*\*Base\.\*\*[ \t]*`?([^\s`(]+)`?/im.exec(text)?.[1]
  return b === undefined || /^(none|off)$/i.test(b) ? undefined : b
}

export type Parallels = 'off' | 'auto'
export type Queue = {
  name: string
  // The queue folder and the queue file's own text, for the context attached at
  // next-session (`context.ts`) and the slash commands (`commands.ts`).
  dir: string
  text: string
  // The queue's user-tests file (`<name>/user-tests.md`, `userTestsPath`),
  // when it has one: kept out of the queue file so a session doesn't load
  // the tests with it (SKILL.md, User tests).
  testsText: string | undefined
  parallels: Parallels
  autoStart: boolean
  autoCommit: boolean
  clear: boolean
  notify: boolean
  // Auto-advance's weekly percentage when it's on (advance.ts).
  autoAdvance: number | undefined
  // The queue this one waits for (its name), when it has a Waits line, and
  // the row of that queue it waits for, when the line names one.
  waitsFor: string | undefined
  waitsForRow: string | undefined
  // The long-lived branch the queue works on in place of main, from its Base
  // line (`baseOf`), when it has one.
  base: string | undefined
  // Its Paused line's date and reason, when it has one.
  paused: { date: string | undefined; why: string } | undefined
}

const PARALLELS: readonly string[] = ['off', 'auto']

// The queue folder sits at the main checkout's root. A relative path follows
// the shell's `cd`, so after `cd src` `queues` isn't there (or is some other
// `queues/`, such as job-queue code): look under the project root next, which
// a shell `cd` doesn't move. A session in a git worktree
// (`.claude/worktrees/...`) doesn't have it when git ignores it, so then look
// in the main checkout, found through the engine's working-copy lookup, else
// (an engine before `$.vcs`, 2.1.328 and older) git's common dir, run from the
// project root. Last, a session started inside a queue folder (such as a
// topic folder, `queues/<name>/`) looks in that queue folder, the innermost
// `queues` its project root is in; never further up, so another project's
// queue folder isn't taken. A folder counts only when it holds a queue file.
async function listed($: EngineInterface, dir: string) {
  try {
    const entries = await $.fs.list(dir)
    return entries.some(e => e.kind === 'file' && QUEUE.test(e.name)) ? { dir, entries } : undefined
  } catch {
    return undefined
  }
}

// The innermost folder named `queues` that `dir` is, or is inside.
const enclosingQueues = (dir: string) => /^(.*[\\/]queues)(?:[\\/]|$)/.exec(dir)?.[1]

// The engine's working-copy lookup, as far as this file uses it. It came
// after 2.1.328, whose type file may still be the one on disk (the engine
// rewrites it only when it loads the mod), so it's declared here; on an engine
// without it the call throws, and git answers instead.
export type VcsDetect = (o: { path: string }) => Promise<{ root: string; mainRoot?: string | null } | null | undefined>
type WithVcs = EngineInterface & { vcs: { detect: VcsDetect } }

// The main checkout's root, from the engine's working-copy lookup, else git.
async function mainCheckout($: EngineInterface, root: string | undefined) {
  if (root) {
    let copy: Awaited<ReturnType<VcsDetect>> | undefined
    try {
      copy = await ($ as WithVcs).vcs.detect({ path: root })
    } catch {}
    if (copy) return copy.mainRoot ?? copy.root
  }
  try {
    const r = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], root ? { cwd: root } : undefined)
    const common = r.stdout.trim()
    return r.exitCode === 0 && common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : undefined
  } catch {
    return undefined
  }
}

async function queueEntries($: EngineInterface) {
  const here = await listed($, 'queues')
  if (here) return here
  const root = await $.session.root().catch(() => undefined)
  const cwd = await $.session.cwd().catch(() => undefined)
  if (root && cwd !== root) {
    const atRoot = await listed($, `${root}/queues`)
    if (atRoot) return atRoot
  }
  const main = await mainCheckout($, root)
  if (main && main !== root && main !== cwd) {
    const inMain = await listed($, `${main}/queues`)
    if (inMain) return inMain
  }
  const enclosing = root && enclosingQueues(root)
  return enclosing ? listed($, enclosing) : undefined
}

function waitsOf(text: string) {
  const m = WAITS.exec(text)
  return { waitsFor: m?.[1], waitsForRow: m?.[2] }
}

export function parseQueue(name: string, dir: string, text: string, testsText?: string): Queue {
  const set = readSetting(text, 'Parallels')
  return {
    name,
    dir,
    text,
    testsText,
    parallels: set !== undefined && PARALLELS.includes(set) ? (set as Parallels) : 'off',
    autoStart: readSetting(text, 'Auto-start') === 'on',
    autoCommit: readSetting(text, 'Auto-commit') === 'on',
    clear: clearOn(settingValue(text, 'Clear')),
    notify: settingValue(text, 'Notify') === 'on',
    autoAdvance: advancePercent(text),
    base: baseOf(text),
    ...waitsOf(text),
    paused: pausedOf(text),
  }
}

// Every queue file's name, closed queues too (`waitProblems`), or undefined
// when there's no queue folder.
export async function queueNames($: EngineInterface) {
  const found = await queueEntries($)
  return found?.entries.flatMap(e => (e.kind === 'file' ? (QUEUE.exec(e.name)?.[1] ?? []) : []))
}

export async function openQueues($: EngineInterface) {
  const found = await queueEntries($)
  if (!found) return []
  const { dir, entries } = found
  const queues: Queue[] = []
  for (const entry of entries) {
    const m = entry.kind === 'file' ? QUEUE.exec(entry.name) : null
    if (!m) continue
    const path = `${dir}/${entry.name}`
    let text: string
    try {
      // A closed queue can be a long record, read on every git Bash command
      // (guard.ts): its closed line sits under the title, so test the head
      // first. One lower down is still caught by the whole read below.
      if (entry.size > HEAD_FROM && CLOSED.test(await $.fs.read(path, { length: HEAD }))) continue
      text = await $.fs.read(path)
    } catch {
      continue
    }
    if (CLOSED.test(text)) continue
    const name = m[1] ?? ''
    // Missing for a queue with no open test, or one from before the file.
    const tests = await $.fs.read(`${dir}/${userTestsPath(name)}`).catch(() => undefined)
    queues.push(parseQueue(name, dir, text, typeof tests === 'string' ? tests : undefined))
  }
  return queues
}

const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// The open queue `q` waits for, if any: the one its Waits line names, while
// that queue is open and, for a line naming a row, the row is open there.
export function waitedFor(q: Queue, queues: Queue[]) {
  if (q.waitsFor === undefined) return undefined
  const o = queues.find(o => o !== q && sameName(o.name, q.waitsFor!))
  if (!o || q.waitsForRow === undefined) return o
  return holding(queues, { queue: o.name, id: q.waitsForRow }) ? o : undefined
}

// Whether `q` waits for a queue that's still open. A queue in a loop of Waits
// lines doesn't wait, so the loop isn't hidden.
export function isWaiting(q: Queue, queues: Queue[]) {
  const seen = new Set<Queue>([q])
  for (let o = waitedFor(q, queues); o; o = waitedFor(o, queues)) {
    if (o === q) return false
    if (seen.has(o)) return true // a loop further on, which q waits behind
    seen.add(o)
  }
  return waitedFor(q, queues) !== undefined
}

// The queues that can run now: the open ones not waiting for another open
// queue, paused or not (`/queue-pause` chooses among the unpaused ones).
export const runnableQueues = (queues: Queue[]) => queues.filter(q => !isWaiting(q, queues))

// An IN PROGRESS claim with nothing built yet: at the `scope` or `discussion`
// stage (`IN PROGRESS <date> (<stage>; <session>)`). `/queue-pause` pauses it
// with its queue (the skill's Status, "Setting a claim aside"). A claim with
// no stage that can be read counts as built, so it's never paused unasked.
export const isUnbuilt = (status: string) => /^IN PROGRESS\b[^(]*\(\s*(?:scope|discussion)\b/i.test(status)

// Whether a session runs in `q` (an IN PROGRESS row).
export const isRunning = (q: Queue) => rows(q.text).some(r => /^IN PROGRESS\b/i.test(r.status))

// The active queues: the runnable ones not paused, or, when every runnable one
// is paused, all of them (a queue pauses only for another, so with none left
// to work in, the paused ones are what's there). A paused queue with a session
// running in it (`parallel-session`, or a resume the session missed) still
// counts, so the commit guard, the footer, and the pane keep its settings.
export function activeQueues(queues: Queue[]) {
  const runnable = runnableQueues(queues)
  const unpaused = runnable.filter(q => q.paused === undefined || isRunning(q))
  return unpaused.length > 0 ? unpaused : runnable
}

// The queues `next-session [named]` or a command's queue argument means: the
// named open one, matched without regard to case, or every active queue.
export const pickQueues = (queues: Queue[], named: string | undefined) =>
  named === undefined ? activeQueues(queues) : queues.filter(q => sameName(q.name, named))

// The user-tests file of queue `name`, relative to the queue folder: in the
// queue's own topic folder, so the queue file (read by every session) stays
// free of the tests (SKILL.md, User tests).
export const userTestsPath = (name: string) => `${name}/user-tests.md`

// The tests the user still has to run by hand (SKILL.md, User tests): each
// unticked `- [ ] <id> (<name>): <what to test>; ...` line, without its box.
// `text` is a user-tests file, whose every line counts, or, with `section`, a
// queue file from before that file, whose `## User tests` section only counts.
export function userTests(text: string, section = true): string[] {
  let body = text
  if (section) {
    const head = /^##[ \t]+User tests[ \t]*\r?$/im.exec(text)
    if (!head) return []
    const rest = text.slice(head.index + head[0].length)
    body = rest.slice(0, /^## /m.exec(rest)?.index ?? rest.length)
  }
  return body
    .split('\n')
    .map(l => /^[ \t]*[-*][ \t]+\[ \][ \t]+(.*?)[ \t\r]*$/.exec(l)?.[1])
    .filter((t): t is string => !!t)
}

// `text` without its `## User tests` section (heading through the next `## `
// heading or the end), for the queue file attached at next-session
// (context.ts): an older queue's tests stay out of context there too.
export function withoutUserTests(text: string): string {
  const head = /^##[ \t]+User tests[ \t]*\r?$/im.exec(text)
  if (!head) return text
  const rest = text.slice(head.index + head[0].length)
  const next = /^## /m.exec(rest)
  return text.slice(0, head.index) + (next ? rest.slice(next.index) : '')
}

// A queue's open user tests: its user-tests file's, then any an older queue
// file still holds in its own section.
export const queueUserTests = (q: Queue) => [...(q.testsText === undefined ? [] : userTests(q.testsText, false)), ...userTests(q.text)]

// A user test as `/queue` and the pane list it: `<ids> (<short name>)`, up to
// the first `):`, since the full lines ran to 9 KB in a real queue. A line
// without that form is cut, as is a very long name.
const LABEL_MAX = 80
export function userTestLabel(test: string) {
  const label = /^[^()]*\(.*?\)(?=:)/.exec(test)?.[0] ?? test
  const chars = [...label]
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX - 1).join('').trimEnd()}…` : label
}

// The files that hold a queue's open user tests in full, which `/queue` and
// the pane name once beside the short list.
export const userTestFiles = (q: Queue) =>
  [
    q.testsText !== undefined && userTests(q.testsText, false).length > 0 ? `${q.dir}/${userTestsPath(q.name)}` : undefined,
    userTests(q.text).length > 0 ? `${q.dir}/queue-${q.name}.md` : undefined,
  ]
    .filter(Boolean)
    .join(' and ')

// --- Size ---------------------------------------------------------------------

// SKILL.md keeps an open queue file under about 500 lines and 12 KB (about
// 3,000 tokens), since every session reads it all, and rolls it over past
// either (workflow 5). The user's decision (topic scripdex-findings/queue-size.md,
// 2026-12-11): a byte limit too, since long rows filled 23 KB in 90 lines.
export const MAX_LINES = 500
export const MAX_BYTES = 12 * 1024

// The UTF-8 size of `text`, as the file holds it on disk.
export function utf8Bytes(text: string) {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return n
}

// Why the queue file is past its limit (`/queue` and next-session's attached
// context say so), or undefined while it's within both.
export function oversize(text: string): string | undefined {
  const bytes = utf8Bytes(text)
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  const over = [
    bytes > MAX_BYTES ? `${(bytes / 1024).toFixed(1)} KB (limit about 12 KB)` : undefined,
    lines > MAX_LINES ? `${lines} lines (limit about ${MAX_LINES})` : undefined,
  ].filter(Boolean)
  return over.length > 0 ? over.join(', ') : undefined
}

// --- The session table ------------------------------------------------------

// A session-table row: `| # | Session | Topic file | Status | Model |`. `\r`
// for a queue file saved with Windows line endings.
const ROW = /^\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|[ \t\r]*$/gm

export type Row = { id: string; session: string; topic: string | undefined; status: string; model: string }

// Every row of the session table, in table order, without the header, the
// divider, or `**` markup.
export function rows(text: string): Row[] {
  const out: Row[] = []
  for (const m of text.matchAll(ROW)) {
    const cell = (i: number) => (m[i] ?? '').trim().replace(/\*\*/g, '')
    const id = cell(1)
    if (id === '#' || /^:?-+:?$/.test(id)) continue
    out.push({
      id,
      session: cell(2),
      topic: /`([^`]+)`/.exec(m[3] ?? '')?.[1]?.trim(),
      status: cell(4),
      model: cell(5),
    })
  }
  return out
}

const FINISHED = /^(?:DONE|DROPPED)\b/i
// Statuses that never run as they stand: held for placement, or folded into
// another row.
const HELD = /^TODO\s*\((?:placement not decided|folded into)/i
const RUNNABLE = /^(?:TODO|PAUSED)\b/i

// `TODO (last)`, with or without a note in the parentheses: `(last; ...)`,
// `(last: ...)`, or `(last, ...)`.
const LAST = /^TODO\s*\(\s*last\s*[);:,]/i

// What a `TODO (after X)` status names: everything after "after", up to a
// `;`, the word "before", or the closing parenthesis. The "after" may follow
// "last", as in `TODO (last; after X)`.
const afterPart = (status: string) => /^TODO\s*\(\s*(?:last\s*[;:,]\s*)?after\b([^);]*?)(?:\bbefore\b|[;)])/i.exec(status)?.[1]

// A row of another queue named in it: `queue-<name> <id>` (`.md` and backticks
// allowed), as in `TODO (after R7 and queue-cross-platform X7)` (topic
// scripdex-findings/cross-queue-deps.md, 2026-12-11). The id has a digit, as
// every row id does in practice (`1`, `2b`, `R3`), so a word such as "and"
// after a queue's name isn't taken for one. The other order, `<id> of
// queue-<name>`, is read too, since it turned up in real queues (topic
// scripdex-findings-2/waits-and-test-list.md, 2026-12-22); the skill documents
// only the first, which wins where a row id follows the queue's name (`after
// phase 2 of queue-a X7` names X7).
const OTHER_ROW =
  /(?<![\w.-])`?(?<idOf>(?=[\w.-]*\d)[\w-]+(?:\.[\w-]+)*)`?[ \t]+of[ \t]+`?queue-(?<ofQueue>[^`\s]+?)(?:\.md)?`?(?=[.,:]?(?:\s|$))(?![ \t]+(?:row[ \t]+)?`?(?=[\w.-]*\d)[\w-])|(?<![\w-])`?queue-(?<queue>[^`\s]+?)(?:\.md)?`?[ \t]+(?:row[ \t]+)?`?(?<id>(?=[\w.-]*\d)[\w-]+(?:\.[\w-]+)*)`?/gi

// A wait on a row of another queue.
export type RowWait = { queue: string; id: string }

// The row ids of this queue a `TODO (after X)` status names: every id in its
// after part (also words such as "and", which match no row), other queues'
// rows left out. Empty for any other status.
export function afterIds(status: string) {
  const after = afterPart(status)
  return after === undefined ? [] : (after.replace(OTHER_ROW, ' ').match(/[\w.-]+/g) ?? [])
}

// The rows of other queues a `TODO (after X)` status names.
export function afterOthers(status: string): RowWait[] {
  const after = afterPart(status)
  return after === undefined ? [] : [...after.matchAll(OTHER_ROW)].map(({ groups: g }) => ({ queue: (g!.ofQueue ?? g!.queue)!, id: (g!.idOf ?? g!.id)! }))
}

// Where a wait on another queue's row stands: `open` (it holds: the queue is
// open and the row there isn't DONE or DROPPED, `status` its Status), `done`
// (the row is), `no-queue` (no open queue has the name: closed, which ends
// the wait, or a typo), or `no-row` (the open queue has no such row). Only
// `open` holds; the last two are for `/queue` and next-session to report
// (`waitProblems`), so a typo never holds a row forever. Ids match without
// regard to case.
export function waitState(queues: readonly Queue[], w: RowWait): { state: 'open' | 'done' | 'no-queue' | 'no-row'; status?: string } {
  const q = queues.find(o => sameName(o.name, w.queue))
  if (!q) return { state: 'no-queue' }
  const named = rows(q.text).filter(r => sameName(r.id, w.id))
  if (named.length === 0) return { state: 'no-row' }
  const open = named.find(isOpen)
  return open ? { state: 'open', status: open.status } : { state: 'done' }
}

const holding = (queues: readonly Queue[], w: RowWait) => waitState(queues, w).state === 'open'

// The waits in `q` that hold nothing because their queue or row can't be
// found, as sentences for `/queue` and next-session's attached context.
// `names`: every queue file's name, closed ones too, so a closed queue (whose
// rows are finished or rolled over) isn't reported; without it, a queue that
// isn't open is reported as not open.
export function waitProblems(q: Queue, queues: readonly Queue[], names?: readonly string[]): string[] {
  const waits: { where: string; w: RowWait }[] = rows(q.text)
    .filter(r => isOpen(r))
    .flatMap(r => afterOthers(r.status).map(w => ({ where: `Row ${r.id}`, w })))
  if (q.waitsFor !== undefined && q.waitsForRow !== undefined) waits.unshift({ where: 'Its Waits line', w: { queue: q.waitsFor, id: q.waitsForRow } })
  return waits.flatMap(({ where, w }) => {
    const s = waitState(queues, w).state
    if (s === 'no-row') return [`${where} waits for row ${w.id} of queue ${w.queue}, which has no such row, so it doesn't wait`]
    if (s !== 'no-queue') return []
    if (names === undefined) return [`${where} waits for queue ${w.queue}, which isn't open, so it doesn't wait`]
    return names.some(n => sameName(n, w.queue)) ? [] : [`${where} waits for queue ${w.queue}, which doesn't exist, so it doesn't wait`]
  })
}

export const isOpen = (r: Row) => !FINISHED.test(r.status)

// The row `next-session` would most likely run: the first TODO or PAUSED row,
// in table order, that isn't held or folded, isn't `after` a row still open
// (every row id named after "after", up to a `;`, the word "before" or the
// closing parenthesis, counts; a row of another queue in `queues` too, while
// it isn't DONE or DROPPED), and isn't `last` while
// another row is open (of two `last` rows, the first in the table runs first; a row
// ordered after the last one doesn't hold it). Held and folded rows don't count as open here, since
// they don't run as they stand. Picking exactly is the skill's judgment
// (claims, a PAUSED blocker), so this only guesses.
export const nextRow = (text: string, queues: readonly Queue[] = []) => nextRowOf(rows(text), queues)

// The same, from rows already parsed: the row returned is one of `all`, so a
// caller can tell it by identity even when two rows share an id.
export function nextRowOf(all: Row[], queues: readonly Queue[] = []): Row | undefined {
  const live = all.filter(r => isOpen(r) && !HELD.test(r.status))
  const open = new Set(live.map(r => r.id))
  return all.find(r => {
    if (!RUNNABLE.test(r.status) || HELD.test(r.status)) return false
    if (afterIds(r.status).some(id => id !== r.id && open.has(id))) return false
    if (afterOthers(r.status).some(w => holding(queues, w))) return false
    if (LAST.test(r.status)) {
      // The rows ordered after this one, directly or through another row.
      const later = new Set([r.id])
      for (let n = 0; n !== later.size; ) {
        n = later.size
        for (const o of live) if (afterIds(o.status).some(id => later.has(id))) later.add(o.id)
      }
      if (live.some(o => !LAST.test(o.status) && !later.has(o.id))) return false
    }
    return true
  })
}
