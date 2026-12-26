import type { EngineInterface } from 'claude-code'

export const PLUGIN = 'subagent-switch'

/** One kind of Gemini subagent: what Claude calls it, the model, and when Claude should pick it. */
export type Agent = { name: string; model: string; use: string }

/** What people can change in ~/.claude/subagent-switch/config.json. See docs/configuration.md. */
export type Config = {
  /** In order: the first is the default. */
  agents: Agent[]
  /**
   * `claude`: Gemini may do what Claude may, by Claude Code's mode, rules and questions.
   * `agy`: the person's own agy settings decide, and what they leave open is asked the same way.
   * `full`: everything, unasked.
   */
  access: 'claude' | 'agy' | 'full'
  /** The agy program, where it isn't found by itself. */
  agy?: string[]
}

export const DEFAULTS: Config = {
  agents: [
    { name: 'gemini-neon', model: 'gemini-4-neon-xhigh', use: 'Default for any subagent work: coding, debugging, review, research.' },
    { name: 'gemini-helium', model: 'gemini-helium-medium', use: 'Fast. Finding files, short summaries, small simple edits.' },
    { name: 'gemini-hydrogen', model: 'gemini-4-hydrogen-xhigh', use: 'Mid-size alternative when neon is slow or limited.' },
    { name: 'gemini-carbon', model: 'gemini-4-carbon-high', use: 'Alternative large model for a second opinion.' },
  ],
  access: 'claude',
}

const DAY_MS = 86_400_000
const LEVELS = ['low', 'medium', 'high', 'xhigh']
let current = DEFAULTS
let problem: string | undefined
// The models the person's Google plan offers, or undefined while that isn't known.
let offered: Set<string> | undefined

export const config = () => current
export const configProblem = () => problem

/** The model if the person's plan offers it, or else the same one at the next lower effort it does offer. */
export function available(model: string) {
  const [, family, level = ''] = /^(.*)-(low|medium|high|xhigh)$/.exec(model) ?? []
  const lower = LEVELS.slice(0, LEVELS.indexOf(level) + 1).reverse().map(each => `${family}-${each}`)
  return [model, ...lower].find(id => !offered || offered.has(id))
}

/** The agents this person can use, in their order. */
export const agents = () => {
  const mine = current.agents.filter(agent => available(agent.model))
  return mine.length ? mine : current.agents
}
export const typeOf = (agent: Agent) => `${PLUGIN}:${agent.name}`
export const defaultType = () => typeOf(agents()[0]!)
/** Whether an agent type is one of this mod's, even one the person has since renamed. */
export const isOurs = (type: string | undefined): type is string => type?.startsWith(`${PLUGIN}:`) ?? false
export const isKnown = (type: string | undefined): type is string => current.agents.some(agent => typeOf(agent) === type)
/** The model that answers an agent type. A plan with none of the person's models gets the first Gemini one it has. */
export function modelOf(type: string) {
  const { model } = current.agents.find(agent => typeOf(agent) === type) ?? agents()[0]!
  return available(model) ?? [...offered!][0] ?? model
}

/** The same model at another effort, as far as the person's plan offers it. */
export const withEffort = (model: string, effort: string) =>
  available(model.replace(/-(low|medium|high|xhigh)$/, `-${effort === 'max' ? 'xhigh' : effort}`)) ?? model

export const slashes = (path: string) => path.replaceAll('\\', '/')

