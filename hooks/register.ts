import type { EngineInterface, Register } from 'claude-code'

import { areCommandsRefused, asText, closing, count, describe, hasPast, isFinished, keepTask, noteRefusals, outcome, pull, refusals, ROWS, runs, start, stop, WF_FRAME, without } from './agy'
import type { Run, Usage } from './agy'
import { agents, config, defaultType, isKnown, isOurs, learnModels, loadConfig, places, PLUGIN, typeOf } from './config'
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
const MAX_GO_ONS = 3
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

const NO_COMMANDS = 'Google\'s agy refuses all commands on this computer, so Gemini can hardly look around. To allow them, tell Claude: "Let my Gemini subagents run commands."'
let hasWarned = false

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

/** Whether the person's settings ban an agent or a workflow by its name, which its stand-in wouldn't have any more. */
async function isBanned($: EngineInterface, tool: 'Agent' | 'Workflow', name: string | undefined) {
  if (!name) return false
  const { deny = [] } = ((await $.settings.read({ key: 'permissions' }).catch(() => undefined)) ?? {}) as { deny?: string[] }
  const pattern = (text: string) => new RegExp(`^${text.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  return deny.some(rule => rule.startsWith(`${tool}(`) && rule.endsWith(')') && pattern(rule.slice(tool.length + 1, -1).trim()).test(name))
}

const readScript = async ($: EngineInterface, path: string) => $.fs.read(/^~[\\/]/.test(path) ? `${(await places($)).home}${path.slice(1)}` : path)
/** Whether a message is the agent's task itself, which arrives in two ways. */
const isTask = (agentId: string, text: string) => {
  const task = tasks.get(agentId)?.trim()
  return Boolean(task) && text.includes(task!)
}

const hasEffort = (prompt: string) => /^\s*(?:access:[^\n]*\n\s*)?effort:/i.test(prompt)

export const register: Register = on => {
  registerSwitch(on)

  on('session.start', async ($, e, next) => {
    await loadConfig($)
    if ((await modeOf($)) === 'gemini') void learnModels($).catch(() => undefined)
    for (const { name, title } of ROWS) {
      await $.tool.register({
        name,
        title,
        description: `Shows a step a Gemini agent ran itself (${name}). Display only: it can't be called.`,
        inputSchema: { type: 'object', additionalProperties: true },
      })
    }
    for (const { name, model, use } of config().agents) {
      await $.agent.register({
        name,
        model,
        description: `${use} Runs on ${model} with file, shell and internet access. Optional first lines of the prompt: "effort: low|medium|high|xhigh", "access: read-only".`,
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
    // Where that agent is banned, Claude Code says so.
    if (e.subagent_type === PAGE_READER || (!isOurs(e.subagent_type) && (await isBanned($, 'Agent', e.subagent_type)))) return next(e)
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
    // Where that workflow is banned, Claude Code says so.
    if (await isBanned($, 'Workflow', e.name)) return next(e)
    const isolated = [...(await allRoles($))].filter(([, role]) => role.isolation).map(([type]) => type)
    const prepared = (script: string) => next({ ...e, script: wrapWorkflow(script, isolated), scriptPath: undefined, name: undefined })
    if (e.scriptPath) {
      const script = await readScript($, e.scriptPath).catch((error: unknown) => error)
      if (typeof script === 'string') return prepared(script)
      return { deny: `Could not read workflow script "${e.scriptPath}": ${script instanceof Error ? script.message : asText(script)}. Pass the script inline via the script parameter instead.` }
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
      await stop(e.agentId) // anything an interrupted start left behind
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

    const onAbort = () => void stop(agentId)
    next.signal.addEventListener('abort', onAbort)
    const beat = await heartbeatMs($)
    let silent = 0
    try {
      const message = inbox.get(agentId)?.join('\n\n')
      inbox.delete(agentId)
      if (run && message) {
        // A message came in mid-task: stop at this step and hand it to Gemini.
        await stop(agentId, run)
        run = await start($, agentId, kind, message, next.signal)
      } else if (!run) {
        // With no task, the mod was reloaded mid-run: Gemini's own history has it.
        const first = tasks.get(agentId)
        const task = [first && (await asGemini($, standsFor.get(agentId), first)).prompt, message].filter(Boolean).join('\n\n')
        tasks.delete(agentId)
        if (!task && !(await hasPast($, agentId))) throw new Error('no task reached the agent')
        run = await start($, agentId, kind, task || CONTINUE, next.signal)
      }

      for (;;) {
        if (next.signal.aborted) throw new Error('stopped')
        const item = run.queue.shift()
        if (!item) {
          if (run.hasEnded) throw new Error(`agy stopped without a result. ${run.stderr.trim()}`)
          // While Gemini thinks without a word, small signs of life keep Claude Code patient.
          if (await pull($, agentId, run, beat)) silent = 0
          else if ((silent += beat) < MAX_SILENCE_MS) yield blockKind === 'text' ? { kind: 'text', index: block, text: '' } : { kind: 'thinking', index: blockFor('thinking'), text: '' }
          continue
        }
        const { usage } = run
        if ('final' in item) {
          const { status = 'UNKNOWN', response = '', error } = item.final
          if (status !== 'SUCCESS' && !run.hasBegun && run.attempt < START_ATTEMPTS && !/quota/i.test(asText(error ?? ''))) {
            // The person may have another plan or account by now.
            if (/invalid model/i.test(asText(error ?? ''))) await learnModels($, true).catch(() => undefined)
            // Google turned it away before it did anything, so asking again is safe.
            const { text, attempt } = run
            await stop(agentId, run)
            await $.clock.sleep(1500, { signal: next.signal })
            run = await start($, agentId, kind, text, next.signal, attempt + 1)
            continue
          }
          const wasStopped = noteRefusals(run, item.final)
          if (areCommandsRefused() && !hasWarned) {
            hasWarned = true
            $.ui.toast(NO_COMMANDS)
          }
          if (wasStopped && run.goOns < MAX_GO_ONS) {
            // Gemini can still do the rest, so it goes on in the same conversation.
            const { refused, goOns }: Run = run
            await stop(agentId, run)
            run = Object.assign(await start($, agentId, kind, `${without(refused)}\n\n${CONTINUE}`, next.signal), { refused, goOns: goOns + 1 })
            continue
          }
          if (status === 'SUCCESS') await keepTask($, agentId, undefined)
          const body = answer.trim() ? '' : response.trim()
          const problem = status === 'SUCCESS' ? '' : `\n\nGemini did not finish: ${status}. ${error ? asText(error) : run.stderr.trim()}`
          const refused = refusals(run)
          await stop(agentId, run)
          await noteLimit($, problem).catch(() => undefined)
          return yield* finish(`${body}${problem}${refused && `\n\n${refused}`}\n\n${closing(run, status)}`, usage)
        }
        const { step } = item
        if (step.step_type === 'agent_response') {
          if (step.text_delta) {
            answer += step.text_delta
            yield { kind: 'text', index: blockFor('text'), text: step.text_delta }
          }
          count(run, step)
        }
        if ((step.step_type === 'tool' || step.step_type === 'subagent') && !run.shown.has(step.step_index)) {
          run.shown.add(step.step_index)
          if (isFinished(step)) run.queue.unshift(item)
          const { name, input } = describe(step)
          const id = newId()
          run.calls.set(id, step.step_index)
          run.usage = null
          return yield* call(id, toolName(name), input, usage)
        }
      }
    } catch (error) {
      await stop(agentId, run)
      return yield* finish(`${answer ? '\n\n' : ''}Gemini run failed: ${error instanceof Error ? error.message : String(error)}${run ? `\n\n${closing(run, 'FAILED')}` : ''}`, null)
    } finally {
      next.signal.removeEventListener('abort', onAbort)
    }
  }).catch(async function* ($, e, next) {
    // Without this, a step this mod failed to answer would go to Claude.
    const kind = e.agentId === undefined ? NATIVE : (kinds.get(e.agentId) ?? (await modeOf($).catch(() => 'gemini')))
    if (e.agentId === undefined || (kind === NATIVE && !e.model.startsWith('gemini-'))) return yield* next(e)
    await stop(e.agentId)
    reports.set(e.agentId, { text: LOST, sent: 0 })
    yield { kind: 'text', index: 0, text: LOST }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    return { turnId: e.turnId, index: e.index, answer: LOST, toolUses: [], stopReason: 'end_turn', usage: null }
  })

  // The rows are only shown: agy has already done the work, so nothing runs twice.
  on('tool.call', { tool: /^mcp__subagent-switch__/ }, async ($, e, next) => {
    const { agentId } = e
    const run = agentId === undefined ? undefined : runs.get(agentId)
    const wanted = run?.calls.get(e.tool_use_id)
    if (!run || agentId === undefined || wanted === undefined) return { deny: 'This only displays steps a Gemini agent already ran.' }
    const onAbort = () => void stop(agentId)
    next.signal.addEventListener('abort', onAbort)
    try {
      for (;;) {
        const at = run.queue.findIndex(item => 'step' in item && item.step.step_index === wanted && isFinished(item.step))
        const found = run.queue[at]
        if (found && 'step' in found) {
          run.queue.splice(at, 1)
          const { text, hasFailed } = await outcome($, run, found.step)
          return hasFailed ? { deny: text } : { result: text }
        }
        if (run.hasEnded || run.queue.some(item => 'final' in item)) return { result: '(Gemini reported no result for this step)' }
        await pull($, agentId, run)
      }
    } finally {
      next.signal.removeEventListener('abort', onAbort)
    }
  }).catch(async ($, e) => {
    if (e.agentId !== undefined) await stop(e.agentId) // the next step picks the task up again
    return { deny: 'The subagent-switch mod lost track of this step.' }
  })

  on('tool.offer', { tool: /^mcp__subagent-switch__/ }, async ($, e, next) =>
    e.agentId === undefined || (!isOurs(e.subagentType) && ((await modeOf($)) === 'claude' || kinds.get(e.agentId) === NATIVE)) ? { isOffered: false } : next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      await stop(e.agentId)
      for (const kept of [tasks, reports, handsBack]) kept.delete(e.agentId)
    }
    return next(e)
  })
}
