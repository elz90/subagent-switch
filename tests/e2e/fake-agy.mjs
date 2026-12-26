// Stands in for Google's agy in the end-to-end tests: it speaks the same language (ACP),
// but starts no model. Words in the task steer it, such as STEPS=3 or CRASH.
import { execSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const args = process.argv.slice(2)
const MODELS = ['gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high']
if (args[0] === 'login') {
  console.log('Signed in as test@example.com (Google OAuth).')
  process.exit(0)
}
if (args[0] === 'models') {
  for (const id of MODELS) console.log(`${id}\tSome name`)
  process.exit(0)
}
if (args[0] === 'usage') {
  const bucket = (window, remaining_fraction, reset_time) => ({ window, remaining_fraction, reset_time })
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [bucket('weekly', 0.42, new Date(Date.now() + 3 * 86_400_000).toISOString())] }] } } }))
  process.exit(0)
}
if (!args.includes('acp')) {
  console.error('fake agy: only "agy acp" is played here')
  process.exit(2)
}

const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const own = flag('--cli_dir_name')
const { ask = [], deny = [] } = own ? JSON.parse(readFileSync(join(homedir(), '.gemini/antigravity-cli', own, 'settings.json'), 'utf8')).permissions : {}
const isFree = args.includes('--dangerously-skip-permissions')
const out = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const session = { id: undefined, resumed: undefined, model: MODELS[0], mode: 'default', cwd: process.cwd(), folders: [] }
const memory = () => join(process.env.E2E_DIR, `${session.id}.txt`)
const update = more => out({ method: 'session/update', params: { sessionId: session.id, update: more } })
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'step-1' })

let word
const todo = []
let prompts = []
let steered = []
let questions = 0
let steps = 0
const answers = new Map()
const background = []
const endBackground = () => background.splice(0).forEach(toolCallId => update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }))

/** A pattern as agy reads it, which can begin with flags. */
function pattern(text) {
  const [, flags = '', body = text] = /^\(\?([a-z]+)\)([\s\S]*)$/.exec(text) ?? []
  try { return new RegExp(`^(?:${body})$`, flags) } catch { return /^\b$/ }
}

/** Whether a rule is about a step. */
function covers(rule, action, target) {
  const [, kind, what] = /^(\w+)\(([\s\S]*)\)$/.exec(rule) ?? []
  if (kind !== action || what === '*') return kind === action
  // Like the real one: a pattern counts for the whole line. On Windows nothing else does, and
  // elsewhere the words of each command are also compared one by one from the start.
  const regex = what.startsWith('regex:') && what.slice(6)
  if (regex && pattern(regex).test(target)) return true
  if (process.platform === 'win32') return false
  return target.split(/\s*(?:;|&&|\|\|?|\n)\s*/).some(line => {
    const words = line.split(' ')
    return (regex || what).split(' ').every((word, i) => words[i] !== undefined && (regex ? pattern(word).test(words[i]) : word === words[i]))
  })
}

/** Whether agy may do something: by its rules, its mode, or because it's told so. */
async function mayDo(action, target, toolCall) {
  if (deny.includes(`${action}(*)`)) return false
  const rule = ask.find(rule => covers(rule, action, target))
  // In auto mode, commands run in a sandbox. Google's own check objects to those that leave it.
  if (isFree || !(rule || session.mode === 'default' || toolCall.rawInput.BypassSandbox)) return true
  return question(toolCall, rule ? { type: 'effective_grant', detail: rule } : { type: 'default_fallback' })
}

async function question(toolCall, trigger) {
  const id = `question-${++questions}`
  update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'pending' })
  const options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]
  out({ id, method: 'session/request_permission', params: { sessionId: session.id, toolCall: { ...toolCall, status: 'pending' }, options, ...(session.mode === 'auto' && { _meta: { antigravity: { autoReview: { decision: 'escalated', mode: 'auto', trigger } } } }) } })
  const result = await new Promise(resolve => answers.set(id, resolve))
  answers.delete(id)
  return result?.outcome?.optionId === 'allow'
}

/** Does several things at once: it asks about all of them before it begins with any. */
async function runTogether(commands) {
  const calls = commands.map(command => ({ toolCallId: `call_${++steps}`, name: 'run_command', kind: 'execute', title: command, rawInput: { CommandLine: command } }))
  for (const call of calls) update({ sessionUpdate: 'tool_call', ...call, status: 'pending' })
  const allowed = await Promise.all(calls.map(call => mayDo('command', call.title, call)))
  calls.forEach(({ toolCallId, title }, i) => {
    if (allowed[i]) appendFileSync(join(process.env.E2E_DIR, 'commands.txt'), `${title}\n`)
    update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed[i] ? 'completed' : 'failed' })
  })
}

