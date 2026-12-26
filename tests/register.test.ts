// The rules this mod must never break. Run after a Claude Code or agy update:
//   claude plugin test .
// Nothing real is started: the hooks in each test stand for Claude Code and agy.
import { expect, test } from 'claude-code/testing'

import { ask, command, fakeAgy, news, plain, ran, say, step as begun, think, WAIT } from './helpers'

const geminiMode = (_: unknown, e: any) => ({ value: e.key === 'mode' ? 'gemini' : undefined })

const AGENT = { id: 'a1', type: 'subagent-switch:gemini-helium', cwd: '/work' }
const CALL = { tool: 'Agent', description: 'd', prompt: 'do it' } as const

/** Stands for Claude Code: one agent, an empty store, and agy doing `rounds`. */
function session(on: any, { type = AGENT.type, mode = 'default', stored = undefined as unknown, waiting = undefined as unknown, rows = [] as object[], listed = true, cwd = undefined as string | undefined, onSet = (_: any) => {}, ...agy } = {} as any) {
  const seen = Object.assign(fakeAgy(on, agy), { claude: 0, swept: [] as string[] })
  on('agent.list', () => ({ value: listed ? [{ ...AGENT, type }] : [] }))
  if (cwd !== undefined) on('session.cwd', () => ({ value: cwd }))
  on('state.get', () => ({ value: { value: mode, version: 1 } }))
  on('store.get', (_: unknown, e: any) => ({ value: e.key === 'mode' ? 'gemini' : e.key.startsWith('task:') ? waiting : e.key.startsWith('agent:') ? stored : undefined }))
  on('store.set', (_: unknown, e: any) => (onSet(e), { value: undefined }))
  on('store.delete', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 1000 }))
  on('clock.sleep', () => ({ value: undefined }))
  on('fs.exists', (_: unknown, e: any) => ({ value: plain(e.path).endsWith('/agy') }))
  on('process.run', (_: unknown, e: any) => {
    if (e.argv[0] === 'sh') seen.swept.push(e.argv.at(-1))
    return { value: { exitCode: e.argv[0] === 'setpriv' ? 1 : 0, stdout: '', stderr: '' } }
  })
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.read', () => ({ value: '' }))
  on('fs.ancestors', () => ({ value: [] }))
  on('session.messages', () => ({ value: rows }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_: unknown, e: any) {
    seen.claude++
    return { turnId: e.turnId, index: e.index, answer: 'CLAUDE', toolUses: [], stopReason: 'end_turn', usage: null }
  })
  return seen
}

/** The first step of the agent's loop, as Claude Code asks for it: what it streamed and its result. */
async function step($: any, text: string, model = 'gemini-helium-medium') {
  await $.turn.start({ text, turnId: 't', agentId: AGENT.id })
  const stream = $.turn.step({ turnId: 't', index: 0, model, messageCount: 1, agentId: AGENT.id })
  const chunks: any[] = []
  for (;;) {
    const { value, done } = await stream.next()
    if (done) return { chunks, answer: chunks.map(c => (c.kind === 'text' ? c.text : '')).join(''), result: value }
    chunks.push(value)
  }
}

test('a model, a cloud run and an effort named for a Gemini agent cannot hand it to Claude', async ($, on) => {
  on('clock.now', () => ({ value: 1000 }))
  on('store.get', geminiMode)
  let sent: any
  on('tool.call', (_, e) => ((sent = e), { result: {} }) as never)
  await $.tool.call({ ...CALL, subagent_type: 'subagent-switch:gemini-helium', model: 'haiku', isolation: 'remote', effort: 'low' } as never)
  expect([sent.subagent_type, sent.model, sent.isolation, sent.prompt]).toEqual(['subagent-switch:gemini-helium', undefined, undefined, 'effort: low\ndo it'])
})

test('any other agent type becomes Gemini, and Explore stays read-only', async ($, on) => {
  on('store.get', geminiMode)
  on('clock.now', () => ({ value: 1000 }))
  const sent: any[] = []
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  for (const subagent_type of [undefined, 'general-purpose', 'subagent-switch:nothing', 'Explore']) await $.tool.call({ ...CALL, subagent_type } as never)
  expect(sent.map(e => e.subagent_type)).toEqual(Array(4).fill('subagent-switch:gemini-neon'))
  expect(sent.map(e => e.prompt)).toEqual(['do it', 'do it', 'do it', 'acts-as: Explore\ndo it'])
})

