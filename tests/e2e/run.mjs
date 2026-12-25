// End-to-end tests: real Claude Code sessions with this mod, a scripted main Claude and
// a stand-in for agy. They need no account and cost nothing.
//   node tests/e2e/run.mjs [names of tests]
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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
  return { dir, home, cfg, work, env: { ...env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, E2E_DIR: dir } }
}

/** Starts Claude Code and sends the messages one after the other. */
async function chat(pc, messages, { mode = 'default', args = [], killAfter } = {}) {
  const child = spawn(CLAUDE, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text', '--permission-mode', mode, '--plugin-dir', ROOT, '--plugin-dir', join(HERE, 'player'), ...args], { cwd: pc.work, env: pc.env, stdio: ['pipe', 'pipe', 'pipe'] })
  const events = []
  let rest = ''
  let errors = ''
  let wake = () => {}
  child.stderr.on('data', data => (errors += data))
  child.stdout.on('data', data => {
    const lines = (rest + data).split('\n')
    rest = lines.pop()
    for (const line of lines) if (line.startsWith('{')) events.push(JSON.parse(line))
    wake()
  })
  let hasClosed = false
  const closed = new Promise(done => child.on('close', code => { hasClosed = true; done(code); wake() }))
  const limit = setTimeoutKill(child, 100_000)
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
  return { events, code, errors, results, session: events.find(event => event.session_id)?.session_id, said: events.filter(event => event.type === 'result').map(event => String(event.result)), notes: events.filter(event => event.subtype === 'task_notification') }
}
const setTimeoutKill = (child, ms) => setTimeout(() => child.kill('SIGKILL'), ms)

const agyRuns = pc => (existsSync(join(pc.dir, 'agy.jsonl')) ? readFileSync(join(pc.dir, 'agy.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [])
const files = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]))
const attachments = (pc, type) => files(join(pc.cfg, 'projects')).filter(file => file.endsWith('.jsonl') && !file.includes('subagents')).flatMap(file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).attachment)).filter(found => found?.type === type)
// Claude Code files a note twice: while it waits, without content, and when it is sent.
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
    check(agyRuns(pc)[1].task.split('RECALL').length === 2, 'the message did not arrive once', agyRuns(pc)[1].task)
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
  async 'where agy refuses commands, Gemini does the rest and the report says so'() {
    const pc = computer('refused')
    const { results } = await chat(pc, [ON, [[agent('COMMANDS first'), agent('COMMANDS second')]]])
    const reports = results.filter(text => /Done after 0 steps[\s\S]*agy refused some steps[\s\S]*terminal commands[\s\S]*SUCCESS/.test(text))
    const runs = agyRuns(pc)
    check(reports.length === 1 && /Done after 0 steps/.test(results.at(-1)), 'not done or not reported', results)
    // The first one goes on after the refusal, and the second one knows it from the start.
    check(runs.length === 3 && runs[1].conversation && /second/.test(runs[2].task) && /it refuses: terminal commands/.test(runs[2].task), 'wrong runs', runs)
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
    const told = notesToClaude(pc)
    check(told.length === 2 && /set subagents to Gemini[\s\S]*Hand it to Gemini/.test(told[0]) && /from Gemini to Claude/.test(told[1]), 'Claude was not told', told.map(text => text.slice(0, 200)))
  },
  async 'Claude gets the rules once per chat, a restart included, and again in an empty one'() {
    const pc = computer('rules')
    const { session } = await chat(pc, [ON, [[], [], []], 'go on'])
    check(notesToClaude(pc).length === 1, 'not once in a chat', notesToClaude(pc).length)
    await chat(pc, [[[], []], 'go on'], { args: ['--resume', session] })
    check(notesToClaude(pc).length === 1, 'again after a restart', notesToClaude(pc).length)
    await chat(pc, ['/clear', [[]]], { args: ['--resume', session] })
    check(notesToClaude(pc).length === 2, 'not after /clear', notesToClaude(pc).length)
  },
  async 'Claude gets the rules with a slash command as well'() {
    const pc = computer('command')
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
