import type { EngineInterface } from 'claude-code'
import { insideQueueFolder, nextRow, openQueues, oversize, pickQueues, queueNames, waitProblems, withoutUserTests, type Queue } from './queues'

// The context attached to a `next-session` prompt, so the session starts with
// the queue file and the likely next row's topic file already in hand instead
// of spending tool calls reading them (SKILL.md, workflow 3, step 1).
//
// Picking the row exactly is the skill's judgment (claims, folded and unplaced
// rows, a PAUSED blocker), so this only guesses (`nextRow` in `queues.ts`).
// The note tells the model to read any other row's topic file itself.

// The model gets only a head and a path above 100,000 characters, so keep the
// whole attachment under that.
const LIMIT = 90_000

// The topic file (relative to the queue folder) of the likely next row;
// `queues`, the open queues, for a row that waits for another queue's row.
export function nextTopic(text: string, queues: readonly Queue[] = []): string | undefined {
  return insideQueueFolder(nextRow(text, queues)?.topic)
}

const block = (path: string, body: string) => `<file path="${path}">\n${body.trimEnd()}\n</file>`

async function topicBlock($: EngineInterface, q: Queue, queues: readonly Queue[]) {
  const topic = nextTopic(q.text, queues)
  if (!topic) return undefined
  try {
    return block(`${q.dir}/${topic}`, await $.fs.read(`${q.dir}/${topic}`))
  } catch {
    return undefined // a missing topic file is the skill's to raise
  }
}

// `next-session` is a keyword of the session-queue skill, not a skill of its
// own: without this, the model's first try is Skill("next-session"), which
// fails with "Unknown skill". Used when the skill's file can't be read.
const SKILL =
  'This `next-session` is the session-queue skill\'s: load it with the Skill tool as ' +
  '`session-queue:session-queue` (there is no `next-session` skill).'

// The skill's own text, attached so the session needn't spend a model round
// trip on the Skill tool before it starts. Its paths (`references/...`,
// `templates/...`) are relative to its folder, which the note names.
async function skillBlock($: EngineInterface) {
  const dir = `${$.plugin.root}/skills/session-queue`
  const raw = await $.fs.read(`${dir}/SKILL.md`)
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  const body = raw.replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n)+/, '')
  const note =
    'This `next-session` is the session-queue skill\'s (there is no `next-session` skill). session-queue ' +
    "attached its SKILL.md below, as the Skill tool would load it: follow it now, and don't load " +
    '`session-queue:session-queue` with the Skill tool for this session. Its relative paths ' +
    `(\`references/...\`, \`templates/...\`) are in ${dir}.`
  const text = `${note}\n\n${block(`${dir}/SKILL.md`, body)}`
  return text.length <= LIMIT ? text : undefined
}

const NOTE =
  "Don't read them again to start; re-read one only to check it for changes (as when claiming the row) or " +
  'before editing it. If the row to run is another one, read its topic file yourself.'

// The engine reads only a head and a path once all of a prompt's context
// passes 200,000 characters together: keep under that, with room to spare.
const TOTAL = 190_000

// The blocks to attach for `next-session [named]`, each read by the model as
// a block of its own (each under its own 100,000-character limit): the skill,
// then the open queue files (none when no queue is open, or the named one
// isn't). The skill's text comes only with `withSkill` (a fresh conversation,
// where it can't be loaded yet) and while everything, with the `used`
// characters already attached, fits under TOTAL; else only which skill to load.
export async function queueContext(
  $: EngineInterface,
  named: string | undefined,
  { withSkill, used }: { withSkill: boolean; used: number },
) {
  const files = await attachedFiles($, named).catch(() => undefined)
  const text = withSkill ? await skillBlock($).catch(() => undefined) : undefined
  const fits = text !== undefined && used + text.length + (files?.length ?? 0) <= TOTAL
  const skill = fits ? text : SKILL
  return files === undefined ? [skill] : [skill, files]
}

async function attachedFiles($: EngineInterface, named: string | undefined) {
  const open = await openQueues($)
  const picked = pickQueues(open, named)
  if (picked.length === 0) return undefined
  // An older queue file's User tests section is left out (SKILL.md, User
  // tests): the session reads the tests only when it needs them.
  const queueFiles = picked.map(q => block(`${q.dir}/queue-${q.name}.md`, withoutUserTests(q.text)))
  const plural = picked.length > 1 ? 'files' : 'file'
  // A queue past its size limit (SKILL.md, Files): said once, before the files.
  const over = picked.flatMap(q => {
    const why = oversize(q.text)
    return why ? [`queue-${q.name}.md is ${why}: offer the user a roll-over (workflow 5) this session.`] : []
  })
  // A wait on another queue's row that can't be found holds nothing: said
  // too, for the session to raise with the user.
  const names = await queueNames($).catch(() => undefined)
  const waits = picked.flatMap(q =>
    waitProblems(q, open, names).map(p => `queue-${q.name}.md: ${p}; tell the user, since the name may be a typo.`),
  )
  const warn = [...over, ...waits].map(w => ` ${w}`).join('')
  const text = (what: string, files: string[]) =>
    `session-queue attached ${what}, read as this prompt was sent. ${NOTE}${warn}\n\n${files.join('\n\n')}`
  // With several active queues and none named, the skill asks which to run, so
  // attach only the queue files. With one, its next topic file too, while it fits.
  const topic = picked.length === 1 ? await topicBlock($, picked[0]!, open) : undefined
  if (topic) {
    const both = text('the open queue file and the topic file of its first TODO or PAUSED row', [...queueFiles, topic])
    if (both.length <= LIMIT) return both
  }
  const alone = text(`the open queue ${plural} only`, queueFiles)
  return alone.length <= LIMIT ? alone : `session-queue left out the open queue ${plural}: too long to attach. Read them yourself.${warn}`
}