const note = (text: string) => ({ message: { type: 'user', role: 'user', isMeta: true, content: [{ type: 'text', text }] }, door: 'note', origin: { kind: 'engine' }, uuid: crypto.randomUUID(), agentId: AGENT.id })
const NOTE = '<system-reminder>\nYour final report is delivered through SubagentHandback: when your work is complete, call SubagentHandback({message: <your full report>}).\n</system-reminder>'
const AGAIN = '[handback-send-enforce] Your report has not been delivered. Call SubagentHandback({message: <your full report>}) now; the call ends your run.'
async function nextStep($: any, index: number) {
  const stream = $.turn.step({ turnId: 't', index, model: 'gemini-helium-medium', messageCount: index + 1, agentId: AGENT.id })
  for (;;) {
    const { value, done } = await stream.next()
    if (done) return value
  }
}

test('in auto mode the report is sent through SubagentHandback', async ($, on) => {
  session(on)
  await $.session.append(note(NOTE) as never)
  const { result } = await step($, 'hi')
  expect(result.stopReason).toBe('tool_use')
  expect(result.toolUses[0].name).toBe('SubagentHandback')
  expect(result.toolUses[0].input.message).toMatch(/^hello\n\n\[gemini-helium-medium · SUCCESS/)
})

test('a report that did not get through is sent again without starting Gemini again, and then given up on', async ($, on) => {
  const seen = session(on)
  expect((await step($, 'hi')).result.stopReason).toBe('end_turn')
  await $.session.append(note(AGAIN) as never)
  for (const index of [1, 2]) expect((await nextStep($, index)).toolUses[0].input.message).toMatch(/^hello/)
  const last = await nextStep($, 3)
  expect(last.stopReason).toBe('end_turn')
  expect(last.answer).toMatch(/^hello/)
  expect(seen.starts).toBe(1)
})

test('forks are refused', async ($, on) => {
  on('store.get', geminiMode)
  on('tool.call', () => ({ result: 'RAN' }) as never)
  on('agent.spawn', () => ({ model: 'claude', agentId: 'x' }))
  expect((await $.tool.call({ ...CALL, subagent_type: 'fork' } as never) as any).deny ?? 'none').toMatch(/fork/)
  const spawn = { tool_use_id: '', prompt: 'p', description: 'd', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude', background: true }
  expect(((await $.agent.spawn({ ...spawn, subagentType: 'fork', fork: true } as never)) as any).deny ?? 'none').toMatch(/Claude/)
})

test('workflow scripts keep tricky meta intact and are never wrapped twice', async ($, on) => {
  on('clock.now', () => ({ value: 1000 }))
  on('store.get', geminiMode)
  const sent: any[] = []
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  const meta = `// lead } comment\n/* block { } */\nexport const meta = {\n  name: 'tricky',\n  description: "has } and // and /* and \\"quoted}\\"",\n  note: \`tpl } \${ { x: \`nested }\` } } end\`, // trailing }\n  /* inner } */\n}`
  const body = ` // after meta }\nconst x = "body }"\nreturn await agent('hi', { agentType: 'subagent-switch:gemini-helium', label: 'a' }) // eof comment`
  await $.tool.call({ tool: 'Workflow', script: meta + body } as never)
  const wrapped: string = sent[0].script
  expect(wrapped.startsWith(`${meta};/* subagent-switch-wf-v1 */ `)).toBe(true)
  // Errors in the script keep their line numbers.
  const lineOf = (text: string) => text.split('\n').findIndex(line => line.includes('const x ='))
  expect(lineOf(wrapped)).toBe(lineOf(meta + body))
  expect(wrapped).toContain(body)
  expect((wrapped.match(/\/\* subagent-switch-wf-v1 \*\//g) ?? []).length).toBe(1)

  // With a trailing semicolon on meta, the semicolon stays with meta.
  await $.tool.call({ tool: 'Workflow', script: `${meta} ;\nreturn 1` } as never)
  expect(sent[1].script.startsWith(`${meta} ;;/* subagent-switch-wf-v1 */ `)).toBe(true)

  // Resubmitting the already-wrapped script does not wrap it again.
  await $.tool.call({ tool: 'Workflow', script: wrapped } as never)
  expect(sent[2].script).toBe(wrapped)
})

test('workflow scriptPath and saved workflows by name are resolved; built-ins are refused', async ($, on) => {
  on('clock.now', () => ({ value: 1000 }))
  on('store.get', geminiMode)
  const files: Record<string, string> = {
    '/work/.claude/workflows/audit.js': "export const meta = { name: 'audit', description: 'proj' }\nreturn await agent('proj')",
    '/home/me/.claude/workflows/audit.js': "export const meta = { name: 'audit', description: 'home' }\nreturn await agent('home')",
    '/home/me/.claude/workflows/personal.js': "export const meta = { name: 'personal', description: 'home' }\nreturn await agent('home')",
    '/tmp/saved.js': "export const meta = { name: 's', description: 's' }\n/* subagent-switch-wf-v1 */\nreturn 1",
  }
  const sent: any[] = []
  on('session.cwd', () => ({ value: '/work' }))
  on('session.root', () => ({ value: '/work' }))
  on('session.repo', () => ({ value: null }))
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.read', (_: unknown, e: any) => {
    const content = files[plain(e.path)]
    if (content !== undefined) return { value: content }
    throw new Error(`ENOENT: ${e.path}`)
  })
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)

  // Project workflow wins over personal one.
  await $.tool.call({ tool: 'Workflow', name: 'audit' } as never)
  expect(sent[0].name).toBeUndefined()
  expect(sent[0].script).toContain("description: 'proj'")
  expect(sent[0].script).toContain('/* subagent-switch-wf-v1 */')

  // Personal workflow resolves from ~/.claude/workflows.
  await $.tool.call({ tool: 'Workflow', name: 'personal' } as never)
  expect(sent[1].script).toContain("description: 'home'")

  // scriptPath already wrapped is not wrapped twice.
  await $.tool.call({ tool: 'Workflow', scriptPath: '/tmp/saved.js' } as never)
  expect(sent[2].scriptPath).toBeUndefined()
  expect(sent[2].script).toBe(files['/tmp/saved.js'])

  // Missing scriptPath is denied rather than passed through.
  const badPath: any = await $.tool.call({ tool: 'Workflow', scriptPath: '/no/such/file.js' } as never)
  expect(badPath.deny ?? 'none').toMatch(/Could not read workflow script/)

  // Built-in workflow that cannot be read on disk is denied with guidance.
  const denied: any = await $.tool.call({ tool: 'Workflow', name: 'deep-research' } as never)
  expect(denied.deny ?? 'none').toMatch(/inline workflow script/)
})

test('workflow agent.spawn forces a Gemini model and turn.step runs unlisted workflow agents with framed headers and session.cwd', async ($, on) => {
  let spawned: any
  const seen = session(on, { listed: false, cwd: '/work/.claude/worktrees/wf-1' })
  on('agent.spawn', (_, e) => ((spawned = e), { model: e.model ?? '', agentId: 'wf-a1' }))

  const spawn = { tool_use_id: 't1', prompt: 'check', description: 'd', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude', background: true, fork: false }
  // One the wrapper didn't prepare, as in a nested workflow, starts nothing.
  const refused: any = await $.agent.spawn({ ...spawn, subagentType: 'workflow-subagent', workflow: { runId: 'wf_1', agentIndex: 1 } } as never)
  expect(refused.deny).toMatch(/not prepared for Gemini/)
  expect(spawned).toBe(undefined)

  await $.agent.spawn({ ...spawn, subagentType: 'subagent-switch:gemini-helium', model: 'haiku', workflow: { runId: 'wf_1', agentIndex: 2 } } as never)
  expect(spawned.model).toBe('gemini-helium-medium')

  // Even an unlisted agentId (e.g. a stalled retry or after reload) is recognised by its Gemini model id.
  const framed = '[Workflow harness — computed task] harness text.\nThe computed task text follows:\n  effort: low\n  access: read-only\n  Say hi'
  await $.turn.start({ text: framed, turnId: 'tw', agentId: 'wf-unlisted' })
  const stream = $.turn.step({ turnId: 'tw', index: 0, model: 'gemini-helium-medium', messageCount: 1, agentId: 'wf-unlisted' })
  for (;;) {
    const { done: d } = await stream.next()
    if (d) break
  }
  expect(seen.claude).toBe(0)
  expect(seen.cwd).toBe('/work/.claude/worktrees/wf-1')
  expect(seen.model).toBe('gemini-helium-low')
  expect(seen.task).toMatch(/This is a read-only task/)
  const sentPrompt = seen.task
  expect(sentPrompt).toContain('Say hi')
  expect(sentPrompt).not.toMatch(/effort: low|access: read-only/)
})

test('workflow agent cached by agent.spawn runs on Gemini even if a Claude model is forced on turn.step', async ($, on) => {
  const seen = session(on, { listed: false, cwd: '/work' })
  on('agent.spawn', (_, e) => ({ model: e.model ?? '', agentId: 'wf-forced' }))
  const spawn = { tool_use_id: 't2', prompt: 'hi', description: 'd', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude', background: true, fork: false }
  await $.agent.spawn({ ...spawn, subagentType: 'subagent-switch:gemini-helium', workflow: { runId: 'wf_2', agentIndex: 1 } } as never)

  await $.turn.start({ text: 'hi', turnId: 'tw2', agentId: 'wf-forced' })
  const stream = $.turn.step({ turnId: 'tw2', index: 0, model: 'claude-opus-5-6', messageCount: 1, agentId: 'wf-forced' })
  for (;;) {
    const { done: d } = await stream.next()
    if (d) break
  }
  expect(seen.claude).toBe(0)
  expect(seen.model).toBe('gemini-helium-medium')
})

test('Gemini answers the step even when a Claude model is forced on it', async ($, on) => {
  const seen = session(on)
  const { answer } = await step($, 'say hello', 'claude-opus-5-6')
  expect(answer).toMatch(/^hello[\s\S]*gemini-helium-medium · SUCCESS · conversation c-1/)
  expect(seen.claude).toBe(0)
  expect(seen.task).toBe('say hello')
  expect(seen.argv.slice(0, 2)).toEqual(['/home/me/.local/bin/agy', 'acp'])
})

test('an agent only reads while the session is in plan mode', async ($, on) => {
  const seen = session(on, { mode: 'plan' })
  await step($, 'look around')
  expect(seen.mode).toBe('default')
  expect(seen.task).toMatch(/^This is a read-only task/)
})

test('an agent goes on with its saved conversation', async ($, on) => {
  const seen = session(on, { stored: { conversation: 'c-9', model: 'gemini-helium-high' } })
  await step($, 'and now?')
  expect([seen.model, seen.of('session/resume')[0].sessionId, seen.of('session/new').length]).toEqual(['gemini-helium-high', 'c-9', 0])
  expect(seen.swept).toEqual([AGENT.id]) // whatever a crash left running is ended first
})

test('a crash in agy is reported, not passed to Claude', async ($, on) => {
  const seen = session(on, { usual: [{ exit: 1, stderr: 'agy: broken' }] })
  const { answer } = await step($, 'say hello')
  expect(answer).toMatch(/Gemini run failed: agy stopped without a result. agy: broken/)
  expect(seen.claude).toBe(0)
})

test('a copy of the main conversation is refused, not run on Claude', async ($, on) => {
  const seen = session(on, { type: 'fork' })
  expect((await step($, 'go on', 'claude-opus-5-6')).answer).toMatch(/only Gemini subagents run here/)
  expect(seen.claude).toBe(0)
})

test('a finished agent goes on with the conversation its report names, and repeats nothing', async ($, on) => {
  const id = '01234567-89ab-cdef-0123-456789abcdef'
  const seen = session(on, { waiting: { text: 'the first task', done: 0 }, rows: [{ role: 'assistant', text: `ok\n\n[gemini-neon · SUCCESS · conversation ${id}]`, toolUses: [] }] })
  await step($, 'and now?')
  expect(seen.of('session/resume')[0].sessionId).toBe(id)
  expect(seen.task).toBe('and now?')
})

test('a message Gemini never got is sent along with the next one', async ($, on) => {
  const seen = session(on, { waiting: { text: 'effort: low\npaint it red', done: 0 } })
  await step($, 'try again')
  expect(seen.task).toBe('paint it red\n\ntry again')
  expect(seen.model).toBe('gemini-helium-low')
})

test('nor is one lost that was sent after a finished job', async ($, on) => {
  const seen = session(on, { waiting: { text: 'fix bug B', done: 1 }, rows: [{ role: 'assistant', text: 'ok\n\n[gemini-neon · SUCCESS · conversation 0b1c2d3e-0000-4000-8000-000000000000]', toolUses: [] }] })
  await step($, 'and?')
  expect(seen.task).toBe('fix bug B\n\nand?')
})

test('what the person types just as Gemini finishes is not lost, and a task is not sent twice', async ($, on) => {
  const seen = session(on)
  const type = (text: string, door: string) => $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door, origin: { kind: 'composer' }, uuid: crypto.randomUUID(), agentId: AGENT.id } as never)
  await $.turn.start({ text: 'the task', turnId: 't', agentId: AGENT.id } as never)
  await type('the task', 'prompt')
  const next = async (index: number) => {
    const stream = $.turn.step({ turnId: 't', index, model: 'gemini-helium-medium', messageCount: 1, agentId: AGENT.id } as never)
    while (!(await stream.next()).done);
  }
  await next(0)
  expect(seen.task).toBe('the task')
  await type('one more thing', 'prompt')
  await next(1)
  expect(seen.task).toBe('one more thing')
})

for (const from of ['the rules in force', 'the settings, where Claude Code tells no more'] as const) {
  test(`bans on an agent stay in force: ${from}`, async ($, on) => {
    const deny = ['Agent(Explore)', 'Task(general-purpose)', 'Agent(deploy*)', 'Bash(rm *)']
    on('store.get', geminiMode)
    on('clock.now', () => ({ value: 1000 }))
    on('state.get', () => ({ value: { value: from === 'the rules in force' ? { rules: deny.map(rule => ({ behavior: 'deny', rule })) } : undefined, version: 1 } }) as never)
    on('settings.read', () => ({ value: { permissions: { deny } } }))
    const sent: any[] = []
    on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
    // For a banned one, Claude Code hears what Claude asked for, and says no itself.
    for (const subagent_type of ['Explore', 'explore', undefined, 'deployer', 'Plan']) await $.tool.call({ ...CALL, subagent_type } as never)
    expect(sent.map(e => e.subagent_type)).toEqual(['Explore', 'explore', undefined, 'deployer', 'subagent-switch:gemini-neon'])
    const { deny: no } = await $.tool.call({ ...CALL, subagent_type: 'subagent-switch:gemini-neon', prompt: 'acts-as: deployer\ngo' } as never) as any
    expect([no, sent.length]).toEqual(['The user\'s rules ban the agent "deployer".', 5])
  })
}

// Claude Code checks a call in the form in which it's started. There, a prepared workflow has no name.
for (const [name, verdict, checked, hasStarted] of [['deploy', { decision: 'deny', rule: 'Workflow(deploy)' }, 'deploy', false], ['ship', { decision: 'ask', rule: 'Workflow(ship)' }, 'a script', false], ['tidy', { decision: 'ask' }, 'a script', true]] as const) {
  test(`the rules for a workflow's name count, although it's started in another form: ${name}`, async ($, on) => {
    on('store.get', geminiMode)
    on('clock.now', () => ({ value: 1000 }))
    on('env.get', () => ({ value: undefined }))
    on('session.cwd', () => ({ value: '/work' }))
    on('fs.list', () => ({ value: [] }))
    on('fs.read', () => ({ value: "export const meta = { name: 'x', description: 'y' }\nreturn 1" }))
    const checks: string[] = []
    let started = 0
    on('tool.check', (_, e) => (checks.push((e.input as any).name ?? 'a script'), (e.input as any).name ? verdict as never : { decision: 'allow' }))
    on('tool.call', () => (started++, { result: {} }) as never)
    const result = await $.tool.call({ tool: 'Workflow', name } as never) as any
    // Nobody is there to say yes to a question.
    expect([checks[0], checks.at(-1), Boolean(result.isError), started]).toEqual([name, checked, !hasStarted, hasStarted ? 1 : 0])
  })
}

/** The row that a step of the agent's asks Claude Code to show, and what comes of it. */
const row = ($: any, chunks: any[]) => {
  const { id, name } = chunks.find(chunk => chunk.kind === 'tool')
  return $.tool.call({ tool: name, ...JSON.parse(chunks.find(chunk => chunk.kind === 'input').json), tool_use_id: id, agentId: AGENT.id } as never) as Promise<any>
}

test('a command Gemini ran is shown, never run again, and a failed one is marked', async ($, on) => {
  session(on, { usual: [begun('s1', command('ls /no', 'in_progress')), news('s1', ran('no such folder\r\n', 2)), say('done')] })
  let ranAgain = 0
  on('tool.call', () => (ranAgain++, { result: 'RAN' }) as never)
  const { chunks } = await step($, 'list it')
  expect([chunks.find(c => c.kind === 'tool').name, chunks.find(c => c.kind === 'input').json]).toEqual(['mcp__subagent-switch__run_command', '{"command":"ls /no"}'])
  const shown = await row($, chunks)
  expect(shown.deny).toBe('Exit code 2\nno such folder')
  expect(ranAgain).toBe(0)
  expect((await nextStep($, 1)).answer).toMatch(/^done/)
})

test('an edit is shown as the lines that changed', async ($, on) => {
  session(on, { usual: [begun('s1', { name: 'edit_file', kind: 'edit', status: 'completed', rawInput: { Path: '/work/a.txt', Edits: [{}] }, content: [{ type: 'diff', path: '/work/a.txt', oldText: 'one\ntwo\nthree\n', newText: 'one\n2\nthree\n' }] })] })
  const { chunks } = await step($, 'change it')
  expect(JSON.parse(chunks.find(c => c.kind === 'input').json)).toEqual({ file_path: '/work/a.txt', change: '- two\n+ 2' })
  expect((await row($, chunks)).result).toBe('- two\n+ 2')
})

test("Gemini's thoughts are shown, and are no part of its report", async ($, on) => {
  session(on, { usual: [think('Hmm.'), say('hello')] })
  const { chunks, answer } = await step($, 'hi')
  expect(chunks[0]).toEqual({ kind: 'thinking', index: 0, text: 'Hmm.' })
  expect(answer).toMatch(/^hello\n\n\[gemini-helium-medium · SUCCESS/)
})

test('one message of Gemini\'s is not glued to the next', async ($, on) => {
  session(on, { usual: [say('I looked', 'step-1'), say(' around.', 'step-1'), say('All is well.', 'step-2')] })
  expect((await step($, 'hi')).answer).toMatch(/^I looked around\.\n\nAll is well\.\n\n\[gemini/)
})

test('a message to a working agent reaches it without interrupting it', async ($, on) => {
  const seen = session(on, { rounds: [[begun('s1', command('npm test', 'in_progress')), news('s1', ran('ok')), WAIT, say('blue it is')]] })
  const { chunks } = await step($, 'paint it red')
  await row($, chunks)
  await $.session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'no, blue' }] }, door: 'delivery', origin: { kind: 'agent' }, uuid: crypto.randomUUID(), agentId: AGENT.id } as never)
  expect((await nextStep($, 1)).answer).toMatch(/^blue it is\n\n\[gemini-helium-medium · SUCCESS/)
  expect([seen.starts, seen.tasks]).toEqual([1, ['paint it red', 'no, blue']])
})

