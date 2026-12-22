import type { EngineInterface, On } from 'claude-code'
import { settingsOf, summary } from './settings-state'
import { refresh } from './status'
import {
  activeQueues,
  advancePercent,
  afterIds,
  afterOthers,
  DEFAULT_PERCENT,
  isOpen,
  isUnbuilt,
  isWaiting,
  nextRow,
  waitedFor,
  openQueues,
  pausedHead,
  pausedOf,
  pickQueues,
  readSetting,
  RENAMED,
  insideQueueFolder,
  rows,
  runnableQueues,
  oversize,
  queueNames,
  queueUserTests,
  userTestFiles,
  userTestLabel,
  waitProblems,
  waitState,
  withoutPaused,
  type Queue,
  type Row,
} from './queues'

// Slash commands that read or change the queue file with no model turn:
// - `/queue [name]`: the open rows, what `next-session` runs next, the open
//   user tests, and the settings (SKILL.md, workflow 6, without its
//   ListAgents check).
// - `/queue-<setting> <value> [name]`: one settings line, rewritten in the
//   template's form with today's date, keeping the old line's own notes after
//   `(chosen <date>;` (a targeted line replacement, Principle 6). A missing
//   line is added where the template puts it.
// - `/queue-remove <id> [name]`: deletes one row from the session table
//   (`removeRow`) and its topic file, unless another row in the queue folder
//   names that file (`deleteTopic`). The name may come first.
// - `/queue-pause [name]` and `/queue-resume [name]`: add or take out
//   the queue's Paused line, which sets it aside while another queue is
//   worked in (a paused queue isn't active while another one is). Pausing
//   makes a claim still at `scope` or `discussion` PAUSED too; a claim past
//   that stops it.
// The queue name is needed only with two active queues (a queue waiting for
// another, or paused, isn't active); it and the value may come in either
// order, in any case. Unnamed with two to four, where the user typed the
// command, a dialog lists them to pick from (`oneQueue`).

export type Setting = {
  command: string
  // What the command does, in the user's terms, for the command list.
  description: string
  name: string
  section: string
  // Each value, with the template's explanation where it has one.
  values: Record<string, string>
  // Auto-advance only: a percentage (`80` or `80%`) also means `on`, until
  // that share of the weekly usage limit.
  percent?: true
  // Settings a change to `on` turns on too (Auto-advance needs all three).
  turnsOn?: readonly (readonly [name: string, value: string])[]
  // Older values still found in queue files, and the value each reads as (an
  // older line name's values are in RENAMED, queues.ts).
  older?: Record<string, string>
}

const AUTO = 'Auto-start, Auto-commit, and Clear'
export const SETTINGS: readonly Setting[] = [
  {
    command: 'queue-parallels',
    description: 'Choose how many queue sessions run at once: off (one at a time; parallel-session <id> starts one), or auto (start every one that can)',
    name: 'Parallels',
    section: 'Parallels',
    values: { off: '', auto: '' },
  },
  {
    command: 'queue-autostart',
    description: "Choose whether a session starts building without your go-ahead: off (wait for it), or on (go on when there's nothing to decide)",
    name: 'Auto-start',
    section: AUTO,
    values: { off: '', on: "start building without waiting when there's nothing to decide" },
  },
  {
    command: 'queue-autocommit',
    description: 'Choose whether a session commits on its own: off (wait for your approval), or on (commit when the checks and review pass)',
    name: 'Auto-commit',
    section: AUTO,
    values: { off: '', on: 'commit and merge without waiting when the Checks and review pass' },
  },
  {
    command: 'queue-autoclear',
    description: 'Choose whether next-session clears the conversation first: off (keep it), or on (clear it)',
    name: 'Clear',
    section: AUTO,
    values: { off: '', on: 'clear the conversation when I type next-session' },
    older: { auto: 'on' },
  },
  {
    command: 'queue-autoadvance',
    description:
      'Choose whether the queue runs its next session by itself when one finishes: off, or on until a share of your weekly usage limit (80% unless you give one, e.g. 70%); on also turns on auto-start, auto-commit, and auto-clear',
    name: 'Auto-advance',
    section: AUTO,
    values: { off: '', on: '' },
    percent: true,
    turnsOn: [
      ['Auto-start', 'on'],
      ['Auto-commit', 'on'],
      ['Clear', 'on'],
    ],
  },
  {
    command: 'queue-notify',
    description: 'Choose whether a session sends a push notification when it needs you: on or off',
    name: 'Notify',
    section: 'Notifications',
    values: { off: '', on: 'push a notification when a session stops for my decision or approval' },
  },
]

// The settings lines in the template's order, for placing a missing one, each
// renamed line's older name beside it (RENAMED, queues.ts).
const ORDER = ['Branching', 'Parallels', 'Pace', 'Auto-start', 'Go-ahead', 'Auto-commit', 'Commits', 'Clear', 'Auto-advance', 'Notify']

