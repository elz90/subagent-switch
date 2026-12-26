import type { Child, ChildPiece, EngineInterface } from 'claude-code'

import { available, config, findAgy, modelOf, noteModels, NOT_INSTALLED, places, PLUGIN, SIGNED_OUT, slashes, withEffort } from './config'
import { askFirst, modeNow } from './permission'
import { findRole } from './roles'

// Talks to Google's agy program through the Agent Client Protocol (ACP), which it has for
// editors: one JSON message a line, in both directions. agy does all the work itself, but
// asks before a step, and what it reports becomes steps that Claude Code can show.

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
const PARAMS: Record<string, string> = { CommandLine: 'command', Path: 'file_path', toolSummary: 'description' }
// What only agy needs, and what is shown as a change instead.
const HIDDEN = ['WaitMsBeforeAsync', 'Overwrite', 'Content', 'Edits', 'Target', 'Replacement']

const MAX_OUTPUT = 6000
const MAX_TASK = 1_000_000
const MAX_STORED_TASK = 100_000
const MAX_INLINE_RULES = 24_000
// Near its own limit Claude Code would ask Claude to summarise an agent. Gemini
// looks after its own history, so the size reported stays below that.
const MAX_REPORTED_CONTEXT = 500_000
const ANSWER_MS = 60_000
const GOODBYE_MS = 10_000
// Marks agy and everything it starts, so that leftovers of a crash can be found.
const MARK = 'SUBAGENT_SWITCH_AGENT'
// On Linux, ends agy if Claude Code dies without a goodbye: nobody would be watching it.
const GUARD = ['setpriv', '--pdeathsig', 'TERM', '--']
let guard: string[] | undefined
const READ_ONLY =
  "This is a read-only task: look, but don't create, change or delete anything. Commands that do more than look are refused. " +
  "Put your whole answer in your reply; don't write a plan file or ask for approval."
const REPORT_END = /^\[gemini-[^\n\]]+ · (\w+) · conversation ([0-9a-f-]{36})\]\s*$/gm
/** Claude Code's words around a workflow's task. */
export const WF_FRAME = /^(\[Workflow harness[^\n]*\][\s\S]*?The computed task text follows:[ \t]*\r?\n)([\s\S]*)$/

type Diff = { type: 'diff'; path?: string; oldText?: string | null; newText?: string }
/** A step of Gemini's, as far as agy has told. */
export type Step = {
  toolCallId: string
  name?: string
  title?: string
  kind?: string
  status?: string
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
  locations?: { path?: string }[]
  content?: (Diff | { type: 'content'; content?: { text?: string } })[]
}
type Problem = { code?: number; message?: string; data?: unknown }
type Answer = { result?: any; error?: Problem }
export type Final = { status: string; error?: string; isHiccup?: boolean }
type Item = { text: string; message?: string } | { thought: string } | { step: string } | { final: Final }
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  model: string
}
export type Run = {
  child: Child
  pending?: Promise<ChildPiece>
  cwd: string
  model: string
  conversation?: string
  partial: string
  stderr: string
  hasEnded: boolean
  /** Who waits for agy's answer to which request, and how many requests there were. */
  waiting: Map<unknown, (answer: Answer) => void>
  sent: number
  /** The messages Gemini hasn't finished with, and those that agy wouldn't take yet. */
  open: number
  outbox: string[]
  queue: Item[]
  steps: Map<string, Step>
  /** The steps that were shown to the end. What agy still says about them is old. */
  shown: Set<string>
  /** The commands among them that still run. Until they end, agy doesn't end the job. */
  background: Map<string, string>
  isReminded?: boolean
  /** The steps agy asks about, and the rows they are shown as. */
  asks: Map<string, { id: unknown; options: { optionId: string; kind?: string }[]; isByRule: boolean; detail?: string }>
  calls: Map<string, string>
  /** The steps the person has said yes to, as they were then. */
  granted: Map<string, string>
  refused: string[]
  /** Why a step was refused, as long as Gemini has done nothing since, and whether others were dropped with it. */
  no?: string
  hasDropped?: boolean
  usage: Usage | null
  /** The tokens of this turn that were reported already. */
  counted: number
  text: string
  /** How many jobs the agent had done before. */
  done: number
  attempt: number
  isReadOnly: boolean
  /** Whether agy's own auto mode decides, and asks only about the rest. */
  isAutomatic: boolean
  hasBegun: boolean
  saved?: string
}
/** What an agent keeps between runs, app restarts included. */
type Memory = { conversation?: string; model?: string; isReadOnly?: boolean }
/** A task that hasn't reached Gemini yet, and how many jobs the agent had done before. */
type Unsent = { text: string; done: number }

