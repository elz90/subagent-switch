import type { EngineInterface } from 'claude-code'

import { places, pluginFolders, projectFolders } from './config'

// People's own agents, and those of their plugins, are files with instructions. On
// Gemini they keep those instructions, and one that may only read still only reads.

export type Role = {
  text: string
  isReadOnly: boolean
  /** Whether it works with the person's connected tools (MCP), which Gemini doesn't have. */
  needsConnections: boolean
  /** Whether it works without the CLAUDE.md files. */
  omitsRules: boolean
  isBuiltIn?: true
  effort?: string
  isolation?: 'worktree'
}

const FRESH_MS = 10_000
const MAX_DEPTH = 4
const WRITERS = ['Edit', 'Write', 'NotebookEdit', 'Bash']
// Claude's own agents that can't change files. An opened project may not redefine them.
const READERS = /^(explore|plan)$/i
const READER: Role = { text: '', isReadOnly: true, needsConnections: false, omitsRules: true, isBuiltIn: true }
// `Bash(git diff:*)` allows single commands only, which agy can't promise: that counts as reading.
const CAN_WRITE = /^(Edit|Write|NotebookEdit)\b|^(Bash|\*)$/

let known: { at: number; roles: Promise<Map<string, Role>> } | undefined

/** Reads an agent's file: a header of simple YAML, then the instructions. */
function parse(file: string) {
  const [, header, text = ''] = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(file) ?? []
  if (header === undefined) return undefined
  const list = (key: string) => {
    const [, inline, below = ''] = new RegExp(`^${key}:[ \\t]*(.*)((?:\\r?\\n[ \\t]*(?:-[ \\t].*|#.*|(?=\\r?\\n)))*)`, 'm').exec(header) ?? []
    if (inline === undefined) return undefined
    const [same, more] = [inline, below].map(text => text.replace(/(^|\s)#.*$/gm, '').trim())
    return (same || more!).split(/,|(?:^|\r?\n)[ \t]*-[ \t]/).map(part => part.replace(/^[\s["']+|[\s\]"']+$/g, '')).filter(Boolean)
  }
  // `Bash(*)` is all of Bash, and PowerShell is its counterpart on Windows.
  const names = (key: string) => list(key)?.map(tool => tool.replace(/\(\*\)$/, '').replace(/^PowerShell$/, 'Bash'))
  const [name] = list('name') ?? []
  const [effort] = list('effort') ?? []
  const denied = names('disallowedTools') ?? []
  const tools = (names('tools') ?? WRITERS).filter(tool => !denied.includes(tool))
  const isReadOnly = list('permissionMode')?.[0] === 'plan' || !tools.some(tool => CAN_WRITE.test(tool))
  const needsConnections = tools.some(tool => tool.startsWith('mcp__')) || list('mcpServers') !== undefined
  const role: Role = {
    text: text.trim(), isReadOnly, needsConnections, omitsRules: list('omitClaudeMd')?.[0] === 'true',
    effort: /^(low|medium|high|xhigh|max)$/.test(effort ?? '') ? effort : undefined,
    isolation: list('isolation')?.[0] === 'worktree' ? 'worktree' : undefined,
  }
  return { name, role }
}

/** Adds the agents of a folder. In a plugin, the folders are part of an agent's name. */
async function collect($: EngineInterface, folder: string, roles: Map<string, Role>, plugin?: string, depth = 0) {
  for (const { name, kind, isLink } of await $.fs.list(folder).catch(() => [])) {
    const path = `${folder}/${name}`
    if (kind === 'dir' || (isLink && !name.endsWith('.md'))) {
      if (depth < MAX_DEPTH) await collect($, path, roles, plugin && `${plugin}${name}:`, depth + 1)
    } else if (name.endsWith('.md')) {
      const found = parse(await $.fs.read(path).catch(() => ''))
      const own = found?.name ?? name.slice(0, -3)
      // With a colon it would pass as a plugin's.
      if (found && !own.includes(':') && !roles.has(`${plugin ?? ''}${own}`)) roles.set(`${plugin ?? ''}${own}`, found.role)
    }
  }
}

async function readRoles($: EngineInterface) {
  const roles = new Map<string, Role>()
  const { claude } = await places($)
  // The first of a name counts, as in Claude Code: the closest folder, then the person's own, then plugins.
  for (const folder of [...(await projectFolders($)).map(path => `${path}/.claude`), claude]) await collect($, `${folder}/agents`, roles)
  for (const { plugin, folder } of await pluginFolders($)) await collect($, `${folder}/agents`, roles, `${plugin}:`)
  return roles
}

/** What an agent of that type brings along, or undefined if nothing is known about it. */
export async function findRole($: EngineInterface, type: string | undefined): Promise<Role | undefined> {
  return !type ? undefined : READERS.test(type) ? READER : (await allRoles($)).get(type)
}

/** The agents that have a file, by type. */
export async function allRoles($: EngineInterface) {
  const now = await $.clock.now()
  if (!known || now - known.at > FRESH_MS) known = { at: now, roles: readRoles($).catch(() => new Map()) }
  return known.roles
}