/** Does a step. After a no, the real agy ends the job at once. */
async function run({ command, isUnboxed, isBackground }) {
  const toolCallId = `call_${++steps}`
  const toolCall = { toolCallId, name: 'run_command', kind: 'execute', title: command, rawInput: { CommandLine: command, WaitMsBeforeAsync: 1000, toolSummary: 'A step', ...(isUnboxed && { BypassSandbox: true }) } }
  update({ sessionUpdate: 'tool_call', ...toolCall, status: 'in_progress' })
  const isAllowed = await mayDo('command', command, toolCall)
  if (isAllowed) {
    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' })
    appendFileSync(join(process.env.E2E_DIR, 'commands.txt'), `${command}\n`)
  }
  if (isAllowed && isBackground) return void background.push(toolCallId) // it runs on
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: isAllowed ? 'completed' : 'failed', ...(isAllowed && { rawOutput: { output: `Command exited with code 0.\n\nCommand output:\ndid ${command}\r\n`, exit_code: 0 } }) })
  if (!isAllowed) throw NO
}
const NO = Symbol('no')

/** Whether a hook in one of the folders makes agy ask about a tool. */
const isHooked = tool =>
  session.folders.map(folder => join(folder, '.agents/hooks.json')).filter(file => existsSync(file)).flatMap(file => Object.values(JSON.parse(readFileSync(file, 'utf8'))).flatMap(({ PreToolUse }) => PreToolUse))
    .filter(({ matcher }) => new RegExp(`^(?:${matcher})$`).test(tool)).some(({ hooks }) => JSON.parse(execSync(hooks[0].command, { encoding: 'utf8' })).decision === 'force_ask')

/** Types into a program that is running, or searches the web. agy has no permission for either. */
async function useTool({ name, rawInput }) {
  const toolCallId = `call_${++steps}`
  const toolCall = { toolCallId, name, kind: name === 'search_web' ? 'search' : 'other', title: `Run ${name}`, rawInput }
  update({ sessionUpdate: 'tool_call', ...toolCall, status: 'in_progress' })
  const isAllowed = !isHooked(name) || (await question(toolCall, { type: 'force_ask_hook' }))
  if (isAllowed) appendFileSync(join(process.env.E2E_DIR, 'commands.txt'), `${name} ${rawInput.Input ?? rawInput.query}\n`)
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: isAllowed ? 'completed' : 'failed' })
  if (!isAllowed) throw NO
}

/** Reads or writes a file. */
async function open({ path, isChange }) {
  const toolCallId = `call_${++steps}`
  const Path = resolve(session.cwd, path)
  const [name, kind] = isChange ? ['write_file', 'edit'] : ['read_file', 'read']
  const toolCall = { toolCallId, name, kind, title: `File ${path}`, locations: [{ path: Path }], rawInput: { Path, ...(isChange && { Content: 'x' }) } }
  update({ sessionUpdate: 'tool_call', ...toolCall, status: 'in_progress' })
  const isAllowed = await mayDo(name, Path, toolCall)
  if (isAllowed) appendFileSync(join(process.env.E2E_DIR, 'commands.txt'), `${kind} ${path}\n`)
  update({ sessionUpdate: 'tool_call_update', toolCallId, status: isAllowed ? 'completed' : 'failed' })
  if (!isAllowed) throw NO
}

