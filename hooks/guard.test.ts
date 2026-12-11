import { expect, test } from 'claude-code/testing'
import { approvalOf, clauseRecommendsCommit, gitActions, landings, picksRecommended } from './guard'
import { baseOf, parseQueue } from './queues'
import { settingsOf, summary } from './settings-state'

// --- Reading the command line ----------------------------------------------

const acts = (cmd: string) => [...gitActions(cmd)].sort()

test('finds git at the head of each command', () => {
  expect(acts('git commit -m x')).toEqual(['commit'])
  expect(acts('cd a && git merge --no-ff q/1-x; git push origin main')).toEqual(['merge', 'push'])
  expect(acts('git -C ../wt -c user.name=x commit -m y')).toEqual(['commit'])
  expect(acts('GIT_EDITOR=true /usr/bin/git merge main')).toEqual(['merge'])
  expect(acts('git status && git log -1 && git merge-base a b')).toEqual([])
})

test('a commit message is not read as commands', () => {
  const heredoc = `git commit -m "$(cat <<'EOF'\nFix it; git push later\n\ngit merge main\nEOF\n)"`
  expect(acts(heredoc)).toEqual(['commit'])
  expect(acts(`git commit -m 'a; git push'`)).toEqual(['commit'])
  expect(acts(`echo "git push" | cat`)).toEqual([])
  expect(acts(`git commit -F - <<EOF\ngit push\nEOF\ngit status`)).toEqual(['commit'])
})

test('harmless forms pass', () => {
  expect(acts('git merge --abort')).toEqual([])
  expect(acts('git push --dry-run')).toEqual([])
  expect(acts('git commit --dry-run')).toEqual([])
  expect(acts('git add queues/queue-a.md')).toEqual([])
  expect(acts('git add -p hooks/guard.ts')).toEqual([])
})

test('force-staging the queue folder or the whole tree is found', () => {
  expect(acts('git add -f queues/queue-a.md')).toEqual(['force-add'])
  expect(acts('git add --force .')).toEqual(['force-add'])
  expect(acts('git add -fA')).toEqual(['force-add'])
  expect(acts('git add -f ./queues')).toEqual(['force-add'])
  expect(acts('git add -f hooks/x.ts')).toEqual([])
})

test('the review\'s escapes are caught', () => {
  // An apostrophe in a heredoc message inside $(...).
  expect(acts(`git commit -m "$(cat <<'EOF'\nDon't break it\nEOF\n)" && git push`)).toEqual(['commit', 'push'])
  // A line continuation.
  expect(acts('git -C ../wt \\\n  push origin main')).toEqual(['push'])
  // Shell keywords, wrappers, and scripts run by a shell or eval.
  expect(acts('if git merge x; then git push; fi')).toEqual(['merge', 'push'])
  expect(acts(`bash -c 'git push'`)).toEqual(['push'])
  expect(acts('sudo -E git push')).toEqual(['push'])
  expect(acts('eval git push')).toEqual(['push'])
  expect(acts('echo $(git push)')).toEqual(['push'])
  // A here-string is not a heredoc.
  expect(acts('cat <<< word\ngit push\nword')).toEqual(['push'])
  // ${#var} is not a comment.
  expect(acts('echo ${#a} && git push')).toEqual(['push'])
  // Other ways to make a commit or a merge.
  expect(acts('git pull && git cherry-pick abc')).toEqual(['commit', 'merge'])
  expect(acts('git rebase main')).toEqual(['commit'])
  expect(acts('git rebase --abort')).toEqual([])
  // A glob under -f reaches the queue folder.
  expect(acts(`git add -f '*.md'`)).toEqual(['force-add'])
})

test('everyday commands are left alone', () => {
  expect(acts(`git commit -m "$(cat <<'EOF'\nAdd the guard; don't push yet\n\nCo-Authored-By: X <x@y>\nEOF\n)"`)).toEqual(['commit'])
  expect(acts('timeout 300 claude plugin test . 2>&1 | tail -3')).toEqual([])
  expect(acts('git log --oneline -5 | head && git diff --stat')).toEqual([])
  expect(acts(`grep -n "git push" README.md`)).toEqual([])
  expect(acts(`python3 - <<'EOF'\nos.system("git push")\nEOF`)).toEqual([])
})

test('a command it cannot read asks when it mentions git', () => {
  expect(acts(`git commit -m 'unclosed`)).toEqual(['commit', 'unreadable'])
  expect(acts(`cat <<EOF\ngit push`)).toEqual(['unreadable'])
  expect(acts(`echo 'unclosed`)).toEqual([])
})

