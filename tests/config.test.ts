// Finding agy on every system, the settings file, and what happens while Gemini isn't set up.
import { expect, test } from 'claude-code/testing'

import { EVERYTHING, fakeAgy, plain, say } from './helpers'

const AGENT = { id: 'a1', type: 'subagent-switch:gemini-neon' }
const LINUX = { HOME: '/home/me', PATH: '/usr/bin:/bin' }
const WINDOWS = { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PATH: 'C:\\Windows;C:\\Tools' }

/** A computer: its environment variables, its files, and an agy. */
function computer(on: any, { env = LINUX as Record<string, string>, files = {} as Record<string, string>, folders = {} as Record<string, string[]>, cwd = '/work', models = undefined as string[] | undefined, hasGuard = false, ...agy } = {} as any) {
  const seen = Object.assign(fakeAgy(on, { ...(models && { models }), ...agy }), { call: undefined as any, registered: [] as any[], toasts: [] as string[], store: new Map<string, unknown>([['mode', 'gemini']]), ran: [] as string[][] })
  on('env.get', (_: unknown, e: any) => ({ value: env[e.name] }))
  on('fs.exists', (_: unknown, e: any) => ({ value: plain(e.path) in files }))
  on('fs.read', (_: unknown, e: any) => {
    if (plain(e.path) in files) return { value: files[plain(e.path)] }
    if (plain(e.path).endsWith('/rules.md')) return { value: 'Use {default}.' }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: any) => ({ value: (folders[plain(e.path)] ?? []).map((name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })) }))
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
  on('process.run', (_: unknown, e: any) => (seen.ran.push([...e.argv]), { value: { exitCode: e.argv[0] === 'setpriv' && !hasGuard ? 1 : 0, stdout: e.argv.includes('models') ? (models ?? []).map((id: string) => `${id}\tName\n`).join('') : '', stderr: '' } }))
  on('tool.call', (_: unknown, e: any) => ((seen.call = e), { result: {} }))
  on('agent.offer', () => ({ isOffered: true }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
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
    expect(seen.argv).toContain('acp')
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
  computer(on, { files: { '/home/me/.local/bin/agy': '' }, refuses: { 'session/new': { code: -32000, message: 'Authentication required' } } })
  expect((await step($, 'hi')).answer).toMatch(/^Gemini run failed: .*isn't signed in/)
})

test('a task that begins with a slash is no command for agy', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' } })
  await step($, '/etc/hosts: what is in it?')
  expect(seen.task).toBe('The task:\n\n/etc/hosts: what is in it?')
})

test('with another plan than before, the models of the new one are used at once', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, models: ['gemini-helium-high', 'gemini-4-neon-high'] })
  seen.store.set('models', { at: 900, ids: ['gemini-4-neon-xhigh'] })
  expect((await step($, 'hi')).answer).toMatch(/^hello\n\n\[gemini-4-neon-high · SUCCESS/)
  expect([seen.model, (seen.store.get('models') as any).ids]).toEqual(['gemini-4-neon-high', ['gemini-helium-high', 'gemini-4-neon-high']])
})

test('an agy from before this way of talking to it is named as the problem', async ($, on) => {
  computer(on, { files: { '/home/me/.local/bin/agy': '' }, isOld: true })
  expect((await step($, 'hi')).answer).toMatch(/^Gemini run failed: agy didn't start as it should\. .*agy update/)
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
  const seen = computer(on, { files: { '/home/me/.claude/subagent-switch/config.json': JSON.stringify(config), '/home/me/.local/bin/agy': '' }, models: ['gemini-helium-low', 'gemini-4-neon-high'] })
  await begin($)
  expect(seen.registered.map(agent => [agent.name, agent.model])).toEqual([['quick', 'gemini-helium-low'], ['gemini-neon', 'gemini-4-neon-high']])
  await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'p' } as never)
  expect(seen.call.subagent_type).toBe('subagent-switch:quick')
  await step($, 'hi')
  expect([seen.model, seen.argv.at(-1)]).toEqual(['gemini-4-neon-high', '--dangerously-skip-permissions'])
})

test('full access has to be chosen, and a read-only task has to ask even then', async ($, on) => {
  const seen = computer(on, { files: { '/home/me/.claude/subagent-switch/config.json': '{ "access": "full" }', '/home/me/.local/bin/agy': '' } })
  await step($, 'hi')
  expect(seen.argv).not.toContain('--dangerously-skip-permissions')
  await begin($)
  await step($, 'hi')
  expect([seen.argv.at(-1), seen.settings]).toEqual(['--dangerously-skip-permissions', undefined])
  await step($, 'access: read-only\nlook')
  expect(seen.argv).not.toContain('--dangerously-skip-permissions')
  expect(seen.settings.permissions).toEqual({ ask: EVERYTHING })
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
  expect(seen.call.subagent_type).toBe('subagent-switch:gemini-helium')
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
    expect(seen.model).toBe(used)
    await step($, 'effort: max\nhi')
    expect(seen.model).toBe(used)
  })
}

test("the person's own settings for agy are taken over", async ($, on) => {
  const rules = { allow: ['command(npm test)'], deny: ['command(git push)'] }
  const files = { '/home/me/.local/bin/agy': '', '/home/me/.gemini/antigravity-cli/settings.json': `\uFEFF${JSON.stringify({ model: 'x', toolPermission: 'always-proceed', agentMode: 'auto', permissions: rules })}` }
  const seen = computer(on, { files })
  await step($, 'access: read-only\nlook')
  // It has to ask, even if the person lets it do everything elsewhere. Their own file stays as it is.
  expect(seen.settings).toEqual({ model: 'x', toolPermission: 'request-review', agentMode: '', permissions: { ask: EVERYTHING, deny: ['command(git push)'] } })
  files['/home/me/.gemini/antigravity-cli/settings.json'] = '{ oops'
  expect((await step($, 'access: read-only\nlook')).answer).toMatch(/^Gemini run failed: agy's own settings can't be read/)
})

test('a message that never reached Gemini goes along with the next one, whose options win', async ($, on) => {
  const usedUp = { fail: { code: -32603, message: 'Individual quota reached. Resets in 1h2m3s.' } }
  const seen = computer(on, { files: { '/home/me/.local/bin/agy': '' }, usual: [usedUp] })
  await step($, 'effort: low\npaint it red')
  await step($, 'access: read-only\njust look')
  expect(seen.task).toMatch(/read-only task[\s\S]*\n\npaint it red\n\njust look$/)
  expect([seen.model, seen.settings.permissions.ask]).toEqual(['gemini-4-neon-low', EVERYTHING])
})