// The value a queue's line gives the setting named `name`, an older line or
// value read as its new one (`Commits.** auto` as Auto-commit `on`, Clear's
// `auto` as `on`), so comparing with a value from the command doesn't take an
// old line for a different setting.
export function currentValue(text: string, name: string) {
  const v = readSetting(text, name)
  const older = SETTINGS.find(s => s.name === name)?.older
  return v !== undefined && older && Object.hasOwn(older, v) ? older[v] : v
}

// The skill's older section names a line's notes may still point at.
const OLD_SECTION = /\b(?:Pace|Go-ahead, Commits, and Clear) section\b/

// `[^\\r\\n]*` rather than `.*`, so a Windows line ending stays.
const lineOf = (name: string) => new RegExp(`^\\*\\*${name}\\.\\*\\*[^\\r\\n]*`, 'mi')

// Today's date, YYYY-MM-DD, in local time.
function today(ms: number) {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

// The queue text with `s` set to `value`: its line replaced, or a new one put
// after the closest earlier settings line (else before the closest later one,
// else before the first `##` heading, else at the end).
export function setLine(text: string, s: Setting, value: string, date: string, why = s.values[value]) {
  const legacy = RENAMED[s.name]?.from
  const old = lineOf(s.name).exec(text) ?? (legacy ? lineOf(legacy).exec(text) : null)
  // The old line's notes after `(chosen <date>;`, kept (a renamed section's
  // name updated); else the template's.
  const notes = old ? /\(chosen [^;)]*;\s*(.*)\)\.?\s*$/.exec(old[0])?.[1]?.replace(OLD_SECTION, `${s.section} section`) : undefined
  const line = `**${s.name}.** ${value}${why ? `: ${why}` : ''} (chosen ${date}; ${notes ?? `see the skill's ${s.section} section`}).`
  if (old) return text.slice(0, old.index) + line + text.slice(old.index + old[0].length)
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const at = ORDER.indexOf(s.name)
  for (const name of ORDER.slice(0, at).reverse()) {
    const m = lineOf(name).exec(text)
    if (m) return `${text.slice(0, m.index + m[0].length)}${nl}${nl}${line}${text.slice(m.index + m[0].length)}`
  }
  for (const name of ORDER.slice(at + 1)) {
    const m = lineOf(name).exec(text)
    if (m) return `${text.slice(0, m.index)}${line}${nl}${nl}${text.slice(m.index)}`
  }
  const heading = /^## /m.exec(text)
  if (heading) return `${text.slice(0, heading.index)}${line}${nl}${nl}${text.slice(heading.index)}`
  return `${text.trimEnd()}${nl}${nl}${line}${nl}`
}

// Sets one settings line of queue `q`'s file, re-read just before writing so
// an edit since the read isn't lost. Auto-advance `on` keeps the percentage
// given, else the line's own, else the default, and turns on the settings it
// needs in the same write (`also`, the ones it changed). Returns the value
// written, or why it couldn't.
async function writeSetting($: EngineInterface, q: Queue, s: Setting, v: string, percent?: number) {
  const path = `${q.dir}/queue-${q.name}.md`
  try {
    const current = await $.fs.read(path)
    const date = today(await $.clock.now())
    const on = s.percent && v === 'on'
    const why = on ? `until ${percent ?? advancePercent(current) ?? DEFAULT_PERCENT}% of the weekly usage limit` : undefined
    let text = setLine(current, s, v, date, why)
    const also: string[] = []
    if (on)
      for (const [name, value] of s.turnsOn ?? []) {
        const t = SETTINGS.find(x => x.name === name)
        if (!t || currentValue(text, name) === value) continue
        text = setLine(text, t, value, date)
        also.push(name)
      }
    await $.fs.write(path, text)
    return { value: v, also }
  } catch {
    return { failed: `Couldn't update ${path}; nothing was changed.` }
  }
}

// The waiting queues an unnamed change left on another value, as a sentence
// (empty when none): a queue that copied these settings isn't left behind
// unseen.
function keptBy(queues: Queue[], s: Setting, value: string) {
  const waiting = queues.filter(o => isWaiting(o, queues) && currentValue(o.text, s.name) !== value)
  if (waiting.length === 0) return ''
  return `Waiting ${waiting.length > 1 ? 'queues' : 'queue'} ${waiting.map(o => o.name).join(', ')} kept ${s.name} as it was; add the name to change ${waiting.length > 1 ? 'them' : 'it'} too.`
}

