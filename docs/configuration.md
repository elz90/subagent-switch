# Change your Gemini subagents

It works without any settings. Everything on this page is optional.

## Just tell Claude

You don't have to edit anything yourself. Say it in any chat:

- "Make Helium my default Gemini subagent."
- "Put Hydrogen before Neon."
- "Add a Gemini subagent for translations that uses Hydrogen at low effort."
- "Let my Gemini subagents do everything without being blocked."

The mod comes with a skill that shows Claude how. You can also start it yourself with `/subagent-switch:gemini-subagents`.

## By hand

Your settings are one small file, `config.json`. Create the folder and the file if they aren't there yet:

| System | File |
| --- | --- |
| Windows | `C:\Users\<you>\.claude\subagent-switch\config.json` |
| Linux, macOS | `~/.claude/subagent-switch/config.json` |

If you've set `CLAUDE_CONFIG_DIR`, use that folder instead of `.claude`.

New chats use the changed file. For chats that are already open, restart Claude Code. (Your own [rules](#rulesmd-when-claude-uses-gemini) apply only to new chats.) If the file has a mistake, the default settings apply, and the mod says what's wrong when a chat starts and in `/subagents`.

These are the default settings. Copy them and change what you like:

```json
{
  "agents": [
    { "name": "gemini-neon", "model": "gemini-4-neon-xhigh", "use": "Default for any subagent work: coding, debugging, review, research." },
    { "name": "gemini-helium", "model": "gemini-helium-medium", "use": "Fast. Finding files, short summaries, small simple edits." },
    { "name": "gemini-hydrogen", "model": "gemini-4-hydrogen-xhigh", "use": "Mid-size alternative when neon is slow or limited." },
    { "name": "gemini-carbon", "model": "gemini-4-carbon-high", "use": "Alternative large model for a second opinion." }
  ],
  "access": "agy"
}
```

You can leave out `"agents"` or `"access"`. Then its default applies.

## `agents`: which ones, and their order

**The first agent is the default.** It gets every job for which Claude doesn't choose another one, and it stands in for Claude's own agent types, such as Explore, Plan and general-purpose. To change the order, move the lines. To remove an agent, delete its line. Your list replaces the whole default list.

| Key | What it is |
| --- | --- |
| `name` | What the agent is called: lowercase letters, digits and dashes, 41 at most. |
| `model` | The Gemini model and how hard it thinks. Run `agy models` in a terminal to see the ones your Google plan offers, and take the name from the first column. It has to begin with `gemini-`. |
| `use` | When Claude should pick this agent. Claude reads this sentence, so write it as you would tell a colleague. |

The end of a model's name is its effort: `-low`, `-medium`, `-high` or `-xhigh`. More effort gives better answers, but takes longer and uses more of your Gemini limit.

If your plan doesn't offer a model at that effort, the next lower one is used. Agents whose model your plan doesn't have at all are left out.

### Examples

The fast one as the default, and the big one only for hard jobs:

```json
{
  "agents": [
    { "name": "gemini-helium", "model": "gemini-helium-medium", "use": "Default for any subagent work." },
    { "name": "gemini-neon", "model": "gemini-4-neon-xhigh", "use": "Hard jobs: long debugging, big changes, careful reviews." }
  ]
}
```

A specialist of your own next to the default:

```json
{
  "agents": [
    { "name": "gemini-neon", "model": "gemini-4-neon-xhigh", "use": "Default for any subagent work." },
    { "name": "translator", "model": "gemini-4-hydrogen-low", "use": "Translating texts and language files." }
  ]
}
```

### For a single task

Claude can put these at the top of a task, and you can ask for them in your own words ("have Gemini look at this at low effort, without changing anything"):

- `effort: low`, `medium`, `high` or `xhigh`: another effort for this task.
- `access: read-only`: Gemini's tools for changing files are locked, and it's told to only look.

## `access`: what Gemini may do without asking

Gemini works in the background, so nobody can answer when it would like to ask for permission.

| Value | What it means |
| --- | --- |
| `"agy"` (default) | Your settings for Google's `agy` program decide. If you haven't changed them, that's its auto mode: Gemini reads files anywhere on your computer, edits files, and runs commands in a sandbox without a network. Google checks the commands that have to leave the sandbox, and refuses some. |
| `"full"` | Gemini does everything without a check and without a sandbox. Only what you've banned in `agy` yourself stays banned. |

**Auto mode is a check, not a wall.** What a task clearly asks for, it usually allows, even deleting a folder or pushing to GitHub. So Claude is told to rule such things out in its tasks, unless you want them.

**Without Google's sandbox, `agy` refuses every command.** That's so on Windows 10, on Windows 11 before version 24H2 with the update of August 2026, on some Linux systems, and with Google accounts from work or school. Gemini can still read and edit files whose path it knows, but it can't search folders or run tests, and you get a note about that. You have two choices:

- **Allow only commands that look.** Tell Claude: *"Let my Gemini subagents run commands that only look."* It then adds the rule below to `agy`'s own settings. With it, Gemini can list, read and search files and look into Git, but not run tests.
- **Allow everything:** set `"access": "full"`. Do that only where you'd let Claude Code run in "Bypass permissions" mode too.

`agy`'s own settings are in `~/.gemini/antigravity-cli/settings.json` (Windows: `C:\Users\<you>\.gemini\antigravity-cli\settings.json`). They also count when you use `agy` yourself. This is the rule for commands that only look. If there's an `"allow"` list already, add it there:

```json
{
  "permissions": {
    "allow": ["command(regex:^(ls|dir|cat|type|head|tail|wc|pwd|grep|findstr|Get-ChildItem|gci|Get-Content|gc|Select-String|sls|git (status|log|diff|show|blame|ls-files))( [^;&|<>`$()\\r\\n]*)?$)"]
  }
}
```

**In read-only tasks and in Claude Code's plan mode**, Gemini's tools for changing files are locked, whatever you choose here. It may still run commands, because it has no other way to search, and is told to use only those that look. Claude's own Explore agent works the same way.

## `agy`: where the program is

The mod finds `agy` where Google's installer, WinGet or Homebrew put it, and on your PATH. If yours is somewhere else, say where:

```json
{ "agy": "D:/tools/agy.exe" }
```

Write the whole path, without `~` or `%LOCALAPPDATA%`. On Windows, use `/`, or `\\` instead of `\`.

## `rules.md`: when Claude uses Gemini

While the switch is on Gemini, Claude gets [these rules](../rules.md) once per chat. They say which jobs to hand over, what a good task contains, and to check the results. If you want other rules, put your own next to `config.json`, in a file named `rules.md`. It replaces the built-in one. Where you write `{default}`, Claude sees the name of your default agent.

For example, if Gemini should only do web research:

```md
Do all work on files yourself. Hand only broad web research to `{default}`.
Check facts that matter at their source, and tell the user which model did the research.
```
