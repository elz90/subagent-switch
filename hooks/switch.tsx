import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Mode } from '../types'
import { configProblem, learnModels, readLimits, readRules, recallModels, whyNotReady } from './config'

// The button, the /subagents command, and what Claude is told. The mode is one setting
// for every chat. The desktop app has the button under the message box, the terminal
// and VS Code have two above it.
const shown = atom({ plugin: 'subagent-switch', key: 'shown' } as const, 'claude' as Mode)
const limit = atom({ plugin: 'subagent-switch', key: 'limit' } as const, 0)
const REFRESH_MS = 3000
const DAY_MS = 86_400_000
const NAMES = { gemini: 'Gemini', claude: 'Claude' }

export const SWITCHED_TO_CLAUDE = "The user has switched subagents to Claude, so Gemini ones can't start or go on. Use one of Claude Code's own agent types, and give it the context it needs."
const TO_CLAUDE = `The user has switched subagents from Gemini to Claude with the Subagent Switch. From now on the Agent tool and workflows are Claude Code's own, so follow Claude Code's own guidance on when to use them. Earlier rules in this conversation about using Gemini subagents no longer apply. Don't use the \`subagent-switch:\` agent types.`
const TO_GEMINI = "The user has set subagents to Gemini with the Subagent Switch. Every subagent and workflow now runs on Gemini through the user's own Google plan, and uses none of their Claude usage. Claude's own subagents can't start, except `web-fetch` for reading web pages, where you have it. This is the user's standing request to use the Gemini ones: the Agent tool's advice to spawn agents only when asked is about Claude agents, which would use up the user's Claude limit. These rules apply:"

export async function modeOf($: EngineInterface): Promise<Mode> {
  return (await $.store.get('mode')) === 'gemini' ? 'gemini' : 'claude'
}

/** Keeps what is shown in step with the other chats and the clock. */
async function refresh($: EngineInterface) {
  const mode = await modeOf($)
  if (mode === 'gemini') await recallModels($)
  const resets = Number((await $.store.get('limit')) ?? 0)
  const until = resets > (await $.clock.now()) ? resets : 0
  if ((await read($, shown)) !== mode) await update($, shown, () => mode)
  if ((await read($, limit)) !== until) await update($, limit, () => until)
}

/** Remembers when Gemini said its limit resets ("Resets in 3h32m0s"), or that it works again: then there's no problem. */
export async function noteLimit($: EngineInterface, problem: string) {
  const [, d, h, m, s] = /quota[\s\S]*?resets in (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i.exec(problem) ?? []
  const wait = Number(d ?? 0) * 86_400 + Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0)
  const until = wait ? (await $.clock.now()) + wait * 1000 : 0
  if (until || (!problem && (await $.store.get('limit')))) await $.store.set('limit', until)
  await refresh($)
}

/** A time of day, with the date if it isn't within a day. */
async function clock($: EngineInterface, at: number) {
  const when = String(new Date(at)) // Mon Dec 28 2026 16:36:12 …
  return `${at - (await $.clock.now()) > DAY_MS ? `${when.slice(0, 10)}, ` : ''}${when.slice(16, 21)}`
}

/** How much of the Gemini limits is left, in a sentence. Notes it when one is used up, or no longer is. */
async function limitNews($: EngineInterface) {
  const limits = await readLimits($).catch(() => [])
  if (!limits.length) return ''
  const usedUp = limits.filter(({ left }) => left === 0).map(({ until }) => until || 0)
  await $.store.set('limit', Math.max(0, ...usedUp))
  await refresh($)
  const parts = []
  for (const { left, until } of limits) parts.push(`${Math.floor(left * 100)}%${until ? ` until ${await clock($, until)}` : ''}`)
  return ` Left of your Gemini limit: ${parts.join(', and ')}.`
}

