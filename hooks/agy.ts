import type { EngineInterface } from 'claude-code'

import { available, config, findAgy, modelOf, NOT_INSTALLED, places, PLUGIN, SIGNED_OUT, slashes, withEffort } from './config'
import { findRole } from './roles'

// Runs Google's agy program, one run for each task of a subagent, and turns what it
// reports into steps that Claude Code can show. agy does all the work itself.

/** The rows an agent's steps are shown as, titled like Claude's own tools. */
export const ROWS = [
  { name: 'run_command', title: 'Bash' },
  { name: 'read_file', title: 'Read' },
  { name: 'edit_file', title: 'Edit' },
  { name: 'write_file', title: 'Write' },
  { name: 'search_web', title: 'Web search' },
  { name: 'invoke_subagent', title: 'Agent' },
  { name: 'other_step', title: 'Step' },
]
const PARAMS: Record<string, string> = { CommandLine: 'command', Path: 'file_path' }

const MAX_OUTPUT = 6000
const MAX_TASK = 1_000_000
const MAX_STORED_TASK = 100_000
const MAX_INLINE_RULES = 24_000
const MAX_KEPT_FILE = 400_000
const KEPT_FILES = 20
// Near its own limit Claude Code would ask Claude to summarise an agent. Gemini
// looks after its own history, so the size reported stays below that.
const MAX_REPORTED_CONTEXT = 500_000
// Marks agy and everything it starts, so that leftovers of a crash can be found.
const MARK = 'SUBAGENT_SWITCH_AGENT'
// On Linux, ends agy if Claude Code dies without a goodbye: nobody would be watching it.
const GUARD = ['setpriv', '--pdeathsig', 'TERM', '--']
let guard: string[] | undefined
const READ_ONLY =
  "This is a read-only task: look, but don't create, change or delete anything, and don't run commands that do. " +
  "Put your whole answer in your reply; don't write a plan file or ask for approval."
const KINDS: Record<string, string> = { command: 'terminal commands', read_url: 'opening web pages', write_file: 'changing files' }
const REPORT_END = /^\[gemini-[^\n\]]+ · (\w+) · conversation ([0-9a-f-]{36})\]\s*$/gm
/** Claude Code's words around a workflow's task. */
export const WF_FRAME = /^(\[Workflow harness[^\n]*\][\s\S]*?The computed task text follows:[ \t]*\r?\n)([\s\S]*)$/

export type Step = {
  step_index: number
  state: string
  step_type: string
  text_delta?: string
  tool_name?: string
  tool_info?: { parameters?: Record<string, unknown>; output?: unknown; error?: unknown }
  subagent_info?: { subagents?: { role?: string; initial_prompt?: string }[] }
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_tokens?: number }
}
type Final = { status?: string; response?: string; error?: unknown; denied_actions?: { action?: string }[] }
type Item = { step: Step } | { final: Final }
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  model: string
}
export type Run = {
  output: ReturnType<EngineInterface['process']['spawn']>
  pending?: ReturnType<ReturnType<EngineInterface['process']['spawn']>['next']>
  model: string
  conversation?: string
  partial: string
  queue: Item[]
  hasEnded: boolean
  stderr: string
  shown: Set<number>
  calls: Map<string, number>
  files: Map<string, Promise<string | undefined>>
  before: Map<number, (Promise<string | undefined> | undefined)[]>
  usage: Usage | null
  cwd?: string
  text: string
  attempt: number
  isReadOnly: boolean
  hasBegun: boolean
  /** Whether the last thing it did was a step, and not an answer. */
  endsOnStep: boolean
  /** The last command it ran, or tried to. */
  command: string
  /** The kinds of steps that agy refused, and how often the job went on after that. */
  refused: Set<string>
  goOns: number
  saved?: string
}
/** What an agent keeps between runs, app restarts included. */
type Memory = { conversation?: string; model?: string; isReadOnly?: boolean }
/** A task that hasn't reached Gemini yet, and how many jobs the agent had done before. */
type Unsent = { text: string; done: number }

export const runs = new Map<string, Run>()
const unsent = new Map<string, Unsent>()
// Whether agy ran or refused commands in this session. Without Google's sandbox it refuses
// them all. Then the next agents are told right away, which saves them the attempt.
const commands = { haveRun: false, wereRefused: false }
export const areCommandsRefused = () => commands.wereRefused && !commands.haveRun
// Where agy refuses even one of these, it isn't the command's fault.
const HARMLESS = /^\s*(ls|dir|cat|type|pwd|echo|rg|grep|find|findstr|git (status|log|diff|show)|Get-ChildItem|Get-Content|Select-String)\b/i