// `a`, `a and b`, `a, b, and c`.
export const list = (xs: readonly string[]) =>
  xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`

// The settings a change turned on with it, each with the value it was set to,
// grouped by value in `turnsOn` order: `Auto-start, Auto-commit, and Clear
// to on`.
function alsoSet(s: Setting, names: readonly string[]) {
  const groups = new Map<string, string[]>()
  for (const [name, value] of s.turnsOn ?? []) if (names.includes(name)) groups.set(value, [...(groups.get(value) ?? []), name])
  const parts = [...groups].map(([value, ns]) => `${list(ns)} to ${value}`)
  // A comma before the last `and`, since a group has its own.
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : (parts[0] ?? '')
}

// The reason for a Paused line, from the queue's first PAUSED row
// (`PAUSED <date> (<why>; <where the partial work is>)`): `<why> (row <id>)`,
// or empty when no row is paused.
export function pausedWhy(text: string) {
  const row = rows(text).find(r => /^PAUSED\b/i.test(r.status))
  if (!row) return ''
  // Up to the first `;`, else the closing parenthesis (one inside is kept).
  const why = /\((.*?)(?:;|\)\s*$)/.exec(row.status)?.[1]?.trim().replace(/[.\s]+$/, '')
  return why ? `${why} (row ${row.id})` : `row ${row.id} paused`
}

// The queue text with every IN PROGRESS claim at `scope` or `discussion` made
// `PAUSED <date> (queue set aside; no partial work)`, the rest unchanged.
export function withPausedClaims(text: string, date: string) {
  return text.replace(ROW_CELLS, (line, id: string, session: string, topic: string, status: string, model: string) => {
    const s = status.trim().replace(/\*\*/g, '')
    if (!/^IN PROGRESS\b/i.test(s) || !isUnbuilt(s)) return line
    return `|${id}|${session}|${topic}| PAUSED ${date} (queue set aside; no partial work) |${model}|`
  })
}
// ` by <session>` from a claim's `(<stage>; <session>)`, or empty.
const claimant = (status: string) => {
  const who = /\([^;)]*;\s*([^)]*?)\s*\)/.exec(status)?.[1]
  return who ? ` by ${who}` : ''
}
const ROW_CELLS = /^\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|([^|\n]*)\|(?=[ \t\r]*$)/gm

// A Paused line's date and reason, as a reply shows them.
const pausedText = (p: NonNullable<Queue['paused']>) => [p.date, p.why].filter(Boolean).join(': ') || 'no reason given'

// The queue text with a Paused line put under its title (the first `# `
// heading), else at the top, with a blank line after it.
export function addPaused(text: string, line: string) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const title = /^# [^\r\n]*(?:\r?\n)?/m.exec(text)
  // Only a title above the settings, headings, and table, where pausedOf reads.
  if (!title || title.index >= pausedHead(text).length) return `${line}${nl}${nl}${text}`
  const at = title.index + title[0].length
  const head = text.slice(0, at)
  // Under the title's blank line, keeping one blank line on each side.
  const rest = text.slice(at).replace(/^(?:[ \t]*\r?\n)+/, '')
  return `${head}${head.endsWith('\n') ? '' : nl}${nl}${line}${nl}${nl}${rest}`
}

// How a command asks which queue it means, when it can: the engine's dialog
// (`$.ui.ask`, wrapped where the command runs), where the command came from,
// and the dialog's question. `what`, what the queues it chooses among are, for
// the text reply (`active` unless given).
type Ask = {
  dialog: (question: string, options: { options: readonly string[]; header: string }) => Promise<string>
  // Optional: an engine before the field leaves it out.
  origin: { kind: string } | undefined
  question: string
  what?: string
}

// The most queues the dialog lists (the engine's AskUserQuestion takes 2-4).
const ASK_MAX = 4

// The one queue a command acts on, or the reason there isn't one. `pool`, the
// queues an unnamed command chooses among (the active ones unless given).
// With two to four in it and `ask` given, the user picks one in a dialog where
// they typed the command (terminal or phone); a dismissed dialog, a run with
// no one to ask (`-p`), or an engine without the dialog gets the list as text.
// A name typed under the dialog's Other is matched as a named command's is.
export async function oneQueue(queues: Queue[], named: string | undefined, ask?: Ask, pool?: Queue[]): Promise<Queue | string> {
  const picked = named === undefined && pool ? pool : pickQueues(queues, named)
  if (picked.length === 1) return picked[0]!
  if (queues.length === 0) return 'No open queue (queues/queue-<name>.md).'
  if (named !== undefined && picked.length > 1) return `More than one queue is named ${named}: ${picked.map(q => q.name).join(', ')}.`
  if (named !== undefined) return `No open queue named ${named}. Open: ${queues.map(q => q.name).join(', ')}.`
  const names = picked.map(q => q.name)
  const reply = `Two or more queues are ${ask?.what ?? 'active'}; name one: ${names.join(', ')}.`
  const typed = ask !== undefined && ['composer', 'bridge'].includes(ask.origin?.kind ?? '')
  if (!typed || picked.length < 2 || picked.length > ASK_MAX) return reply
  let answer: string
  try {
    // An engine without the dialog throws here too.
    answer = (await ask.dialog(ask.question, { options: names, header: 'Queue' })).trim()
  } catch {
    return reply
  }
  const chosen = picked.find(q => q.name === answer)
  if (chosen) return chosen
  if (answer === '') return reply
  // A name typed under Other: only the queues offered (the pool) count.
  const typedPick = pickQueues(picked, answer)
  if (typedPick.length === 1) return typedPick[0]!
  if (typedPick.length === 0 && pickQueues(queues, answer).length > 0) return `Queue ${answer} isn't one to pick here. ${reply}`
  return oneQueue(queues, answer)
}