/** Switches every chat, and says in a sentence what happened or what is in the way. */
async function choose($: EngineInterface, mode: Mode) {
  let limits = ''
  if (mode === 'gemini') {
    const [problem, news] = await Promise.all([whyNotReady($), limitNews($), learnModels($).catch(() => undefined)])
    if (problem) return problem
    limits = news
  }
  await $.store.set('mode', mode)
  await refresh($)
  const done = `Subagents are ${NAMES[mode]} now, in every chat. No restart needed. Ones already working finish first.${limits}`
  if (mode === 'gemini') return done
  // Some people block Claude's own agents in their settings, which only they can change.
  const { deny = [] } = ((await $.settings.read({ key: 'permissions' }).catch(() => undefined)) ?? {}) as { deny?: string[] }
  const blocked = deny.filter(rule => /^Agent(\(|$)/.test(rule))
  return blocked.length ? `${done} Your own settings block some of them, though (permissions.deny): ${blocked.join(', ')}.` : done
}

/** A click: to the mode it names, or else to the other one. */
async function press($: EngineInterface, wanted?: Mode) {
  const mode = wanted ?? ((await modeOf($)) === 'claude' ? 'gemini' : 'claude')
  $.ui.toast(await choose($, mode).catch(error => `Couldn't switch: ${error instanceof Error ? error.message : error}`))
}

let timer: { cancel: () => void } | undefined

async function watch($: EngineInterface) {
  await refresh($)
  timer ??= $.clock.every(REFRESH_MS, () => void refresh($).catch(() => undefined))
  const problem = configProblem()
  if (problem) $.ui.toast(problem)
}

export async function startSwitch($: EngineInterface) {
  // Another mod may have taken the name. The button works all the same.
  await $.command.register({ name: 'subagents', description: 'Choose who works as a subagent: Gemini or Claude', argumentHint: '[gemini|claude]', immediate: true }).catch(() => undefined)
  // Nobody sees the button in a run without a window, and a timer would only keep that alive.
  if ((await $.session.surfaces()).length) await watch($)
}

/** Who Claude thinks the subagents are, by the last note about it in the conversation. */
async function toldMode($: EngineInterface): Promise<Mode> {
  const notes = await $.session.messages({ name: 'subagent-switch.mode' })
  const last = 'deny' in notes ? undefined : notes.at(-1)
  if (!last?.uuid) return 'claude'
  // A note from before the last compaction is still listed, but nothing can be read on
  // from it: Claude has only the summary now.
  if ('deny' in (await $.session.messages({ after: last.uuid }))) return 'claude'
  return (last.data as { mode?: Mode } | undefined)?.mode ?? 'claude'
}

/**
 * Passes on the person's own rules for using Gemini, unless the conversation has them already.
 * Without any, Claude is told nothing: it sees which agents there are, and knows by itself
 * when to use them. Looking in the conversation brings the note back after a compaction or a
 * rewind dropped it. It is added at the end: what was already sent stays as it is, so a switch
 * in a long chat costs neither Claude's cache nor its earlier thinking.
 */
export async function tellClaude($: EngineInterface) {
  const mode = await modeOf($)
  if ((await toldMode($)) === mode) return
  const rules = mode === 'gemini' ? await readRules($) : ''
  if (mode === 'gemini' && !rules) return
  const text = mode === 'claude' ? TO_CLAUDE : `${TO_GEMINI}\n\n${rules}`
  await $.session.append({ message: { type: 'user', name: 'subagent-switch.mode', content: [{ type: 'text', text }], data: { mode } } })
}

export function registerSwitch(on: On) {
  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    await watch($)
    return attached
  })

  // Under the message box, the desktop app gives mods one line of 24 characters and
  // puts buttons before any text, so the button itself has to say what it is.
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const rest = await next(e)
    if (e.surface !== 'desktop') return rest
    const mode = await read($, shown)
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box>
        <Button key="subagents" label={`Subagents: ${NAMES[mode]}`} onPress={() => press($)} />
        {rest}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const mode = await read($, shown)
    const until = await read($, limit)
    const isUsedUp = mode === 'gemini' && until > 0
    if (e.props.hasSurvey || (e.surface === 'desktop' && !isUsedUp)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const note = isUsedUp && <Text dimColor>Gemini's limit is used up until {await clock($, until)}</Text>
    if (e.surface === 'desktop') {
      return (
        <Box gap="sm" alignItems="center">
          {note}
          <Button key="claude" label="Use Claude's subagents" onPress={() => press($, 'claude')} />
        </Box>
      )
    }
    const label = (wanted: Mode) => (mode === wanted ? `✓ ${NAMES[wanted]}` : NAMES[wanted])
    return (
      <Box gap="sm" alignItems="center">
        <Text dimColor>Subagents</Text>
        <Button key="gemini" label={label('gemini')} variant={mode === 'gemini' ? 'primary' : 'secondary'} onPress={() => press($, 'gemini')} />
        <Button key="claude" label={label('claude')} variant={mode === 'claude' ? 'primary' : 'secondary'} onPress={() => press($, 'claude')} />
        {note}
      </Box>
    )
  })

  on('command.run', { command: 'subagents' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()
    const mode = await modeOf($)
    if (wanted !== 'gemini' && wanted !== 'claude') {
      const problem = configProblem()
      return { text: `Subagents are ${NAMES[mode]}. To switch, type /subagents ${mode === 'claude' ? 'gemini' : 'claude'}.${await limitNews($)}${problem ? `\n${problem}` : ''}` }
    }
    if (e.origin.kind === 'plugin') return { text: 'Only the user can switch who the subagents are.' }
    return { text: await choose($, wanted) }
  })

  on('prompt.submit', async ($, e, next) => {
    await refresh($)
    await tellClaude($)
    return next(e)
  })

  // The note above, as a person sees it in the terminal.
  on('ui.render', { plugin: 'subagent-switch', component: 'mode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text dimColor>Subagents: {(e.props.data as { mode?: Mode } | undefined)?.mode === 'gemini' ? 'Gemini' : 'Claude'}</Text>
  })
}
