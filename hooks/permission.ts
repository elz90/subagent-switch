import type { EngineInterface, On } from 'claude-code'

import type { Run, Step } from './agy'
import { places, slashes } from './config'
import { asBash, namesOf, twinOf } from './powershell'

// Gemini may do what Claude may. When agy asks about a step, Claude Code is asked what it
// would say if Claude wanted to do the same. So the person's mode, rules and bans count,
// and where Claude would have to ask the person, Gemini has to as well.

export type Verdict = {
  decision: 'allow' | 'ask' | 'deny'
  reason?: string
  /** Where the mode mustn't answer for the person. */
  isForPerson?: boolean
  /** Where an earlier yes to all of Gemini's steps doesn't answer it either. */
  isFirm?: boolean
}
type Rule = { behavior: string; rule: string }

const ONLY_LOOKS = 'This task may only look, and this step could change something.'
const RISKY = "Google's own check found this step risky, and in auto mode nobody is asked."
const NO_TOOL = 'Claude Code has no tool for such a step in this session.'
const SHELL = /^(?:Bash|PowerShell)$/
// Everything agy has permissions for. It has none for its tool that types into programs which
// are running, and none for web searches. A hook makes it ask about those.
const EVERYTHING = ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']
const TYPES = 'manage_task'
const SEARCHES = 'search_web'
// Where Google's sandbox lets Gemini delete, Claude Code still looks at what goes.
const anyOf = (names: string[]) => `\\b(?:${names.filter(name => /^\w/.test(name)).join('|')})\\b`
const REMOVES = { unix: 'command(rm)', windows: `command(regex:(?is).*${anyOf(namesOf('rm'))}.*)` }
// What steers other programs, or Claude and Gemini themselves. Claude Code has this list for
// Claude: https://code.claude.com/docs/en/permission-modes#protected-paths
const PROTECTED = new Set(
  `.git .vscode .idea .husky .cargo .devcontainer .yarn .mvn .claude .gemini .agents .gitconfig .gitmodules .bashrc
  .bash_profile .bash_login .bash_aliases .bash_logout .zshrc .zprofile .zshenv .zlogin .zlogout .profile .envrc .npmrc
  .yarnrc .yarnrc.yml .pnp.cjs .pnp.loader.mjs .pnpmfile.cjs bunfig.toml .bunfig.toml .bazelrc .bazelversion .bazeliskrc
  .pre-commit-config.yaml lefthook.yml lefthook.yaml .lefthook.yml .lefthook.yaml gradle-wrapper.properties
  maven-wrapper.properties .devcontainer.json .ripgreprc pyrightconfig.json .mcp.json .claude.json`.split(/\s+/),
)

const byRule = (rule: string): Verdict => ({ decision: 'ask', reason: `Your rule ${rule} says to ask first.`, isForPerson: true, isFirm: true })
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export async function modeNow($: EngineInterface) {
  return String((await $.state.get({ plugin: 'engine', key: 'mode' })).value ?? 'default')
}

/** The person's rules and the folders they work in, or undefined where Claude Code can't tell. */
export async function rulesNow($: EngineInterface) {
  const now = (await $.state.get({ plugin: 'engine', key: 'rules' })).value as { rules?: Rule[]; directories?: { path: string }[] } | undefined
  return now?.rules && { rules: now.rules, folders: (now.directories ?? []).map(({ path }) => path) }
}

async function setting<T>($: EngineInterface, key: string) {
  return ((await $.settings.read({ key }).catch(() => undefined)) ?? {}) as Partial<T>
}