// A Status as `/queue` names a waited-for row by: its first word or two.
const statusWord = (status: string | undefined) => /^(?:IN PROGRESS|\S+)/i.exec(status ?? '')?.[0] ?? 'open'

// The `/queue` view of one queue; `waitsFor`, the open queue it waits for.
// `aside`: the queue isn't active (paused), so a bare next-session doesn't run it.
// `queues`, the open queues, and `names`, every queue file's name, for waits
// on another queue's row: each open one is named with its Status, and one that
// can't be found is reported (`waitProblems`).
export function view(q: Queue, waitsFor?: Queue, aside = false, queues: readonly Queue[] = [], names?: readonly string[]) {
  const open = rows(q.text).filter(isOpen)
  const next = nextRow(q.text, queues)
  const lines = [`Queue ${q.name} · ${summary(settingsOf(q))}`]
  if (q.paused)
    lines.push(
      `Paused${q.paused.date ? ` ${q.paused.date}` : ''}${q.paused.why ? `: ${q.paused.why}` : ''}; next-session ${q.name} or /queue-resume ${q.name} resumes it`,
    )
  if (waitsFor && q.waitsForRow !== undefined) {
    const { status } = waitState(queues, { queue: waitsFor.name, id: q.waitsForRow })
    lines.push(`Waits for row ${q.waitsForRow} of queue ${waitsFor.name} (${statusWord(status)}): next-session runs it once that row is DONE or DROPPED`)
  } else if (waitsFor) lines.push(`Waits for queue ${waitsFor.name}: next-session runs it once that queue closes`)
  else lines.push(next ? `next-session${aside ? ` ${q.name}` : ''} runs ${next.id} (${next.session}) on ${next.model || 'the current model'}` : 'next-session: no runnable row')
  if (open.length === 0) lines.push('No open rows.')
  else
    for (const r of open) {
      const held = afterOthers(r.status).flatMap(w => {
        const s = waitState(queues, w)
        return s.state === 'open' ? [`${w.queue} ${w.id} (${statusWord(s.status)})`] : []
      })
      lines.push(`  ${r.id}  ${r.session}: ${r.status}${held.length > 0 ? `; waits for ${list(held)}` : ''}`)
    }
  for (const p of waitProblems(q, queues, names)) lines.push(p)
  const tests = queueUserTests(q)
  if (tests.length > 0) lines.push(`User tests to run (${tests.length}), in full in ${userTestFiles(q)}:`, ...tests.map(t => `  - ${userTestLabel(t)}`))
  const over = oversize(q.text)
  if (over) lines.push(`Queue file is ${over}: roll it over, or shorten its DONE outcomes and Session cells`)
  return lines.join('\n')
}

// A table line, from the start of the line through its line ending, and the
// session table's header (`| # | Session | ...`).
const ROW_LINE = /^\|[^\n]*(?:\n|$)/gm
const HEADER = /^\|\s*#\s*\|\s*Session\s*\|/i

