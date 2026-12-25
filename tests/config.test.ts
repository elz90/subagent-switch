// Finding agy on every system, the settings file, and what happens while Gemini isn't set up.
import { expect, test } from 'claude-code/testing'

import { LOCK, plain } from './helpers'

const AGENT = { id: 'a1', type: 'subagent-switch:gemini-neon' }
const init = { event: 'init', conversation_id: 'c-1', init: { model: 'gemini-4-neon-xhigh' } }
const said = { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'hello' } }
const done = { event: 'result', result: { status: 'SUCCESS', response: 'hello' } }
const LINUX = { HOME: '/home/me', PATH: '/usr/bin:/bin' }
const WINDOWS = { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PATH: 'C:\\Windows;C:\\Tools' }

/** A computer: its environment variables, its files, and an agy that says `out`. */
function computer(on: any, { env = LINUX as Record<string, string>, files = {} as Record<string, string>, folders = {} as Record<string, string[]>, events = [init, said, done] as object[], rounds = [] as object[][], stderr = '', cwd = '/work', models = undefined as string[] | undefined, hasGuard = false } = {}) {
  const seen = { sent: undefined as any, argv: [] as string[], task: '', registered: [] as any[], toasts: [] as string[], store: new Map<string, unknown>([['mode', 'gemini']]), ran: [] as string[][] }
  on('env.get', (_: unknown, e: any) => ({ value: env[e.name] }))
  on('fs.exists', (_: unknown, e: any) => ({ value: plain(e.path) in files }))
  on('fs.read', (_: unknown, e: any) => {
    if (plain(e.path) in files) return { value: files[plain(e.path)] }
    if (plain(e.path).endsWith('/rules.md')) return { value: 'Use {default}.' }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: any) => ({ value: (folders[plain(e.path)] ?? []).map(name => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })) }))
  on('fs.ancestors', () => ({ value: [] }))
  on('store.get', (_: unknown, e: any) => ({ value: seen.store.get(e.key) }))
  on('store.set', (_: unknown, e: any) => (seen.store.set(e.key, e.value), { value: undefined }))
  on('store.delete', (_: unknown, e: any) => (seen.store.delete(e.key), { value: undefined }))
  on('store.keys', () => ({ value: [] }))
  on('clock.now', () => ({ value: 1000 }))
  on('agent.list', () => ({ value: [{ ...AGENT, cwd }] }))
  on('state.get', () => ({ value: { value: 'default', version: 1 } }))
  on('session.messages', () => ({ value: [] }))
  on('session.surfaces', () => ({ value: [] }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('tool.register', () => ({ value: undefined }))
  on('ui.toast', (_: unknown, e: any) => (seen.toasts.push(e.text), { value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('agent.register', (_: unknown, e: any) => (seen.registered.push(e), { value: undefined }))
  on('process.run', (_: unknown, e: any) => (seen.ran.push([...e.argv]), { value: { exitCode: e.argv[0] === 'setpriv' && !hasGuard ? 1 : 0, stdout: e.argv.includes('models') ? (models ?? []).map(id => `${id}\tName\n`).join('') : '', stderr: '' } }))
  on('tool.call', (_: unknown, e: any) => ((seen.sent = e), { result: {} }))
  on('agent.offer', () => ({ isOffered: true }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('process.spawn', async function* (_: unknown, e: any) {
    seen.argv = [...e.argv]
    seen.task = JSON.parse(e.input).message.content
    if (stderr) yield { stream: 'stderr', text: stderr }
    for (const event of rounds.shift() ?? events) yield { stream: 'stdout', text: `${JSON.stringify(event)}\n` }
    return { value: { code: 0 } }
  })
  return seen
}
async function step($: any, text: string) {
  await $.turn.start({ text, turnId: 't', agentId: AGENT.id })
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'gemini-4-neon-xhigh', messageCount: 1, agentId: AGENT.id })
  for (;;) {
    const { value, done } = await stream.next()
    if (done) return value
  }
}
const begin = ($: any) => $.session.start({ cwd: '/work', surface: null, isInteractive: false })

for (const [name, setup, found] of [
  ['the Linux and macOS installer', { files: { '/home/me/.local/bin/agy': '' } }, '/home/me/.local/bin/agy'],
  ['Homebrew', { files: { '/opt/homebrew/bin/agy': '' } }, '/opt/homebrew/bin/agy'],
  ['the PATH', { env: { ...LINUX, PATH: '/usr/bin:/my/tools/' }, files: { '/my/tools/agy': '' } }, '/my/tools/agy'],
  ['the Windows installer', { env: WINDOWS, files: { 'C:/Users/me/AppData/Local/agy/bin/agy.exe': '' } }, 'C:/Users/me/AppData/Local/agy/bin/agy.exe'],
  ['WinGet', { env: WINDOWS, folders: { 'C:/Users/me/AppData/Local/Microsoft/WinGet/Packages': ['Other.App_x', 'Google.AntigravityCLI_Microsoft.Winget.Source_8w'] }, files: { 'C:/Users/me/AppData/Local/Microsoft/WinGet/Packages/Google.AntigravityCLI_Microsoft.Winget.Source_8w/agy.exe': '' } }, 'C:/Users/me/AppData/Local/Microsoft/WinGet/Packages/Google.AntigravityCLI_Microsoft.Winget.Source_8w/agy.exe'],
  ['the Windows PATH', { env: WINDOWS, files: { 'C:/Tools/agy.exe': '' } }, 'C:/Tools/agy.exe'],
  ['a Windows PATH in quotes', { env: { ...WINDOWS, PATH: 'C:\\Windows;"C:\\Tools"' }, files: { 'C:/Tools/agy.exe': '' } }, 'C:/Tools/agy.exe'],
] as const) {
  test(`agy is found where ${name} puts it`, async ($, on) => {
    const seen = computer(on, setup as never)
    expect((await step($, 'hi')).answer).toMatch(/^hello/)
    expect(seen.argv[0]).toBe(found)
    expect(seen.argv).toContain('--input-format')
  })
}

for (const [system, env, path] of [['Linux', LINUX, '.:bin:/usr/bin'], ['Windows', WINDOWS, '.;tools;C:\\Windows']] as const) {
  test(`an agy in the opened project is never started: ${system}`, async ($, on) => {
    const name = system === 'Windows' ? 'agy.exe' : 'agy'
    computer(on, { env: { ...env, PATH: path }, files: { [`./${name}`]: '', [`bin/${name}`]: '', [`tools/${name}`]: '', [name]: '' } })
    expect((await step($, 'hi')).answer).toMatch(/isn't installed/)
  })
}

test('where Linux has a guard against leftovers of a crash, agy runs under it', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, hasGuard: true })
  await step($, 'hi')
  expect(seen.argv.slice(0, 5)).toEqual(['setpriv', '--pdeathsig', 'TERM', '--', '/home/me/.local/bin/agy'])
})

test('without agy, the agent says how to get it, and nothing goes to Claude', async ($, on) => {
  computer(on)
  expect((await step($, 'hi')).answer).toMatch(/^Gemini run failed: .*isn't installed.*antigravity\.google/)
})

test('without a sign-in, the agent says so at once instead of waiting', async ($, on) => {
  computer(on, { files: { '/home/me/.local/bin/agy': '' }, events: [], stderr: 'Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/...' })
  expect((await step($, 'hi')).answer).toMatch(/^Gemini run failed: .*isn't signed in/)
})

test('a task that begins with a slash is no command for agy', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' } })
  await step($, '/etc/hosts: what is in it?')
  expect(seen.task).toBe('/etc/hosts: what is in it?')
  expect(seen.argv).toContain('--disable-slash-commands')
})

test('when a model is gone, the plan is looked at again', async ($, on) => {
  const models = ['gemini-4-neon-high']
  const gone = { event: 'result', result: { status: 'ERROR', response: '', error: 'invalid model selection (--model "gemini-4-neon-xhigh")' } }
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, models, rounds: [[gone]] })
  on('clock.sleep', () => ({ value: undefined }))
  seen.store.set('models', { at: 900, ids: ['gemini-4-neon-xhigh'] })
  expect((await step($, 'hi')).answer).toMatch(/^hello/)
  expect(seen.argv).toContain('gemini-4-neon-high')
})

test('a long task goes in through standard input, not the command line', async ($, on) => {
  const seen = computer(on, { env: WINDOWS, files: { 'C:/Tools/agy.exe': '' }, cwd: 'C:\\work' })
  const long = `Zeile "1"\n${'ä'.repeat(60_000)}`
  await step($, long)
  expect(seen.task).toBe(long)
  expect(seen.argv.join(' ').length < 500).toBe(true)
})

test('the settings file changes the agents, their order and the default', async ($, on) => {
  const config = { agents: [{ name: 'quick', model: 'gemini-helium-low', use: 'Small things.' }, { name: 'gemini-neon', model: 'gemini-4-neon-high', use: 'Big things.' }], access: 'full' }
  const seen = computer(on, { files: { '/home/me/.claude/subagent-switch/config.json': JSON.stringify(config), '/home/me/.local/bin/agy': '' } })
  await begin($)
  expect(seen.registered.map(agent => [agent.name, agent.model])).toEqual([['quick', 'gemini-helium-low'], ['gemini-neon', 'gemini-4-neon-high']])
  await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'p' } as never)
  expect(seen.sent.subagent_type).toBe('subagent-switch:quick')
  await step($, 'hi')
  expect(seen.argv).toContain('gemini-4-neon-high')
  expect(seen.argv).toContain('--dangerously-skip-permissions')
})

