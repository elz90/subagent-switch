// Stands in for Google's agy in the end-to-end tests: it speaks the same language, but
// starts no model. Words in the task steer it, such as STEPS=3 or CRASH.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const args = process.argv.slice(2)
if (args[0] === 'login') {
  console.log('Signed in as test@example.com (Google OAuth).')
  process.exit(0)
}
if (args[0] === 'models') {
  for (const id of ['gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-xhigh', 'gemini-4-carbon-high']) console.log(`${id}\tSome name`)
  process.exit(0)
}

const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
let input = ''
for await (const piece of process.stdin) input += piece
const task = JSON.parse(input.trim().split('\n')[0]).message.content
const word = (name, otherwise) => new RegExp(`\\b${name}=(\\S+)`).exec(task)?.[1] ?? otherwise
const has = name => new RegExp(`\\b${name}\\b`).test(task)
const out = event => process.stdout.write(`${JSON.stringify(event)}\n`)
const log = join(process.env.E2E_DIR, 'agy.jsonl')
appendFileSync(log, `${JSON.stringify({ pid: process.pid, model: flag('--model'), onlyReads: JSON.parse(flag('--settings') ?? '{}').permissions?.deny?.includes('write_file(*)') ?? false, conversation: flag('--conversation'), full: args.includes('--dangerously-skip-permissions'), cwd: process.cwd(), task })}\n`)

if (has('CRASH')) {
  console.error('fake agy crashed')
  process.exit(1)
}
if (has('SIGNED_OUT')) {
  console.error('Authentication required. Please visit the URL to log in:\n  https://example.com')
  await sleep(60_000)
}
const conversation = flag('--conversation') ?? randomUUID()
const fails = Number(word('FAILS', 0))
if (fails) {
  const file = join(process.env.E2E_DIR, 'fails')
  const before = existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0
  writeFileSync(file, String(before + 1))
  if (before < fails) {
    out({ event: 'result', result: { conversation_id: '', status: 'ERROR', response: '', error: 'failed to start conversation' } })
    process.exit(1)
  }
}
out({ event: 'init', conversation_id: conversation, init: { model: flag('--model'), cwd: process.cwd(), tools: [] } })
const step = update => out({ event: 'step_update', step_update: { conversation_id: conversation, ...update } })
step({ step_index: 0, state: 'DONE', step_type: 'user_input' })
if (has('QUOTA')) {
  out({ event: 'result', result: { conversation_id: conversation, status: 'ERROR', response: '', error: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h5m0s.' } })
  process.exit(1)
}
// As the real one does where nobody can be asked: the first command is refused, and that's the end of the job.
const isWithoutCommands = /it refuses: terminal commands/.test(task)
if (has('COMMANDS') && !isWithoutCommands) {
  step({ step_index: 1, step_type: 'tool', state: 'DONE', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'git log' } } })
  out({ event: 'result', result: { conversation_id: conversation, status: 'SUCCESS', response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] } })
  process.exit(0)
}
const steps = Number(word('STEPS', isWithoutCommands ? 0 : 1))
for (let i = 1; i <= steps; i++) {
  await sleep(Number(word('WAIT', 0)) * 1000)
  const tool = { step_index: i, step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: `step ${i}` } } }
  step({ ...tool, state: 'ACTIVE' })
  step({ ...tool, state: 'DONE', tool_info: { ...tool.tool_info, output: `Command exited with code 0.\nCommand output:\nresult ${i}\n` } })
}
const memory = join(process.env.E2E_DIR, `${conversation}.txt`)
let reply = `Done after ${steps} steps`
if (has('REMEMBER')) writeFileSync(memory, word('REMEMBER'))
if (has('RECALL')) reply = existsSync(memory) ? `The word was ${readFileSync(memory, 'utf8')}` : 'I know no word'
if (has('ECHO')) reply = `${task.length} characters, ending in ${task.slice(-12)}`
if (has('JSON')) {
  const file = join(process.env.E2E_DIR, 'json')
  reply = existsSync(file) ? '{"legs": 6}' : '{"legs": "six"}'
  writeFileSync(file, '')
}
step({ step_index: steps + 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: reply })
step({ step_index: steps + 1, state: 'DONE', step_type: 'agent_response', text_delta: '\n', usage: { input_tokens: 1000, output_tokens: 10, cache_read_tokens: 0 } })
out({ event: 'result', result: { conversation_id: conversation, status: 'SUCCESS', response: reply, usage: {} } })