// --- The verdicts ------------------------------------------------------------

function fake(on: any, files: Record<string, string>, opts: { ignored?: boolean; core?: 'allow' | 'ask' | 'deny'; reply?: string; run?: (argv: readonly string[], cwd?: string) => unknown } = {}) {
  on('fs.list', () => ({
    value: Object.keys(files).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: files[e.path.split('/').pop() ?? ''] }))
  on('process.run', (_: unknown, e: { argv: readonly string[]; init?: { cwd?: string } }) =>
    opts.run ? opts.run(e.argv, e.init?.cwd) : { value: { exitCode: opts.ignored ? 0 : 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('tool.check', () => ({ decision: opts.core ?? 'allow' }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }))
  // Claude's last reply, which a bare "yes" answers.
  on('session.messages', () => ({ value: [
    { role: 'user', text: 'next-session', toolUses: [] },
    { role: 'assistant', text: opts.reply ?? 'Proposed commit message: Add x. Approve?', toolUses: [] },
  ] }))
}

const say = ($: any, text: string, kind = 'composer', turnId?: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind }, ...(turnId ? { turnId } : {}) })

const check = ($: any, command: string) => $.tool.check({ tool: 'Bash', input: { command } })
const APPROVE = { 'queue-a.md': '**Commits.** ask (chosen 2026-11-19)\n' }
const AUTO = { 'queue-a.md': '**Auto-commit.** on (chosen 2026-11-19)\n' }

test('Auto-commit off (an older Commits ask) asks before a commit or merge', async ($, on) => {
  fake(on, APPROVE)
  const r = await check($, 'git commit -m x')
  expect(r.decision).toBe('ask')
  expect(r.reason).toContain("the queue's Auto-commit setting is off. Allow this commit?")
  expect((await check($, 'git merge --no-ff q/1-x')).decision).toBe('ask')
  expect((await check($, 'git status')).decision).toBe('allow')
})