// The queue text with row `id` deleted from the session table (`/queue-remove`),
// or why it wasn't. The user's decision (topic mod/queue-remove.md, 2026-11-21):
// the row goes outright rather than being marked DROPPED, unlike the skill's
// Dropping rule; an IN PROGRESS row is refused, since its session holds it.
// The id matches exactly, else without regard to case when that finds one row.
// `others` are the open rows whose Status names the id (`TODO (after X)`,
// `TODO (folded into X, pending)`), and `notes` says whether the lines outside
// the table seem to (`Session X`, `Sessions 6 and X`), for the user to fix.
export function removeRow(text: string, id: string) {
  // Only the session table: the `|` lines in a run from its header (every
  // table line, if there's no header), so a row of another table isn't taken.
  const all = [...text.matchAll(ROW_LINE)]
  const start = all.findIndex(m => HEADER.test(m[0]))
  let table = all
  if (start >= 0) {
    let end = start + 1
    while (end < all.length && all[end]!.index === all[end - 1]!.index + all[end - 1]![0].length) end++
    table = all.slice(start, end)
  }
  const lines = table.flatMap(m => {
    const row = rows(m[0])[0]
    return row ? [{ row, at: m.index, length: m[0].length }] : []
  })
  let found = lines.filter(l => l.row.id === id)
  if (found.length === 0) found = lines.filter(l => l.row.id.toLowerCase() === id.toLowerCase())
  if (found.length === 0) return { error: 'unknown' as const }
  if (found.length > 1) return { error: 'duplicate' as const }
  const { row, at, length } = found[0]!
  if (/^IN PROGRESS\b/i.test(row.status)) {
    // `IN PROGRESS <date> (<stage>; <session>)`: the session is the last part.
    const parts = /\(([^)]*)\)\s*$/.exec(row.status)?.[1]?.split(';') ?? []
    return { error: 'running' as const, row, session: parts.length > 1 ? parts.at(-1)!.trim() : undefined }
  }
  const same = (x: string) => x.toLowerCase() === row.id.toLowerCase()
  const folded = (status: string) => /^TODO\s*\(folded into\s+([\w.-]+)/i.exec(status)?.[1]
  const others = lines
    .map(l => l.row)
    .filter(r => r !== row && isOpen(r) && (afterIds(r.status).some(same) || same(folded(r.status) ?? '')))
  const escaped = row.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mention = new RegExp(`\\b(?:sessions?|rows?)\\s+(?:[\\w.-]+(?:,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*[–—-]\\s*))*${escaped}(?![\\w.-])`, 'i')
  const rest = text.slice(0, at) + text.slice(at + length)
  const notes = rest.split('\n').some(line => !line.startsWith('|') && mention.test(line))
  return { text: rest, row, others, notes }
}

// A topic path as a comparable spelling: `/` for `\\`, no `.` or empty parts,
// and lowercased where file names ignore case (anywhere but plain Linux; an
// unknown platform too, since a false match only keeps a file).
const samePathAs = (file: string, platform: string | undefined) => {
  const norm = (p: string) => {
    const parts = p.replace(/\\/g, '/').split('/').filter(x => x !== '' && x !== '.').join('/')
    return platform === 'linux' ? parts : parts.toLowerCase()
  }
  const want = norm(file)
  return (r: { topic: string | undefined }) => r.topic !== undefined && norm(r.topic) === want
}

// Deletes the topic file of a row `/queue-remove` took out of `q`'s table
// (`rest`, the queue text without it). Returns the reply's line about it and
// what became of it: `deleted`, `kept` (still there), or `none` (no topic
// file, or already missing). Kept when the path isn't a relative one inside
// the queue folder, or when another row, in this queue file or any other in
// the folder (closed ones too), still names it (a row moved to another queue
// points at the same file). The engine's file API can't delete, so this runs
// `rm`, or PowerShell's Remove-Item on Windows, with the path as an argument
// or a variable, never shell text.
async function deleteTopic($: EngineInterface, q: Queue, topic: string | undefined, rest: string) {
  const kept = (text: string) => ({ text, state: 'kept' as 'kept' | 'deleted' | 'none' })
  const none = { text: '', state: 'none' as const }
  if (topic === undefined) return none
  const file = insideQueueFolder(topic)
  const path = `${q.dir}/${topic}`
  if (!file) return kept(`Its topic file, ${topic}, is outside the queue folder, so it was kept.`)
  const platform = await $.session
    .info()
    .then(i => i.platform)
    .catch(() => undefined)
  const same = samePathAs(file, platform)
  const others: string[] = rows(rest).some(same) ? [q.name] : []
  try {
    for (const e of await $.fs.list(q.dir)) {
      const m = e.kind === 'file' ? /^queue-(.+)\.md$/.exec(e.name) : null
      if (!m || m[1] === q.name) continue
      if (rows(await $.fs.read(`${q.dir}/${e.name}`)).some(same)) others.push(m[1]!)
    }
  } catch {
    return kept(`Couldn't check whether another row names its topic file, so ${path} was kept.`)
  }
  if (others.length > 0) return kept(`Its topic file, ${path}, was kept: another row in queue ${list(others)} names it.`)
  const failed = kept(`Couldn't delete its topic file, ${path}; delete it by hand.`)
  // A child process may not take a relative path from the same folder as the
  // file calls, so it gets an absolute one: the folder resolved, then the name
  // (a link is deleted itself, not where it leads).
  let target: string
  try {
    const own = await $.fs.stat(path)
    if (own.kind !== 'file' && !own.isLink) return kept(`Its topic file, ${path}, isn't a plain file, so it was kept.`)
    const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    const folder = (await $.fs.stat(path.slice(0, cut), { resolve: true })).realPath
    if (!folder) return failed
    const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
    target = `${folder.replace(/[\\/]+$/, '')}${sep}${path.slice(cut + 1)}`
  } catch {
    // Missing: nothing to delete. Anything else (a refused read) is a failure.
    return (await $.fs.exists(path).catch(() => true)) ? failed : none
  }
  try {
    const r =
      platform === 'windows'
        ? await $.process.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', 'Remove-Item -LiteralPath $env:SESSION_QUEUE_FILE'], {
            env: { SESSION_QUEUE_FILE: target },
          })
        : await $.process.run(['rm', '-f', '--', target])
    if (r.exitCode === 0 && !(await $.fs.exists(target))) return { text: `Its topic file, ${path}, was deleted.`, state: 'deleted' as const }
  } catch {}
  return failed
}

