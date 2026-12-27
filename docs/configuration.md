# Change your Gemini subagents

It works without any settings. Everything on this page is optional.

## Just tell Claude

You don't have to edit anything yourself. Say it in any chat:

- "Make Helium my default Gemini subagent."
- "Put Hydrogen before Neon."
- "Add a Gemini subagent for translations that uses Hydrogen at low effort."
- "Let my Gemini subagents do everything without asking me."

The mod comes with a skill that shows Claude how. You can also start it yourself with `/subagent-switch:gemini-subagents`.

## By hand

Your settings are one small file, `config.json`. Create the folder and the file if they aren't there yet:

| System | File |
| --- | --- |
| Windows | `C:\Users\<you>\.claude\subagent-switch\config.json` |
| Linux, macOS | `~/.claude/subagent-switch/config.json` |

If you've set `CLAUDE_CONFIG_DIR`, use that folder instead of `.claude`.

New chats use the changed file. For chats that are already open, restart Claude Code. (Your own [rules](#rulesmd-have-claude-hand-over-more) apply only to new chats.) If the file has a mistake, the default settings apply, and the mod says what's wrong when a chat starts and in `/subagents`.

These are the default settings. Copy them and change what you like:

```json
{
  "agents": [
    { "name": "gemini-neon", "model": "gemini-4-neon-xhigh", "use": "Default for any subagent work: coding, debugging, review, research." },
    { "name": "gemini-helium", "model": "gemini-helium-medium", "use": "Fast. Finding files, short summaries, small simple edits." },
    { "name": "gemini-hydrogen", "model": "gemini-4-hydrogen-xhigh", "use": "Mid-size alternative when neon is slow or limited." },
    { "name": "gemini-carbon", "model": "gemini-4-carbon-high", "use": "Alternative large model for a second opinion." }
  ],
  "access": "claude"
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
- `access: read-only`: Gemini may [only look](#tasks-that-only-look).

## `access`: what Gemini may do

| Value | What it means |
| --- | --- |
| `"claude"` (default) | Gemini may do what Claude may. Claude Code's permission mode and your rules decide, and where Claude would have to ask you, you're asked about Gemini's step too. |
| `"agy"` | Your settings for Google's `agy` program decide. If you haven't changed them, that's its auto mode, with a sandbox if your computer has one. Only what `agy` would ask you about is decided by Claude Code. |
| `"full"` | Gemini does everything without a check. |

What you've banned in `agy`'s own settings stays banned, whatever you choose here. What you've allowed there counts only with `"agy"`. Mind that on Windows, `agy` ignores simple rules for commands, such as `command(git push)`. There it needs a pattern: `command(regex:.*git push.*)`.

### With `"claude"`

**Your permission rules in Claude Code count for both.** With `Bash(git push:*)` under "deny", Gemini can't push either. With `Read(./.env)` there, it can't open that file, and can't use commands such as `cat` on it either. With `Bash(npm test:*)` under "allow", it runs your tests without asking. Rules for `Edit`, `WebSearch` and MCP tools count too.

On Windows, Gemini works in PowerShell. Your rules for `Bash` count there as well, whatever PowerShell calls the same thing: `Bash(rm:*)` is also about `Remove-Item` and `del`.

| Claude Code's mode | What happens with a step that no rule mentions |
| --- | --- |
| Ask permissions | You're asked, unless the step only looks |
| Accept edits | Gemini edits files in the project. You're asked about commands |
| Auto | Gemini changes files in the project and runs commands in Google's sandbox. [More about that](#auto-mode) |
| Bypass permissions | It's done. You're asked only where Claude would be as well, as before `rm -rf /` |
| Plan | Gemini may only look |

Good to know:

- **"Yes, and don't ask again"** counts for all of Gemini's commands in that project, not only for similar ones. Your bans and the rules under "ask" stay in force, and you're still asked about commands as dangerous as `rm -rf /` and about files outside the project.
- **Where nobody can be asked**, as in `claude -p`, the step is refused. Gemini goes on without it, and the report says so.
- **Hooks** that you've set up for Claude's tools don't see Gemini's steps.
- **Claude Code's sandbox** doesn't cover Gemini's commands. If yours is on, you're asked about commands that Claude could run in it unasked.
- **Web searches** aren't asked about, unless a rule of yours is about `WebSearch`.
- **What Gemini types into a running program** is asked about like a command.
- **Your own settings for `agy`** stay as they are. The mod puts its own, which make `agy` ask first, into `~/.gemini/antigravity-cli/subagent-switch`. You can delete that folder at any time.

### Auto mode

Claude Code's own check judges only what Claude does. For Gemini, Google's auto mode takes its place:

- **Commands** run in a sandbox, without internet and with few places outside your project where they could change anything. If one has to leave the sandbox, a second Gemini judges it. What that finds risky, such as `git push`, is refused.
- **Files** in your project are Gemini's to change. You're asked about others, and about those that steer other programs, such as Git's hooks or `.npmrc`. Reading is fine everywhere, as it is for Claude.
- **Your rules** come first: what you've banned stays banned, and where you want to be asked, you're asked. That's also the case before a whole project is deleted.

If your computer or your Google account doesn't have this mode, you're asked about commands instead.

### Tasks that only look

In read-only tasks and in Claude Code's plan mode, Gemini's tools for changing files are locked, and only commands that look are allowed, such as `ls`, `grep` or `git log`. Claude Code judges that, as it does for Claude. On Windows, it judges what Claude would type in Git Bash for the same thing. If that isn't certain, as with a variable or code in braces, the command is refused. Simple filters such as `Where-Object { $_.Length -gt 1mb }` are fine. This applies whatever you choose above.

## `agy`: where the program is

The mod finds `agy` where Google's installer, WinGet or Homebrew put it, and on your PATH. If yours is somewhere else, say where:

```json
{ "agy": "D:/tools/agy.exe" }
```

Write the whole path, without `~` or `%LOCALAPPDATA%`. On Windows, use `/`, or `\\` instead of `\`.

## `rules.md`: have Claude hand over more

Claude decides by itself when to use subagents, as it does without this mod. Often it does a job itself, because that's quicker. If you'd rather save Claude usage, say so in a file named `rules.md`, next to `config.json`. Claude gets it once per chat, as long as the switch is on Gemini. Where you write `{default}`, it sees the name of your default agent. For example:

```md
I want to save Claude usage. Hand broad web research, changes in many files and long debugging to `{default}` without being asked.
```

One or two sentences are enough. Today's models work best with few instructions.