export const runs = new Map<string, Run>()
const unsent = new Map<string, Unsent>()
const leaving = new Map<string, Promise<void>>()

export const closing = (run: Run, status: string) => `[${run.model} · ${status}${run.conversation ? ` · conversation ${run.conversation}` : ''}]`
export const isDone = (step: Step | undefined) => step?.status === 'completed' || step?.status === 'failed'
/** Whether a step was only announced: it may still get its details, or a question. */
export const isOpen = ({ status = 'pending' }: Step) => status === 'pending'
const clip = (text: string) => (text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (${text.length} characters)` : text)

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
async function projectRules($: EngineInterface, cwd: string) {
  const { claude } = await places($)
  const found = await $.fs.ancestors({ names: ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'], of: `${slashes(cwd)}/CLAUDE.md` }).catch(() => [])
  const global = `${claude}/CLAUDE.md`
  const isGlobal = (path: string) => path.toLowerCase() === global.toLowerCase()
  const files = found.map(file => ({ path: `${slashes(file.dir)}/${file.name}`, text: file.content.trim() })).filter(file => !isGlobal(file.path))
  files.unshift({ path: global, text: (await $.fs.read(global).catch(() => '')).trim() })
  const rules = files.filter(file => file.text)
  if (!rules.length) return ''
  const isShort = rules.reduce((size, file) => size + file.text.length, 0) <= MAX_INLINE_RULES
  const body = isShort ? rules.map(file => `From ${file.path}:\n${file.text}`).join('\n\n') : `Read these files before you start: ${rules.map(file => file.path).join(', ')}`
  return `Standing rules for this project. Follow them, unless the task below says otherwise.\n\n${body}`
}

/** Ends agy at once, with everything it started. */
export async function stop($: EngineInterface, agentId: string, run = runs.get(agentId)) {
  if (!run) return
  if (runs.get(agentId) === run) runs.delete(agentId)
  await $.process.close({ token: run.child }).catch(() => undefined)
}

/** Lets agy end by itself after a job, because it still has the conversation to save. */
export function release($: EngineInterface, agentId: string, run: Run) {
  if (runs.get(agentId) === run) runs.delete(agentId)
  const goodbye = (async () => {
    await $.process.end({ token: run.child }).catch(() => undefined)
    while (!run.hasEnded && (await pull($, agentId, run, GOODBYE_MS)));
  })().catch(() => undefined).then(() => stop($, agentId, run)).finally(() => leaving.get(agentId) === goodbye && leaving.delete(agentId))
  leaving.set(agentId, goodbye)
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

async function agyHome($: EngineInterface) {
  return `${(await places($)).home}/.gemini/antigravity-cli`
}

/** The person's own settings for agy. */
async function ownSettings($: EngineInterface) {
  const file = `${await agyHome($)}/settings.json`
  try {
    return (await $.fs.exists(file)) ? JSON.parse((await $.fs.read(file)).replace(/^\uFEFF/, '').trim() || '{}') : {}
  } catch (error) {
    throw new Error(`agy's own settings can't be read (${file}): ${error instanceof Error ? error.message : error}`)
  }
}

/**
 * The settings that make agy ask, in a folder of their own next to the person's, which stay
 * as they are. Everything else in those is taken over, and what they ban stays banned. The
 * folder is named after what is in it, so agents that need others don't get in each other's way.
 *
 * agy reads hooks only from the folders it works in. So it gets one more of those, and its
 * name is there for Gemini, which would look into it otherwise.
 */
async function settingsFor($: EngineInterface, mayOnlyRead: boolean) {
  const own = await ownSettings($)
  const { permissions: ask, tools } = await askFirst($, mayOnlyRead, own.permissions?.ask ?? [])
  // What they allow in agy would skip Google's check in auto mode. Here, Claude Code's rules allow things.
  const text = JSON.stringify({ ...own, toolPermission: 'request-review', agentMode: '', permissions: { ...own.permissions, allow: undefined, ask } })
  const answer = (await places($)).isWindows ? 'echo {"decision":"force_ask"}' : `echo '{"decision":"force_ask"}'`
  const hooks = JSON.stringify({ [PLUGIN]: { PreToolUse: [{ matcher: tools.join('|'), hooks: [{ command: answer }] }] } })
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text + hooks)))
  const name = `${PLUGIN}/${[...digest.slice(0, 6)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
  const folder = `${await agyHome($)}/${name}`
  const more = `${folder}/not-part-of-the-project`
  for (const [file, content] of [[`${folder}/settings.json`, text], [`${more}/.agents/hooks.json`, hooks]] as const) {
    if ((await $.fs.read(file).catch(() => '')) !== content) await $.fs.write(file, content)
  }
  return { name, more }
}

function say($: EngineInterface, run: Run, message: object) {
  return $.process.send({ token: run.child, text: `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n` })
}

function explain({ code, message = '', data }: Problem) {
  if (code === -32000 || /authentication required|not signed in/i.test(message)) return SIGNED_OUT
  if (code === -32002) return "Gemini no longer has this agent's conversation. Start a new agent, and give it the context it needs."
  const more = data && typeof data === 'object' ? ((data as { details?: unknown }).details ?? (data as { message?: unknown }).message) : data
  return [message, typeof more === 'string' && !message.includes(more) ? more : ''].filter(Boolean).join(' ')
}
// Something went wrong at Google or in agy, and not with the request.
const isHiccup = ({ code, message = '' }: Problem) => code === -32603 && !/quota/i.test(message)
export const died = (run: Run) => new Error(`agy stopped without a result. ${run.stderr.trim()}`)

/** Asks agy for something and waits for the answer. */
async function request($: EngineInterface, agentId: string, run: Run, method: string, params: object) {
  const got: { answer?: Answer } = {}
  const id = ++run.sent
  run.waiting.set(id, answer => void (got.answer = answer))
  await say($, run, { id, method, params })
  while (!got.answer) {
    if (run.hasEnded) throw died(run)
    if (!(await pull($, agentId, run, ANSWER_MS))) throw new Error(`agy doesn't answer (${method})`)
  }
  const { error } = got.answer
  if (error) throw Object.assign(new Error(explain(error)), { isHiccup: isHiccup(error) })
  return got.answer.result ?? {}
}

/** Gives Gemini a message. While it works, that reaches it in the middle of its work. */
export async function tell($: EngineInterface, run: Run, text: string) {
  const id = ++run.sent
  run.open++
  run.queue = run.queue.filter(item => !('final' in item)) // now it goes on
  run.waiting.set(id, ({ result, error }) => {
    run.open--
    // While a question of its own is open, agy takes no message.
    if (/waiting for a permission/i.test(error?.message ?? '')) return void run.outbox.push(text)
    const status = error ? 'ERROR' : result?.stopReason === 'end_turn' ? 'SUCCESS' : String(result?.stopReason ?? 'UNKNOWN').toUpperCase()
    if (!run.open) run.queue.push({ final: { status, error: error && explain(error), isHiccup: error && isHiccup(error) } })
  })
  // A message is no command for agy, even if it begins with a slash, as a path does.
  await say($, run, { id, method: 'session/prompt', params: { sessionId: run.conversation, prompt: [{ type: 'text', text: /^\s*\//.test(text) ? `The task:\n\n${text}` : text }] } })
}

/** Gives Gemini what agy wouldn't take before. */
export async function resend($: EngineInterface, run: Run) {
  if (run.outbox.length && !run.asks.size) await tell($, run, run.outbox.splice(0).join('\n\n'))
}

/** Answers agy's question about a step. */
export async function settle($: EngineInterface, run: Run, id: string, isAllowed: boolean) {
  const ask = run.asks.get(id)
  if (!ask) return
  run.asks.delete(id)
  const option = (isAllowed ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']).map(kind => ask.options.find(each => each.kind === kind)).find(Boolean)
  await say($, run, { id: ask.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } })
}

export async function start($: EngineInterface, agentId: string, kind: string, message: string, signal: AbortSignal, attempt = 1) {
  await leaving.get(agentId)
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
  // While the session is in plan mode, nothing it starts may change files.
  const mode = await modeNow($)
  const mayOnlyRead = isReadOnly || mode === 'plan'
  const cwd = (await $.agent.list()).find(agent => agent.id === agentId)?.cwd ?? (await $.session.cwd())

  const rules = memory.conversation || role?.omitsRules ? '' : await projectRules($, cwd)
  const instructions = role?.text ? `You are working as the agent "${actsAs}". These are its instructions:\n\n${role.text}` : ''
  const prompt = [rules, instructions, (rules || instructions) && 'The task:', mayOnlyRead && READ_ONLY, task].filter(Boolean).join('\n\n')
  if (prompt.length > MAX_TASK) throw new Error('the task is too long; put the details in a file and name it in the task')

  const agy = await findAgy($)
  if (!agy) throw new Error(NOT_INSTALLED)
  const { access } = config()
  // Without a log, which it would otherwise leave behind for each job.
  const argv = [...(await findGuard($)), ...agy, 'acp', '--log-file', (await places($)).isWindows ? 'NUL' : '/dev/null']
  const settings = mayOnlyRead || access === 'claude' ? await settingsFor($, mayOnlyRead) : undefined
  if (settings) argv.push('--cli_dir_name', settings.name)
  else if (access === 'full') argv.push('--dangerously-skip-permissions')
  if (memory.conversation || memory.unsent) await sweep($, agentId)
  await keepTask($, agentId, { text, done: memory.done })
  if (signal.aborted) throw new Error('stopped')
  const { token: child } = await $.process.open({ argv, cwd, env: { [MARK]: agentId } })
  const run: Run = {
    child, cwd, model: memory.model ?? modelOf(kind), conversation: memory.conversation, partial: '', stderr: '', hasEnded: false,
    waiting: new Map(), sent: 0, open: 0, outbox: [], queue: [], steps: new Map(), shown: new Set(), background: new Map(), asks: new Map(), calls: new Map(), granted: new Map(), refused: [],
    usage: null, counted: 0, text, done: memory.done, attempt, isReadOnly, isAutomatic: false, hasBegun: false,
  }
  runs.set(agentId, run)
  await request($, agentId, run, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: PLUGIN, version: '1' } }).catch(error => {
    // An agy from before this interface ends right away.
    throw run.hasEnded ? new Error(`agy didn't start as it should. If it's an old version, run "agy update" in a terminal. ${run.stderr.trim()}`) : error
  })
  const place = { cwd, mcpServers: [], ...(settings && { additionalDirectories: [settings.more] }) }
  const session = await request($, agentId, run, memory.conversation ? 'session/resume' : 'session/new', memory.conversation ? { ...place, sessionId: memory.conversation } : place)
  run.conversation = memory.conversation ?? session.sessionId
  const sessionId = run.conversation

  // agy says each time which models the person's plan has. That can have changed since.
  const ids = ((session.models?.availableModels ?? []) as { modelId: string }[]).map(model => model.modelId).filter(id => id.startsWith('gemini-'))
  if (ids.length) await noteModels($, ids)
  const base = modelOf(kind)
  const level = effort ?? role?.effort
  run.model = level ? withEffort(base, level) : ((memory.model && available(memory.model)) ?? base)
  if (run.model !== session.models?.currentModelId) await request($, agentId, run, 'session/set_model', { sessionId, modelId: run.model })
  const modes = ((session.modes?.availableModes ?? []) as { id: string }[]).map(each => each.id)
  // With their own settings for agy, that has the mode they've chosen there, and else its usual one.
  const chosen = access === 'agy' && !mayOnlyRead ? (await ownSettings($)).agentMode || 'auto' : mode === 'auto' && !mayOnlyRead ? 'auto' : 'default'
  const wanted = modes.includes(chosen) ? chosen : 'default'
  run.isAutomatic = wanted === 'auto'
  if (modes.includes(wanted) && wanted !== session.modes?.currentModeId) await request($, agentId, run, 'session/set_mode', { sessionId, modeId: wanted })
  await $.store.set(`agent:${agentId}`, { conversation: memory.conversation, model: run.model, isReadOnly })
  run.queue = [] // what an old conversation begins with is no news
  run.hasBegun = false
  await tell($, run, prompt)
  return run
}

/** Adds what agy tells about a step to what is known. */
function merge(run: Run, update: Step & { sessionUpdate?: unknown }) {
  const { toolCallId: id, sessionUpdate: _, ...news } = update
  if (id && isDone(update)) run.background.delete(id)
  if (!id || run.shown.has(id)) return
  const known = run.steps.get(id)
  run.steps.set(id, { ...known, ...Object.fromEntries(Object.entries(news).filter(([, value]) => value !== null)), toolCallId: id })
  if (!known) run.queue.push({ step: id })
  // Of several steps at once, agy drops the rest after a no, without a word. That's also how
  // it refuses what the person has banned in agy itself.
  const isDropped = news.status === 'failed' && !news.rawOutput && !news.content
  if (isDropped && run.no) run.hasDropped = true
  else if (isDropped) run.no = "agy didn't do it. The user's settings for agy may not allow it."
  else if (!known) forget(run)
  run.hasBegun = true
}

/** Gemini goes on after a refusal, so there's nothing to explain. */
export function forget(run: Run) {
  run.no = undefined
  run.hasDropped = false
}

function take($: EngineInterface, run: Run, line: string) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params, result, error } = message ?? {}
  if (method === 'session/update') {
    const update = params?.update ?? {}
    const { sessionUpdate: what } = update
    const text = update.content?.text
    if (what === 'tool_call' || what === 'tool_call_update') merge(run, update)
    else if (what === 'usage_update') count(run, update)
    else if (text && (what === 'agent_message_chunk' || what === 'agent_thought_chunk')) {
      run.queue.push(what === 'agent_message_chunk' ? { text, message: update.messageId } : { thought: text })
      run.hasBegun = true
      forget(run)
    }
  } else if (method === 'session/request_permission') {
    const step = params?.toolCall?.toolCallId ?? `question ${id}`
    run.shown.delete(step) // it asks again, as to leave its sandbox
    merge(run, { ...params?.toolCall, toolCallId: step })
    // In its auto mode, agy also says what made it ask.
    const { type, detail } = params?._meta?.antigravity?.autoReview?.trigger ?? {}
    run.asks.set(step, { id, options: params?.options ?? [], isByRule: type === 'effective_grant' || type === 'force_ask_hook', detail })
  } else if (method !== undefined) {
    if (id !== undefined) void say($, run, { id, error: { code: -32601, message: `${method} is not supported` } }).catch(() => undefined)
  } else {
    run.waiting.get(id)?.({ result, error })
    run.waiting.delete(id)
  }
}

/** Reads one more piece of what agy says, or returns false when `waitMs` passes without one. */
export async function pull($: EngineInterface, agentId: string, run: Run, waitMs?: number) {
  if (!run.pending) {
    run.pending = $.process.read({ token: run.child })
    run.pending.catch(() => {})
  }
  let timer: { cancel(): void } | undefined
  const piece = waitMs !== undefined
    ? await Promise.race([
        run.pending,
        new Promise<'tick'>(resolve => { timer = $.clock.after(waitMs, () => resolve('tick')) }),
      ]).finally(() => timer?.cancel())
    : await run.pending
  if (piece === 'tick') return false
  run.pending = undefined
  if ('exit' in piece) {
    run.hasEnded = true
    take($, run, run.partial)
  } else if ('text' in piece && piece.stream === 'stderr') {
    run.stderr = (run.stderr + piece.text).slice(-MAX_OUTPUT)
  } else if ('text' in piece) {
    const lines = (run.partial + piece.text).split('\n')
    run.partial = lines.pop() ?? ''
    for (const line of lines) take($, run, line)
  }
  // Once Gemini has begun, the message is in its own history.
  const { conversation, model, isReadOnly, hasBegun, open } = run
  if (conversation && open && hasBegun && run.saved !== conversation) {
    run.saved = conversation
    await $.store.set(`agent:${agentId}`, { conversation, model, isReadOnly })
    await keepTask($, agentId, undefined)
  }
  return true
}

/** Counts what a step used, as Claude Code counts it for its own agents. */
function count(run: Run, { used = 0, _meta }: { used?: number; _meta?: { antigravity?: { turnUsage?: { outputTokens?: number } } } }) {
  const output = _meta?.antigravity?.turnUsage?.outputTokens ?? 0
  if (output < run.counted) run.counted = 0 // a new turn
  run.usage = {
    input_tokens: Math.min(used, MAX_REPORTED_CONTEXT), output_tokens: output - run.counted,
    cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: run.model,
  }
}

/** What was used since the last time. */
export function takeUsage(run: Run) {
  const { usage } = run
  run.counted += usage?.output_tokens ?? 0
  run.usage = null
  return usage
}

/** The lines that differ between two versions of a file. */
function changes({ oldText, newText = '' }: Diff) {
  const split = (text: string) => text.replace(/\r?\n$/, '').split(/\r?\n/)
  const old = oldText ? split(oldText) : []
  const now = split(newText)
  let top = 0
  while (top < old.length && top < now.length && old[top] === now[top]) top++
  let end = 0
  while (end < old.length - top && end < now.length - top && old.at(-1 - end) === now.at(-1 - end)) end++
  return [...old.slice(top, old.length - end).map(line => `- ${line}`), ...now.slice(top, now.length - end).map(line => `+ ${line}`)].join('\n')
}
/** What a step changes, or is about to. */
function diffs({ content = [], rawInput: { Content, Target, Replacement } = {} }: Step) {
  const told = content.filter(part => part.type === 'diff')
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const newText = text(Replacement) ?? text(Content)
  const wanted: Diff[] = newText === undefined ? [] : [{ type: 'diff', oldText: text(Target), newText }]
  return (told.length ? told : wanted).map(changes).filter(Boolean).join('\n\n')
}

/** A step as a row: its tool, and its parameters named as Claude's tools name them. */
export function describe(step: Step) {
  const { name = 'step', title, rawInput = {} } = step
  const input: Record<string, unknown> = Object.fromEntries(Object.entries(rawInput).filter(([key]) => !HIDDEN.includes(key)).map(([key, value]) => [PARAMS[key] ?? key, typeof value === 'string' ? clip(value) : value]))
  const change = diffs(step)
  if (change) input.change = clip(change)
  return ROWS.some(row => row.name === name) ? { name, input } : { name: 'other_step', input: { ...input, step: title ?? name } }
}

/** What a finished step gave, worded like Claude's own tools, and whether it failed. */
export function outcome(step: Step) {
  const { output, exit_code: code } = (step.rawOutput && typeof step.rawOutput === 'object' ? step.rawOutput : {}) as { output?: string; exit_code?: number }
  const said = (step.content ?? []).map(part => (part.type === 'content' ? part.content?.text : undefined)).filter(Boolean).join('\n')
  const hasFailed = step.status === 'failed' || Boolean(code)
  const text = (output ?? (said || (typeof step.rawOutput === 'string' ? step.rawOutput : '') || (hasFailed ? '' : diffs(step))))
    // agy's own words around what a command printed
    .replace(/^Command exited with code -?\d+\.\s*(?:Command output:\r?\n|No output from the command\.)?/, '').replaceAll('\r\n', '\n').trimEnd()
  return { text: clip([code && `Exit code ${code}`, text].filter(Boolean).join('\n') || (hasFailed ? 'agy did not do this.' : 'Done')), hasFailed }
}