// Resumes the queue `next-session <named>` runs: its Paused line taken out,
// so the queue stays active through the session's end, when auto-advance and
// the commit that records the hash read the active queues (a paused queue
// counts only while a row is IN PROGRESS). Never throws.
export async function resumeNamed($: EngineInterface, named: string) {
  try {
    const picked = pickQueues(await openQueues($), named)
    const q = picked.length === 1 ? picked[0]! : undefined
    if (!q?.paused) return
    const path = `${q.dir}/queue-${q.name}.md`
    const current = await $.fs.read(path)
    if (!pausedOf(current)) return
    await $.fs.write(path, withoutPaused(current))
    await refresh($, { quiet: true }).catch(() => undefined)
    $.ui.toast(`session-queue: queue ${q.name} resumed.`)
  } catch {}
}

// Declares the commands; called from register.ts's own `session.start` hook
// (the engine takes one unmatched hook per event).
export async function registerCommands($: EngineInterface) {
  await $.command
    .register({ name: 'queue', description: 'Show the open queue: its rows, what next-session runs, and its settings', argumentHint: '[queue]' })
    .catch(() => undefined)
  await $.command
    .register({
      name: 'queue-pause',
      description: 'Set a queue aside while you work in another: unnamed commands and next-session stop going to it until it resumes',
      argumentHint: '[queue]',
    })
    .catch(() => undefined)
  await $.command
    .register({ name: 'queue-resume', description: "Take a paused queue back, so it's active again", argumentHint: '[queue]' })
    .catch(() => undefined)
  await $.command
    .register({
      name: 'queue-remove',
      description: "Delete a row from the queue's session table by its id, with its topic file; a running row can't be removed",
      argumentHint: '<id> [queue]',
    })
    .catch(() => undefined)
  for (const s of SETTINGS) {
    await $.command
      .register({
        name: s.command,
        description: s.description,
        argumentHint: `<${Object.keys(s.values).join('|')}${s.percent ? '|<n>%' : ''}> [queue]`,
      })
      .catch(() => undefined)
  }
}