async function work(task) {
  const value = (name, otherwise) => new RegExp(`\\b${name}=(?:"([^"]*)"|(\\S+))`).exec(task)?.slice(1).find(Boolean) ?? otherwise
  const has = name => new RegExp(`\\b${name}\\b`).test(task)
  if (has('CRASH')) {
    console.error('fake agy crashed')
    process.exit(1)
  }
  if (has('SIGNED_OUT')) return { error: { code: -32000, message: 'Authentication required' } }
  const fails = Number(value('FAILS', 0))
  if (fails) {
    const file = join(process.env.E2E_DIR, 'fails')
    const before = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
    writeFileSync(file, String(before + 1))
    if (before < fails) return { error: { code: -32603, message: 'Internal error', data: { details: 'failed to start conversation' } } }
  }
  if (has('QUOTA')) return { error: { code: -32603, message: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h5m0s.' } }
  // Hearing why a step was refused is no new task.
  const count = Number(value('STEPS', /\b(?:RUN|BACKGROUND|READ|WRITE|TYPE|SEARCH)!?=/.test(task) || has('TOGETHER') || task.startsWith('Claude Code refused') ? 0 : 1))
  for (let i = 1; i <= count; i++) {
    await sleep(Number(value('WAIT', 0)) * 1000)
    await run({ command: `echo ${i}` })
  }
  // RUN="ls", or RUN=<<ls>> where quotes are in it, and RUN! for what has to leave the sandbox.
  todo.push(...[...task.matchAll(/\b(RUN|BACKGROUND|KILL|READ|WRITE|TYPE|SEARCH)(!?)=(?:"([^"]*)"|<<([\s\S]*?)>>)/g)].map(([, what, isUnboxed, plain, quoted]) => {
    const text = plain ?? quoted
    if (what === 'KILL') return { isKill: true }
    if (what === 'BACKGROUND') return { command: text, isBackground: true }
    if (what === 'TYPE') return { name: 'manage_task', rawInput: { Action: 'send_input', Input: text, TaskId: 'x/task-1' } }
    if (what === 'SEARCH') return { name: 'search_web', rawInput: { query: text } }
    return what === 'RUN' ? { command: text, isUnboxed } : { path: text, isChange: what === 'WRITE' }
  }))
  while (todo.length) await (todo[0].isKill ? endBackground : todo[0].name ? useTool : todo[0].path ? open : run)(todo.shift())
  if (has('TOGETHER')) await runTogether(value('TOGETHER').split('|'))
  if (has('LISTEN')) while (!steered.length) await sleep(50)
  let reply = `Done after ${count} steps`
  if (has('REMEMBER')) word = value('REMEMBER')
  if (has('RECALL')) reply = existsSync(memory()) ? `The word was ${readFileSync(memory(), 'utf8')}` : 'I know no word'
  if (has('ECHO')) reply = `${task.length} characters, ending in ${task.slice(-12)}`
  if (has('JSON')) {
    const file = join(process.env.E2E_DIR, 'json')
    reply = existsSync(file) ? '{"legs": 6}' : '{"legs": "six"}'
    writeFileSync(file, '')
  }
  if (has('RUNS_OUT')) reply = '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h5m37s.\n'
  if (steered.length) reply += `, and I heard: ${steered.splice(0).join(' / ')}`
  say(reply)
  update({ sessionUpdate: 'usage_update', used: 1000, size: 1_048_576, _meta: { antigravity: { turnUsage: { inputTokens: 1000, outputTokens: 10, cachedReadTokens: 0, totalTokens: 1010 } } } })
  return { result: { stopReason: 'end_turn' } }
}

const methods = {
  initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'Fake agy', version: '1.6.4' } }),
  'session/new': ({ cwd, additionalDirectories = [] }) => (Object.assign(session, { id: randomUUID(), cwd, folders: [cwd, ...additionalDirectories] }), { sessionId: session.id, ...offers() }),
  'session/resume': ({ sessionId, cwd, additionalDirectories = [] }) => (Object.assign(session, { id: sessionId, resumed: sessionId, cwd, folders: [cwd, ...additionalDirectories] }), offers()),
  'session/set_model': ({ modelId }) => ((session.model = modelId), {}),
  'session/set_mode': ({ modeId }) => ((session.mode = modeId), {}),
}
const offers = () => ({ models: { currentModelId: MODELS[0], availableModels: MODELS.map(modelId => ({ modelId, name: modelId })) }, modes: { currentModeId: 'default', availableModes: ['default', 'accept-edits', 'auto', 'plan'].map(id => ({ id, name: id })) } })

createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === undefined) return answers.get(id)?.(result)
  if (method !== 'session/prompt') return out(methods[method] ? { id, result: methods[method](params) } : { id, error: { code: -32601, message: 'Method not found' } })
  const task = params.prompt.map(part => part.text).join('\n')
  appendFileSync(join(process.env.E2E_DIR, 'agy.jsonl'), `${JSON.stringify({ pid: process.pid, model: session.model, mode: session.mode, ask, onlyReads: /This is a read-only task/.test(task), conversation: session.resumed, full: isFree, cwd: session.cwd, task })}\n`)
  // While a question is open, it takes no message.
  if (answers.size) return out({ id, error: { code: -32603, message: `Can't add this prompt to session ${session.id}: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again` } })
  prompts.push(id)
  // A prompt during the work steers it.
  if (prompts.length > 1) return steered.push(task)
  const attempt = text => work(text).catch(error => {
    if (error !== NO) throw error
    return { result: { stopReason: 'end_turn' } }
  })
  let answer = await attempt(task)
  // Like the real one, it doesn't end the job as long as a command is running.
  while (background.length) {
    while (!steered.length) await sleep(50)
    answer = await attempt(steered.splice(0).join('\n'))
  }
  for (const each of prompts.splice(0)) out({ id: each, ...answer })
}).on('close', async () => {
  // Like the real one, it saves the conversation only when it may end by itself.
  await sleep(300)
  if (word) writeFileSync(memory(), word)
  process.exit(0)
})
