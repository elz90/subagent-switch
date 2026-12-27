// End-to-end tests: real Claude Code sessions with this mod, a scripted main Claude and
// a stand-in for agy. They need no account and cost nothing.
//   node tests/e2e/run.mjs [names of tests]
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(process.env.MOD_DIR ?? join(HERE, '../..'))
const isWindows = process.platform === 'win32'

/** The real program: on Windows, npm puts only a script on the PATH. */
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN
  const [command, args] = isWindows ? ['where', ['claude']] : ['sh', ['-c', 'command -v claude']]
  const found = execFileSync(command, args, { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean)
  if (!isWindows) return found[0]
  const exe = found.find(file => file.endsWith('.exe'))
  return exe ?? join(dirname(found[0]), 'node_modules/@anthropic-ai/claude-code/bin/claude.exe')
}
const CLAUDE = findClaude()
const base = realpathSync(mkdtempSync(join(process.env.E2E_BASE ?? tmpdir(), 'subagent-switch-')))

/** One computer of its own: home, settings and working folder. */
function computer(name, folder = 'work') {
  const dir = join(base, name)
  const home = join(dir, 'home')
  const cfg = join(home, '.claude')
  const work = join(dir, folder)
  mkdirSync(join(cfg, 'subagent-switch'), { recursive: true })
  mkdirSync(work, { recursive: true })
  writeFileSync(join(cfg, 'subagent-switch', 'config.json'), JSON.stringify({ agy: [process.execPath, join(HERE, 'fake-agy.mjs')] }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC)/i.test(key)))
  // Claude Code has no "Bypass permissions" for root, except where it's told that this is a container.
  const isRoot = process.getuid?.() === 0
  return { dir, home, cfg, work, env: { ...env, ...(isRoot && { IS_SANDBOX: '1' }), HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, E2E_DIR: dir } }
}

/**
 * Starts Claude Code and sends the messages one after the other. `person` answers its questions.
 * With `isApp` it starts as the desktop app does it, and else as a script does (`claude -p`).
 */
