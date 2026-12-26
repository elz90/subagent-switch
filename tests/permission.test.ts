// Gemini may do what Claude may: Claude Code's mode, rules and questions decide its steps.
import { expect, test } from 'claude-code/testing'

import { ask, askTogether, command, EVERYTHING, fakeAgy, news, plain, ran, say, step as begun, think, WAIT } from './helpers'

const AGENT = { id: 'a1', type: 'subagent-switch:gemini-neon', cwd: '/work' }
type Said = { decision: string; reason?: string; rule?: string }

/** Stands for Claude Code: its mode, its rules, what it says about a step, and what the person answers. */
function session(on: any, { mode = 'default', rules = [] as object[] | null, says = {} as Record<string, Said>, person = undefined as 'yes' | 'always' | 'no' | undefined, isWindows = false, tools = ['Bash', 'Read'], settings = {} as object, files = {} as Record<string, string>, links = {} as Record<string, string>, ...agy } = {} as any) {
  const seen = Object.assign(fakeAgy(on, { usual: [say('my report')], ...agy }), { checked: [] as any[], asked: [] as any[] })
  const env: Record<string, string> = isWindows ? { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\me' } : { HOME: '/home/me' }
  on('agent.list', () => ({ value: [AGENT] }))
  on('state.get', (_: unknown, e: any) => ({ value: { value: e.key !== 'rules' ? mode : rules ? { rules, directories: [{ path: '/extra' }] } : undefined, version: 1 } }))
  on('store.get', (_: unknown, e: any) => ({ value: e.key === 'mode' ? 'gemini' : undefined }))
  for (const noun of ['store.set', 'store.delete']) on(noun, () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1000 }))
  on('env.get', (_: unknown, e: any) => ({ value: env[e.name] }))
  on('fs.exists', (_: unknown, e: any) => ({ value: /\/agy(\.exe)?$/.test(plain(e.path)) || plain(e.path) in files }))
  on('fs.read', (_: unknown, e: any) => ({ value: files[plain(e.path)] ?? '' }))
  on('fs.list', () => ({ value: [] }))
  on('fs.stat', (_: unknown, e: any) => ({ value: { kind: 'file', size: 1, mtimeMs: 1, isLink: plain(e.path) in links, realPath: links[plain(e.path)] ?? plain(e.path) } }))
  on('fs.ancestors', () => ({ value: [] }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('session.messages', () => ({ value: [] }))
  on('settings.read', () => ({ value: settings }))
  on('tool.list', () => ({ value: tools.map((name: string) => ({ name })) }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('tool.check', (_: unknown, e: any) => {
    // A row that asks. What the person answers takes the place of the question.
    if (e.tool.startsWith('mcp__')) return (seen.asked.push(e), person === 'always' ? { decision: 'allow', rule: e.tool } : { decision: person === 'yes' || mode === 'bypassPermissions' ? 'allow' : 'ask' })
    const { description: _d, ...input } = e.input
    seen.checked.push({ tool: e.tool, ...input })
    const what = e.input.command ?? e.input.file_path ?? e.input.query
    return says[`${e.tool} ${what}`] ?? says[what] ?? (e.tool === 'Read' ? { decision: 'allow' } : { decision: 'ask', reason: 'It needs approval.' })
  })
  return seen
}
async function first($: any, text = 'do it') {
  await $.turn.start({ text, turnId: 't', agentId: AGENT.id })
  return next($, 0)
}
async function next($: any, index: number) {
  const stream = $.turn.step({ turnId: 't', index, model: 'gemini-4-neon-xhigh', messageCount: index + 1, agentId: AGENT.id })
  const chunks: any[] = []
  for (;;) {
    const { value, done } = await stream.next()
    if (done) return { chunks, answer: value.answer as string }
    chunks.push(value)
  }
}
const callOf = (chunks: any[]) => ({ tool: chunks.find(chunk => chunk.kind === 'tool').name, ...JSON.parse(chunks.find(chunk => chunk.kind === 'input').json), tool_use_id: chunks.find(chunk => chunk.kind === 'tool').id, agentId: AGENT.id })

/** Gemini wants to run a command. After a no, agy ends the job. */
const wants = (line: string) => [begun('s1', command(line)), ask('s1', [news('s1', ran('all good'))], [news('s1', { status: 'failed' })]), say('my report')]

test('what Claude may do unasked, Gemini may as well, and nobody is asked', async ($, on) => {
  const seen = session(on, { rounds: [wants('npm test')], says: { 'npm test': { decision: 'allow', rule: 'Bash(npm test:*)' } } })
  const { chunks } = await first($)
  expect((await $.tool.call(callOf(chunks) as never) as any).result).toBe('all good')
  expect([seen.checked, seen.answers, seen.asked.length]).toEqual([[{ tool: 'Bash', command: 'npm test' }], ['y'], 0])
  expect([seen.settings.permissions.ask, seen.mode]).toEqual([EVERYTHING, 'default'])
  expect((await next($, 1)).answer).toMatch(/^my report\n\n\[gemini-4-neon-xhigh · SUCCESS/)
})

test('what the person has banned in Claude Code is refused, Gemini hears why, and Claude too', async ($, on) => {
  const reason = 'Permission to use Bash with command git push has been denied.'
  const seen = session(on, { rounds: [wants('git push')], says: { 'git push': { decision: 'deny', rule: 'Bash(git push:*)', reason } } })
  const { chunks } = await first($)
  expect((await $.tool.call(callOf(chunks) as never) as any).deny).toBe(reason)
  expect([seen.answers, seen.asked.length]).toEqual([['n'], 0])
  const { answer } = await next($, 1)
  expect(seen.tasks.at(-1)).toMatch(/^Claude Code refused that step: Permission to use Bash.*denied\. Don't try to get around/)
  expect(answer).toMatch(/^my report\n\nThese steps of Gemini's were refused: git push \(Permission.*ask the user\.\n\n\[gemini/)
})

test('several steps at once do not wait for each other forever', async ($, on) => {
  const seen = session(on, { person: 'yes', usual: [begun('s1', command('make one')), begun('s2', command('make two')), askTogether('s1', 's2'), say('both done')], says: { 'make one': { decision: 'allow' } } })
  const { chunks } = await first($)
  expect((await $.tool.call(callOf(chunks) as never) as any).result).toMatch(/^Allowed\. It runs together/)
  expect((await $.tool.call(callOf((await next($, 1)).chunks) as never) as any).result).toBe('did s2')
  expect([seen.answers, (await next($, 2)).answer.startsWith('both done')]).toEqual([['y', 'y'], true])
})

for (const [what, after] of [['asks about the next step', []], ['thinks about the next step', [think('The server runs.')]]] as const) {
  test(`a command that runs in the background keeps nobody waiting when Gemini ${what}`, async ($, on) => {
    const seen = session(on, { person: 'yes', rounds: [[begun('s1', command('npm run dev')), ask('s1', [news('s1', { status: 'in_progress' }), ...after, begun('s2', command('curl localhost')), ask('s2', [news('s2', ran('the page'))]), say('it works')])]] })
    expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).result).toBe('Still running. Gemini goes on meanwhile.')
    expect((await $.tool.call(callOf((await next($, 1)).chunks) as never) as any).result).toBe('the page')
    expect([(await next($, 2)).answer.startsWith('it works'), seen.answers]).toEqual([true, ['y', 'y']])
  })
}

test('a refusal reaches Gemini even while something runs in the background', async ($, on) => {
  const refused = [news('s2', { status: 'failed', rawOutput: 'no' }), WAIT, say('did the rest'), news('s1', { status: 'failed' })]
  const seen = session(on, { says: { 'less a': { decision: 'allow' }, 'git push': { decision: 'deny', reason: 'No pushing.' } }, rounds: [[begun('s1', command('less a')), ask('s1', [news('s1', { status: 'in_progress' }), begun('s2', command('git push')), ask('s2', [], refused)])]] })
  await $.tool.call(callOf((await first($)).chunks) as never)
  await $.tool.call(callOf((await next($, 1)).chunks) as never)
  expect((await next($, 2)).answer).toMatch(/^did the rest/)
  expect(seen.tasks.at(-1)).toMatch(/^Claude Code refused that step: No pushing\./)
})

test('Gemini is reminded once of what keeps its job from ending', async ($, on) => {
  const seen = session(on, { isLate: true, says: { 'less a': { decision: 'allow' } }, rounds: [[begun('s1', command('less a')), ask('s1', [news('s1', { status: 'in_progress' }), say('It is an apple.'), WAIT, news('s1', { status: 'failed' }), say(' Ended it.')])]] })
  await $.tool.call(callOf((await first($)).chunks) as never)
  expect((await next($, 1)).answer).toMatch(/^It is an apple\. Ended it\./)
  expect([seen.tasks.length, seen.tasks.at(-1)]).toEqual([2, expect.stringMatching(/^Still running: `less a`\. .*give your whole report again/)] as never)
})

test('where agy itself refuses a step, the job goes on without it', async ($, on) => {
  const seen = session(on, { rounds: [[begun('s1', { ...command('sudo ls'), status: 'in_progress' }), news('s1', { status: 'failed' })]] })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).deny).toBe('agy did not do this.')
  expect((await next($, 1)).answer).toMatch(/^my report/)
  expect(seen.tasks.at(-1)).toMatch(/settings for agy may not allow it\. Don't try to get around/)
})

test('steps that agy drops along with a refused one are asked for again', async ($, on) => {
  const seen = session(on, { rounds: [[begun('s1', command('make one')), ask('s1', [], [news('s1', { status: 'failed', rawOutput: 'user denied permission' }), begun('s2', { ...command('ls'), status: 'failed' })])]] })
  await $.tool.call(callOf((await first($)).chunks) as never)
  expect((await $.tool.call(callOf((await next($, 1)).chunks) as never) as any).deny).toBe('agy did not do this.')
  expect((await next($, 2)).answer).toMatch(/^my report/)
  expect(seen.tasks.at(-1)).toMatch(/^Claude Code refused that step: It needs the user's permission\. .*together with it weren't done either/)
})

test('a file that Gemini wants to write is shown with what goes in', async ($, on) => {
  session(on, { rounds: [[begun('s1', { name: 'write_file', kind: 'edit', status: 'in_progress', rawInput: { Path: '/work/b.txt', Content: 'one\ntwo\n', Overwrite: true } })]] })
  const { tool: _t, tool_use_id: _i, agentId: _a, ...shown } = callOf((await first($)).chunks)
  expect(shown).toEqual({ file_path: '/work/b.txt', change: '+ one\n+ two' })
})

test('a command that asks again to leave the sandbox gets the same answer', async ($, on) => {
  const twice = [begun('s1', command('npm install')), ask('s1', [news('s1', { rawInput: { ...command('npm install').rawInput, BypassSandbox: true } }), ask('s1', [news('s1', ran('added'))])])]
  const seen = session(on, { person: 'yes', rounds: [twice, twice], says: {} })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).result).toBe('added')
  expect([seen.answers, seen.asked.length]).toEqual([['y', 'y'], 1])
})

test('a yes counts for the step that was shown, and not for what it turns into', async ($, on) => {
  const seen = session(on, { person: 'yes', rounds: [[begun('s1', command('make one')), news('s1', { rawInput: { CommandLine: 'make two' } }), ask('s1', [news('s1', { rawInput: { CommandLine: 'make three' } }), ask('s1')])]] })
  const result = await $.tool.call(callOf((await first($)).chunks) as never) as any
  expect(String(result.deny ?? result.result)).toMatch(/needs the user's permission/)
  expect([seen.asked[0].input.command, seen.answers]).toEqual(['make two', ['y', 'n']])
})

for (const [person, given, shown] of [['yes', 'y', /^all good$/], ['no', 'n', /^It needs the user's permission\.$/]] as const) {
  test(`where Claude would have to ask, the person is asked about Gemini's step, and says ${person}`, async ($, on) => {
    const seen = session(on, { rounds: [wants('npm publish')], person })
    const result = (await $.tool.call(callOf((await first($)).chunks) as never)) as any
    expect(String(result.deny ?? result.result)).toMatch(shown)
    expect([seen.asked.length, seen.asked[0].input.command, seen.answers]).toEqual([1, 'npm publish', [given]])
    expect((await next($, 1)).answer).toMatch(/^my report/)
    if (person === 'no') expect(seen.tasks.at(-1)).toMatch(/^Claude Code refused that step: It needs the user's permission\. Don't try/)
  })
}

test('a task that may only read gets the commands that only look, and no others', async ($, on) => {
  const seen = session(on, { usual: [begun('s1', command('npm test')), ask('s1'), begun('s2', { name: 'write_file', kind: 'edit', status: 'pending', rawInput: { Path: '/work/a.txt', Content: 'x' } }), ask('s2')], says: { 'npm test': { decision: 'allow', rule: 'Bash(npm test:*)' } } })
  const { chunks } = await first($, 'access: read-only\nlook')
  expect((await $.tool.call(callOf(chunks) as never) as any).deny).toMatch(/may only look/)
  const again = await next($, 1)
  expect((await $.tool.call(callOf(again.chunks) as never) as any).deny).toMatch(/may only look/)
  expect(seen.answers).toEqual(['n', 'n'])
})

test("a file is checked as Claude's own edit or look would be", async ($, on) => {
  const seen = session(on, { usual: [begun('s1', { name: 'edit_file', kind: 'edit', status: 'pending', rawInput: { Path: '/work/a.txt' } }), ask('s1', [news('s1', { status: 'completed' })]), begun('s2', { name: 'read_file', kind: 'read', status: 'pending', rawInput: { Path: '/work/.env' } }), ask('s2')], says: { '/work/a.txt': { decision: 'allow' }, '/work/.env': { decision: 'deny', rule: 'Read(./.env)', reason: 'No secrets.' } } })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).result).toBe('Done')
  expect((await $.tool.call(callOf((await next($, 1)).chunks) as never) as any).deny).toBe('No secrets.')
  expect(seen.checked).toEqual([{ tool: 'Edit', file_path: '/work/a.txt', old_string: '', new_string: '' }, { tool: 'Read', file_path: '/work/.env' }])
})

for (const [text, asked] of [['do it', 1], ['access: read-only\ndo it', 0]] as const) {
  test(`a step that Claude has no equal for is ${asked ? 'asked about' : 'refused where nothing may change'}`, async ($, on) => {
    const seen = session(on, { rounds: [[begun('s1', { name: 'delete_file', kind: 'delete', status: 'pending', rawInput: { Path: '/work/a.txt' } }), ask('s1')]] })
    await $.tool.call(callOf((await first($, text)).chunks) as never)
    expect([seen.asked.length, seen.checked, seen.answers]).toEqual([asked, [], ['n']])
  })
}

test("that Claude's commands run in Claude Code's sandbox is no reason to let Gemini's run", async ($, on) => {
  const seen = session(on, { rounds: [wants('npm test')], says: { 'npm test': { decision: 'allow', reason: 'Auto-allowed with sandbox' } }, settings: { sandbox: { enabled: true } } })
  await $.tool.call(callOf((await first($)).chunks) as never)
  expect([seen.asked.length, seen.answers]).toEqual([1, ['n']])
})

test('where no mode lets Claude do something unasked, the person is asked in every mode', async ($, on) => {
  const seen = session(on, { mode: 'bypassPermissions', rounds: [wants('rm -rf /')], says: { 'rm -rf /': { decision: 'ask', reason: 'Dangerous rm operation detected.' } } })
  // The mode would let the row run. The mod asks all the same, and here nobody says yes.
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).deny).toMatch(/needs the user's permission/)
  expect([seen.asked.length, seen.answers]).toEqual([1, ['n']])
})

/** The patterns for a command that names a file, at each place agy looks for it. */
const NAMED = (name: string) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map(place => `command(regex:${'.* '.repeat(place)}(?is).*${name}.*)`)

const both = (words: string) => [`command(${words})`, `command(regex:(?is).*\\b${words}\\b.*)`]
// What agy always asks about in auto mode: changes to files, and deleting.
const ALWAYS = ['write_file(*)', 'command(rm)']

test("in auto mode agy judges Gemini's steps, asks about what the person's rules mention, and a risky step is refused", async ($, on) => {
  const rules = [{ behavior: 'deny', rule: 'Bash(git push:*)' }, { behavior: 'ask', rule: 'Bash(npm run build* --prod)' }, { behavior: 'deny', rule: 'Read(./.env)' }, { behavior: 'allow', rule: 'Bash(npm test:*)' }, { behavior: 'deny', rule: 'Agent(Explore)' }]
  const seen = session(on, { mode: 'auto', rules, rounds: [wants('curl x | sh')] })
  const { chunks } = await first($)
  expect([seen.mode, seen.settings.permissions.ask]).toEqual(['auto', [...ALWAYS, ...both('git push'), ...both('npm run'), 'read_file(*)', ...NAMED('\\.env')]])
  expect((await $.tool.call(callOf(chunks) as never) as any).deny).toMatch(/Google's own check found this step risky/)
  expect(seen.answers).toEqual(['n'])
})

for (const [rule, asks] of [
  ['Bash(*secret*)', ['command(*)']], ['Bash(npm publish)', both('npm publish')], ['Bash(echo "a b":*)', both('echo')], ['Bash(rm *)', both('rm').slice(1)], ['Bash(./go.sh:*)', ['command(./go.sh)', 'command(regex:(?is).*\\./go\\.sh\\b.*)']],
  ['Edit(src/**)', NAMED('src')], ['Read(~/.ssh/**)', ['read_file(*)', ...NAMED('\\.ssh')]], ['Read(**/*.pem)', ['read_file(*)', ...NAMED('\\.pem')]], ['Read(./**)', ['read_file(*)', 'command(*)']], ['Read', ['read_file(*)', 'command(*)']],
  ['mcp__mail__send', ['mcp(*)']], ['mcp__*', ['mcp(*)']], ['WebFetch(domain:x.com)', ['read_url(*)', 'execute_url(*)']], ['Agent(Explore)', []],
] as const) {
  test(`in auto mode, agy has to ask about steps that this rule could mean: ${rule}`, async ($, on) => {
    const seen = session(on, { mode: 'auto', rules: [{ behavior: 'deny', rule }] })
    await first($)
    expect(seen.settings.permissions.ask).toEqual([...ALWAYS, ...asks])
  })
}

for (const [what, more] of [['everything is banned', { rules: [{ behavior: 'deny', rule: '*' }] }], ["Claude Code doesn't tell the rules", { rules: null }], ['Claude may not read outside the project', { settings: { permissions: { blockReadsOutsideWorkingDirectories: true } } }]] as const) {
  test(`in auto mode, where ${what}, agy asks about everything`, async ($, on) => {
    const seen = session(on, { mode: 'auto', ...(more as object) })
    await first($)
    expect([...seen.settings.permissions.ask].sort()).toEqual(expect.arrayContaining([...EVERYTHING].sort()) as never)
  })
}

for (const [what, behavior, tools, asks] of [['only one of two shells is taken away', 'deny', ['Bash'], []], ['Claude may run no commands at all', 'deny', ['Read'], ['command(*)']], ['Claude has to ask about every command', 'ask', ['Bash'], ['command(*)']]] as const) {
  test(`in auto mode, where ${what}, agy asks about ${asks.length ? 'all commands' : 'none of them'}`, async ($, on) => {
    const seen = session(on, { mode: 'auto', tools: [...tools], rules: [{ behavior, rule: behavior === 'ask' ? 'Bash' : tools[0] === 'Bash' ? 'PowerShell' : 'Bash' }] })
    await first($)
    expect(seen.settings.permissions.ask).toEqual([...ALWAYS, ...asks])
  })
}

test("where Google has no auto mode, the person decides what Claude Code's auto mode can't", async ($, on) => {
  const seen = session(on, { mode: 'auto', modes: ['default', 'accept-edits', 'plan'], rounds: [wants('npm test')] })
  await $.tool.call(callOf((await first($)).chunks) as never)
  expect([seen.asked.length, seen.mode, seen.answers]).toEqual([1, 'default', ['n']])
})

const RULE = 'effective_grant'
/** Gemini wants to do one step, which agy asks about because of a rule, or as it finds it risky. */
const oneStep = (what: object, trigger?: string, detail?: string) => [begun('s1', { status: 'pending', ...what }), ask('s1', [news('s1', { status: 'completed' })], [news('s1', { status: 'failed', rawOutput: 'no' })], trigger, detail), say('my report')]
const file = (kind: 'read' | 'edit', Path: string) => ({ name: kind === 'edit' ? 'write_file' : 'read_file', kind, rawInput: { Path, ...(kind === 'edit' && { Content: 'x' }) } })
const NOTES = '/home/me/.gemini/antigravity-cli'

for (const [mode, kind, path, answer, asked] of [
  // In auto mode: the project's own files are free, but not those that steer other programs.
  ['auto', 'edit', '/work/src/a.ts', 'y', 0], ['auto', 'edit', 'src/a.ts', 'y', 0], ['auto', 'edit', '/work/.github/workflows/ci.yml', 'y', 0], ['auto', 'edit', '/extra/a.ts', 'y', 0],
  ['auto', 'edit', '/work/.git/hooks/pre-commit', 'n', 1], ['auto', 'edit', '/work/app/.Claude/settings.json', 'n', 1], ['auto', 'edit', '/work/.npmrc', 'n', 1], ['auto', 'edit', '/work/a//b.ts', 'n', 1], ['auto', 'edit', '/work/what:ever~1.', 'y', 0],
  ['auto', 'edit', '/etc/hosts', 'n', 1], ['auto', 'edit', '/workshop/a.ts', 'n', 1], ['auto', 'edit', '/work/../etc/hosts', 'n', 1], ['auto', 'edit', '/work/link/a.ts', 'n', 1],
  ['auto', 'read', '/etc/hosts', 'y', 0], ['auto', 'read', '//server/share/x', 'n', 1],
  // agy's own notes are nobody else's business.
  ['default', 'edit', `${NOTES}/brain/c-1/scratch/x.py`, 'y', 0], ['default', 'read', `${NOTES}/builtin/skills/x/SKILL.md`, 'y', 0], ['default', 'edit', `${NOTES}/settings.json`, 'n', 1], ['default', 'read', `${NOTES}/brain/../../oauth_creds.json`, 'n', 1],
  ['default', 'edit', '/work/src/a.ts', 'n', 1], ['default', 'read', '/etc/hosts', 'n', 1], ['plan', 'edit', '/work/src/a.ts', 'n', 0],
] as const) {
  test(`${mode} mode, ${kind} ${path}: ${asked ? 'the person decides' : answer === 'y' ? 'fine' : 'refused'}`, async ($, on) => {
    const seen = session(on, { mode, links: { '/work/link/a.ts': '/home/me/.ssh/config' }, rounds: [oneStep(file(kind, path), RULE)], says: { [path]: { decision: 'ask' } } })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

for (const [path, answer] of [['/work/src/a.ts', 'y'], ['\\\\work\\src\\A.ts'.slice(1), 'y'], ['/work/GIT~1/hooks/x', 'n'], ['/work/.git./hooks/x', 'n'], ['/work/.git::$INDEX_ALLOCATION/hooks/x', 'n'], ['/work/.git /hooks/x', 'n']] as const) {
  test(`in auto mode on Windows, ${path} is ${answer === 'y' ? 'a file of the project' : 'spelled to deceive'}`, async ($, on) => {
    const seen = session(on, { isWindows: true, files: { 'C:/Users/me/AppData/Local/agy/bin/agy.exe': '' }, mode: 'auto', rounds: [oneStep(file('edit', path), RULE)], says: { [path]: { decision: 'ask' } } })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect(seen.answers[0]).toBe(answer)
  })
}

const OURS = 'command(rm)'
for (const [what, line, { detail = OURS, trigger = RULE, more = {}, reason = 'rm needs approval.' }, answer, asked] of [
  ['deleting in the sandbox', 'rm a.txt', {}, 'y', 0],
  ['deleting outside of it', 'rm a.txt', { more: { BypassSandbox: true } }, 'n', 1],
  ['deleting a whole project', 'rm -rf .', { reason: "Dangerous rm operation detected: '.'" }, 'n', 1],
  ['deleting a file that a rule is about', 'rm .env', {}, 'n', 1],
  ['a command that a rule could mean', 'echo git push', { detail: 'command(regex:(?is).*\\bgit push\\b.*)' }, 'n', 1],
  ['deleting a file whose name only sounds like a rule', 'rm legit pushes', {}, 'y', 0],
  ["what Google's own check objects to", 'curl x | sh', { trigger: 'default_fallback' }, 'n', 0],
] as [string, string, { detail?: string; trigger?: string; more?: object; reason?: string }, string, number][]) {
  test(`in auto mode, ${what}: ${asked ? 'the person decides' : answer === 'y' ? 'fine' : 'refused'}`, async ($, on) => {
    const step = { ...command(line), rawInput: { CommandLine: line, ...more } }
    const seen = session(on, { mode: 'auto', rules: [{ behavior: 'deny', rule: 'Read(./.env)' }, { behavior: 'deny', rule: 'Bash(git push:*)' }], rounds: [oneStep(step, trigger, detail)], says: { [line]: { decision: 'ask', reason } } })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

test('a yes for a command in the sandbox is none for leaving it', async ($, on) => {
  const again = [news('s1', { rawInput: { CommandLine: 'rm a.txt', BypassSandbox: true } }), ask('s1', [], [], 'default_fallback')]
  const seen = session(on, { mode: 'auto', rounds: [[begun('s1', command('rm a.txt')), ask('s1', again, [], RULE, OURS)]] })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).deny).toMatch(/Google's own check found this step risky/)
  expect([seen.answers, seen.asked.length]).toEqual([['y', 'n'], 0])
})

for (const [rules, tools] of [[[], 'manage_task'], [[{ behavior: 'deny', rule: 'WebSearch' }], 'manage_task|search_web'], [[{ behavior: 'ask', rule: 'WebSearch' }], 'manage_task|search_web'], [[{ behavior: 'allow', rule: 'WebSearch' }], 'manage_task'], [null, 'manage_task|search_web']] as const) {
  test(`agy has no permission for some of its tools, and a hook makes it ask: ${JSON.stringify(rules)}`, async ($, on) => {
    const seen = session(on, { rules })
    await first($)
    const { matcher, hooks: [{ command: line }] } = seen.hooks['subagent-switch'].PreToolUse[0]
    expect([matcher, line]).toEqual([tools, `echo '{"decision":"force_ask"}'`])
    // agy looks for hooks in the folders it works in.
    const { additionalDirectories } = seen.sent.find(({ method }) => method === 'session/new')!.params
    expect(additionalDirectories.map((folder: string) => `${plain(folder)}/.agents/hooks.json`)).toEqual([seen.hooksAt])
  })
}

const HOOK = 'force_ask_hook'
for (const [mode, text, input, answer, asked] of [
  ['default', '', { Action: 'send_input', Input: 'git push\n' }, 'n', 0], ['bypassPermissions', '', { Action: 'send_input', Input: 'git push\n' }, 'n', 0],
  ['default', '', { Action: 'send_input', Input: 'ls\n' }, 'n', 1], ['auto', '', { Action: 'send_input', Input: '!make\n' }, 'n', 1], ['bypassPermissions', '', { Action: 'send_input', Input: '!make\n' }, 'y', 0],
  ['default', 'access: read-only\n', { Action: 'send_input', Input: '!ls\n' }, 'n', 0], ['plan', '', { Action: 'send_input', Input: 'q' }, 'n', 0],
  ['default', 'access: read-only\n', { Action: 'kill' }, 'y', 0], ['auto', '', { Action: 'status' }, 'y', 0],
] as const) {
  test(`what Gemini types into a running program is judged: ${JSON.stringify(input)} (${text ? 'read-only' : mode})`, async ($, on) => {
    const step = { name: 'manage_task', kind: 'other', title: 'Run manage_task', rawInput: { ...input, TaskId: 'c-1/task-2' } }
    const seen = session(on, { mode, rounds: [oneStep(step, HOOK)], says: { 'git push': { decision: 'deny', reason: 'No.' }, ls: { decision: 'allow' }, '!make': { decision: mode === 'bypassPermissions' ? 'allow' : 'ask' } } })
    await $.tool.call(callOf((await first($, `${text}do it`)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

for (const [said, answer, asked] of [[{ decision: 'ask' }, 'y', 0], [{ decision: 'allow' }, 'y', 0], [{ decision: 'deny', reason: 'No searching.' }, 'n', 0], [{ decision: 'ask', rule: 'WebSearch' }, 'n', 1]] as const) {
  test(`Gemini may search the web, unless a rule is about that: ${JSON.stringify(said)}`, async ($, on) => {
    const step = { name: 'search_web', kind: 'search', title: 'Search', rawInput: { query: 'pears' } }
    const seen = session(on, { rounds: [oneStep(step, HOOK)], says: { pears: said } })
    await $.tool.call(callOf((await first($, 'access: read-only\nlook it up')).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

// "Don't ask again" counts for all of Gemini's steps of a kind, but not for what is never free.
for (const [what, step, says, answer] of [
  ['a command', command('npm test'), {}, 'y'],
  ['a dangerous command', command('rm -rf /'), { 'rm -rf /': { decision: 'ask', reason: "Dangerous rm operation detected: '/'" } }, 'n'],
  ['a command that a rule wants to be asked about', command('git push'), { 'git push': { decision: 'ask', rule: 'Bash(git push:*)' } }, 'n'],
  ['a file of the project', file('edit', '/work/a.txt'), {}, 'y'],
  ['a file outside the project', file('edit', '/etc/hosts'), {}, 'n'],
  ['a file that steers Git', file('edit', '/work/.git/config'), {}, 'n'],
] as [string, object, Record<string, Said>, string][]) {
  test(`after "don't ask again", ${what} is ${answer === 'y' ? 'free' : 'still asked about'}`, async ($, on) => {
    const seen = session(on, { person: 'always', rounds: [oneStep(step)], says })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect(seen.answers[0]).toBe(answer)
  })
}

for (const [rule, answer, asked] of [['mcp__mail__send', 'n', 0], ['mcp__mail', 'n', 0], ['mcp__mail__*', 'n', 0], ['mcp__*', 'n', 0], ['mcp__mail__send(to:boss*)', 'n', 1], ['mcp__mail__list', 'y', 1], ['mcp__mailbox', 'y', 1], ['Bash(send)', 'y', 1]] as const) {
  test(`a ban on ${rule} ${asked ? answer === 'y' ? "isn't about" : 'may be about' : 'counts for'} the same tool in agy`, async ($, on) => {
    const step = { name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool send', rawInput: { ServerName: 'mail', ToolName: 'send', Arguments: { url: 'https://x.com' } } }
    const seen = session(on, { person: 'yes', mode: 'bypassPermissions', rules: [{ behavior: 'deny', rule }], rounds: [oneStep(step)] })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

const WINDOWS = { isWindows: true, files: { 'C:/Users/me/AppData/Local/agy/bin/agy.exe': '' } }

test('where Claude uses Git Bash on Windows, a command is judged as Claude would type it', async ($, on) => {
  const line = "cd 'my app'; Get-Content .env | Select-String KEY"
  const seen = session(on, { ...WINDOWS, rounds: [wants(line)], says: { "cd 'my app'; cat .env | grep KEY": { decision: 'deny', reason: 'No secrets.' } } })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).deny).toBe('No secrets.')
  expect(seen.answers).toEqual(['n'])
})

for (const [line, mode, answer] of [['npm test', 'default', 'y'], ['npm test; $x = 1', 'default', 'n'], ['npm test; $x = 1', 'bypassPermissions', 'y'], ['echo "a\\"; Remove-Item x; echo \\"b"', 'default', 'n']] as const) {
  test(`what Claude Code allows in Git Bash is fine only if it's the same in PowerShell: ${line} (${mode})`, async ($, on) => {
    // To Bash, the last one is a single harmless `echo`.
    const says = { 'npm test': 'allow', "npm test; '$x' = 1": 'allow', 'npm test; $x = 1': 'allow', 'echo "a\\"; Remove-Item x; echo \\"b"': 'allow' }
    const seen = session(on, { ...WINDOWS, mode, tools: ['Bash'], rounds: [wants(line)], says: Object.fromEntries(Object.entries(says).map(([each, decision]) => [each, { decision }])) })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect(seen.answers).toEqual([answer])
  })
}

for (const [rule, behavior, tools, line, answer, asked] of [
  ['PowerShell(Remove-Item:*)', 'deny', ['Bash'], 'Get-Date; remove-item a.txt', 'n', 0], ['PowerShell(Remove-Item:*)', 'deny', ['Bash'], 'del a.txt', 'n', 0], ['PowerShell(Remove-Item:*)', 'ask', ['Bash'], 'Remove-Item a.txt', 'n', 1],
  ['PowerShell(Remove-Item:*)', 'deny', ['Bash'], 'Remove-Items a.txt', 'y', 1], ['PowerShell', 'deny', ['Bash'], 'Remove-Item a.txt', 'y', 1], ['PowerShell(Remove-Item:*)', 'allow', ['Bash'], 'Remove-Item a.txt', 'y', 1],
  ['Bash(git push:*)', 'deny', ['PowerShell'], 'if ($true) { git push }', 'n', 0], ['Bash(rm *)', 'deny', ['PowerShell'], 'ri a.txt', 'n', 0], ['Bash(git push)', 'deny', ['PowerShell'], 'git pull', 'y', 1],
] as const) {
  test(`on Windows with only ${tools[0]} for Claude, a rule to ${behavior} ${rule} and the command ${line}`, async ($, on) => {
    const seen = session(on, { ...WINDOWS, tools: [...tools], person: 'yes', rules: [{ behavior, rule }], rounds: [wants(line)] })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

for (const [rules, answer, asked] of [
  [[['deny', 'mcp__mail__send(to:boss*)'], ['deny', 'mcp__mail']], 'n', 0], [[['allow', 'mcp__mail'], ['ask', 'mcp__mail__send']], 'n', 1], [[['allow', 'mcp__mail']], 'y', 0], [[['allow', 'mcp__mail__send(to:me)']], 'n', 1],
] as [[string, string][], string, number][]) {
  test(`of several rules about a tool in agy, the strictest counts: ${rules.map(rule => rule.join(' ')).join(', ')}`, async ($, on) => {
    const step = { name: 'call_mcp_tool', kind: 'execute', title: 'MCP Tool send', rawInput: { ServerName: 'mail', ToolName: 'send', Arguments: {} } }
    const seen = session(on, { rules: rules.map(([behavior, rule]) => ({ behavior, rule })), rounds: [oneStep(step)] })
    await $.tool.call(callOf((await first($)).chunks) as never)
    expect([seen.answers[0], seen.asked.length]).toEqual([answer, asked])
  })
}

test('in auto mode on Windows, agy gets patterns for a whole command, with every name PowerShell has for it', async ($, on) => {
  const seen = session(on, { ...WINDOWS, mode: 'auto', rules: [{ behavior: 'deny', rule: 'Bash(git push:*)' }, { behavior: 'deny', rule: 'Bash(mv *)' }, { behavior: 'deny', rule: 'Read(./.env)' }] })
  await first($)
  const { ask: asks } = seen.settings.permissions
  expect(asks.filter((each: string) => !/\(\?:/.test(each))).toEqual(['write_file(*)', 'command(regex:(?is).*\\bgit push\\b.*)', 'command(regex:(?is).*\\bmv\\b.*)', 'read_file(*)', 'command(regex:(?is).*\\.env.*)'])
  const patterns = asks.filter((each: string) => /\(\?:/.test(each)).map((each: string) => new RegExp(`^(?:${each.slice('command(regex:(?is)'.length, -1)})$`, 'is'))
  expect(['Get-Date\nREMOVE-ITEM x', 'del x', 'Move-Item a b', 'model', 'Get-Date'].map(line => patterns.map((pattern: RegExp) => pattern.test(line)))).toEqual([[true, false], [true, false], [false, true], [false, false], [false, false]])
})

test('on Windows, commands are checked as PowerShell where Claude has that, and what is banned for Bash is banned there too', async ($, on) => {
  const seen = session(on, { ...WINDOWS, tools: ['Bash', 'PowerShell'], rounds: [[...wants('Get-ChildItem').slice(0, -1), begun('s2', command('git push')), ask('s2')]], says: { 'PowerShell Get-ChildItem': { decision: 'allow' }, 'PowerShell git push': { decision: 'allow' }, 'git push': { decision: 'deny', reason: 'No pushing.' } } })
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).result).toBe('all good')
  expect((await $.tool.call(callOf((await next($, 1)).chunks) as never) as any).deny).toBe('No pushing.')
  expect(seen.checked.filter(({ command }) => command).map(({ tool, command }) => `${tool} ${command}`)).toEqual(['PowerShell Get-ChildItem', 'Bash ls', 'Bash Get-ChildItem', 'PowerShell git push', 'Bash git push', 'Bash git push'])
})

for (const [agentMode, mode] of [['', 'auto'], ['accept-edits', 'accept-edits'], ['whatever', 'default']] as const) test(`with the setting "agy", the person's own agy settings decide, and questions come here all the same: ${mode} mode`, async ($, on) => {
  const own = { permissions: { allow: ['command(npm)'], ask: ['command(git)'], deny: ['command(sudo)'] }, ...(agentMode && { agentMode }) }
  const files = { '/home/me/.claude/subagent-switch/config.json': '{ "access": "agy" }', '/home/me/.gemini/antigravity-cli/settings.json': JSON.stringify(own) }
  const seen = session(on, { files, rounds: [wants('git push')], says: { 'git push': { decision: 'deny', reason: 'No.' } } })
  for (const noun of ['tool.register', 'agent.register', 'command.register'] as const) on(noun as any, () => ({ value: undefined }) as any)
  on('session.surfaces', () => ({ value: [] }) as never)
  on('store.keys', () => ({ value: [] }) as never)
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }) as never)
  await $.session.start({ cwd: '/work', surface: null, isInteractive: false } as never)
  expect((await $.tool.call(callOf((await first($)).chunks) as never) as any).deny).toBe('No.')
  expect([seen.mode, seen.settings]).toEqual([mode, undefined])
})
