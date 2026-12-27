import type { EngineInterface, Register } from 'claude-code'

import { closing, describe, died, forget, hasPast, isDone, isOpen, keepTask, outcome, pull, readHeader, release, resend, ROWS, runs, settle, start, stop, takeUsage, tell, WF_FRAME } from './agy'
import type { Run, Step, Usage } from './agy'
import { agents, config, defaultType, isKnown, isOurs, learnModels, loadConfig, places, PLUGIN, typeOf } from './config'
import { forPerson, judge, registerPermission, rulesNow } from './permission'
import { allRoles, findRole } from './roles'
import { modeOf, noteLimit, registerSwitch, startSwitch, SWITCHED_TO_CLAUDE, tellClaude } from './switch'
import { isWrapped, readWorkflow, unwrapWorkflow, wrapWorkflow } from './workflow'
import type { Mode } from '../types'

// With the switch on Gemini, Claude is the main agent and nothing else: every subagent
// is Gemini. Each of an agent's steps is answered here with what Google's agy program
// did, under the person's own Google sign-in. The agents' models are Gemini names,
// which Claude's API refuses, so if this mod fails, the step fails: Claude never fills
// in unnoticed. With the switch on Claude, this mod steps aside.

const toolName = (name: string) => `mcp__${PLUGIN}__${name}`
const ROW = /^mcp__subagent-switch__/
const NO_FORKS = () => `A fork is a copy of this Claude conversation, and only Gemini subagents run here. Use ${defaultType()} and put the context it needs in the prompt.`
const NO_BUILTIN_WORKFLOW = (name: string) =>
  `Cannot run workflow "${name}" by name because its script cannot be read and rewritten for Gemini. Write an inline workflow script (the script parameter) instead.`
const UNPREPARED_WORKFLOW = 'This workflow was not prepared for Gemini, as a nested or built-in one is not, and only Gemini agents run here. Put all its steps in one script and pass that inline.'
const NO_CONNECTIONS = (type: string) =>
  `${type} works with the user's connected tools (MCP), and only Gemini subagents run here, which don't have those. Do this yourself, or give ${defaultType()} the parts that don't need them.`
const LOST = 'Gemini run failed: the subagent-switch mod stopped answering. Send the agent a message to go on.'
const CONTINUE = 'You were interrupted. Continue the task where you left off.'
const HEARTBEAT_MS = 30_000
// After this long without a sign of life, Claude Code may end the agent.
const MAX_SILENCE_MS = 1_800_000
const START_ATTEMPTS = 3
const RETRY_MS = 1500
const TOGETHER_MS = 2000
const REMIND_MS = 60_000
const MAX_EXPLAINED = 10
const MAX_LISTED = 5
const KEPT_AGENTS = 2000
const KEPT_TASKS = 10

const tasks = new Map<string, string>()
const inbox = new Map<string, string[]>()
const kinds = new Map<string, string>()
// An agent or a workflow started in Claude mode finishes there, even after a switch.
const NATIVE = 'claude'
// The mode each workflow was started in, by the call that started it and by its run.
const workflows = new Map<string, Mode>()
// Many sessions have no tool for opening web pages, only this small agent that does it
// for Claude. So it's a tool more than a subagent, and stays Claude's own.
const PAGE_READER = 'web-fetch'
// The type Claude Code gave an agent that it started by itself, as for a skill with its own agent.
const standsFor = new Map<string, string>()
// In auto mode Claude Code reviews an agent's report before Claude gets it, and only
// a report sent through this tool counts. It says so in a note to the agent.
const HANDBACK = 'SubagentHandback'
const handsBack = new Set<string>()
const reports = new Map<string, { text: string; sent: number }>()
const KEPT_REPORTS = 50

const STILL_RUNNING = (commands: string[]) =>
  `Still running: ${commands.map(command => `\`${command.slice(0, 200)}\``).join(', ')}. If you're waiting for it, just go on waiting. If you don't need it any more, end it with manage_task, and then give your whole report again, because only your last message counts.`
const NOT_ALLOWED = (reason: string, hasDropped = false) =>
  `Claude Code refused that step: ${reason} Don't try to get around that. ${hasDropped ? "The steps you asked for together with it weren't done either, so ask for those again. " : ''}` +
  "Go on with the rest of the task, and say in your report what you couldn't do."