/** Which steps agy has to ask about, so that Claude Code can decide: by its permissions, and by the names of its tools. */
export async function askFirst($: EngineInterface, mayOnlyRead: boolean, own: string[]) {
  const now = await rulesNow($)
  const isAboutSearch = !now || now.rules.some(({ behavior, rule }) => behavior !== 'allow' && /^(?:WebSearch\b|[^(]*\*)/.test(rule))
  return { permissions: await permissionsToAsk($, now?.rules, mayOnlyRead, own), tools: [TYPES, ...(isAboutSearch ? [SEARCHES] : [])] }
}

async function permissionsToAsk($: EngineInterface, all: Rule[] | undefined, mayOnlyRead: boolean, own: string[]) {
  if (mayOnlyRead || (await modeNow($)) !== 'auto') return EVERYTHING
  // In auto mode, commands run in Google's sandbox, and Google's own check judges those that
  // have to leave it, as Claude Code's does with Claude's. agy only has to ask about what
  // the person's rules mention, and what that check doesn't see to.
  const { blockReadsOutsideWorkingDirectories: isClosed } = await setting<{ blockReadsOutsideWorkingDirectories: boolean }>($, 'permissions')
  if (!all || isClosed) return EVERYTHING
  const { isWindows } = await places($)
  const tools = (await $.tool.list()).map(({ name }) => name)
  // Windows has two shells, and Claude Code itself takes away the one it doesn't use. As long
  // as Claude has the other, that's no ban on commands.
  const isTakenAway = ({ behavior, rule }: Rule) => {
    const shell = /^(\w+)(?:\(\*\))?$/.exec(rule)?.[1] ?? ''
    return behavior === 'deny' && SHELL.test(shell) && !tools.includes(shell) && tools.some(name => SHELL.test(name))
  }
  const rules = all.filter(rule => rule.behavior !== 'allow' && !isTakenAway(rule))
  return [...new Set([...own, 'write_file(*)', REMOVES[isWindows ? 'windows' : 'unix'], ...rules.flatMap(({ rule }) => mentioned(rule, isWindows))])]
}

/** What a rule is about in plain words: `git push`, or `.env` for a file. Empty where it says none. And a pattern for them. */
function gist(rule: string) {
  const [, tool = rule, about = ''] = /^([^(]+)\(([\s\S]*)\)$/.exec(rule) ?? []
  if (SHELL.test(tool)) {
    // The whole words before the first wildcard: `npm run` for `npm run build*`.
    const spelled = about.replace(/:\*$/, ' *')
    const words = (spelled.includes('*') ? spelled.slice(0, spelled.indexOf('*')) : `${spelled} `).split(' ').slice(0, -1)
    const odd = words.findIndex(word => !/^[\w@%+=,./-]+$/.test(word))
    const plain = (odd === -1 ? words : words.slice(0, odd)).join(' ')
    // `git`, but not `legit`.
    return { tool, words: plain, pattern: `${/^\w/.test(plain) ? '\\b' : ''}${escape(plain)}${/\w$/.test(plain) ? '\\b' : ''}` }
  }
  // The last plain piece of the path.
  const [piece = ''] = about.split('/').reverse().flatMap(part => (part.match(/[\w@%+=,.~-]{2,}/g) ?? []).sort((a, b) => b.length - a.length).slice(0, 1))
  const words = /^\.+$/.test(piece) ? '' : piece
  return { tool, words, pattern: escape(words) }
}

const isAboutFiles = (tool: string) => /^(?:Read|Edit|Write|NotebookEdit)$/.test(tool)

/** The steps a rule could be about, in agy's words. Too many are fine: this only makes agy ask. */
function mentioned(rule: string, isWindows: boolean) {
  const { tool, words, pattern } = gist(rule)
  if (tool === 'WebFetch') return ['read_url(*)', 'execute_url(*)']
  if (tool.startsWith('mcp__')) return ['mcp(*)']
  if (tool.includes('*')) return EVERYTHING
  if (!isAboutFiles(tool) && !SHELL.test(tool)) return []
  const files = tool === 'Read' ? ['read_file(*)'] : []
  if (!words) return [...files, 'command(*)']
  // A rule about a file is also about the commands that name it, as `cat .env` does.
  const at = (place: number) => `command(regex:${'.* '.repeat(place)}(?is).*${pattern}.*)`
  // agy compares a line that it can't take apart only as a whole. For it, that is every line in
  // PowerShell. Elsewhere it goes word by word from the start, so a file needs a pattern for
  // each place.
  if (isAboutFiles(tool)) return [...files, ...(isWindows ? [0] : [0, 1, 2, 3, 4, 5, 6, 7, 8]).map(at)]
  if (!isWindows) return [`command(${words})`, at(0)]
  const names = namesOf(words.split(' ')[0]!)
  return [at(0), ...(names.length > 1 ? [`command(regex:(?is).*${anyOf(names)}.*)`] : [])]
}

// Claude Code knows which commands only look, but says so only to a hook. So each question
// has a number, and the hook notes the ones about such a command.
const OWN_QUESTION = 'A step of a Gemini subagent, question '
const looks = new Set<string>()
let questions = 0

/** What Claude Code would say if Claude wanted to do this. Nobody is asked. */
async function check($: EngineInterface, tool: string, input: object) {
  const description = `${OWN_QUESTION}${++questions}`
  const { decision, reason, rule, setting: option } = (await $.tool
    .check({ tool, input: SHELL.test(tool) ? { ...input, description } : input })
    .catch(() => ({ decision: 'deny', reason: NO_TOOL }))) as { decision: Verdict['decision']; reason?: string; rule?: string; setting?: string }
  return { decision, reason, rule: rule ?? option, isLook: looks.delete(description) }
}

/** What Claude Code says about a step that agy asks about. */
export async function judge($: EngineInterface, run: Run, step: Step): Promise<Verdict> {
  const mode = await modeNow($)
  const mayOnlyRead = run.isReadOnly || mode === 'plan'
  const { name, kind, title, rawInput = {}, locations, content } = step
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const command = text(rawInput.CommandLine) ?? (name === 'run_command' ? title : undefined)
  if (command) return judgeCommand($, run, step, command, mode, mayOnlyRead)
  const path = text(rawInput.Path) ?? locations?.[0]?.path ?? content?.flatMap(part => ('path' in part && part.path ? [part.path] : []))[0]
  if (path && (kind === 'read' || kind === 'edit')) return judgeFile($, run, step, path, mode, mayOnlyRead)
  if (name === TYPES) return judgeInput($, run, step, mode, mayOnlyRead)
  if (name === SEARCHES) return judgeSearch($, String(rawInput.query ?? ''))
  // One of agy's own tools, which Claude doesn't have: somebody has to decide.
  if (mayOnlyRead) return { decision: 'deny', reason: ONLY_LOOKS }
  return (name === 'call_mcp_tool' && judgeConnection((await rulesNow($))?.rules ?? [], rawInput)) || { decision: 'ask' }
}

async function judgeCommand($: EngineInterface, run: Run, step: Step, command: string, mode: string, mayOnlyRead: boolean): Promise<Verdict> {
  const { isWindows } = await places($)
  const { text, parts, isPlain } = isWindows ? asBash(command) : { text: command, parts: [], isPlain: true }
  const shells = isWindows ? (await $.tool.list()).map(({ name }) => name).filter(name => SHELL.test(name)) : ['Bash']
  const isNative = !isWindows || shells.includes('PowerShell')
  const hasBash = shells.includes('Bash')
  // Claude Code marks a command that only looks in Bash, but none in PowerShell. So what Claude
  // would type in Bash decides about that, even where Claude doesn't have that shell.
  const inPowerShell = isWindows && isNative ? [check($, 'PowerShell', { command })] : []
  const inBash = check($, 'Bash', { command: text })
  // The first answer counts. The others only find what is banned or has to be asked about.
  const [first, ...others] = [...inPowerShell, ...(hasBash || !isNative ? [inBash] : []), ...(isWindows && hasBash ? [check($, 'Bash', { command })] : [])]
  const said = await first!
  const all = [said, ...(await Promise.all(others))]
  const rules = (await rulesNow($))?.rules.filter(({ behavior }) => behavior !== 'allow') ?? []
  // Claude Code can't be asked about a shell that Claude doesn't have here.
  const theirs = isWindows ? rules.filter(({ rule }) => covers(rule, ['Bash', 'PowerShell'].filter(shell => !shells.includes(shell)), parts)) : []
  const banned = all.find(({ decision }) => decision === 'deny') ?? theirs.filter(({ behavior }) => behavior === 'deny').map(({ rule }) => ({ reason: `Your rule ${rule} bans it.` }))[0]
  if (banned) return { decision: 'deny', reason: banned.reason }

  const translated = await inBash
  const isLook = translated.isLook && isPlain
  if (mayOnlyRead && !isLook) return { decision: 'deny', reason: ONLY_LOOKS }
  const rule = all.find(({ decision, rule }) => decision === 'ask' && rule)?.rule ?? theirs[0]?.rule
  if (rule) return byRule(rule)
  // Claude Code's sandbox makes commands harmless enough to run unasked. Gemini's don't run in it.
  const isBoxed = said.decision === 'allow' && !said.rule && Boolean((await setting<{ enabled: boolean }>($, 'sandbox')).enabled)
  if (isBoxed && !isLook) return { decision: 'ask' }
  // Where Claude has both shells, it could take that look in the other one, too.
  const isFree = said.decision === 'allow' ? isNative || isPlain || mode === 'bypassPermissions' : isLook && translated.decision === 'allow'
  if (isFree && !isBoxed) return { decision: 'allow' }

  const { isByRule, detail } = run.asks.get(step.toolCallId) ?? {}
  if (mode === 'auto' && run.isAutomatic && !isByRule) return { decision: 'deny', reason: RISKY }
  // In these modes Claude Code doesn't say whether a look is fine. The files it names decide.
  if (isLook && (isBoxed || mode === 'plan' || mode === 'auto')) return judgeLook($, text, run.cwd, mode)
  if (said.reason?.startsWith('Dangerous')) return { decision: 'ask', reason: said.reason, isForPerson: true, isFirm: true }
  // Google's sandbox keeps other files safe from this one, and no rule is about it.
  const isMentioned = rules.map(({ rule }) => gist(rule)).some(({ tool, pattern }) => (isAboutFiles(tool) || SHELL.test(tool)) && new RegExp(pattern, 'i').test(command))
  if (mode === 'auto' && detail === REMOVES[isWindows ? 'windows' : 'unix'] && !step.rawInput?.BypassSandbox && !isMentioned) return { decision: 'allow' }
  return { decision: 'ask', reason: worded(said.reason), isForPerson: mode === 'auto' || mode === 'bypassPermissions', isFirm: mode === 'bypassPermissions' }
}

/** What Gemini types into a program that is running. Who has allowed the program knows nothing about that. */
async function judgeInput($: EngineInterface, run: Run, step: Step, mode: string, mayOnlyRead: boolean): Promise<Verdict> {
  const { Action, Input } = step.rawInput ?? {}
  if (Action !== 'send_input') return { decision: 'allow' }
  if (mayOnlyRead) return { decision: 'deny', reason: ONLY_LOOKS }
  // It can be a command, if the program is a shell. But what is harmless there may not be elsewhere.
  const verdict = await judgeCommand($, run, step, String(Input ?? '').trim() || 'true', mode, mayOnlyRead)
  return verdict.decision === 'deny' || mode === 'bypassPermissions' ? verdict : { ...verdict, decision: 'ask' }
}

/** Gemini may search the web, unless a rule is about that. */
async function judgeSearch($: EngineInterface, query: string): Promise<Verdict> {
  const { decision, reason, rule } = await check($, 'WebSearch', { query })
  if (decision === 'deny') return { decision, reason }
  return decision === 'ask' && rule ? byRule(rule) : { decision: 'allow' }
}

/** Whether a rule for one of these shells is about a part of a command, as far as text tells. */
function covers(rule: string, shells: string[], parts: string[]) {
  const [, shell = '', about = '*'] = /^(\w+)\(([\s\S]+)\)$/.exec(rule) ?? []
  if (!shells.includes(shell) || about === '*') return false
  const [name = '', ...rest] = about.replace(/:\*$/, ' *').split(' ')
  const pattern = new RegExp(`^${escape([twinOf(name), ...rest].join(' ')).replace(/ \\\*$/, '( .*)?').replaceAll('\\*', '.*')}$`, 'is')
  return parts.some(part => pattern.test(part))
}

/** What Claude Code says to reading the files that a command names. */
async function judgeLook($: EngineInterface, text: string, cwd: string, mode: string): Promise<Verdict> {
  // Claude may read files anywhere in auto mode, so only rules matter there.
  const isFree = mode === 'auto'
  // Only the shell knows what a variable stands for.
  if (!isFree && /[$`]|\{[^}]*,/.test(text.replace(/'[^']*'/g, ''))) return { decision: 'ask', isForPerson: true }
  const { isWindows } = await places($)
  let ask: Verdict | undefined
  for (const file_path of filesIn(text, cwd)) {
    const { decision, reason, rule } = await check($, 'Read', { file_path })
    if (decision === 'deny') return { decision, reason }
    if (decision === 'ask' && rule) return byRule(rule)
    // Claude Code also asks about files of the project if the path to it has a short name of
    // Windows' in it, as `C:/Users/JOHNSM~1` has.
    if (decision === 'ask' && !isFree && !(await isOrdinaryFile($, file_path, cwd, isWindows))) {
      ask = { decision, reason: `It reads ${file_path}, which may be outside the project.`, isForPerson: true }
    }
  }
  return ask ?? { decision: 'allow' }
}

/** The files that a command in Bash could name, wherever it goes with `cd`. */
function filesIn(text: string, cwd: string) {
  const folders = [cwd]
  const found = new Set<string>()
  for (const part of text.split(/[;|&\n]+/)) {
    const [name, ...words] = (part.match(/(?:'[^']*'|"[^"]*"|\\.|[^\s'"\\])+|['"\\]/g) ?? []).map(word => word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, '$1$2$3'))
    for (const word of words.slice(0, 50)) {
      // What follows an option can be glued to it, as in `--file=a.txt`.
      const file = /^-(?:-?[\w-]+=|\w(?=[/~.]))([\s\S]+)$/.exec(word)?.[1] ?? (word.startsWith('-') ? '' : word)
      const paths = !file ? [] : isWhole(file) ? [file] : folders.map(folder => `${folder}/${file}`)
      if (name === 'cd') folders.push(...paths)
      else for (const path of paths) found.add(path)
    }
  }
  return [...found].slice(0, 100)
}

async function judgeFile($: EngineInterface, run: Run, step: Step, path: string, mode: string, mayOnlyRead: boolean): Promise<Verdict> {
  const isChange = step.kind === 'edit'
  if (isChange && mayOnlyRead) return { decision: 'deny', reason: ONLY_LOOKS }
  const file_path = isWhole(path) ? path : `${run.cwd}/${path}`
  const { decision, reason, rule } = !isChange
    ? await check($, 'Read', { file_path })
    : step.name === 'write_file'
      ? await check($, 'Write', { file_path, content: String(step.rawInput?.Content ?? '') })
      : await check($, 'Edit', { file_path, old_string: '', new_string: '' })
  if (decision === 'allow') return { decision }
  if (decision === 'deny') return { decision, reason }
  if (rule) return byRule(rule)
  const { home, isWindows } = await places($)
  // agy's own notes, and what it reads about its skills and tools.
  const own = within(file_path, `${home}/.gemini/antigravity-cli`, isWindows)
  if (own && (isChange ? /^brain\// : /^(?:brain|builtin|mcp|plugins|skills)\//).test(own)) return { decision: 'allow' }
  // In auto mode, Claude may read files anywhere, but not on other computers, and may change
  // those of the project.
  const isOrdinary = isChange ? await isOrdinaryFile($, file_path, run.cwd, isWindows) : !/^[\\/]{2}/.test(file_path)
  if (mode === 'auto' && isOrdinary) return { decision: 'allow' }
  return { decision: 'ask', reason: worded(reason), isForPerson: mode === 'auto' || !isOrdinary, isFirm: !isOrdinary }
}

/** Whether a file is one of the project's that steers nothing. */
async function isOrdinaryFile($: EngineInterface, path: string, cwd: string, isWindows: boolean) {
  const folders = [cwd, ...((await rulesNow($))?.folders ?? [])]
  const isIn = (file: string, all: string[]) => all.some(folder => {
    const inside = within(file, folder, isWindows)?.toLowerCase()
    return inside !== undefined && !inside.includes('.config/git/') && !inside.split('/').some(name => PROTECTED.has(name))
  })
  if (!isIn(path, folders)) return false
  // A link can lead somewhere else.
  const real = await landing($, path)
  return real !== undefined && isIn(real, (await Promise.all(folders.map(folder => landing($, folder)))).filter(folder => folder !== undefined))
}

/** Where a path leads, links included. What isn't there yet lands in the closest folder that is. */
async function landing($: EngineInterface, path: string) {
  let rest = ''
  for (let at = slashes(path).replace(/\/+$/, ''); at.includes('/'); at = at.slice(0, at.lastIndexOf('/'))) {
    const found = await $.fs.stat(at, { resolve: true }).catch(() => undefined)
    if (found) return found.realPath && slashes(found.realPath) + rest
    rest = at.slice(at.lastIndexOf('/')) + rest
  }
}

const isWhole = (path: string) => /^(?:[A-Za-z]:|[\\/~])/.test(path)

/** A path as seen from a folder that it's in, or empty for the folder itself. Undefined where it isn't, or is spelled to deceive. */
function within(path: string, folder: string, isWindows: boolean) {
  const [file = '', base = ''] = [path, folder].map(each => (isWindows ? slashes(each).toLowerCase() : each).replace(/\/+$/, ''))
  const inside = file === base ? '' : file.startsWith(`${base}/`) ? file.slice(base.length + 1) : undefined
  // Windows also knows `.git` as `GIT~1`, `.git.` and `.git::$INDEX_ALLOCATION`.
  const isOdd = (name: string) => /^\.{0,2}$/.test(name) || (isWindows && /~\d|:|[. ]$/.test(name))
  return inside && inside.split('/').some(isOdd) ? undefined : inside
}

/** What the person's rules say about a tool of agy's MCP servers, named as Claude would know it. */
function judgeConnection(rules: Rule[], { ServerName, ToolName }: Record<string, unknown>): Verdict | undefined {
  const tool = ['mcp', ServerName, ToolName].map(name => String(name).replace(/[^\w-]/g, '_')).join('__')
  const about = rules.filter(({ rule }) => /^(?:mcp__|\*)/.test(rule) && new RegExp(`^${escape(rule.replace(/\([\s\S]*$/, '')).replaceAll('\\*', '.*')}(?:__.*)?$`).test(tool))
  // agy names the values differently. So a rule about them can only make it ask.
  const hasValues = ({ rule }: Rule) => rule.includes('(')
  const hit = (behavior: string) => about.find(rule => rule.behavior === behavior && !hasValues(rule))
  const banned = hit('deny')
  if (banned) return { decision: 'deny', reason: `Your rule ${banned.rule} bans it.` }
  const asks = hit('ask') ?? about.find(rule => rule.behavior !== 'allow' && hasValues(rule))
  return asks ? byRule(asks.rule) : hit('allow') ? { decision: 'allow' } : undefined
}

// Claude Code's general sentences are about Claude, and say no more than the question does.
const worded = (reason: string | undefined) => (/^(?:Claude requested|This command requires)/.test(reason ?? '') ? undefined : reason)

/** The questions that only the person may answer, by the call that asks. */
export const forPerson = new Map<string, { reason: string; isFirm: boolean }>()

export function registerPermission(on: On, rows: RegExp) {
  on('tool.check', { tool: SHELL, input: { description: new RegExp(`^${OWN_QUESTION}`) } }, ($, e, next) => {
    if (e.isReadOnly) looks.add((e.input as { description: string }).description)
    return next(e)
  })

  // A row that asks is a tool of this mod's to Claude Code. The mode may let that run, where
  // Claude's own step would still have to be asked about.
  on('tool.check', { tool: rows }, async ($, e, next) => {
    const verdict = await next(e)
    const question = forPerson.get(e.tool_use_id ?? '')
    return question && verdict.decision !== 'deny' && (question.isFirm || !verdict.rule) ? { decision: 'ask', reason: question.reason } : verdict
  }).catch(() => ({ decision: 'deny', reason: 'The subagent-switch mod could not check this step.' }))

  // Auto mode's own check knows nothing about Gemini's steps. What it's asked about here is
  // for the person, because the rest has been decided.
  on('tool.judge', { tool: rows }, ($, e) => ({ decision: 'ask', reason: forPerson.get(e.tool_use_id)?.reason })).catch(() => ({ decision: 'deny' }))

  // A workflow is started in another form than Claude asked for. The rules for its name still count.
  on('tool.check', { tool: 'Workflow' }, async ($, e, next) => {
    const verdict = await next(e)
    const question = forPerson.get(e.tool_use_id ?? '')
    return question && verdict.decision !== 'deny' ? { decision: 'ask', reason: question.reason } : verdict
  }).catch(($, e, next) => next(e))
  on('tool.judge', { tool: 'Workflow' }, ($, e, next) => {
    const question = forPerson.get(e.tool_use_id)
    return question ? { decision: 'ask', reason: question.reason } : next(e)
  }).catch(($, e, next) => next(e))
}