// Answers the commands.
export function commands(on: On) {

  on('command.run', { command: 'queue' }, async ($, e) => {
    const queues = await openQueues($)
    const names = await queueNames($).catch(() => undefined)
    const named = e.args.trim() || undefined
    // Unnamed, every open queue: the active ones first, then any waiting ones.
    const active = activeQueues(queues)
    const picked = named === undefined ? [...active, ...queues.filter(q => !active.includes(q))] : pickQueues(queues, named)
    if (picked.length === 0) {
      const r = await oneQueue(queues, named)
      return { text: typeof r === 'string' ? r : view(r, undefined, false, queues, names) }
    }
    return {
      text: picked.map(q => view(q, active.includes(q) ? undefined : waitedFor(q, queues), !active.includes(q), queues, names)).join('\n\n'),
    }
  })

  on('command.run', { command: 'queue-remove' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0 || words.length > 2) return { text: 'Usage: /queue-remove <id> [queue]' }
    const queues = await openQueues($)
    // `<id> <queue>`, or `<queue> <id>` when only the first word names a queue.
    if (words.length === 2 && pickQueues(queues, words[0]).length === 1 && pickQueues(queues, words[1]).length === 0) words.reverse()
    const [id, named] = words as [string, string | undefined]
    const q = await oneQueue(queues, named, { dialog: (text, o) => $.ui.ask(text, o), origin: e.origin, question: `Which queue's row ${id} should /queue-remove delete?` })
    if (typeof q === 'string') return { text: q }
    const path = `${q.dir}/queue-${q.name}.md`
    // Re-read just before writing, so an edit since openQueues isn't lost.
    let current: string
    try {
      current = await $.fs.read(path)
    } catch {
      return { text: `Couldn't read ${path}; nothing was changed.` }
    }
    const r = removeRow(current, id)
    if ('error' in r) {
      if (r.error === 'unknown')
        return {
          text: `Queue ${q.name} has no row ${id}. A task folded into another row (+ <title> in its Session cell) has no id of its own; ask Claude to drop it.`,
        }
      if (r.error === 'duplicate') return { text: `Queue ${q.name} has more than one row ${id}; edit the table by hand.` }
      return {
        text: `Row ${r.row.id} (${r.row.session}) is in progress${r.session ? ` in session ${r.session}` : ''}, so it can't be removed from here. Stop that session first, then run /queue-remove again.`,
      }
    }
    try {
      await $.fs.write(path, r.text)
    } catch {
      return { text: `Couldn't update ${path}; nothing was changed.` }
    }
    await refresh($, { quiet: true }).catch(() => undefined)
    const { row } = r
    const lines = [`Queue ${q.name}: removed row ${row.id} (${row.session}).`]
    const topic = await deleteTopic($, q, row.topic, r.text)
    if (topic.text) lines.push(topic.text)
    if (/\s\+\s/.test(row.session))
      lines.push(
        `The tasks folded into it (+ in its Session cell) went with it${
          topic.state === 'deleted' ? ', and with its topic file' : topic.state === 'kept' ? "; they're in its topic file's Folded in section" : ''
        }.`,
      )
    if (/^PAUSED\b/i.test(row.status)) lines.push(`It was ${row.status}; its branch or worktree, if any, is left alone.`)
    if (r.others.length > 0)
      lines.push(`${r.others.length > 1 ? 'Rows' : 'Row'} ${list(r.others.map(o => `${o.id} (${o.status})`))} still ${r.others.length > 1 ? 'name' : 'names'} it; edit ${r.others.length > 1 ? 'them' : 'it'} by hand if needed.`)
    if (r.notes) lines.push(`The notes under the table mention it too.`)
    return { text: lines.join(' ') }
  })

  on('command.run', { command: 'queue-pause' }, async ($, e) => {
    // A queue's name only: a typed reason could start with another queue's
    // name and pause that one. The reason comes from the queue's PAUSED row.
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    if (words.length > 1) return { text: 'Usage: /queue-pause [queue]' }
    const named = words[0]
    const queues = await openQueues($)
    const pool = runnableQueues(queues).filter(q => q.paused === undefined)
    if (named === undefined && queues.length > 0 && pool.length === 0)
      return { text: `No queue to pause: ${list(queues.map(q => q.name))} ${queues.length > 1 ? 'are' : 'is'} paused or waiting already.` }
    const q = await oneQueue(queues, named, { dialog: (text, o) => $.ui.ask(text, o), origin: e.origin, question: 'Which queue should /queue-pause set aside?' }, pool)
    if (typeof q === 'string') return { text: q }
    if (q.paused) return { text: `Queue ${q.name} is paused already (${pausedText(q.paused)}).` }
    const path = `${q.dir}/queue-${q.name}.md`
    let text: string
    let why = ''
    let claimed: Row[] = []
    try {
      // Read again, since a dialog may have been open a while.
      const current = await $.fs.read(path)
      const claims = rows(current).filter(r => /^IN PROGRESS\b/i.test(r.status))
      // A claim past its scope has work under way: Stopping early's question
      // is the session's to ask, not this command's.
      const running = claims.find(r => !isUnbuilt(r.status))
      if (running)
        return {
          text: `Queue ${q.name} has row ${running.id} (${running.session}) in progress, so it wasn't paused. Pause it once that session stops (/queue-pause ${q.name}).`,
        }
      if (pausedOf(current)) return { text: `Queue ${q.name} is paused already.` }
      const date = today(await $.clock.now())
      // A claim at `scope` or `discussion` has nothing built: it's paused with
      // its queue, so no session names it as running.
      const unclaimed = withPausedClaims(current, date)
      why = pausedWhy(unclaimed)
      text = addPaused(unclaimed, `Paused ${date}${why ? `: ${why}` : ''}.`)
      await $.fs.write(path, text)
      if (claims.length > 0) claimed = claims
    } catch {
      return { text: `Couldn't update ${path}; nothing was changed.` }
    }
    await refresh($, { quiet: true }).catch(() => undefined)
    // Read again for the reply: another conversation may have changed a queue
    // while the dialog was open.
    const after = await openQueues($).catch(() => queues.map(o => (o === q ? { ...o, paused: { date: undefined, why } } : o)))
    const waits = waitedFor(q, after)
    if (waits && isWaiting(q, after))
      return { text: `Queue ${q.name} paused. It waits for queue ${waits.name} anyway, so unnamed commands didn't reach it before either. /queue-resume ${q.name} resumes it.` }
    // Still active with its line: every queue is paused, so all count again.
    const active = activeQueues(after)
    const others = active.filter(o => o.name !== q.name)
    const where =
      others.length === 0
        ? 'No other queue is active, so unnamed commands still reach it.'
        : active.some(o => o.name === q.name)
          ? 'Every queue is paused now, so unnamed commands ask which.'
          : others.length === 1
          ? `Unnamed commands and next-session now go to queue ${others[0]!.name}.`
          : `Queues ${list(others.map(o => o.name))} are still active, so unnamed commands ask which.`
    const rowsNote =
      claimed.length === 0
        ? ''
        : ` ${list(claimed.map(r => `${r.id === claimed[0]!.id ? 'Row' : 'row'} ${r.id} (${r.session}), claimed${claimant(r.status)}`))} with nothing built, ${claimed.length > 1 ? 'are' : 'is'} PAUSED too; if ${claimed.length > 1 ? 'those sessions are' : 'that session is'} still open, tell ${claimed.length > 1 ? 'them' : 'it'}.`
    return { text: `Queue ${q.name} paused.${rowsNote} ${where} next-session ${q.name} or /queue-resume ${q.name} resumes it.` }
  })

  on('command.run', { command: 'queue-resume' }, async ($, e) => {
    const words = e.args.trim().split(/\s+/).filter(Boolean)
    if (words.length > 1) return { text: 'Usage: /queue-resume [queue]' }
    const queues = await openQueues($)
    const pool = queues.filter(q => q.paused !== undefined)
    if (words.length === 0 && queues.length > 0 && pool.length === 0) return { text: 'No queue is paused.' }
    const q = await oneQueue(queues, words[0], { dialog: (text, o) => $.ui.ask(text, o), origin: e.origin, question: 'Which queue should /queue-resume resume?', what: 'paused' }, pool)
    if (typeof q === 'string') return { text: q }
    if (!q.paused) return { text: `Queue ${q.name} isn't paused.` }
    const path = `${q.dir}/queue-${q.name}.md`
    try {
      const current = await $.fs.read(path)
      if (!pausedOf(current)) return { text: `Queue ${q.name} isn't paused.` }
      await $.fs.write(path, withoutPaused(current))
    } catch {
      return { text: `Couldn't update ${path}; nothing was changed.` }
    }
    await refresh($, { quiet: true }).catch(() => undefined)
    const after = await openQueues($).catch(() => queues.map(o => (o === q ? { ...o, paused: undefined } : o)))
    const active = activeQueues(after)
    const both =
      active.length > 1
        ? ` Queues ${list(active.map(o => o.name))} are ${active.length > 2 ? 'all' : 'both'} active now, so unnamed commands ask which; /queue-pause <queue> sets one aside.`
        : ''
    return { text: `Queue ${q.name} resumed.${both}` }
  })

  for (const s of SETTINGS) {
    on('command.run', { command: s.command }, async ($, e) => {
      const usage = `Usage: /${s.command} <${Object.keys(s.values).join('|')}${s.percent ? '|<n>%' : ''}> [queue]`
      const words = e.args.trim().split(/\s+/).filter(Boolean)
      // Own keys only: `in` would also take `constructor` and the like. A
      // percentage, where the setting takes one, means `on` until it.
      const isPercent = (w: string) => s.percent === true && /^\d{1,3}%?$/.test(w) && Number(w.replace('%', '')) >= 1 && Number(w.replace('%', '')) <= 100
      const pc = words.findIndex(isPercent)
      const percent = pc >= 0 ? Number(words[pc]!.replace('%', '')) : undefined
      // With a percentage, an `on` beside it is the same value (`on 70%`).
      const at = words.findIndex((w, i) => i !== pc && Object.hasOwn(s.values, w.toLowerCase()) && (pc < 0 || w.toLowerCase() === 'on'))
      const value = percent !== undefined ? 'on' : words[at]?.toLowerCase()
      // Only those words are the value, so a queue named `auto` still works.
      const rest = words.filter((_, i) => i !== at && i !== pc)
      if (value === undefined || rest.length > 1) return { text: usage }
      const queues = await openQueues($)
      const q = await oneQueue(queues, rest[0], { dialog: (text, o) => $.ui.ask(text, o), origin: e.origin, question: `Which queue should /${s.command} ${e.args.trim()} change?` })
      if (typeof q === 'string') return { text: q }
      const same = currentValue(q.text, s.name) === value && (percent === undefined || percent === q.autoAdvance)
      const needs = value === 'on' ? (s.turnsOn ?? []).filter(([n, v]) => currentValue(q.text, n) !== v) : []
      if (same && needs.length === 0) return { text: `Queue ${q.name}: ${s.name} is already ${value}.` }
      const written = await writeSetting($, q, s, value, percent)
      if ('failed' in written) return { text: written.failed }
      const until = s.percent && value === 'on' ? ` until ${percent ?? q.autoAdvance ?? DEFAULT_PERCENT}% of the weekly usage limit` : ''
      const also = written.also.length > 0 ? ` Also set ${alsoSet(s, written.also)}.` : ''
      // Quiet: this reply reports the change, so no toast repeats it.
      await refresh($, { quiet: true }).catch(() => undefined)
      // Unnamed, only the active queue changed: say which waiting ones didn't,
      // so a queue that copied these settings isn't left behind unseen.
      const kept = rest.length === 0 ? keptBy(queues, s, value) : ''
      return { text: `Queue ${q.name}: ${s.name} set to ${value}${until}.${also}${kept ? ` ${kept}` : ''}` }
    })
  }
}