const NEEDS_PERSON = "It needs the user's permission."
// When the limit runs out in the middle of a job, that is all agy lets Gemini say, and it calls the job a success.
const RAN_OUT = /(?:^|\n)\W*(?:\w+ )?quota reached\.[^\n]*\bresets in (?:\d+[dhms] ?)+\W*$/i
const UNFINISHED =
  "Gemini did not finish: its limit ran out in the middle of the job. Whatever it has done or said so far is incomplete, so don't take the job as done. When the limit has reset, a message to this agent makes it go on where it stopped."
const HOW_TO_SWITCH = 'Until then, only the user can switch the subagents to Claude, with the "Subagents" button or /subagents claude.'

// How many messages the last request of the main conversation carried.
let mainMessages = 0

const newId = () => `toolu_${crypto.randomUUID().replaceAll('-', '')}`

async function heartbeatMs($: EngineInterface) {
  const ms = Number((await $.env.get('CLAUDE_ASYNC_AGENT_STALL_TIMEOUT_MS')) || NaN)
  return ms > 0 ? Math.min(HEARTBEAT_MS, Math.max(1000, Math.floor(ms / 3))) : HEARTBEAT_MS
}

/** The Gemini type that answers an agent, whatever model its request names; `fork` for a copy of the main conversation. */
async function kindOf($: EngineInterface, agentId: string) {
  const known = kinds.get(agentId)
  if (known) return known === NATIVE ? undefined : known
  const type = (await $.agent.list()).find(agent => agent.id === agentId)?.type
  // Listed nowhere: Claude Code's own upkeep of the main conversation, no agent.
  if (type === undefined) return undefined
  const isClaudes = type === PAGE_READER || (await modeOf($)) === 'claude'
  const kind = isOurs(type) ? type : isClaudes ? NATIVE : type === 'fork' ? type : defaultType()
  kinds.set(agentId, kind)
  if (kind !== NATIVE && kind !== type) standsFor.set(agentId, type)
  return kind === NATIVE ? undefined : kind
}

/**
 * What a request for any kind of agent becomes. A person's own agents take their
 * instructions along, and Claude's Explore and Plan can't change files, as always.
 */
async function asGemini($: EngineInterface, type: string | undefined, prompt: string) {
  if (isKnown(type)) return { type, prompt }
  const role = await findRole($, type)
  return { type: defaultType(), prompt: role ? `acts-as: ${type}\n${prompt}` : prompt, isolation: role?.isolation }
}