/** Tells Gemini what it has to do without. In the background, agy can't ask anybody and refuses instead. */
export const without = (kinds: Iterable<string>) =>
  (areCommandsRefused() ? `agy can't ask anybody here, so it refuses: ${[...kinds].join(', ')}. Don't try that again` : "agy can't ask anybody here, so it refused that step. Don't try it again") +
  ", and don't try to get around it. Do what you can with your other tools, such as reading files by their path. End with your report, and say what you couldn't do."

export const closing = (run: Run, status: string) => `[${run.model} · ${status}${run.conversation ? ` · conversation ${run.conversation}` : ''}]`
export const isFinished = (step: Step) => !['ACTIVE', 'PENDING', 'WAITING', 'RUNNING'].includes(step.state)
export const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))
const clip = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (${text.length} characters)` : text)

function readText($: EngineInterface, path: string): Promise<string | undefined> {
  return $.fs.read(path).then(text => (text.length > MAX_KEPT_FILE ? undefined : text), () => undefined)
}

async function recall($: EngineInterface, agentId: string): Promise<Memory & { unsent?: string; done: number }> {
  const stored = ((await $.store.get(`agent:${agentId}`)) ?? {}) as Memory
  // Its last report ends with the id too, which outlives a quit that comes before the
  // store is written. And once another job is done, Gemini did get the task.
  const rows = await $.session.messages({ agentId })
  const reports = Array.isArray(rows) ? rows.filter(row => row.role === 'assistant').map(row => row.text) : []
  const ends = [...reports.join('\n').matchAll(REPORT_END)]
  const done = ends.filter(([, status]) => status === 'SUCCESS').length
  const waiting = unsent.get(agentId) ?? ((await $.store.get(`task:${agentId}`)) as Unsent | undefined)
  return { ...stored, conversation: stored.conversation ?? ends.at(-1)?.[2], done, unsent: waiting && waiting.done >= done ? waiting.text : undefined }
}

/** Keeps a task until Gemini has it. The store holds 4 MB for all chats, so a long one isn't kept beyond a restart. */
export async function keepTask($: EngineInterface, agentId: string, task: Unsent | undefined) {
  if (task) unsent.set(agentId, task)
  else unsent.delete(agentId)
  if (task && task.text.length <= MAX_STORED_TASK) await $.store.set(`task:${agentId}`, task)
  else await $.store.delete(`task:${agentId}`)
}

/** Whether there is anything an agent could go on with. */
export async function hasPast($: EngineInterface, agentId: string) {
  const { conversation, unsent } = await recall($, agentId)
  return Boolean(conversation || unsent)
}

/** Splits off the optional first lines `effort: …`, `access: read-only` and `acts-as: …`, inside a workflow frame too. */
export function readHeader(text: string) {
  const line = /^\s*(?:effort:\s*(low|medium|high|xhigh|max)|access:\s*(read-only)|acts-as:[ \t]*(\S[^\r\n]*?))[ \t]*(?:\r?\n|$)/i
  const framed = WF_FRAME.exec(text)
  let effort: string | undefined
  let isReadOnly = false
  let actsAs: string | undefined
  let body = framed?.[2] ?? text
  for (let found = line.exec(body); found; found = line.exec(body)) {
    effort ??= found[1]?.toLowerCase()
    isReadOnly ||= Boolean(found[2])
    actsAs ??= found[3]
    body = body.slice(found[0].length)
  }
  const rest = body.trim()
  return { effort, isReadOnly, actsAs, task: !rest ? '' : framed ? `${framed[1]}${body.replace(/^(?:[ \t]*\r?\n)+/, '')}`.trim() : rest }
}

/** The CLAUDE.md rules Claude's own agents get. agy reads only AGENTS.md and GEMINI.md itself. */
async function projectRules($: EngineInterface, cwd: string | undefined) {
  const { claude } = await places($)
  const base = slashes(cwd ?? (await $.session.cwd()))
  const found = await $.fs.ancestors({ names: ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'], of: `${base}/CLAUDE.md` }).catch(() => [])
  const global = `${claude}/CLAUDE.md`
  const isGlobal = (path: string) => path.toLowerCase() === global.toLowerCase()
  const files = found.map(file => ({ path: `${slashes(file.dir)}/${file.name}`, text: file.content.trim() })).filter(file => !isGlobal(file.path))
  files.unshift({ path: global, text: ((await readText($, global)) ?? '').trim() })
  const rules = files.filter(file => file.text)
  if (!rules.length) return ''
  const isShort = rules.reduce((size, file) => size + file.text.length, 0) <= MAX_INLINE_RULES
  const body = isShort ? rules.map(file => `From ${file.path}:\n${file.text}`).join('\n\n') : `Read these files before you start: ${rules.map(file => file.path).join(', ')}`
  return `Standing rules for this project. Follow them, unless the task below says otherwise.\n\n${body}`
}

export async function stop(agentId: string, run = runs.get(agentId)) {
  if (!run) return
  if (runs.get(agentId) === run) runs.delete(agentId)
  if (!run.hasEnded) await run.output.return?.(undefined as never).catch(() => {})
}

/** Ends what an earlier run of this agent left behind, which a crash of Claude Code can. */
async function sweep($: EngineInterface, agentId: string) {
  if ((await places($)).isWindows) return
  const script = `ps axeww -o pid=,command= 2>/dev/null | grep -E "${MARK}=$1( |\$)" | grep -vF "grep -E" | awk '{print $1}' | while read -r pid; do kill -KILL "$pid"; done`
  await $.process.run(['sh', '-c', script, 'sh', agentId]).catch(() => {})
}

/** The guard, where this computer has it. Not every Linux does, and some have a simpler one. */
async function findGuard($: EngineInterface) {
  guard ??= await $.process.run([...GUARD, 'true']).then(({ exitCode }) => (exitCode === 0 ? GUARD : []), () => [])
  return guard
}

/**
 * The settings that keep agy's file tools from writing. agy's own plan mode would do that
 * too, but it refuses every command as well, and without those Gemini can't even search a
 * folder. These settings replace the person's own rules, so those have to be in them.
 */
async function lockFiles($: EngineInterface) {
  const file = `${(await places($)).home}/.gemini/antigravity-cli/settings.json`
  let own
  try {
    own = (await $.fs.exists(file)) ? JSON.parse((await $.fs.read(file)).trim() || '{}') : undefined
  } catch (error) {
    throw new Error(`agy's own settings can't be read (${file}): ${error instanceof Error ? error.message : error}`)
  }
  const { deny = [], ...permissions } = own?.permissions ?? {}
  return JSON.stringify({ permissions: { ...permissions, deny: [...deny, 'write_file(*)'] } })
}

export async function start($: EngineInterface, agentId: string, kind: string, message: string, signal: AbortSignal, attempt = 1) {
  const memory = await recall($, agentId)
  // What never reached Gemini last time goes first, but the new message's options win.
  const asked = readHeader(message)
  const before = memory.unsent && memory.unsent !== message ? readHeader(memory.unsent) : undefined
  const actsAs = asked.actsAs ?? before?.actsAs
  const role = await findRole($, actsAs)
  const effort = asked.effort ?? before?.effort
  // Once a task may only read, nothing that is written to its agent changes that.
  const isReadOnly = asked.isReadOnly || before?.isReadOnly || role?.isReadOnly || memory.isReadOnly || false
  const task = [before?.task, asked.task].filter(Boolean).join('\n\n')
  if (!task) throw new Error('the task is empty')
  const text = [effort && `effort: ${effort}`, isReadOnly && 'access: read-only', actsAs && `acts-as: ${actsAs}`, task].filter(Boolean).join('\n')
  const base = modelOf(kind)
  const level = effort ?? role?.effort
  const model = level ? withEffort(base, level) : ((memory.model && available(memory.model)) ?? base)
  // While the session is in plan mode, nothing it starts may change files.
  const { value: mode } = await $.state.get({ plugin: 'engine', key: 'mode' })
  const mayOnlyRead = isReadOnly || mode === 'plan'
  const cwd = (await $.agent.list()).find(agent => agent.id === agentId)?.cwd ?? (await $.session.cwd().catch(() => undefined))

  const rules = memory.conversation || role?.omitsRules ? '' : await projectRules($, cwd)
  const isWithoutCommands = !memory.conversation && areCommandsRefused()
  const instructions = role?.text ? `You are working as the agent "${actsAs}". These are its instructions:\n\n${role.text}` : ''
  const prompt = [rules, instructions, (rules || instructions) && 'The task:', mayOnlyRead && READ_ONLY, isWithoutCommands && without([KINDS.command!]), task].filter(Boolean).join('\n\n')
  if (prompt.length > MAX_TASK) throw new Error('the task is too long; put the details in a file and name it in the task')

  const agy = await findAgy($)
  if (!agy) throw new Error(NOT_INSTALLED)
  // The task goes in through standard input: Windows allows only short command lines,
  // and other people on the computer could read it there.
  // It's a task, even if it begins with a slash, as a path does.
  const argv = [...(await findGuard($)), ...agy, '--disable-slash-commands', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model]
  if (config().access === 'full') argv.push('--dangerously-skip-permissions')
  if (mayOnlyRead) argv.push('--settings', await lockFiles($))
  if (memory.conversation) argv.push('--conversation', memory.conversation)
  if (memory.conversation || memory.unsent) await sweep($, agentId)
  await $.store.set(`agent:${agentId}`, { conversation: memory.conversation, model, isReadOnly })
  await keepTask($, agentId, { text, done: memory.done })
  if (signal.aborted) throw new Error('stopped')
  const run: Run = {
    output: $.process.spawn({ argv, cwd, env: { [MARK]: agentId }, input: `${JSON.stringify({ event: 'user', message: { content: prompt } })}\n` }),
    model, conversation: memory.conversation, partial: '', queue: [], hasEnded: false, stderr: '',
    shown: new Set(), calls: new Map(), files: new Map(), before: new Map(), usage: null,
    cwd, text, attempt, isReadOnly, hasBegun: false, endsOnStep: false, command: '', refused: new Set(), goOns: 0,
  }
  runs.set(agentId, run)
  return run
}

function pathOf(run: Run, step: Step) {
  const path = step.tool_info?.parameters?.Path
  if (typeof path !== 'string') return undefined
  return /^(?:[A-Za-z]:)?[\\/]/.test(path) || !run.cwd ? path : `${run.cwd}/${path}`
}

function keep(run: Run, path: string, text: Promise<string | undefined>) {
  run.files.delete(path)
  run.files.set(path, text)
  for (const oldest of run.files.keys()) if (run.files.size > KEPT_FILES) run.files.delete(oldest)
}

function take($: EngineInterface, run: Run, line: string) {
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (!event) return
  if (event.conversation_id) run.conversation = event.conversation_id
  if (event.init?.model) run.model = event.init.model
  if (event.step_update) {
    const step: Step = event.step_update
    if (step.step_type !== 'user_input') run.hasBegun = true
    run.endsOnStep = step.step_type === 'tool'
    if (step.tool_name === 'run_command') {
      run.command = String(step.tool_info?.parameters?.CommandLine ?? '')
      if (step.tool_info?.output !== undefined) commands.haveRun = true
    }
    const path = pathOf(run, step)
    if (path && !isFinished(step) && !run.before.has(step.step_index)) {
      // agy doesn't say what an edit changed, so keep the file as it is now, and
      // as it was last seen in case agy has already changed it.
      const now = readText($, path)
      run.before.set(step.step_index, [now, run.files.get(path)])
      keep(run, path, now)
    }
    run.queue.push({ step })
  }
  if (event.result) run.queue.push({ final: event.result })
}

/** Reads one more piece of agy's output into the queue, or returns false when `waitMs` passes without one. */
export async function pull($: EngineInterface, agentId: string, run: Run, waitMs?: number) {
  if (!run.pending) {
    run.pending = run.output.next()
    run.pending.catch(() => {})
  }
  let timer: { cancel(): void } | undefined
  const res = waitMs !== undefined
    ? await Promise.race([
        run.pending,
        new Promise<'tick'>(resolve => { timer = $.clock.after(waitMs, () => resolve('tick')) }),
      ]).finally(() => timer?.cancel())
    : await run.pending
  if (res === 'tick') return false
  run.pending = undefined
  const { value, done } = res
  if (done) {
    run.hasEnded = true
    take($, run, run.partial)
  } else if (value.stream === 'stderr') {
    run.stderr = (run.stderr + value.text).slice(-MAX_OUTPUT)
    // Without a sign-in, agy would wait a minute for one that nobody can see.
    if (!run.hasBegun && /authentication required|not signed in/i.test(run.stderr)) throw new Error(SIGNED_OUT)
  } else {
    const lines = (run.partial + value.text).split('\n')
    run.partial = lines.pop() ?? ''
    for (const line of lines) take($, run, line)
  }
  // Once Gemini has begun, the message is in its own history.
  const { conversation, model, isReadOnly, hasBegun } = run
  if (conversation && run.saved !== `${conversation} ${hasBegun}`) {
    run.saved = `${conversation} ${hasBegun}`
    await $.store.set(`agent:${agentId}`, { conversation, model, isReadOnly })
    if (hasBegun) await keepTask($, agentId, undefined)
  }
  return true
}

/** Notes what agy refused. True when that also ended the job, which agy does without an answer. */
export function noteRefusals(run: Run, { status, denied_actions = [] }: Final) {
  for (const { action = 'a step' } of denied_actions) run.refused.add(KINDS[action] ?? action)
  if (denied_actions.some(({ action }) => action === 'command') && HARMLESS.test(run.command)) commands.wereRefused = true
  return status === 'SUCCESS' && denied_actions.length > 0 && run.endsOnStep
}

/** What Claude is told about the steps that agy refused. */
export const refusals = (run: Run) =>
  run.refused.size
    ? `agy refused some steps, because in the background it can't ask anybody: ${[...run.refused].join(', ')}. Do what's missing yourself. ` +
      (areCommandsRefused() ? "It refuses every command on this computer, so Gemini can't search folders or run tests here: give it exact paths, or do such jobs yourself. " : '') +
      `Tell the user. They can allow more: the skill ${PLUGIN}:gemini-subagents explains how, under "access".`
    : ''

/** Counts what a step used, as Claude Code counts it for its own agents. */
export function count(run: Run, step: Step) {
  if (!step.usage) return
  const { input_tokens: input = 0, output_tokens: output = 0, cache_read_tokens: cached = 0 } = step.usage
  const input_tokens = Math.min(input, MAX_REPORTED_CONTEXT)
  run.usage = {
    input_tokens, output_tokens: output + (run.usage?.output_tokens ?? 0),
    cache_read_input_tokens: Math.min(cached, MAX_REPORTED_CONTEXT - input_tokens),
    cache_creation_input_tokens: 0, model: run.model,
  }
}

/** A step as a row: its tool, and its parameters named as Claude's tools name them. */
export function describe(step: Step) {
  if (step.step_type === 'subagent') {
    const { role, initial_prompt } = step.subagent_info?.subagents?.[0] ?? {}
    return { name: 'invoke_subagent', input: { description: role, prompt: clip(initial_prompt ?? '') } }
  }
  const name = step.tool_name ?? 'step'
  const input = Object.fromEntries(Object.entries(step.tool_info?.parameters ?? {}).map(([key, value]) => [PARAMS[key] ?? key, typeof value === 'string' ? clip(value) : value]))
  return ROWS.some(row => row.name === name) ? { name, input } : { name: 'other_step', input: { ...input, step: name } }
}

/** The lines that differ between two versions of a file. */
function changes(before: string | undefined, after: string) {
  const split = (text: string) => text.replace(/\r?\n$/, '').split(/\r?\n/)
  const old = before === undefined ? [] : split(before)
  const now = split(after)
  let top = 0
  while (top < old.length && top < now.length && old[top] === now[top]) top++
  let end = 0
  while (end < old.length - top && end < now.length - top && old.at(-1 - end) === now.at(-1 - end)) end++
  const lines = [...old.slice(top, old.length - end).map(l => `- ${l}`), ...now.slice(top, now.length - end).map(l => `+ ${l}`)]
  return lines.length ? `From line ${top + 1}:\n${lines.join('\n')}` : ''
}

/** What a finished step gave, worded like Claude's own tools, and whether it failed. */
export async function outcome($: EngineInterface, run: Run, step: Step) {
  const { output, error } = step.tool_info ?? {}
  // A command that agy refused can end like any other, only without a word.
  const isRefused = step.tool_name === 'run_command' && output === undefined && !error
  let hasFailed = /ERROR|FAIL|CANCEL/.test(step.state) || Boolean(error) || isRefused
  const why = error && typeof error === 'object' && 'message' in error ? error.message : error
  let text = isRefused ? 'agy did not run this command.' : [output, why].filter(part => part !== undefined && part !== null && part !== '').map(asText).join('\n')
  const command = /^Command exited with code (-?\d+)\.\s*(?:Command output:\r?\n)?([\s\S]*)$/.exec(text)
  if (command) {
    const [, code, printed = ''] = command
    text = printed.replaceAll('\r\n', '\n').trimEnd()
    if (code !== '0') {
      hasFailed = true
      text = `Exit code ${code}\n${text}`
    }
  }
  if (/^(edit|write)_file$/.test(step.tool_name ?? '') && !hasFailed) {
    const path = pathOf(run, step)
    const after = path && (await readText($, path))
    if (path && after !== undefined) {
      const versions = await Promise.all([...(run.before.get(step.step_index) ?? []), run.files.get(path)].filter(version => version !== undefined))
      const old = versions.findIndex(version => version !== after)
      if (old !== -1) text = changes(versions[old], after)
      keep(run, path, Promise.resolve(after))
    }
  }
  run.before.delete(step.step_index)
  return { text: clip(text || (hasFailed ? 'Failed' : 'Done')), hasFailed }
}