async function chat(pc, messages, { mode = 'default', args = [], killAfter, person, isApp } = {}) {
  const child = spawn(CLAUDE, [isApp ? '--await-initialize' : '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text', '--permission-mode', mode, '--plugin-dir', ROOT, '--plugin-dir', join(HERE, 'player'), ...(person ? ['--permission-prompt-tool', 'stdio'] : []), ...args], { cwd: pc.work, env: { ...pc.env, ...(isApp && { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }) }, stdio: ['pipe', 'pipe', 'pipe'] })
  const events = []
  let rest = ''
  let errors = ''
  let wake = () => {}
  child.stderr.on('data', data => (errors += data))
  child.stdout.on('data', data => {
    const lines = (rest + data).split('\n')
    rest = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('{')) continue
      const event = JSON.parse(line)
      if (event.request?.subtype === 'can_use_tool') answer(event)
      else events.push(event)
    }
    wake()
  })
  const asked = []
  function answer({ request_id, request: { tool_name, input } }) {
    asked.push(`${tool_name.split('__').at(-1)}: ${input.command ?? input.file_path?.replaceAll('\\', '/') ?? ''}`)
    const response = person(input) ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Not today' }
    child.stdin.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } })}\n`)
  }
  let hasClosed = false
  const closed = new Promise(done => child.on('close', code => { hasClosed = true; done(code); wake() }))
  const limit = setTimeoutKill(child, 100_000)
  if (isApp) {
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'hello', request: { subtype: 'initialize' } })}\n`)
    while (!hasClosed && !events.some(event => event.type === 'control_response')) await new Promise(done => (wake = done))
  }
  const send = text => child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`)
  for (const [i, message] of messages.entries()) {
    const before = events.filter(event => event.type === 'result').length
    send(typeof message === 'string' ? message : JSON.stringify(message))
    if (killAfter !== undefined && i === messages.length - 1) {
      await sleep(killAfter)
      child.kill('SIGKILL')
      break
    }
    while (!hasClosed && events.filter(event => event.type === 'result').length <= before) await new Promise(done => (wake = done))
  }
  if (killAfter === undefined) child.stdin.end()
  const code = await closed
  clearTimeout(limit)
  const results = events.filter(event => event.type === 'user' && !event.parent_tool_use_id).flatMap(event => (Array.isArray(event.message.content) ? event.message.content : [])).filter(block => block.type === 'tool_result').map(block => (typeof block.content === 'string' ? block.content : block.content.map(part => part.text).join('\n')))
  return { events, code, errors, results, asked, session: events.find(event => event.session_id)?.session_id, said: events.filter(event => event.type === 'result').map(event => String(event.result)), notes: events.filter(event => event.subtype === 'task_notification') }
}
const setTimeoutKill = (child, ms) => setTimeout(() => child.kill('SIGKILL'), ms)

const agyRuns = pc => (existsSync(join(pc.dir, 'agy.jsonl')) ? readFileSync(join(pc.dir, 'agy.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [])
const commands = pc => (existsSync(join(pc.dir, 'commands.txt')) ? readFileSync(join(pc.dir, 'commands.txt'), 'utf8').trim().split('\n') : [])
const settings = (pc, content) => writeFileSync(join(pc.cfg, 'settings.json'), JSON.stringify(content))
const files = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]))
const attachments = (pc, type) => files(join(pc.cfg, 'projects')).filter(file => file.endsWith('.jsonl') && !file.includes('subagents')).flatMap(file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).attachment)).filter(found => found?.type === type)
// Claude Code files a note twice: while it waits, without content, and when it is sent.
const ownRules = pc => writeFileSync(join(pc.cfg, 'subagent-switch', 'rules.md'), 'Hand over more.')
const notesToClaude = pc => attachments(pc, 'plugin_note').filter(note => note.content.length).map(note => JSON.stringify(note))
function isAlive(pid) {
  try { process.kill(pid, 0) } catch { return false }
  // In a container, a process that has ended can stay on the list as a zombie.
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')) } catch { return process.platform !== 'linux' }
}
const agent = (prompt, more = {}) => ({ tool: 'Agent', input: { subagent_type: 'general-purpose', description: 'test', prompt, run_in_background: false, ...more } })
const workflow = (body, name = 'test') => ({ tool: 'Workflow', input: { script: `export const meta = { name: '${name}', description: 'test' }\n${body}` } })
const NEON = 'subagent-switch:gemini-neon'
const ON = '/subagents gemini'

function check(condition, message, ...details) {
  if (!condition) throw new Error([message, ...details.map(detail => JSON.stringify(detail)?.slice(0, 900))].join('\n        '))
}

const tests = {
  async 'any subagent becomes Gemini'() {
    const pc = computer('basic')
    const { results, said } = await chat(pc, [ON, [[agent('STEPS=2', { subagent_type: 'Explore', model: 'haiku' })]]])
    check(/^Subagents are Gemini now/.test(said[0].replace(/^subagent-switch: /, '')), 'the command did not switch', said)
    check(results.some(text => /Done after 2 steps[\s\S]*gemini-4-neon-xhigh · SUCCESS/.test(text)), 'no report', results)
    const [run, ...others] = agyRuns(pc)
    check(others.length === 0 && run.model === 'gemini-4-neon-xhigh' && run.onlyReads && !run.full, 'agy was started wrongly', agyRuns(pc))
  },
  async 'a follow-up goes on in the same Gemini conversation'() {
    const pc = computer('memory')
    const { results, notes } = await chat(pc, [ON, [[agent('REMEMBER=mango'), { tool: 'SendMessage', input: { to: '$AGENT', summary: 'ask', message: 'RECALL' } }, { sleep: 5 }]]])
    check(notes.some(note => /The word was mango/.test(note.summary)), 'Gemini did not remember', notes.map(note => note.summary), results)
    check(agyRuns(pc)[1].task.split('RECALL').length === 2 && agyRuns(pc)[1].conversation, 'the message did not arrive once', agyRuns(pc)[1])
  },
  async 'a crash of agy is reported, and Claude never fills in'() {
    const pc = computer('crash')
    const { results } = await chat(pc, [ON, [[agent('CRASH')]]])
    check(results.some(text => /Gemini run failed: agy stopped without a result\. fake agy crashed/.test(text)), 'the crash was not reported', results)
  },
  async 'a start that Google turns away is tried again'() {
    const pc = computer('retry')
    const { results } = await chat(pc, [ON, [[agent('FAILS=2')]]])
    check(results.some(text => /Done after 1 steps/.test(text)) && agyRuns(pc).length === 3, 'not tried again', results, agyRuns(pc).length)
  },
  async "Gemini's used-up limit is reported at once"() {
    const pc = computer('quota')
    const { results } = await chat(pc, [ON, [[agent('QUOTA')]]])
    check(results.some(text => /quota reached[\s\S]*Resets in 2h5m/.test(text)) && agyRuns(pc).length === 1, 'not reported', results, agyRuns(pc).length)
  },
  async 'a limit that runs out in the middle of a job is no success'() {
    const pc = computer('runs-out')
    const { results } = await chat(pc, [ON, [[agent('STEPS=2 RUNS_OUT')]]])
    check(results.some(text => /quota reached[\s\S]*did not finish: its limit ran out[\s\S]* · UNFINISHED · conversation/.test(text)), 'it was called one', results)
  },
  async "Claude Code's rules decide what Gemini may do"() {
    const pc = computer('rules-apply')
    settings(pc, { permissions: { allow: ['Bash(npm test:*)'], deny: ['Bash(git push:*)'] } })
    const { results } = await chat(pc, [ON, [[agent('RUN="ls -la" RUN="npm test" RUN="git push origin" RUN="make all"')]]])
    check(commands(pc).join() === 'ls -la,npm test', 'the wrong commands ran', commands(pc))
    check(results.some(text => /Done after[\s\S]*steps of Gemini's were refused: git push origin \([^)]*denied[^)]*\); make all \(It needs the user's permission/.test(text)), 'the report does not say what was refused', results)
    check(agyRuns(pc).slice(1).every(run => /^Claude Code refused that step/.test(run.task)) && agyRuns(pc).length === 3, 'Gemini did not hear why', agyRuns(pc))
  },
  async 'where Claude would have to ask, the person is asked about Gemini as well'() {
    const pc = computer('person')
    const { results, asked } = await chat(pc, [ON, [[agent('RUN="make one" RUN="make two" RUN="ls"')]]], { person: input => /one/.test(input.command) })
    check(asked.join() === 'run_command: make one,run_command: make two', 'the wrong questions', asked)
    check(commands(pc).join() === 'make one,ls', 'the wrong commands ran', commands(pc))
    check(results.some(text => /make two \([^)]*Not today/.test(text)), "the person's answer is missing", results)
  },
  async 'in auto mode, a rule to ask first reaches the person, and a ban holds'() {
    const pc = computer('auto-rules')
    settings(pc, { permissions: { ask: ['Bash(make:*)'], deny: ['Bash(git push:*)'] } })
    const { asked } = await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt: 'RUN="touch a" RUN="make all" RUN="git push" RUN="touch b"' } }, { sleep: 5 }]]], { mode: 'auto', person: () => true, isApp: true })
    check(commands(pc).join() === 'touch a,make all,touch b' && asked.join() === 'run_command: make all', 'not by the rules', commands(pc), asked)
    check(agyRuns(pc)[0].mode === 'auto' && !agyRuns(pc)[0].ask.includes('command(*)'), 'agy was not in its auto mode, or asked about too much', agyRuns(pc)[0])
  },
  async 'in auto mode, Gemini changes only the project by itself'() {
    const pc = computer('auto-files')
    const outside = join(pc.dir, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, join(pc.work, 'link'), 'junction')
    const free = ['a.txt', 'new/folder/b.txt', '.github/ci.yml']
    const paths = [...free, '.git/hooks/pre-commit', 'link/c.txt', '../outside/d.txt']
    const { asked } = await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt: `${paths.map(path => `WRITE="${path}"`).join(' ')} READ="../outside/e.txt"` } }, { sleep: 5 }]]], { mode: 'auto', person: () => false, isApp: true })
    check(commands(pc).join() === [...free.map(path => `edit ${path}`), 'read ../outside/e.txt'].join(), 'the wrong files', commands(pc), asked)
    check(asked.length === 3 && ['/work/.git/hooks/pre-commit', '/work/link/c.txt', '/outside/d.txt'].every((path, i) => asked[i].endsWith(path)), 'the wrong questions', asked)
  },
  async 'in auto mode, Gemini deletes in the project by itself, but not all of it, and nothing leaves the sandbox'() {
    const pc = computer('auto-sandbox')
    settings(pc, { permissions: { deny: ['Read(./.env)'] } })
    const { asked } = await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt: 'RUN="rm a.txt" RUN="cat .env" RUN="rm -rf ." RUN!="curl x.com" RUN="echo done"' } }, { sleep: 5 }]]], { mode: 'auto', person: () => false, isApp: true })
    check(commands(pc).join() === 'rm a.txt,echo done' && asked.join() === 'run_command: rm -rf .', 'not as for Claude', commands(pc), asked)
  },
  async 'a server in the background holds nothing up, not even after a refusal'() {
    const pc = computer('background')
    settings(pc, { permissions: { deny: ['Bash(git push:*)'] } })
    const { results } = await chat(pc, [ON, [[agent('BACKGROUND="npm run dev" RUN="curl x.com" RUN="git push" RUN="ls" KILL="it"')]]], { person: () => true })
    check(commands(pc).join() === 'npm run dev,curl x.com,ls', 'not everything was done', commands(pc), results)
    check(results.some(text => /Done after[\s\S]*refused: git push/.test(text)), 'the report is missing', results)
  },
  async 'what Gemini types into a running program is judged as well, and so is a search where a rule is about it'() {
    const pc = computer('typing')
    const look = computer('typing-look')
    settings(pc, { permissions: { deny: ['Bash(git push:*)', 'WebSearch'] } })
    const [first, second] = await Promise.all([
      chat(pc, [ON, [[agent('TYPE="yes" TYPE="git push" TYPE="no" SEARCH="pears" RUN="ls"')]]], { person: input => /yes/.test(input.Input) }),
      chat(look, [ON, [[agent('TYPE="!make" SEARCH="pears" RUN="ls"', { subagent_type: 'Explore' })]]], { person: () => true }),
    ])
    check(commands(pc).join() === 'manage_task yes,ls' && first.asked.length === 2, 'not by the rules', commands(pc), first.asked)
    check(commands(look).join() === 'search_web pears,ls' && !second.asked.length, 'not by the rules in a read-only task', commands(look), second.asked)
  },
  async 'on Windows, a command is judged by what PowerShell makes of it'() {
    if (!isWindows) return
    const pc = computer('powershell')
    settings(pc, { permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(./.env)', 'Bash(git push:*)'] } })
    writeFileSync(join(pc.work, '.env'), 'KEY=1')
    const free = ['Get-ChildItem | Select-Object -First 3', 'npm.cmd test 2>$null', "Get-Content 'a b.txt'"]
    const banned = ['Get-Content .env', 'Get-Content -Path:.env', "cd src; gc ..\\.e'nv'", 'if ($true) { git push }']
    const open = ['echo "a\\"; Remove-Item x; echo \\"b"', 'Get-ChildItem Env:', 'Get-Content C:\\Windows\\win.ini', 'npm test; $x = 1']
    const { asked } = await chat(pc, [ON, [[agent([...free, ...banned, ...open].map(line => `RUN=<<${line}>>`).join(' '))]]], { person: () => false })
    check(commands(pc).join('\n') === free.join('\n') && asked.join('\n') === open.map(line => `run_command: ${line}`).join('\n'), 'the wrong commands', commands(pc), asked)
  },
  // The desktop app gives Claude both shells of Windows', and without Git there's only PowerShell.
  ...Object.fromEntries([['Bash', 'default'], ['both', 'default'], ['both', 'bypassPermissions'], ['both', 'plan'], ['both', 'auto'], ['PowerShell', 'default'], ['PowerShell', 'bypassPermissions']].map(([shells, mode]) => [
    `on Windows with ${shells === 'both' ? 'both shells' : `only ${shells}`}, a task that may only look can do that, and nothing else (${mode})`,
    async () => {
      if (!isWindows) return
      const pc = computer(`look-${shells}-${mode}`)
      pc.env.CLAUDE_CODE_USE_POWERSHELL_TOOL = shells === 'Bash' ? '0' : '1'
      settings(pc, { permissions: { deny: shells === 'PowerShell' ? ['Bash'] : [] }, skipDangerousModePermissionPrompt: true })
      // Claude Code itself asks about these in PowerShell, and here nobody answers.
      const unclear = ["cd src; Get-Content 'a b.txt'", "Select-String -Pattern 'a|b' *.md", "ls | Where-Object { $_.Length -gt 5 } | Sort-Object Length | Measure-Object"]
      const fine = [
        `Get-ChildItem -Path ${pc.work} -Recurse -File | Select-Object -ExpandProperty FullName`, `Get-ChildItem -Recurse -File ${pc.work} | Select-Object -ExpandProperty FullName`,
        `Get-ChildItem -Path ${pc.work} -Recurse -File | Select-Object FullName, Length | Format-Table -AutoSize`, 'git log --oneline | Select-Object -First 2',
        ...(shells === 'PowerShell' && mode === 'default' ? [] : unclear),
      ]
      const no = [
        "rg '--pre' 'evil.bat' x", `Get-Content "'$(calc)'"`, "Get-ChildItem # '\nRemove-Item x # '", 'Set-Content a.txt x', 'Get-ChildItem | Remove-Item', 'Get-ChildItem > a.txt',
        'ls | ForEach-Object { Remove-Item $_ }', 'ls | Where-Object { Remove-Item $_ }', `python -c "open('a','w')"`, 'sort.exe /O a.txt b.txt', 'expand a.cab b.txt',
      ]
      const all = lines => lines.map(line => `RUN=<<${line}>>`).join(' ')
      // After some refusals a job ends, so the forbidden ones are spread over several. And in some modes, Claude Code starts no agent without an account.
      const isPlayed = mode === 'default' || mode === 'bypassPermissions'
      const jobs = isPlayed ? [fine, no.slice(0, 4), no.slice(4, 8), no.slice(8)] : [[...fine, ...no.slice(3, 6)]]
      const turn = isPlayed ? jobs.map(lines => agent(all(lines), { subagent_type: 'Explore' })) : [{ spawn: { subagentType: NEON, description: 'test', prompt: `access: read-only\n${all(jobs[0])}` } }, { sleep: 14 }]
      const { asked, events, results } = await chat(pc, [ON, [turn]], { mode, ...(!isPlayed && { person: () => false, isApp: true }) })
      const has = events.find(event => event.subtype === 'init').tools.filter(name => /^(?:Bash|PowerShell)$/.test(name)).join()
      check(has === { Bash: 'Bash', both: 'Bash,PowerShell', PowerShell: 'PowerShell' }[shells], 'Claude has other shells', has)
      check(commands(pc).join('\n') === fine.join('\n') && !asked.length, 'the wrong looks', commands(pc), asked)
      const said = results.join(' ').replace(/\s+/g, ' ')
      const passed = isPlayed ? no.filter(line => !said.includes(`${line.replace(/\s+/g, ' ')} (This task may only look`)) : []
      check(!passed.length, 'not refused because the task may only look', passed)
    },
  ])),
  async "the rules for a workflow's name count"() {
    const start = async (name, person) => {
      const pc = computer(`named-${name}`)
      settings(pc, { permissions: { ask: ['Workflow(ship)'], deny: ['Workflow(deploy)'], allow: ['Workflow'] } })
      mkdirSync(join(pc.work, '.claude/workflows'), { recursive: true })
      writeFileSync(join(pc.work, `.claude/workflows/${name}.js`), `export const meta = { name: '${name}', description: 'test' }\nreturn await agent('STEPS=1')`)
      const { asked } = await chat(pc, [ON, [[{ tool: 'Workflow', input: { name } }, { sleep: 4 }]]], { person: () => person })
      return `${name}: asked ${asked.length}, ran ${agyRuns(pc).length}`
    }
    const found = await Promise.all([start('deploy', true), start('ship', true), start('ship2', true)])
    check(found.join() === 'deploy: asked 0, ran 0,ship: asked 1, ran 1,ship2: asked 0, ran 1', 'not by the rules', found)
  },
  async 'several steps at once are asked about one by one'() {
    const pc = computer('together')
    const { results, asked } = await chat(pc, [ON, [[agent('TOGETHER="ls|make one|make two|make three"')]]], { person: input => !/two/.test(input.command) })
    check(asked.length === 3 && commands(pc).join() === 'ls,make one,make three', 'not all were asked about, or the wrong ones ran', asked, commands(pc), results)
  },
  async 'in bypass mode nothing is asked, except where Claude would be'() {
    const pc = computer('bypass')
    settings(pc, { skipDangerousModePermissionPrompt: true, permissions: { deny: ['Bash(git push:*)'] } })
    const { asked } = await chat(pc, [ON, [[agent('RUN="make all" RUN="git push" RUN="rm -rf /"')]]], { mode: 'bypassPermissions', person: () => false })
    check(commands(pc).join() === 'make all' && asked.join() === 'run_command: rm -rf /', 'not as for Claude', commands(pc), asked)
  },
  async 'a read-only task gets only the commands that look'() {
    const pc = computer('look')
    settings(pc, { permissions: { allow: ['Bash(npm test:*)'] } })
    const { results } = await chat(pc, [ON, [[agent('RUN="git log | head" RUN="npm test" RUN="ls > list.txt"', { subagent_type: 'Explore' })]]])
    check(commands(pc).join() === 'git log | head', 'the wrong commands ran', commands(pc), results)
  },
  async 'a look outside the project is asked about where Claude would be, and where a rule says so'() {
    const outside = isWindows ? 'C:/Windows/win.ini' : '/etc/passwd'
    const look = async (name, mode, { read = false, rules = {} } = {}) => {
      const pc = computer(`outside-${name}`)
      settings(pc, { permissions: rules })
      writeFileSync(join(pc.work, 'a.txt'), 'a')
      const prompt = `${read ? 'access: read-only\n' : ''}RUN="cat a.txt" RUN="cat ${outside}"`
      const { asked } = await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt } }, { sleep: 4 }]]], { mode, person: () => true, isApp: true })
      return [asked.map(line => line.replace('run_command: cat ', '').replace(outside, 'outside')).join(), commands(pc).length]
    }
    const cases = [
      ['task', 'default', { read: true }, 'outside'],
      ['plan', 'plan', {}, 'outside'],
      ['auto', 'auto', {}, ''],
      ['auto-rule', 'auto', { rules: { ask: ['Read(./a.txt)'] } }, 'a.txt'],
    ]
    const found = await Promise.all(cases.map(([name, mode, more]) => look(name, mode, more)))
    cases.forEach(([name, , , expected], i) => check(found[i][0] === expected && found[i][1] === 2, `${name}: the wrong questions`, found[i]))
  },
  async 'a message reaches an agent in the middle of its work'() {
    const pc = computer('steer')
    const { notes } = await chat(pc, [ON, [[agent('STEPS=3 LISTEN', { run_in_background: true }), { tool: 'SendMessage', input: { to: '$AGENT', summary: 'more', message: 'and paint it blue' } }, { sleep: 5 }]]])
    const runs = agyRuns(pc)
    check(notes.some(note => /Done after 3 steps, and I heard: [\s\S]*paint it blue/.test(note.summary)), 'Gemini did not hear it', notes.map(note => note.summary), runs)
    check(new Set(runs.map(run => run.pid)).size === 1, 'it was interrupted', runs)
  },
  async 'a missing sign-in is reported at once'() {
    const pc = computer('signedout')
    const start = Date.now()
    const { results } = await chat(pc, [ON, [[agent('SIGNED_OUT')]]])
    check(results.some(text => /isn't signed in/.test(text)) && Date.now() - start < 30_000, 'not reported', results, Date.now() - start)
  },
  async 'a long task arrives whole'() {
    const pc = computer('long', 'my folder ä')
    const task = `ECHO ${'"Übergröße" & 50%\n'.repeat(4000)}THE LAST END`
    const { results } = await chat(pc, [ON, [[agent(task)]]])
    check(results.some(text => text.includes(`${task.length} characters, ending in THE LAST END`)), 'the task was changed', results, agyRuns(pc).map(run => run.task.length))
    check(agyRuns(pc)[0].cwd === pc.work, 'agy worked in another folder', agyRuns(pc)[0].cwd, pc.work)
  },
  async 'three hundred steps work'() {
    const pc = computer('many')
    const { results } = await chat(pc, [ON, [[agent('STEPS=300')]]])
    check(results.some(text => /Done after 300 steps/.test(text)), 'not finished', results)
  },
  async 'plan mode keeps Gemini from changing files'() {
    const pc = computer('plan')
    await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt: 'STEPS=1' } }, { sleep: 3 }]]], { mode: 'plan' })
    check(agyRuns(pc)[0]?.onlyReads, 'agy could change files', agyRuns(pc))
  },
  async 'in auto mode the report still arrives'() {
    const pc = computer('auto')
    const { notes } = await chat(pc, [ON, [[{ spawn: { subagentType: NEON, description: 'test', prompt: 'STEPS=1' } }, { sleep: 5 }]]], { mode: 'auto' })
    check(notes.some(note => note.handback === 'send'), 'the report was lost', notes)
    check(agyRuns(pc).length === 1, 'Gemini was started again for nothing', agyRuns(pc).length)
  },
  async 'a workflow runs on Gemini'() {
    const pc = computer('workflow')
    const script = workflow("const [a, b, c] = await parallel([() => agent('STEPS=1', { model: 'opus' }), () => agent('CRASH'), () => agent('JSON', { schema: { type: 'object', required: ['legs'], properties: { legs: { type: 'integer' } } } })])\nreturn { a, b, c }")
    const { notes, results } = await chat(pc, [ON, [[script, { sleep: 7 }]]], { args: ['--allowedTools', 'Workflow'] })
    const file = notes.at(-1)?.output_file
    const { result } = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    check(/Done after 1 steps$/.test(result?.a) && result.b === null && result.c?.legs === 6, 'wrong result', result, notes, results)
    check(agyRuns(pc).length === 4, 'the wrong answer was not asked for again', agyRuns(pc).length)
  },
  async "people's own agents and read-only skills keep their rules on Gemini"() {
    const pc = computer('roles')
    const put = (file, text) => {
      mkdirSync(dirname(join(pc.work, '.claude', file)), { recursive: true })
      writeFileSync(join(pc.work, '.claude', file), text)
    }
    put('agents/reviewer.md', '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: haiku\n---\nYou are a strict reviewer.\n')
    put('skills/look/SKILL.md', '---\nname: look\ndescription: Look around\ncontext: fork\nagent: Explore\n---\nSTEPS=1 look around')
    const script = workflow("return await agent('STEPS=1 from a workflow', { agentType: 'reviewer' })")
    await chat(pc, [ON, [[agent('STEPS=1 directly', { subagent_type: 'reviewer' }), { tool: 'Skill', input: { skill: 'look' } }, script, { sleep: 4 }]]], { args: ['--allowedTools', 'Workflow', 'Skill'] })
    const runs = agyRuns(pc)
    check(runs.length === 3 && runs.every(run => run.onlyReads), 'not all three only read', runs)
    const has = (word, isReviewer) => runs.some(run => run.task.includes(word) && run.task.includes('You are a strict reviewer.') === isReviewer)
    check(has('directly', true) && has('from a workflow', true) && has('look around', false), 'the instructions are missing', runs.map(run => run.task))
    const [offered] = attachments(pc, 'agent_listing_delta').slice(-1)
    check(offered.addedTypes.includes('reviewer') && !offered.addedTypes.includes('Explore'), 'wrong agents are offered', offered.addedTypes)
  },
  async 'the switch works in an open chat, both ways'() {
    const pc = computer('switch')
    const explore = agent('STEPS=1', { subagent_type: 'Explore' })
    const page = agent('What does https://example.com say?', { subagent_type: 'web-fetch' })
    const { results, said } = await chat(pc, [[[explore], [explore, page], [explore]], ON, 'go on', '/subagents claude', 'go on'])
    const [first, second, web, third] = results.filter(text => !/^result \d/.test(text))
    check(/Not logged in/.test(first), 'at first, subagents are not Claude', results)
    check(/Done after 1 steps/.test(second), 'after the switch, subagents are not Gemini', results)
    check(!/Done after|gemini-4/.test(web), 'Claude cannot open web pages any more', web)
    check(/Not logged in/.test(third), 'switched back, subagents are not Claude', results, said)
    const lists = attachments(pc, 'agent_listing_delta')
    check(lists.at(-2)?.addedTypes.includes(NEON) && lists.at(-2).removedTypes.includes('Explore'), 'Gemini was not offered', lists)
    check(lists.at(-1)?.addedTypes.includes('Explore') && lists.at(-1).removedTypes.includes(NEON), 'Claude was not offered again', lists)
    check(notesToClaude(pc).length === 0, 'Claude got instructions as well', notesToClaude(pc))
  },
  async 'Claude gets no instructions, and uses the agents all the same'() {
    const pc = computer('no-rules')
    const { results } = await chat(pc, [ON, [[agent('STEPS=1')]], '/subagents claude', 'go on'])
    check(notesToClaude(pc).length === 0 && results.some(text => /Done after 1 steps/.test(text)), 'it was told something, or no agent ran', notesToClaude(pc), results)
  },
  async "Claude gets the person's own rules once per chat, a restart included, and again in an empty one"() {
    const pc = computer('rules')
    ownRules(pc)
    const { session } = await chat(pc, [ON, [[], [], []], 'go on'])
    check(notesToClaude(pc).length === 1, 'not once in a chat', notesToClaude(pc).length)
    await chat(pc, [[[], []], 'go on'], { args: ['--resume', session] })
    check(notesToClaude(pc).length === 1, 'again after a restart', notesToClaude(pc).length)
    await chat(pc, ['/clear', [[]]], { args: ['--resume', session] })
    check(notesToClaude(pc).length === 2, 'not after /clear', notesToClaude(pc).length)
  },
  async "Claude gets the person's own rules with a slash command as well"() {
    const pc = computer('command')
    ownRules(pc)
    mkdirSync(join(pc.work, '.claude/commands'), { recursive: true })
    writeFileSync(join(pc.work, '.claude/commands/hello.md'), 'Say hello.')
    await chat(pc, [[[], [], []], ON, '/hello', 'go on'])
    const chatFile = files(join(pc.cfg, 'projects')).find(file => file.endsWith('.jsonl'))
    const rows = readFileSync(chatFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.type === 'assistant' || row.attachment?.content?.length)
    check(notesToClaude(pc).length === 1 && rows.findIndex(row => row.attachment?.type === 'plugin_note') < rows.findLastIndex(row => row.type === 'assistant') - 1, 'not told in time', rows.map(row => row.attachment?.type ?? row.type))
  },
  async 'stopping an agent stops Gemini'() {
    const pc = computer('stop')
    const { results } = await chat(pc, [ON, [[agent('STEPS=60 WAIT=1', { run_in_background: true }), { sleep: 4 }, { tool: 'TaskStop', input: { task_id: '$AGENT' } }, { sleep: 2 }]]])
    const [run] = agyRuns(pc)
    check(run && results.some(text => /Successfully stopped/.test(text)), 'not stopped', results)
    check(!isAlive(run.pid), 'Gemini is still running')
  },
  async 'what a crash of Claude Code leaves behind ends before the agent goes on'() {
    const pc = computer('orphan')
    const { session } = await chat(pc, [ON, [[agent('REMEMBER=kiwi STEPS=40 WAIT=1', { run_in_background: true }), { sleep: 60 }]]], { killAfter: 9000 })
    const [left] = agyRuns(pc)
    check(left, 'agy was not started')
    const id = files(join(pc.cfg, 'projects')).map(file => /agent-(\w+)\.jsonl$/.exec(file)?.[1]).find(Boolean)
    await chat(pc, [[[{ tool: 'SendMessage', input: { to: id, summary: 'go on', message: 'STEPS=1' } }, { sleep: 5 }]]], { args: ['--resume', session] })
    check(agyRuns(pc).length === 2 && agyRuns(pc)[1].conversation, 'the agent did not go on', agyRuns(pc))
    check(!isAlive(left.pid), 'the old agy is still working beside the new one')
  },
}

const wanted = process.argv.slice(2)
const queue = Object.entries(tests).filter(([name]) => !wanted.length || wanted.some(part => name.includes(part)))
let failed = 0
console.log(`Claude Code ${execFileSync(CLAUDE, ['--version'], { encoding: 'utf8' }).trim()} on ${process.platform}`)
async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next
    const start = Date.now()
    try {
      await run()
      console.log(`PASS  ${name}  (${Math.round((Date.now() - start) / 1000)}s)`)
    } catch (error) {
      failed++
      console.log(`FAIL  ${name}\n        ${error.message}`)
    }
  }
}
await Promise.all(Array.from({ length: Number(process.env.E2E_WORKERS ?? 3) }, worker))
if (failed && process.env.E2E_KEEP) console.log(`The sessions are in ${base}`)
else rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
