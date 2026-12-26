# How it works

Claude Code lets [mods](https://code.claude.com/docs/en/plugins/mods/overview) step in where something happens: a tool is called, an agent starts, an agent takes its next step. The Subagent Switch uses that to change *who answers* for a subagent.

```mermaid
flowchart LR
    You --> Claude["Claude<br/>(your chat)"]
    Claude -->|starts a subagent| Switch{"Subagent<br/>Switch"}
    Switch -->|Claude| Own["Claude's own subagent"]
    Switch -->|Gemini| Agy["Google's agy program<br/>with your Google sign-in"]
    Agy -->|report| Claude
    Agy -.->|every step, for you to see| You
    Switch ~~~ Space[" "]
    style Space fill:none,stroke:none
```

## With the switch on Claude

The mod steps aside. Subagents and workflows are Claude Code's own. All that Claude knows about the mod is that it can change its settings for you.

## With the switch on Gemini

1. **Claude gets a short set of rules** with your next message: which jobs to hand over, what a good task contains, and to check the results. That happens once per chat, and again after Claude Code has compacted a long one. The rules are in [rules.md](../rules.md), and you can [write your own](configuration.md#rulesmd-when-claude-uses-gemini).
2. **Whatever agent is asked for becomes a Gemini one.** Claude's Explore and Plan agents may only read, so their stand-ins may too. Your own agents and those of your plugins take the instructions from their files along, with their effort, and only read if they have no tools for writing. Agents that need your connected tools (MCP) aren't offered to Claude meanwhile, because Gemini doesn't have those. Workflows are changed in the same way before they start.
3. **The mod starts `agy`** in the agent's folder and gives it the task, together with your `CLAUDE.md` rules, which `agy` wouldn't read by itself. They talk through the [Agent Client Protocol](https://antigravity.google/docs/cli/acp), which `agy` has for editors. `agy` does all the work on its own, with its own tools.
4. **`agy` asks before each step**, and [Claude Code's rules answer](#who-decides-what-gemini-may-do).
5. **The steps show up in Claude Code** as if a Claude agent had taken them: commands with their output, edits with the changed lines, searches. They only stand for what `agy` does. Nothing is run twice.
6. **The report goes to Claude.** Its last line names the model and says how the run ended:

   ```text
   [gemini-4-neon-xhigh · SUCCESS · conversation 0b1c2d3e-…]
   ```

A message to a running agent reaches Gemini in the middle of its work, without interrupting it. A finished agent goes on in the same Gemini conversation, even after a restart. If you stop an agent, its `agy` program is ended.

## Who decides what Gemini may do

`agy` asks whether it may run a command, or open or change a file. For each of these questions, the mod asks Claude Code what it would say if Claude wanted to do the same. Mods have a function for exactly that, so your mode and your rules count without being copied anywhere.

- **Claude Code would allow it:** `agy` gets a yes.
- **Claude Code would refuse it:** `agy` gets a no. Gemini also hears why, so that it can go on without the step. The report says what was refused.
- **Claude Code would ask you:** then it asks you, in its usual way, and `agy` waits for your answer.

On Windows, Gemini's commands are in PowerShell, and Claude's are mostly in Git Bash. So the mod asks about what Claude would have typed: `cat .env` for `Get-Content .env`. If a command could do more than that, because there's a variable in it, for example, it's never called harmless.

In auto mode, Claude Code's own check judges only what Claude does. So there `agy` uses [its own auto mode](configuration.md#auto-mode), and asks only about what that check doesn't see to: changes to files, deleting, and steps that one of your rules could mean.

## Gemini never silently becomes Claude

The Gemini agents are registered under Gemini's model names, which Claude's service doesn't know. So if the mod fails to answer a step, the step fails, and you see an error. It can't end up on Claude and use your limit without you noticing.

If Google turns a task away before Gemini has done anything, the mod tries up to three times in all. If your Gemini limit is used up, it doesn't, and tells Claude when the limit resets. If the limit runs out in the middle of a job, the last line of the report says `UNFINISHED` instead of `SUCCESS`, and Claude hears that the job isn't done.

## What is stored

Claude Code keeps a small store for each mod on your computer. This one holds the switch's position, the list of models your plan offers, when a used-up limit resets, and the conversation number of each Gemini agent, so that it can go on later. A task is kept there only until Gemini has received it. If it never does, it's deleted when ten newer ones wait, and very long tasks aren't stored at all.

Gemini's conversations are stored by `agy`, like the ones you have with it yourself, and they're in its list as well. Next to `agy`'s own settings, the mod keeps two small files for each kind of job (`~/.gemini/antigravity-cli/subagent-switch`): settings and a hook that make `agy` ask before each step.

## The files

| File | What's in it |
| --- | --- |
| [hooks/register.ts](../hooks/register.ts) | Decides who answers, and turns Gemini's work into an agent's steps |
| [hooks/agy.ts](../hooks/agy.ts) | Starts `agy` and talks to it |
| [hooks/permission.ts](../hooks/permission.ts) | Asks Claude Code what Gemini may do |
| [hooks/powershell.ts](../hooks/powershell.ts) | Puts PowerShell commands the way Claude would type them |
| [hooks/switch.tsx](../hooks/switch.tsx) | The button, `/subagents`, and what Claude is told |
| [hooks/config.ts](../hooks/config.ts) | Settings, finding `agy`, and your plan's models |
| [hooks/roles.ts](../hooks/roles.ts) | Reads your own agents' files |
| [hooks/workflow.ts](../hooks/workflow.ts) | Prepares workflow scripts for Gemini |
| [rules.md](../rules.md) | The rules for Claude |
| [skills/gemini-subagents](../skills/gemini-subagents/SKILL.md) | Shows Claude how to change your settings |
| [tests](../tests) | [How to run them](../CONTRIBUTING.md#tests) |

To see everything the mod listens to and does, without running it, download it and run `claude plugin validate .` in its folder.