test('a missing Auto-commit line means off', async ($, on) => {
  fake(on, { 'queue-a.md': '**Pace.** economy\n' })
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('Auto-commit on lets a commit through; a push still asks', async ($, on) => {
  fake(on, AUTO)
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
  expect((await check($, 'git push')).decision).toBe('ask')
})

test('one queue with Auto-commit off (an older Commits approve) is enough to ask', async ($, on) => {
  fake(on, { ...AUTO, 'queue-b.md': '**Commits.** approve\n' })
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('no open queue, no guard', async ($, on) => {
  fake(on, { 'queue-a.md': 'Closed 2026-11-10, a record only.\n' })
  expect((await check($, 'git push')).decision).toBe('allow')
})

test('a deny beneath stands', async ($, on) => {
  fake(on, APPROVE, { core: 'deny' })
  expect((await check($, 'git commit -m x')).decision).toBe('deny')
})

test('a subagent commit is refused, even on auto', async ($, on) => {
  fake(on, AUTO)
  const r = await $.tool.call({ tool: 'Bash', command: 'git commit -m x', agentId: 'a1' })
  expect(r.isError).toBe(true)
  expect(String(r.text)).toContain('subagent')
})

test('force-staging an ignored queue folder is refused', async ($, on) => {
  fake(on, AUTO, { ignored: true })
  const r = await check($, 'git add -f queues/')
  expect(r.decision).toBe('deny')
  expect(String(r.reason)).toContain('queues/')
})

test('a worktree session finds the queue in the main checkout', async ($, on) => {
  on('fs.list', (_: unknown, e: { path: string }) => {
    if (e.path !== '/repo/queues') throw new Error('ENOENT')
    return { value: [{ name: 'queue-a.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }
  })
  on('fs.read', () => ({ value: '**Commits.** auto\n' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '/repo/.git\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.check', () => ({ decision: 'allow' }))
  expect((await check($, 'git push')).decision).toBe('ask')
})

test('after a cd, the ignore check runs where the queue folder was found', async ($, on) => {
  const cwds: (string | undefined)[] = []
  on('fs.list', (_: unknown, e: { path: string }) => {
    if (e.path !== '/repo/queues') throw new Error('ENOENT')
    return { value: [{ name: 'queue-a.md', kind: 'file', size: 1, mtimeMs: 0, isLink: false }] }
  })
  on('fs.read', () => ({ value: '**Commits.** auto\n' }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.cwd', () => ({ value: '/repo/src' }))
  on('process.run', (_: unknown, e: { argv: readonly string[]; init?: { cwd?: string } }) => {
    if (e.argv[1] === 'check-ignore') cwds.push(e.init?.cwd)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.check', () => ({ decision: 'allow' }))
  expect((await check($, 'git add -f queues/')).decision).toBe('deny')
  expect(cwds).toEqual(['/repo'])
})

test('an unreadable git command asks', async ($, on) => {
  fake(on, AUTO)
  expect((await check($, `cat <<EOF\ngit push`)).decision).toBe('ask')
})

test('force-staging a committed queue folder is allowed', async ($, on) => {
  fake(on, AUTO, { ignored: false })
  expect((await check($, 'git add -f queues/')).decision).toBe('allow')
})

// --- A base branch ------------------------------------------------------------

test('a Base line names its branch, case and slashes kept', () => {
  expect(baseOf('**Base.** cross-platform (chosen 2026-12-11; merges into main at close, with approval)\n')).toBe('cross-platform')
  expect(baseOf('**Base.** `Release/v2` (chosen 2026-12-11)\n')).toBe('Release/v2')
  expect(baseOf('**Base.** none\n')).toBe(undefined)
  expect(baseOf('**Branching.** work on main\n')).toBe(undefined)
})

test('the settings line shows a base only when there is one', () => {
  expect(summary(settingsOf(parseQueue('a', 'queues', '**Base.** dev (chosen 2026-12-11)\n')))).toContain('base: dev')
  expect(summary(settingsOf(parseQueue('a', 'queues', '**Auto-commit.** on\n')))).not.toContain('base')
})

test('where each commit or merge lands', () => {
  expect(landings('git commit -m x')).toEqual([{}])
  expect(landings('git checkout main && git merge --no-ff dev')).toEqual([{ branch: 'main', created: false }])
  expect(landings('git switch dev && git merge --no-ff q/6-x && git branch -d q/6-x')).toEqual([{ branch: 'dev', created: false }])
  expect(landings('git checkout -b q/6-x dev && git commit -m x')).toEqual([{ branch: 'q/6-x', created: true }])
  expect(landings('git -C . checkout main && git commit -m x')).toEqual([{ branch: 'main', created: false }])
  expect(landings('git checkout -- a.ts && git commit -am x')).toEqual([{}])
  expect(landings('git -C .claude/worktrees/6-x commit -m x')).toEqual([{ at: '.claude/worktrees/6-x' }])
  expect(landings('git status; git commit -m x')).toEqual([{}])
  expect(landings('git status && git log')).toEqual([])
})

test('where it cannot follow, a landing is unknown', () => {
  expect(landings('cd ../other && git commit -m x')).toEqual(['unknown'])
  expect(landings('git checkout - && git merge dev')).toEqual(['unknown'])
  expect(landings('git switch --detach HEAD~1 && git commit -m x')).toEqual(['unknown'])
  expect(landings('git --git-dir=../x/.git commit -m x')).toEqual(['unknown'])
  expect(landings(`bash -c 'git checkout main && git merge dev'`)).toEqual(['unknown'])
  expect(landings('git rebase main dev')).toEqual(['unknown'])
  expect(landings('git -C wt switch main && git commit -m x')).toEqual(['unknown'])
  expect(landings('(git checkout dev); git commit -am x')).toEqual(['unknown'])
  expect(landings('git checkout dev; git commit -am x')).toEqual(['unknown'])
  expect(landings(`git commit -m 'unclosed`)).toEqual(['unknown'])
})

// A repo whose default branch is `main` (origin's HEAD unless `noRemote`, then
// by the branches that exist) with HEAD on `head`.
function fakeRepo(on: any, files: Record<string, string>, head: string | undefined, o: { noRemote?: boolean; both?: boolean } = {}) {
  const out = (ok: boolean, stdout = '') => ({ value: { exitCode: ok ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  fake(on, files, { run: argv => {
    const a = argv.join(' ')
    if (a.includes('refs/remotes/origin/HEAD')) return out(!o.noRemote, 'origin/main\n')
    if (a.endsWith('--short HEAD')) return out(head !== undefined, `${head}\n`)
    if (a.includes('refs/heads/main') || a.includes('refs/heads/dev')) return out(true)
    if (a.includes('refs/heads/master')) return out(!!o.both)
    return out(false)
  } })
}

const BASED = { 'queue-a.md': '**Auto-commit.** on (chosen 2026-12-11)\n\n**Base.** dev (chosen 2026-12-11)\n' }

test('with a base, Auto-commit covers commits and merges on the base', async ($, on) => {
  fakeRepo(on, BASED, 'dev')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
  expect((await check($, 'git merge --no-ff q/6-x')).decision).toBe('allow')
})

test('with a base, a commit or merge on the default branch asks', async ($, on) => {
  fakeRepo(on, BASED, 'main')
  const r = await check($, 'git commit -m x')
  expect(r.decision).toBe('ask')
  expect(r.reason).toContain('base branch dev')
  expect((await check($, 'git status')).decision).toBe('allow')
})

test('with a base, a merge after a checkout of main asks', async ($, on) => {
  fakeRepo(on, BASED, 'dev')
  expect((await check($, 'git checkout main && git merge --no-ff dev')).decision).toBe('ask')
  expect((await check($, 'cd .. && git commit -m x')).decision).toBe('ask')
})

test('with a base, a checkout that restores a file or tracks a remote asks', async ($, on) => {
  fakeRepo(on, BASED, 'main')
  expect((await check($, 'git checkout README.md && git commit -am x')).decision).toBe('ask')
  expect((await check($, 'git checkout --track origin/main && git merge dev')).decision).toBe('ask')
})

test('a Base that is the default branch itself is no base', async ($, on) => {
  fakeRepo(on, { 'queue-a.md': '**Auto-commit.** on\n\n**Base.** main\n' }, 'main')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('the base check reads HEAD in the session\'s own folder', async ($, on) => {
  const cwds: (string | undefined)[] = []
  const out = (ok: boolean, stdout = '') => ({ value: { exitCode: ok ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  fake(on, BASED, { run: (argv, cwd) => {
    cwds.push(cwd)
    return argv.join(' ').endsWith('--short HEAD') ? out(true, 'main\n') : out(true, 'origin/main\n')
  } })
  on('session.cwd', () => ({ value: '/repo/.claude/worktrees/6-x' }))
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
  expect(new Set(cwds)).toEqual(new Set(['/repo/.claude/worktrees/6-x']))
})

test('with a base, an unknown default branch or a detached HEAD asks', async ($, on) => {
  fakeRepo(on, BASED, 'dev', { noRemote: true, both: true })
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('with a base and no remote, the one of main and master that exists is the default', async ($, on) => {
  fakeRepo(on, BASED, 'dev', { noRemote: true })
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('with a base, the user approving the commit answers the dialog', async ($, on) => {
  fakeRepo(on, BASED, 'main')
  await say($, 'commit')
  expect((await check($, 'git checkout main && git merge --no-ff dev')).decision).toBe('allow')
})

test('with a base, a detached HEAD asks', async ($, on) => {
  fakeRepo(on, BASED, undefined)
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

// --- The user's own approval -----------------------------------------------

test('a short approval is read as one; anything else is not', () => {
  for (const t of ['commit', 'Commit.', 'commit it', 'yes commit', 'Yes, please commit', 'go ahead and commit', 'Yes. Commit it.', 'approved', 'lgtm', 'merge'])
    expect([t, approvalOf(t)]).toEqual([t, 'named'])
  for (const t of ['yes', 'y', 'ok!', 'go ahead', 'yes please', 'Okay.'])
    expect([t, approvalOf(t)]).toEqual([t, 'bare'])
  for (const t of ["don't commit yet", 'commit?', 'no', 'not yet', 'wait', 'it', 'please', '', 'yes but fix the test first', 'commit and push', 'looks good', 'go with that'])
    expect([t, approvalOf(t)]).toEqual([t, undefined])
})

test('a bare yes approves only when Claude last asked about a commit', async ($, on) => {
  fake(on, APPROVE, { reply: 'Scope: the guard change. Nothing to decide. Go ahead?' })
  await say($, 'yes')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
  await say($, 'commit')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('the user typing an approval skips the commit dialog; a push still asks', async ($, on) => {
  fake(on, APPROVE)
  await say($, 'commit')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
  expect((await check($, 'git merge --no-ff q/1-x')).decision).toBe('allow')
  expect((await check($, 'git push')).decision).toBe('ask')
})

test('from the phone counts too', async ($, on) => {
  fake(on, APPROVE)
  await say($, 'yes', 'bridge')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('from claude -p or the Agent SDK counts too', async ($, on) => {
  fake(on, APPROVE)
  await say($, 'Approved. Commit it.', 'sdk')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test("picking Claude's recommended option is read as one; anything else is not", () => {
  for (const t of [
    "Stop this session here; I'll come back to it later. Use your recommended option for the partial work.",
    'Use your recommendation.', 'go with the ★ one', 'Go with your recommendations.', 'take the recommended one please',
  ])
    expect([t, picksRecommended(t)]).toEqual([t, true])
  for (const t of [
    'what do you recommend?', 'what do you recommend', 'Explain your recommendation first.', 'I need to think about your recommendation.',
    "don't use your recommendation", 'dont use your recommendation', 'not the recommended one',
    'use the recommended one but fix the test first', 'Ignore your recommendation and leave it uncommitted',
    'take the second option rather than your recommended one', 'the first one', 'option 1', 'stop here', 'yes',
    'use your recommended option ' + 'and then some more words '.repeat(6),
  ])
    expect([t, picksRecommended(t)]).toEqual([t, false])
})

test('the recommended option counts as a commit only when its own clause says so', () => {
  for (const r of [
    'Partial work: ★ a work-in-progress commit on q/1-x, or leave it uncommitted. Which?',
    'Where should it go? Leave it uncommitted, or ★ commit it as WIP on q/1-x.',
    'I recommend a WIP commit on the session branch.',
  ])
    expect([r, clauseRecommendsCommit(r)]).toEqual([r, true])
  for (const r of [
    "Two questions: ★ compute it in the route, or add a table. I'll commit on q/3-x when done.",
    '★ keep the route. Auto-commits are on.',
    'Proposed commit message: Add x. Approve?',
  ])
    expect([r, clauseRecommendsCommit(r)]).toEqual([r, false])
})

test('a pick of the recommended commit approves it', async ($, on) => {
  fake(on, APPROVE, { reply: 'Partial work: ★ a work-in-progress commit on q/1-x, or leave it uncommitted. Which?' })
  await say($, 'Use your recommended option.')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('a pick while a row waits for approval approves its commit', async ($, on) => {
  const table = '| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 1 | X | `a/x.md` | IN PROGRESS 2026-11-22 (waiting for approval; s) | opus |\n'
  fake(on, { 'queue-a.md': APPROVE['queue-a.md'] + table })
  await say($, "Stop this session here; I'll come back to it later. Use your recommended option for the partial work.")
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test("another conversation's row waiting for approval doesn't make a pick here approve", async ($, on) => {
  const table = '| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 1 | X | `a/x.md` | IN PROGRESS 2026-11-22 (waiting for approval; s) | opus |\n'
  fake(on, { 'queue-a.md': APPROVE['queue-a.md'] + table }, { reply: 'Two questions: ★ compute it in the route, or add a table.' })
  await say($, 'Go with your recommendations.')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('a pick of a recommendation about something else is no approval, though the reply mentions a commit', async ($, on) => {
  const table = '| # | Session | Topic file | Status | Model |\n|---|---|---|---|---|\n| 1 | X | `a/x.md` | IN PROGRESS 2026-11-22 (scope; s) | opus |\n'
  fake(on, { 'queue-a.md': APPROVE['queue-a.md'] + table }, { reply: "Two questions: ★ compute it in the route, or add a table. I'll commit on q/3-x when done." })
  await say($, 'Go with your recommendations.')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('the Auto-commit setting named in a reply is not a reply about a commit', async ($, on) => {
  fake(on, APPROVE, { reply: 'Scope: the route. Auto-commits are off for this queue. Go ahead?' })
  await say($, 'yes')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test('the next prompt takes the approval back', async ($, on) => {
  fake(on, APPROVE)
  await say($, 'commit')
  await say($, 'actually, add a test first')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test("a plugin's prompt is no approval, and starting a turn takes one back", async ($, on) => {
  fake(on, APPROVE)
  await say($, 'commit')
  await say($, 'yes', 'plugin')
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})

test("a notification delivered into the running turn leaves the user's approval", async ($, on) => {
  fake(on, APPROVE)
  await say($, 'commit')
  await say($, 'agent done', 'task-notification', 't1')
  expect((await check($, 'git commit -m x')).decision).toBe('allow')
})

test('a new conversation holds no approval', async ($, on) => {
  fake(on, APPROVE)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await say($, 'commit')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await check($, 'git commit -m x')).decision).toBe('ask')
})