test('full access is off by default, and a read-only task has its file tools locked even then', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.claude/subagent-switch/config.json': '{ "access": "full" }', '/home/me/.local/bin/agy': '' } })
  await step($, 'hi')
  expect(seen.argv).not.toContain('--dangerously-skip-permissions')
  await begin($)
  await step($, 'access: read-only\nlook')
  expect(seen.argv).toContain('--dangerously-skip-permissions')
  expect(seen.argv).toContain(LOCK)
})

for (const [mistake, says] of [['{ agents: }', /config\.json has a mistake/], ['{ "agents": [] }', /at least one agent/], ['{ "agents": [{ "name": "x", "model": "claude-opus-5" }] }', /starts with "gemini-"/], ['{ "access": "all" }', /"access" has to be/]] as const) {
  test(`a mistake in the settings file is reported, and the defaults apply: ${mistake}`, async ($, on) => {
    const seen = computer(on, { files: { '/home/me/.claude/subagent-switch/config.json': mistake } })
    await begin($)
    expect(seen.registered.map(agent => agent.name)).toEqual(['gemini-neon', 'gemini-helium', 'gemini-hydrogen', 'gemini-carbon'])
    const { text } = (await $.command.run({ command: 'subagents', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as never)) as any
    expect(text).toMatch(says)
  })
}

test("only models the person's Google plan has are offered, and the first of them is the default", async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, models: ['gemini-helium-medium', 'gemini-4-carbon-high'] })
  await begin($)
  for (let i = 0; i < 20 && !seen.store.has('models'); i++) await Promise.resolve()
  const offer = async (name: string) => (await $.agent.offer({ agent: `subagent-switch:${name}`, description: '', source: 'x', provider: { plugin: 'subagent-switch', tier: 'user' } } as never)).isOffered
  expect([await offer('gemini-neon'), await offer('gemini-helium'), await offer('gemini-hydrogen'), await offer('gemini-carbon')]).toEqual([false, true, false, true])
  await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'p' } as never)
  expect(seen.sent.subagent_type).toBe('subagent-switch:gemini-helium')
})

