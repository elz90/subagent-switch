// The button and the command, what Claude is told, and that Claude mode is left alone.
import { expect, test } from 'claude-code/testing'

import { plain } from './helpers'

const CALL = { tool: 'Agent', description: 'd', prompt: 'do it' } as const
const ROW = { plugin: 'subagent-switch', component: 'SessionMode', requestId: 'session-mode', props: { modes: [] }, surface: 'desktop' } as const
const BAND = { plugin: 'subagent-switch', component: 'AbovePrompt', requestId: 'above-prompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 100, scroll: { offset: 0, bodyRows: 10 }, view: {} } } as const
const SPAWN = { tool_use_id: 't', prompt: 'p', description: 'd', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude', background: true, fork: false }

/** Stands for Claude Code: a store, the person's settings, an installed agy and what they see. */
function world(on: any, { mode = undefined as string | undefined, limit = 0, deny = [] as string[], hasAgy = true, isSignedIn = true, isBroken = false, ownRules = 'THE RULES for {default}' as string | null, usage = undefined as object | undefined } = {}) {
  const store = new Map<string, unknown>([['limit', limit], ...(mode ? [['mode', mode] as const] : [])])
  const seen = { store, toasts: [] as string[], notes: [] as any[], isCompacted: false }
  on('store.get', (_: unknown, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: unknown, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.exists', (_: unknown, e: any) => ({ value: plain(e.path).endsWith('/agy') ? hasAgy : plain(e.path).endsWith('/rules.md') && ownRules !== null }))
  on('fs.read', (_: unknown, e: any) => ({ value: plain(e.path).startsWith('/home/me/') ? ownRules : 'THE RULES for {default}' }))
  on('process.run', (_: unknown, e: any) => {
    if (isBroken) throw new Error('spawn EACCES')
    if (e.argv.includes('usage')) return { value: { exitCode: 0, stdout: usage ? JSON.stringify(usage) : 'not JSON', stderr: '' } }
    return { value: { exitCode: isSignedIn ? 0 : 1, stdout: isSignedIn ? 'Signed in as me' : '', stderr: isSignedIn ? '' : "Error: not signed in; run 'agy login' to sign in" } }
  })
  on('settings.read', () => ({ value: { permissions: { deny } } }))
  on('clock.now', () => ({ value: 1000 }))
  on('ui.toast', (_: unknown, e: any) => (seen.toasts.push(e.text), { value: undefined }))
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  on('session.messages', (_: unknown, e: any) => ({ value: e.name ? seen.notes : seen.isCompacted ? { deny: 'gone' } : [] }))
  return seen
}
const say = ($: any) => $.prompt.submit({ text: 'hi' })
const command = async ($: any, args: string, kind = 'composer') => (await $.command.run({ command: 'subagents', args, origin: { kind, name: 'x' }, presentation: { isFullscreen: false, columns: 80 } })).text

test('it starts on Claude, one click switches to Gemini, another back', async ($, on) => {
  const seen = world(on, { deny: ['Bash(rm -rf /)'] })
  const ui = await $.ui.mount(ROW as never)
  const label = async () => (await ui.find({ key: 'subagents' }))?.text
  expect(await label()).toBe('Subagents: Claude')
  await ui.press({ key: 'subagents' })
  expect([seen.store.get('mode'), await label()]).toEqual(['gemini', 'Subagents: Gemini'])
  expect(seen.toasts.at(-1)).toMatch(/^Subagents are Gemini now/)
  await ui.press({ key: 'subagents' })
  expect([seen.store.get('mode'), await label()]).toEqual(['claude', 'Subagents: Claude'])
  expect(seen.toasts.at(-1)).toMatch(/^Subagents are Claude now.*finish first\.$/)
  await ui.unmount()
})

for (const [what, setup, says] of [['agy is missing', { hasAgy: false }, /isn't installed/], ["agy isn't signed in", { isSignedIn: false }, /isn't signed in/], ["agy can't start", { isBroken: true }, /didn't start/]] as const) {
  test(`while ${what}, the button stays on Claude and says what to do`, async ($, on) => {
    const seen = world(on, setup)
    const ui = await $.ui.mount(ROW as never)
    await ui.press({ key: 'subagents' })
    expect(seen.store.get('mode')).toBe(undefined)
    expect(seen.toasts.at(-1)).toMatch(says)
    expect((await ui.find({ key: 'subagents' }))?.text).toBe('Subagents: Claude')
    await ui.unmount()
  })
}

const usage = (...buckets: [number, string][]) => ({ command: { data: { groups: [{ name: 'Other models', buckets: [{ remaining_fraction: 0 }] }, { name: 'Gemini Models', buckets: buckets.map(([remaining_fraction, reset_time]) => ({ remaining_fraction, reset_time })) }] } } })

test("switching to Gemini says what is left of the person's limits", async ($, on) => {
  const seen = world(on, { limit: 5000, usage: usage([0.0876, '1970-01-04T12:00:00Z'], [0.5, '1970-01-01T03:00:00Z']) })
  expect(await command($, 'gemini')).toMatch(/^Subagents are Gemini now.*first\. Left of your Gemini limit: 50% until \d\d:00, and 8% until \w{3} Jan 0\d, \d\d:00\.$/)
  expect(seen.store.get('limit')).toBe(0) // it works again
})

test('and when one is used up', async ($, on) => {
  const seen = world(on, { usage: usage([0, '1970-01-01T03:00:00Z']) })
  expect(await command($, '')).toMatch(/^Subagents are Claude\. .* Left of your Gemini limit: 0% until \d\d:00\.$/)
  expect(seen.store.get('limit')).toBe(3 * 3_600_000)
})

test("the way back to Claude is always open, and says which of Claude's agents the settings block", async ($, on) => {
  const seen = world(on, { mode: 'gemini', deny: ['Bash(rm *)', 'Agent(Explore)', 'AgentX'] })
  expect(await command($, 'claude')).toMatch(/^Subagents are Claude now.*\(permissions\.deny\): Agent\(Explore\)\.$/)
  expect(seen.store.get('mode')).toBe('claude')
})

test('elsewhere there are two buttons above the message box', async ($, on) => {
  const seen = world(on, { mode: 'gemini' })
  await say($) // a message brings the display in step
  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as never)
    expect([(await ui.find({ key: 'gemini' }))?.text, (await ui.find({ key: 'claude' }))?.text]).toEqual(['✓ Gemini', 'Claude'])
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' } as never)
  await ui.press({ key: 'claude' })
  expect(seen.store.get('mode')).toBe('claude')
  await ui.unmount()
})

test("above the message box, the desktop app only says when Gemini's limit is used up", async ($, on) => {
  const seen = world(on, { mode: 'gemini', limit: 9_000_000 })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, 'nothing of ours') as never
  })
  const band = async () => {
    await say($)
    const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as never)
    const found = [(await ui.find({ type: 'Text', text: /limit is used up/ }))?.text, (await ui.find({ key: 'claude' }))?.text]
    await ui.unmount()
    return found
  }
  const [note, button] = await band()
  expect(note).toMatch(/Gemini's limit is used up until \d\d:\d\d$/)
  expect(button).toBe("Use Claude's subagents")
  seen.store.set('limit', 300_000_000)
  expect((await band())[0]).toMatch(/until \w{3} \w{3} \d\d, \d\d:\d\d$/)
  seen.store.set('mode', 'claude')
  expect(await band()).toEqual([undefined, undefined])
  seen.store.set('mode', 'gemini')
  seen.store.set('limit', 500)
  expect(await band()).toEqual([undefined, undefined])
})