test('after a job, agy may end by itself, because it still saves the conversation', async ($, on) => {
  const seen = session(on)
  await step($, 'hi')
  await step($, 'again')
  expect([seen.starts, seen.ends >= 1, seen.of('session/resume').length]).toEqual([2, true, 0])
})

test("where Google turns a task away before anything happened, it's tried again, but not when a limit is reached", async ($, on) => {
  const hiccup = { fail: { code: -32603, message: 'Internal error', data: { details: 'failed to start conversation' } } }
  const seen = session(on, { rounds: [[hiccup], [hiccup]] })
  expect((await step($, 'hi')).answer).toMatch(/^hello/)
  expect([seen.starts, seen.tasks]).toEqual([3, ['hi', 'hi', 'hi']])
})

const RAN_OUT = '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h5m37s.\n'
for (const [what, said, isDone] of [
  ['in the middle of a job is no success', RAN_OUT, false], ['in the middle of a report is none either', `I have found two bugs so far.${RAN_OUT}`, false],
  ['is only a word in a finished report', 'I fixed the message "Individual quota reached. Resets in 2h5m37s." in limits.ts. All tests pass.', true],
] as const) {
  test(`a limit that runs out ${what}`, async ($, on) => {
    const set: any[] = []
    session(on, { usual: [say(said)], onSet: (e: any) => set.push(e) })
    const { answer } = await step($, 'hi')
    expect(answer.trim().startsWith(said.trim().slice(0, 20))).toBe(true)
    expect([/did not finish: its limit ran out/.test(answer), / · (\w+) · conversation c-1\]$/.exec(answer)?.[1]]).toEqual(isDone ? [false, 'SUCCESS'] : [true, 'UNFINISHED'])
    expect(set.find(e => e.key === 'limit')?.value).toBe(isDone ? undefined : 1000 + (2 * 3600 + 5 * 60 + 37) * 1000)
  })
}

test("Google's limit message is passed on, and the switch remembers when it resets", async ($, on) => {
  const set: any[] = []
  const seen = session(on, { usual: [say('half'), { fail: { code: -32603, message: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h32m5s.' } }], onSet: (e: any) => set.push(e) })
  const { answer } = await step($, 'hi')
  expect(answer).toMatch(/^half\n\nGemini did not finish: ERROR\. Individual quota reached/)
  expect(set.find(e => e.key === 'limit')?.value).toBe(1000 + (3 * 3600 + 32 * 60 + 5) * 1000)
  expect(seen.starts).toBe(1)
})