for (const [what, models, used] of [
  ['a lower effort', ['gemini-4-neon-low', 'gemini-4-neon-high'], 'gemini-4-neon-high'],
  ['other models', ['claude-opus-5-5-high', 'gemini-9-argon-medium'], 'gemini-9-argon-medium'],
] as const) {
  test(`a plan that offers only ${what} gets the closest there is`, async ($, on) => {
    const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, models: [...models] })
    await begin($)
    for (let i = 0; i < 20 && !seen.store.has('models'); i++) await Promise.resolve()
    await step($, 'hi')
    expect(seen.argv).toContain(used)
    await step($, 'effort: max\nhi')
    expect(seen.argv).toContain(used)
  })
}

test("a read-only task keeps the person's own rules for agy", async ($, on) => {
  const rules = { allow: ['command(npm test)'], deny: ['command(git push)'] }
  const files = { '/home/me/.local/bin/agy': '', '/home/me/.gemini/antigravity-cli/settings.json': JSON.stringify({ model: 'x', permissions: rules }) }
  const seen = computer(on, { files })
  await step($, 'access: read-only\nlook')
  expect(JSON.parse(seen.argv[seen.argv.indexOf('--settings') + 1]!)).toEqual({ permissions: { allow: ['command(npm test)'], deny: ['command(git push)', 'write_file(*)'] } })
  files['/home/me/.gemini/antigravity-cli/settings.json'] = '{ oops'
  expect((await step($, 'access: read-only\nlook')).answer).toMatch(/^Gemini run failed: agy's own settings can't be read/)
})