test("in Claude mode, Claude Code's own agents and workflows pass untouched and Gemini's are not offered", async ($, on) => {
  world(on)
  const sent: any[] = []
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  on('agent.offer', () => ({ isOffered: true }))
  on('agent.spawn', (_, e) => ({ model: e.model ?? 'claude', agentId: 'native' }))
  const calls = [{ ...CALL, subagent_type: 'Explore', model: 'haiku', effort: 'low', isolation: 'worktree' }, { ...CALL, subagent_type: 'fork' }, { ...CALL }, { tool: 'Workflow', script: "export const meta = { name: 'a', description: 'b' }\nreturn 1" }]
  for (const call of calls) await $.tool.call(call as never)
  expect(sent.length).toBe(4)
  for (const [i, call] of calls.entries()) expect(sent[i]).toEqual({ ...sent[i], ...call })
  const offer = async (agent: string) => (await $.agent.offer({ agent, description: '', source: 'x', provider: SPAWN.provider } as never)).isOffered
  expect([await offer('Explore'), await offer('subagent-switch:gemini-neon')]).toEqual([true, false])
  expect(((await $.tool.call({ ...CALL, subagent_type: 'subagent-switch:gemini-neon' } as never)) as any).deny).toMatch(/switched subagents to Claude/)
  expect(((await $.agent.spawn({ ...SPAWN, subagentType: 'subagent-switch:gemini-neon' } as never)) as any).deny).toMatch(/switched subagents to Claude/)
  expect(((await $.agent.spawn({ ...SPAWN, subagentType: 'Explore' } as never)) as any).agentId).toBe('native')
})