/** Whether the person's rules ban an agent by its name, which its stand-in doesn't have any more. */
async function isBanned($: EngineInterface, type: string) {
  const { deny = [] } = ((await $.settings.read({ key: 'permissions' }).catch(() => undefined)) ?? {}) as { deny?: string[] }
  const bans = (await rulesNow($))?.rules.filter(({ behavior }) => behavior === 'deny').map(({ rule }) => rule) ?? deny
  const pattern = (text: string) => new RegExp(`^${text.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i')
  return bans.some(rule => pattern(/^(?:Agent|Task)\((.+)\)$/.exec(rule)?.[1]?.trim() ?? '').test(type))
}

const readScript = async ($: EngineInterface, path: string) => $.fs.read(/^~[\\/]/.test(path) ? `${(await places($)).home}${path.slice(1)}` : path)
/** Whether a message is the agent's task itself, which arrives in two ways. */
const isTask = (agentId: string, text: string) => {
  const task = tasks.get(agentId)?.trim()
  return Boolean(task) && text.includes(task!)
}

/** Starts an agent's agy. Where Google turns that away before anything happened, trying again is safe. */
async function begin($: EngineInterface, agentId: string, kind: string, task: string, signal: AbortSignal, attempt = 1): Promise<Run> {
  try {
    return await start($, agentId, kind, task, signal, attempt)
  } catch (error) {
    await stop($, agentId)
    if (!(error as { isHiccup?: boolean }).isHiccup || attempt === START_ATTEMPTS || signal.aborted) throw error
    await $.clock.sleep(RETRY_MS, { signal })
    return begin($, agentId, kind, task, signal, attempt + 1)
  }
}

const hasFinished = (run: Run) => run.hasEnded || run.queue.some(item => 'final' in item)

/** Waits until agy asks about a step or is done with it. */
async function untilNews($: EngineInterface, agentId: string, run: Run, id: string) {
  while (!run.asks.has(id) && !isDone(run.steps.get(id)) && !hasFinished(run)) await pull($, agentId, run)
}

/** What a step is, apart from how agy runs it. */
const essence = (step: Step | undefined) => JSON.stringify({ ...step?.rawInput, BypassSandbox: undefined })

/** Lets agy do a step, and gives what came of it. */
async function follow($: EngineInterface, agentId: string, run: Run, id: string) {
  await settle($, run, id, true)
  while (!isDone(run.steps.get(id)) && !hasFinished(run)) {
    // It may ask again, as when a command has to leave Google's sandbox. A yes of the person's
    // counts for that too, as long as it's the same step.
    if (run.asks.has(id)) {
      const step = run.steps.get(id)!
      const verdict = run.granted.get(id) === essence(step) ? undefined : await judge($, run, step)
      if (verdict && verdict.decision !== 'allow') return refuse($, run, id, verdict.decision === 'deny' ? verdict.reason : undefined)
      await settle($, run, id, true)
    }
    // Some never end by themselves, as a server. Gemini goes on meanwhile, and then so does the
    // display. Of several steps at once, agy may also begin none before all its questions are
    // answered.
    const hasGoneOn = run.queue.some(item => 'thought' in item || 'text' in item)
    if (!hasGoneOn && (await pull($, agentId, run, run.asks.size ? TOGETHER_MS : undefined))) continue
    const step = run.steps.get(id)!
    run.steps.delete(id)
    run.shown.add(id)
    if (isOpen(step)) return { result: 'Allowed. It runs together with the next steps.' }
    if (!step.rawInput?.IsDaemon) run.background.set(id, String(step.rawInput?.CommandLine ?? step.title))
    run.isReminded = false
    return { result: 'Still running. Gemini goes on meanwhile.' }
  }
  const step = run.steps.get(id)
  run.steps.delete(id)
  run.shown.add(id)
  if (!step || !isDone(step)) return { result: '(Gemini reported no result for this step)' }
  const { text, hasFailed } = outcome(step)
  return hasFailed ? { deny: text } : { result: text }
}

/** Keeps agy from doing a step. agy then ends the job, and Gemini gets the reason when that has happened. */
async function refuse($: EngineInterface, run: Run, id: string, reason = NEEDS_PERSON) {
  const step = run.steps.get(id)
  const { command, file_path } = (step ? describe(step).input : {}) as { command?: string; file_path?: string }
  await settle($, run, id, false)
  run.steps.delete(id)
  run.shown.add(id)
  run.refused.push(`${(command ?? file_path ?? step?.title ?? 'a step').slice(0, 200)} (${reason})`)
  run.no = [run.no, reason].filter(Boolean).join(' ')
  return { deny: reason }
}

/** Tells Gemini why a step was refused. It can still do the rest. */
async function explainNo($: EngineInterface, run: Run) {
  const text = NOT_ALLOWED(run.no!, run.hasDropped)
  forget(run)
  await tell($, run, text)
}

/** What Claude is told about the steps that were refused. */
const refusals = ({ refused }: Run) =>
  refused.length
    ? `\n\nThese steps of Gemini's were refused: ${refused.slice(0, MAX_LISTED).join('; ')}${refused.length > MAX_LISTED ? `; and ${refused.length - MAX_LISTED} more` : ''}. Don't do them in a roundabout way. If one is needed, do it yourself, so that Claude Code's rules apply, or ask the user.`
    : ''

const hasEffort = (prompt: string) => /^\s*(?:access:[^\n]*\n\s*)?effort:/i.test(prompt)

export const register: Register = on => {
  registerSwitch(on)
  registerPermission(on, ROW)

  on('session.start', async ($, e, next) => {
    await loadConfig($)
    if ((await modeOf($)) === 'gemini') void learnModels($).catch(() => undefined)
    for (const { name, title } of ROWS) {
      await $.tool.register({
        name,
        title,
        // People read this when they're asked about a step. Claude itself never gets these tools.
        description: 'A Gemini subagent wants to do this. You are asked because Claude would have to ask you as well. "Don\'t ask again" counts for every step of this kind that Gemini takes in this project.',
        inputSchema: { type: 'object', additionalProperties: true },
      })
    }
    // What Claude can't know about them. The rest it knows, as for its own agents.
    const facts =
      ' Like all Gemini agents, it has file, shell and internet access, can watch videos and listen to recordings, and has none of your connected tools (MCP). Tasks go to Google, so leave out passwords and keys. ' +
      'Optional first lines of the prompt: "effort: low|medium|high|xhigh", and "access: read-only" for a task that only looks at files. It can\'t open web pages then.'
    for (const [i, { name, model, use }] of config().agents.entries()) {
      await $.agent.register({
        name,
        model,
        description: `${use} Runs on ${model}.${i ? '' : facts}`,
        prompt: `This agent is answered by Gemini through the ${PLUGIN} mod.`,
        tools: ROWS.map(row => toolName(row.name)),
        omitClaudeMd: true,
      })
    }
    await startSwitch($)
    const keys = await $.store.keys()
    const old = (start: string, kept: number) => keys.filter(key => key.startsWith(start)).slice(0, -kept)
    for (const key of [...old('agent:', KEPT_AGENTS), ...old('task:', KEPT_TASKS)]) await $.store.delete(key)
    return next(e)
  })

  // Any Claude subagent asked for becomes the default Gemini one, and a model
  // named for a Gemini one is dropped: it would hand the agent back to Claude.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if ((await modeOf($)) === 'claude') return isOurs(e.subagent_type) ? { deny: SWITCHED_TO_CLAUDE } : next(e)
    const wanted = isOurs(e.subagent_type) ? readHeader(e.prompt).actsAs : (e.subagent_type ?? 'general-purpose')
    const isBan = wanted !== undefined && (await isBanned($, wanted))
    if (isBan && isOurs(e.subagent_type)) return { deny: `The user's rules ban the agent "${wanted}".` }
    // Where the agent Claude asked for is banned, Claude Code says so.
    if (isBan || e.subagent_type === PAGE_READER) return next(e)
    if (e.subagent_type === 'fork') return { deny: NO_FORKS() }
    if ((await findRole($, e.subagent_type))?.needsConnections) return { deny: NO_CONNECTIONS(e.subagent_type!) }
    const { type, prompt, isolation } = await asGemini($, e.subagent_type, e.prompt)
    const needsEffort = e.effort !== undefined && !hasEffort(e.prompt)
    return next({
      ...e, subagent_type: type, prompt: needsEffort ? `effort: ${e.effort}\n${prompt}` : prompt, model: undefined, effort: undefined,
      // A remote agent is Claude in the cloud.
      isolation: e.isolation === 'remote' ? undefined : (e.isolation ?? isolation),
    })
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'The subagent-switch mod could not route this subagent.' }))

  on('agent.offer', async ($, e, next) => {
    if ((await modeOf($)) === 'claude') return isOurs(e.agent) ? { isOffered: false } : next(e)
    if (e.agent === PAGE_READER) return next(e)
    // Listed are the agents whose model the person has; any of theirs can go on.
    const isMine = e.agentId === undefined ? agents().some(agent => typeOf(agent) === e.agent) : isOurs(e.agent)
    // So are the person's own agents that can do their job on Gemini.
    const role = isOurs(e.agent) ? undefined : await findRole($, e.agent)
    return isMine || (role && !role.isBuiltIn && !role.needsConnections) ? next(e) : { isOffered: false }
  }).catch(($, e, next) => (next.called ? next(e) : { isOffered: isOurs(e.agent) }))

  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const mode = await modeOf($)
    workflows.set(e.tool_use_id, mode)
    if (mode === 'claude') {
      const script = e.script ?? (e.scriptPath ? await readScript($, e.scriptPath).catch(() => '') : '')
      return isWrapped(script) ? next({ ...e, script: unwrapWorkflow(script), scriptPath: undefined }) : next(e)
    }
    // The person's rules go by the workflow's name, which the prepared one doesn't have any more.
    const { name, script: inline, scriptPath, args } = e
    const { decision, rule } = await $.tool.check({ tool: 'Workflow', input: JSON.parse(JSON.stringify({ name, script: inline, scriptPath, args })) }).catch(() => ({ decision: 'ask', rule: undefined }))
    if (decision === 'deny') return next(e) // Claude Code says why
    if (decision === 'ask' && rule) forPerson.set(e.tool_use_id, { reason: `Your rule ${rule} says to ask first.`, isFirm: true })
    const isolated = [...(await allRoles($))].filter(([, role]) => role.isolation).map(([type]) => type)
    const prepared = async (script: string) => {
      const started = await next({ ...e, script: wrapWorkflow(script, isolated), scriptPath: undefined, name: undefined })
      forPerson.delete(e.tool_use_id)
      return started
    }
    if (e.scriptPath) {
      const script = await readScript($, e.scriptPath).catch((error: unknown) => error)
      if (typeof script === 'string') return prepared(script)
      return { deny: `Could not read workflow script "${e.scriptPath}": ${script instanceof Error ? script.message : String(script)}. Pass the script inline via the script parameter instead.` }
    }
    if (e.script !== undefined) return prepared(e.script)
    if (!e.name) return { deny: 'Workflow requires script, scriptPath, or name.' }
    const script = await readWorkflow($, e.name)
    return script === undefined ? { deny: NO_BUILTIN_WORKFLOW(e.name) } : prepared(script)
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'The subagent-switch mod could not prepare this workflow.' }))

  // The last door: whatever starts an agent, a command or another mod included.
  on('agent.spawn', async ($, e, next) => {
    // A workflow goes on in the mode it was started in, even after a switch.
    const mode = (e.workflow && (workflows.get(e.workflow.runId) ?? workflows.get(e.tool_use_id))) ?? (await modeOf($))
    if (e.workflow) workflows.set(e.workflow.runId, mode)
    if (!isOurs(e.subagentType) && (mode === 'claude' || e.subagentType === PAGE_READER)) {
      const started = await next(e)
      if (started && !('deny' in started) && started.agentId) kinds.set(started.agentId, NATIVE)
      return started
    }
    if (mode === 'claude') return { deny: SWITCHED_TO_CLAUDE }
    if (e.fork) return { deny: NO_FORKS() }
    if (e.workflow) {
      if (!isOurs(e.subagentType)) return { deny: UNPREPARED_WORKFLOW }
      const type = isKnown(e.subagentType) ? e.subagentType : defaultType()
      const started = await next({ ...e, model: config().agents.find(agent => typeOf(agent) === type)!.model })
      if (started && !('deny' in started) && started.agentId) kinds.set(started.agentId, type)
      return started
    }
    if (e.resume) return isOurs(e.subagentType) ? next(e) : { deny: `That was a Claude agent, and the user has switched subagents to Gemini. Start a new ${defaultType()} one, and give it the context it needs.` }
    const { type, prompt } = await asGemini($, e.subagentType, e.prompt)
    return next({ ...e, subagentType: type, prompt, model: undefined })
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'The subagent-switch mod could not check this subagent.' }))

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await stop($, e.agentId) // anything an interrupted start left behind
      if (e.text) tasks.set(e.agentId, e.text)
    }
    return next(e)
  })

  on('session.append', { door: 'note' }, ($, e, next) => {
    if (e.agentId !== undefined && e.origin.kind === 'engine' && e.message.content.some(block => 'text' in block && String(block.text).includes(`${HANDBACK}(`))) handsBack.add(e.agentId)
    return next(e)
  })

  // SendMessage to a running agent lands here, just before its next step, and so
  // may what the person types to it. An agent's first task is a prompt as well.
  on('session.append', { door: ['delivery', 'prompt'] }, async ($, e, next) => {
    const { agentId, message } = e
    if (agentId !== undefined && isOurs(await kindOf($, agentId))) {
      const text = message.content.map(block => ('text' in block ? String(block.text) : '')).join('\n').replace(/<\/?system-reminder[^>]*>/g, '').trim()
      if (text && !isTask(agentId, text)) inbox.set(agentId, [...(inbox.get(agentId) ?? []), text])
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const { agentId } = e
    let kind = agentId === undefined ? undefined : await kindOf($, agentId)
    if (agentId !== undefined && kind === undefined && kinds.get(agentId) !== NATIVE) {
      // A workflow's agents are listed nowhere, but their model or task gives them away.
      const mine = config().agents.find(agent => agent.model === e.model)
      const isWorkflow = WF_FRAME.test(tasks.get(agentId) ?? '') && (await modeOf($)) === 'gemini' && ![...workflows.values()].includes('claude')
      kind = mine ? typeOf(mine) : e.model.startsWith('gemini-') || isWorkflow ? defaultType() : undefined
      kinds.set(agentId, kind ?? NATIVE)
    }
    if (agentId === undefined) {
      // Fewer messages than before: the conversation was compacted in the middle of a turn.
      if (e.messageCount < mainMessages) await tellClaude($).catch(() => undefined)
      mainMessages = e.messageCount
    }
    if (agentId === undefined || kind === undefined) return yield* next(e)

    let answer = ''
    let block = -1
    let blockKind: 'thinking' | 'text' | undefined
    const blockFor = (k: 'thinking' | 'text') => (blockKind === k ? block : ((blockKind = k), ++block))
    const reply = (toolUses: { name: string; input: unknown }[], stopReason: 'end_turn' | 'tool_use', usage: Usage | null) => ({
      turnId: e.turnId, index: e.index, answer, toolUses, stopReason, usage,
    })
    const call = function* (id: string, name: string, input: unknown, usage: Usage | null) {
      blockKind = undefined
      const index = ++block
      yield { kind: 'tool' as const, index, id, name }
      yield { kind: 'input' as const, index, json: JSON.stringify(input) }
      yield { kind: 'stop' as const, stopReason: 'tool_use' as const, usage }
      return reply([{ name, input }], 'tool_use', usage)
    }
    const finish = function* (text: string, usage: Usage | null) {
      answer += text
      yield { kind: 'text' as const, index: blockFor('text'), text }
      const message = answer.trim()
      const mustSend = handsBack.has(agentId)
      reports.delete(agentId)
      if (!next.signal.aborted) reports.set(agentId, { text: message, sent: mustSend ? 1 : 0 }) // an interrupted job is not finished
      if (reports.size > KEPT_REPORTS) reports.delete([...reports.keys()][0]!)
      if (mustSend) return yield* call(newId(), HANDBACK, { message }, usage)
      yield { kind: 'stop' as const, stopReason: 'end_turn' as const, usage }
      return reply([], 'end_turn', usage)
    }

    let run = runs.get(agentId)
    const done = reports.get(agentId)
    if (done && !run && !inbox.has(agentId) && !tasks.has(agentId)) {
      // Gemini has finished, but its report did not get through: send that, don't start over.
      if (handsBack.has(agentId) && done.sent < 2) {
        done.sent++
        return yield* call(newId(), HANDBACK, { message: done.text }, null)
      }
      handsBack.delete(agentId)
      return yield* finish(done.text, null)
    }
    if (kind === 'fork') return yield* finish(NO_FORKS(), null)

    const onAbort = () => void stop($, agentId)
    next.signal.addEventListener('abort', onAbort)
    const beat = await heartbeatMs($)
    let silent = 0
    try {
      const news = inbox.get(agentId)?.join('\n\n')
      inbox.delete(agentId)
      let message: string | undefined
      if (run && news) {
        // It reaches Gemini in the middle of its work.
        await keepTask($, agentId, { text: [!run.hasBegun && run.text, news].filter(Boolean).join('\n\n'), done: run.done })
        await tell($, run, news)
      } else if (!run) {
        // With no task, the mod was reloaded mid-run: Gemini's own history has it.
        const first = tasks.get(agentId)
        const task = [first && (await asGemini($, standsFor.get(agentId), first)).prompt, news].filter(Boolean).join('\n\n')
        tasks.delete(agentId)
        if (!task && !(await hasPast($, agentId))) throw new Error('no task reached the agent')
        run = await begin($, agentId, kind, task || CONTINUE, next.signal)
      }

      for (;;) {
        if (next.signal.aborted) throw new Error('stopped')
        const [item] = run.queue
        const step = item && 'step' in item ? run.steps.get(item.step) : undefined
        if (!item || (step && isOpen(step) && !run.asks.has(step.toolCallId) && !hasFinished(run))) {
          if (run.hasEnded) throw died(run)
          await resend($, run)
          // As long as a command runs in the background, agy doesn't end the job, not even after
          // a refusal or with a report. So Gemini has to hear about both in the middle of it.
          const isHeldUp = run.background.size > 0 && !run.asks.size
          const waitMs = isHeldUp && run.no ? TOGETHER_MS : beat
          if (await pull($, agentId, run, waitMs)) {
            silent = 0
            continue
          }
          silent += waitMs
          if (isHeldUp && run.no) {
            if (run.refused.length <= MAX_EXPLAINED) await explainNo($, run)
            else run.queue.push({ final: { status: 'SUCCESS' } })
          } else if (isHeldUp && silent >= REMIND_MS && !run.isReminded) {
            run.isReminded = true
            await tell($, run, STILL_RUNNING([...run.background.values()]))
          }
          // While Gemini thinks without a word, small signs of life keep Claude Code patient.
          if (silent < MAX_SILENCE_MS) yield blockKind === 'text' ? { kind: 'text', index: block, text: '' } : { kind: 'thinking', index: blockFor('thinking'), text: '' }
          continue
        }
        run.queue.shift()
        if ('text' in item) {
          const text = answer && item.message !== message ? `\n\n${item.text}` : item.text
          message = item.message
          answer += text
          yield { kind: 'text', index: blockFor('text'), text }
        } else if ('thought' in item) {
          yield { kind: 'thinking', index: blockFor('thinking'), text: item.thought }
        } else if (step) {
          const { name, input } = describe(step)
          const id = newId()
          run.calls.set(id, step.toolCallId)
          return yield* call(id, toolName(name), input, takeUsage(run))
        } else if ('final' in item) {
          const { status, error, isHiccup } = item.final
          if (isHiccup && !run.hasBegun && run.attempt < START_ATTEMPTS) {
            // Google turned it away before it did anything, so asking again is safe.
            const { text, attempt } = run
            await stop($, agentId, run)
            await $.clock.sleep(RETRY_MS, { signal: next.signal })
            run = await begin($, agentId, kind, text, next.signal, attempt + 1)
            continue
          }
          const limit = status === 'SUCCESS' ? RAN_OUT.exec(answer)?.[0] : undefined
          if (run.no && status !== 'ERROR' && !limit && run.refused.length <= MAX_EXPLAINED) {
            // The job ended with the refusal.
            await explainNo($, run)
            continue
          }
          if (status === 'SUCCESS') await keepTask($, agentId, undefined)
          const problem = limit ? `\n\n${UNFINISHED} ${HOW_TO_SWITCH}` : status === 'SUCCESS' ? (answer.trim() ? '' : 'Gemini finished without a word.') : `\n\nGemini did not finish: ${status}. ${error ?? run.stderr.trim()}${/quota reached/i.test(error ?? '') ? ` ${HOW_TO_SWITCH}` : ''}`
          release($, agentId, run)
          await noteLimit($, limit ?? (status === 'SUCCESS' ? '' : problem)).catch(() => undefined)
          return yield* finish(`${problem}${refusals(run)}\n\n${closing(run, limit ? 'UNFINISHED' : status)}`, takeUsage(run))
        }
      }
    } catch (error) {
      await stop($, agentId, run)
      return yield* finish(`${answer ? '\n\n' : ''}Gemini run failed: ${error instanceof Error ? error.message : String(error)}${run ? `\n\n${closing(run, 'FAILED')}` : ''}`, null)
    } finally {
      next.signal.removeEventListener('abort', onAbort)
    }
  }).catch(async function* ($, e, next) {
    // Without this, a step this mod failed to answer would go to Claude.
    const kind = e.agentId === undefined ? NATIVE : (kinds.get(e.agentId) ?? (await modeOf($).catch(() => 'gemini')))
    if (e.agentId === undefined || (kind === NATIVE && !e.model.startsWith('gemini-'))) return yield* next(e)
    await stop($, e.agentId)
    reports.set(e.agentId, { text: LOST, sent: 0 })
    yield { kind: 'text', index: 0, text: LOST }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    return { turnId: e.turnId, index: e.index, answer: LOST, toolUses: [], stopReason: 'end_turn', usage: null }
  })

  // A row stands for a step that agy does, so nothing runs twice. Where agy asks first,
  // the answer is what Claude Code would say to Claude.
  on('tool.call', { tool: ROW }, async ($, e, next) => {
    const { agentId, tool_use_id } = e
    const run = agentId === undefined ? undefined : runs.get(agentId)
    const id = run?.calls.get(tool_use_id)
    if (!run || agentId === undefined || id === undefined) return { deny: 'This only displays the steps of a Gemini agent.' }
    const onAbort = () => void stop($, agentId)
    next.signal.addEventListener('abort', onAbort)
    try {
      await untilNews($, agentId, run, id)
      const step = run.asks.has(id) ? run.steps.get(id) : undefined
      const verdict = step && (await judge($, run, step))
      if (verdict?.decision === 'deny') return await refuse($, run, id, verdict.reason)
      if (verdict?.decision !== 'ask') return await follow($, agentId, run, id)
      // Now Claude Code asks the person, or refuses where nobody can be asked.
      if (verdict.isForPerson) forPerson.set(tool_use_id, { reason: verdict.reason ?? 'Gemini wants to do this.', isFirm: Boolean(verdict.isFirm) })
      // The person sees the step as agy asks about it now.
      const settled = await next({ ...e, ...describe(step!).input })
      forPerson.delete(tool_use_id)
      if (run.granted.has(id)) return settled
      const said = String(settled.deny ?? settled.text ?? ('result' in settled ? settled.result : '')).replace(/^Error: /, '')
      // Without words of the person's there's only a general sentence about this mod's own tool.
      return await refuse($, run, id, !said || said.includes(toolName('')) ? NEEDS_PERSON : said)
    } finally {
      forPerson.delete(tool_use_id)
      next.signal.removeEventListener('abort', onAbort)
    }
  }).catch(async ($, e) => {
    if (e.agentId !== undefined) await stop($, e.agentId) // the next step picks the task up again
    return { deny: 'The subagent-switch mod lost track of this step.' }
  })

  // The person said yes.
  on('tool.run', { tool: ROW }, async ($, e) => {
    const run = e.agentId === undefined ? undefined : runs.get(e.agentId)
    const id = run?.calls.get(e.tool_use_id)
    if (!run || e.agentId === undefined || id === undefined) return { deny: 'This only displays the steps of a Gemini agent.' }
    run.granted.set(id, essence(run.steps.get(id)))
    return follow($, e.agentId, run, id)
  }).catch(() => ({ deny: 'The subagent-switch mod lost track of this step.' }))

  on('tool.offer', { tool: ROW }, async ($, e, next) =>
    e.agentId === undefined || (!isOurs(e.subagentType) && ((await modeOf($)) === 'claude' || kinds.get(e.agentId) === NATIVE)) ? { isOffered: false } : next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await stop($, e.agentId)
      for (const kept of [tasks, reports, handsBack]) kept.delete(e.agentId)
    }
    return next(e)
  })
}