test('one risky command that agy refuses does not take the others away', async ($, on) => {
  const push = { event: 'step_update', step_update: { step_index: 1, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'git push --force' }, error: { message: 'denied' } } } }
  const refused = { event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command' }] } }
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, rounds: [[init, push, refused], [init, said, done]] })
  await $.turn.start({ text: 'push it', turnId: 't', agentId: AGENT.id } as never)
  for (const index of [0, 1]) {
    const stream = $.turn.step({ turnId: 't', index, model: 'gemini-4-neon-xhigh', messageCount: 1, agentId: AGENT.id } as never)
    while (!(await stream.next()).done);
  }
  expect(seen.task).toMatch(/refused that step\./)
  seen.store.delete(`agent:${AGENT.id}`)
  await step($, 'look')
  expect(seen.task).toBe('look')
  expect(seen.toasts).toEqual([])
})

test('where agy refuses commands, Gemini goes on without them, and the person is told once', async ($, on) => {
  const command = { event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'ls' } } } }
  const refused = { event: 'result', result: { status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] } }
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, rounds: [[init, command, refused], [init, said, done], [init, said, done]] })
  await $.turn.start({ text: 'look', turnId: 't', agentId: AGENT.id } as never)
  const next = async (index: number) => {
    const stream = $.turn.step({ turnId: 't', index, model: 'gemini-4-neon-xhigh', messageCount: 1, agentId: AGENT.id } as never)
    for (;;) {
      const { value, done } = await stream.next()
      if (done) return value as any
    }
  }
  expect((await next(0)).toolUses.length).toBe(1)
  const { answer } = await next(1)
  expect(seen.task).toMatch(/^agy can't ask anybody here, so it refuses: terminal commands\.[\s\S]*Continue the task/)
  expect(seen.argv).toContain('--conversation')
  expect(answer).toMatch(/^hello\n\nagy refused some steps[\s\S]*every command on this computer/)
  expect(seen.toasts.length).toBe(1)
  seen.store.delete(`agent:${AGENT.id}`)
  await step($, 'look again')
  expect(seen.task).toMatch(/refuses: terminal commands[\s\S]*look again$/)
  expect(seen.toasts.length).toBe(1)
})

test('a message that never reached Gemini goes along with the next one, whose options win', async ($, on) => {
  const usedUp = { event: 'result', result: { status: 'ERROR', response: '', error: 'Individual quota reached. Resets in 1h2m3s.' } }
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, events: [init, usedUp] })
  await step($, 'effort: low\npaint it red')
  await step($, 'access: read-only\njust look')
  expect(seen.task).toMatch(/read-only task[\s\S]*\n\npaint it red\n\njust look$/)
  expect(seen.argv).toContain('gemini-4-neon-low')
  expect(seen.argv.slice(-4)).toEqual(['--settings', LOCK, '--conversation', 'c-1'])
})