test("in Gemini mode, Claude keeps its small agent that opens web pages", async ($, on) => {
  world(on, { mode: 'gemini' })
  const sent: any[] = []
  let steps = 0
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  on('agent.offer', () => ({ isOffered: true }))
  on('agent.spawn', () => ({ model: 'haiku', agentId: 'reader' }))
  on('agent.list', () => ({ value: [{ id: 'reader', type: 'web-fetch', cwd: '/' }] }) as never)
  on('turn.step', async function* (_, e) {
    steps++
    return { turnId: e.turnId, index: e.index, answer: 'CLAUDE', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  const offer = async (agent: string) => (await $.agent.offer({ agent, description: '', source: 'built-in', provider: SPAWN.provider } as never)).isOffered
  expect([await offer('web-fetch'), await offer('Explore')]).toEqual([true, false])
  await $.tool.call({ ...CALL, subagent_type: 'web-fetch' } as never)
  expect([sent[0].subagent_type, sent[0].prompt]).toEqual(['web-fetch', CALL.prompt])
  expect(((await $.agent.spawn({ ...SPAWN, subagentType: 'web-fetch' } as never)) as any).agentId).toBe('reader')
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-haiku', messageCount: 1, agentId: 'reader' } as never)
  while (!(await stream.next()).done);
  expect(steps).toBe(1)
})

const WORKFLOW = { tool: 'Workflow', tool_use_id: 'w1' } as const
const FROM_WORKFLOW = { ...SPAWN, tool_use_id: 'w1', workflow: { runId: 'wf_1', agentIndex: 1 } }

test('a workflow goes on in the mode it was started in', async ($, on) => {
  const seen = world(on)
  const sent: any[] = []
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  on('agent.spawn', (_, e) => ({ model: e.model ?? 'claude', agentId: e.subagentType }))
  const script = "export const meta = { name: 'a', description: 'b' }\nreturn await agent('x')"
  const spawn = async (subagentType: string) => (await $.agent.spawn({ ...FROM_WORKFLOW, subagentType } as never)) as any
  await $.tool.call({ ...WORKFLOW, script } as never)
  expect(sent[0].script).toBe(script)
  seen.store.set('mode', 'gemini') // before its first agent
  expect((await spawn('general-purpose')).agentId).toBe('general-purpose')
  expect((await spawn('subagent-switch:gemini-neon')).deny).toMatch(/switched subagents to Claude/)
})

test('a script that was prepared for Gemini is a normal one again on Claude', async ($, on) => {
  const seen = world(on, { mode: 'gemini' })
  const sent: any[] = []
  on('tool.call', (_, e) => (sent.push(e), { result: {} }) as never)
  on('agent.spawn', (_, e) => ({ model: e.model ?? 'claude', agentId: e.subagentType }))
  const script = "export const meta = { name: 'a', description: 'b' }\nreturn await agent('x')"
  await $.tool.call({ ...WORKFLOW, script } as never)
  expect(sent[0].script).toContain('subagent-switch:gemini-neon')
  seen.store.set('mode', 'claude')
  expect(((await $.agent.spawn({ ...FROM_WORKFLOW, subagentType: 'subagent-switch:gemini-neon' } as never)) as any).agentId).toBe('subagent-switch:gemini-neon')
  await $.tool.call({ ...WORKFLOW, tool_use_id: 'w2', script: sent[0].script } as never)
  expect(sent[1].script).not.toContain('subagent-switch')
  expect(sent[1].script.replace(/;(?=\n)/, '')).toBe(script)
})

test('in Claude mode, a copy of the chat runs, even one that started without a word', async ($, on) => {
  world(on)
  let steps = 0
  on('agent.list', () => ({ value: [{ id: 'copy', type: 'fork', cwd: '/' }] }) as never)
  on('turn.step', async function* (_, e) {
    steps++
    return { turnId: e.turnId, index: e.index, answer: 'CLAUDE', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude', messageCount: 1, agentId: 'copy' } as never)
  while (!(await stream.next()).done);
  expect(steps).toBe(1)
})

test('in Gemini mode, a step fails rather than going to Claude when nobody can tell whose it is', async ($, on) => {
  world(on, { mode: 'gemini' })
  let steps = 0
  on('agent.list', () => { throw new Error('no answer') })
  on('turn.step', async function* (_, e) {
    steps++
    return { turnId: e.turnId, index: e.index, answer: 'CLAUDE', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-haiku', messageCount: 1, agentId: 'who' } as never)
  let answer
  for (let next = await stream.next(); ; next = await stream.next()) if (next.done) { answer = (next.value as any).answer; break }
  expect([steps, answer]).toEqual([0, expect.stringMatching(/^Gemini run failed/)] as never)
})

test('a Claude agent finishes on Claude after a switch to Gemini, and is not started again there', async ($, on) => {
  const seen = world(on)
  let steps = 0
  on('agent.spawn', () => ({ model: 'claude', agentId: 'native' }))
  on('agent.list', () => ({ value: [{ id: 'native', type: 'Explore', cwd: '/' }] }) as never)
  on('turn.step', async function* (_, e) {
    steps++
    return { turnId: e.turnId, index: e.index, answer: 'CLAUDE', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  await $.agent.spawn({ ...SPAWN, subagentType: 'Explore' } as never)
  seen.store.set('mode', 'gemini')
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-haiku', messageCount: 1, agentId: 'native' } as never)
  while (!(await stream.next()).done);
  expect(steps).toBe(1)
  expect(((await $.agent.spawn({ ...SPAWN, subagentType: 'Explore', resume: true } as never)) as any).deny).toMatch(/switched subagents to Gemini/)
})

/** Keeps the notes to Claude, as the conversation would. */
function keepNotes(on: any, seen: { notes: any[]; isCompacted: boolean }) {
  on('session.append', (_: unknown, e: any, next: any) => {
    seen.notes.push({ role: 'user', text: e.message.content[0].text, toolUses: [], uuid: `n${seen.notes.length}`, data: e.message.data })
    seen.isCompacted = false
    return next(e)
  })
}

test('Claude is told nothing in Claude mode, and once after each switch', async ($, on) => {
  const seen = world(on)
  keepNotes(on, seen)
  const count = async () => (await say($), seen.notes.length)
  expect(await count()).toBe(0)
  seen.store.set('mode', 'gemini')
  expect([await count(), await count()]).toEqual([1, 1])
  expect(seen.notes[0].text).toMatch(/set subagents to Gemini[\s\S]*THE RULES for subagent-switch:gemini-neon$/)
  seen.store.set('mode', 'claude')
  expect([await count(), await count()]).toEqual([2, 2])
  expect(seen.notes[1].text).toMatch(/from Gemini to Claude/)
})

test('after a compaction, Claude is told again in Gemini mode, and nothing in Claude mode', async ($, on) => {
  const seen = world(on, { mode: 'gemini' })
  keepNotes(on, seen)
  await say($)
  seen.isCompacted = true
  await say($)
  expect(seen.notes.map(note => note.data.mode)).toEqual(['gemini', 'gemini'])
  seen.isCompacted = true
  seen.store.set('mode', 'claude')
  await say($)
  expect(seen.notes.length).toBe(2)
})

test('a compaction in the middle of a turn is noticed', async ($, on) => {
  const seen = world(on, { mode: 'gemini' })
  keepNotes(on, seen)
  on('turn.step', async function* (_: unknown, e: any) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null } as never
  })
  const step = async (messageCount: number) => {
    const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude', messageCount } as never)
    while (!(await stream.next()).done);
  }
  await say($)
  await step(5)
  seen.isCompacted = true
  await step(7)
  expect(seen.notes.length).toBe(1)
  await step(2)
  expect(seen.notes.length).toBe(2)
})

test("Claude is told nothing about using Gemini, unless the person has rules of their own", async ($, on) => {
  const seen = world(on, { ownRules: null })
  keepNotes(on, seen)
  for (const mode of ['gemini', 'claude', 'gemini']) {
    await command($, mode)
    await say($)
  }
  expect(seen.notes).toEqual([])
})

test("the person's own rules are passed on", async ($, on) => {
  const seen = world(on, { mode: 'gemini', ownRules: 'Always ask {default}.' })
  keepNotes(on, seen)
  await say($)
  expect(seen.notes[0].text).toMatch(/\n\nAlways ask subagent-switch:gemini-neon\.$/)
})

test('/subagents tells and switches, but not for another mod', async ($, on) => {
  const seen = world(on)
  expect(await command($, '')).toMatch(/^Subagents are Claude\. To switch, type \/subagents gemini\.$/)
  expect(await command($, 'gemini', 'plugin')).toMatch(/Only the user/)
  expect(seen.store.get('mode')).toBe(undefined)
  expect(await command($, 'gemini')).toMatch(/^Subagents are Gemini now/)
  expect(seen.store.get('mode')).toBe('gemini')
})