/** Where things are on this computer. */
export async function places($: EngineInterface) {
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  const home = slashes((isWindows ? await $.env.get('USERPROFILE') : await $.env.get('HOME')) ?? '')
  const claude = slashes((await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`).replace(/\/+$/, '')
  return { isWindows, home, claude, own: `${claude}/${PLUGIN}` }
}

/** The session's folder and those above it, up to the top of the project. */
export async function projectFolders($: EngineInterface) {
  const { isWindows } = await places($)
  const clean = (path: string) => slashes(path).replace(/\/+$/, '')
  // On Windows, programs spell the same folder in upper and lower case.
  const key = (path: string) => `${isWindows ? path.toLowerCase() : path}/`
  const cwd = clean(await $.session.cwd().catch(() => ''))
  const top = clean((await $.session.repo().catch(() => null))?.root ?? (await $.session.root().catch(() => undefined)) ?? cwd)
  // A worktree can be anywhere, not only below its project.
  if (!key(cwd).startsWith(key(top))) return [cwd, top]
  const folders = [cwd]
  for (let folder = cwd; folder.length > top.length; folders.push(folder)) folder = folder.slice(0, folder.lastIndexOf('/'))
  return folders
}

/** The installed plugins' folders. */
export async function pluginFolders($: EngineInterface) {
  const installed = await $.fs.read(`${(await places($)).claude}/plugins/installed_plugins.json`).then(JSON.parse).catch(() => undefined)
  const plugins = Object.entries((installed?.plugins ?? {}) as Record<string, { installPath?: string }[]>)
  return plugins.flatMap(([id, installs]) => installs.flatMap(({ installPath }) => (installPath ? [{ plugin: id.split('@')[0]!, folder: slashes(installPath) }] : [])))
}

function check(raw: unknown): Config {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('it has to be a JSON object')
  const { agents: list = DEFAULTS.agents, access = DEFAULTS.access, agy } = raw as Record<string, unknown>
  if (!Array.isArray(list) || !list.length) throw new Error('"agents" has to be a list with at least one agent')
  const names = new Set<string>()
  const checked = list.map((agent, i) => {
    const { name, model, use = '' } = (agent ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) throw new Error(`agent ${i + 1} needs a "name" of lowercase letters, digits and dashes`)
    if (names.has(name)) throw new Error(`there are two agents named "${name}"`)
    names.add(name)
    // Claude's API refuses these names, so a step this mod fails to answer can't end up on Claude.
    if (typeof model !== 'string' || !/^gemini-[\w.-]+$/.test(model)) throw new Error(`agent "${name}" needs a "model" that starts with "gemini-". Run "agy models" to see yours`)
    return { name, model, use: String(use) }
  })
  if (access !== 'claude' && access !== 'agy' && access !== 'full') throw new Error('"access" has to be "claude", "agy" or "full"')
  const command = typeof agy === 'string' ? [agy] : agy
  if (command !== undefined && !(Array.isArray(command) && command.length && command.every(part => typeof part === 'string'))) throw new Error('"agy" has to be the path of the agy program')
  return { agents: checked, access, agy: command as string[] | undefined }
}

/** Reads the person's settings. A mistake in them is reported, and the defaults apply. */
export async function loadConfig($: EngineInterface) {
  const path = `${(await places($)).own}/config.json`
  current = DEFAULTS
  problem = undefined
  if (!(await $.fs.exists(path))) return
  try {
    current = check(JSON.parse(await $.fs.read(path)))
  } catch (error) {
    problem = `${path} has a mistake, so the default settings apply: ${error instanceof Error ? error.message : error}.`
  }
}

/** Finds the agy program: where the person says, where its installers put it, or on the PATH. */
export async function findAgy($: EngineInterface): Promise<string[] | undefined> {
  if (current.agy) return current.agy
  const { isWindows, home } = await places($)
  const local = slashes((await $.env.get('LOCALAPPDATA')) ?? `${home}/AppData/Local`)
  const usual = isWindows ? [`${local}/agy/bin`, `${local}/Microsoft/WinGet/Links`] : [`${home}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin']
  if (isWindows) {
    const packages = `${local}/Microsoft/WinGet/Packages`
    for (const { name } of await $.fs.list(packages).catch(() => [])) if (/^Google\.AntigravityCLI_/i.test(name)) usual.push(`${packages}/${name}`)
  }
  const path = (await $.env.get('PATH')) ?? (await $.env.get('Path')) ?? ''
  const listed = path.split(isWindows ? ';' : ':').map(dir => slashes(dir.replace(/^"|"$/g, '')))
  // Only whole paths: "." would be the open project's folder, with anybody's agy in it.
  for (const dir of [...usual, ...listed.filter(dir => (isWindows ? /^([A-Za-z]:|\/)\// : /^\//).test(dir))]) {
    const file = `${dir.replace(/\/$/, '')}/${isWindows ? 'agy.exe' : 'agy'}`
    if (await $.fs.exists(file).catch(() => false)) return [file]
  }
  return undefined
}

export const NOT_INSTALLED = "Gemini isn't set up yet: Google's Antigravity CLI (agy) isn't installed. Get it from antigravity.google/docs/cli/getting-started, run \"agy login\" in a terminal to sign in with Google, then try again."
export const SIGNED_OUT = "Gemini isn't set up yet: agy isn't signed in. Run \"agy login\" in a terminal to sign in with Google, then try again."

/** Why Gemini can't work on this computer yet, or undefined when it can. */
export async function whyNotReady($: EngineInterface) {
  const agy = await findAgy($)
  if (!agy) return NOT_INSTALLED
  try {
    const { exitCode, stdout, stderr } = await $.process.run([...agy, 'login', '--status'], { timeoutMs: 20_000 })
    if (exitCode === 0) return undefined
    const said = `${stdout} ${stderr}`.trim()
    return !said || /not signed in|authentication required/i.test(said) ? SIGNED_OUT : `Gemini isn't ready: agy says "${said.slice(0, 300)}".`
  } catch (error) {
    return `Gemini isn't ready: agy (${agy[0]}) didn't start. ${error instanceof Error ? error.message : error}`
  }
}

/** Takes over what is known about the person's plan. Another chat may have asked agy. */
export async function recallModels($: EngineInterface) {
  const kept = (await $.store.get('models')) as { at: number; ids: string[] } | undefined
  if (kept) offered = new Set(kept.ids)
  return kept
}

/** Remembers the models the person's plan offers. */
export async function noteModels($: EngineInterface, ids: string[]) {
  offered = new Set(ids)
  await $.store.set('models', { at: await $.clock.now(), ids })
}

/** Asks agy once a day which models that are, so that only those are offered to Claude. */
export async function learnModels($: EngineInterface) {
  const kept = await recallModels($)
  if (kept && (await $.clock.now()) - kept.at < DAY_MS) return
  const agy = await findAgy($)
  if (!agy) return
  const { stdout } = await $.process.run([...agy, 'models'], { timeoutMs: 30_000 })
  const ids = [...stdout.matchAll(/^(gemini-[\w.-]+)[ \t]+\S/gm)].map(([, id]) => id!)
  if (ids.length) await noteModels($, ids)
}

/** What is left of the person's Gemini limits, and when they reset. Asking costs nothing. */
export async function readLimits($: EngineInterface): Promise<{ left: number; until: number }[]> {
  const agy = await findAgy($)
  if (!agy) return []
  const { stdout } = await $.process.run([...agy, 'usage', '--json'], { timeoutMs: 10_000 })
  type Bucket = { remaining_fraction?: number; reset_time?: string }
  const groups = (JSON.parse(stdout).command?.data?.groups ?? []) as { name?: string; buckets?: Bucket[] }[]
  return groups.filter(({ name }) => /gemini/i.test(name ?? '')).flatMap(({ buckets = [] }) => buckets)
    .map(({ remaining_fraction, reset_time }) => ({ left: Number(remaining_fraction), until: Date.parse(reset_time ?? '') }))
    .filter(({ left }) => left >= 0).sort((a, b) => a.until - b.until)
}

/** What Claude is told about using Gemini: the person's own rules.md, or this mod's. */
export async function readRules($: EngineInterface) {
  const own = `${(await places($)).own}/rules.md`
  const text = await $.fs.read((await $.fs.exists(own)) ? own : `${$.plugin.root}/rules.md`)
  return text.replaceAll('{default}', defaultType()).trim()
}
