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
3. **The mod starts `agy`** in the agent's folder and gives it the task, together with your `CLAUDE.md` rules, which `agy` wouldn't read by itself. `agy` does all the work on its own, with its own tools.
4. **Its steps show up in Claude Code** as if a Claude agent had taken them: commands with their output, edits with the changed lines, searches. They're only shown. Nothing is run twice.
5. **The report goes to Claude.** Its last line names the model and says how the run ended:

   ```text
   [gemini-4-neon-xhigh · SUCCESS · conversation 0b1c2d3e-…]
   ```

A message to a running agent stops it after its current step, and it goes on with your message in the same Gemini conversation. That also works after a restart. If you stop an agent, its `agy` program is ended.

## Gemini never silently becomes Claude

The Gemini agents are registered under Gemini's model names, which Claude's service doesn't know. So if the mod fails to answer a step, the step fails, and you see an error. It can't end up on Claude and use your limit without you noticing.

If `agy` refuses a step, because in the background it can't ask you, it ends the whole job there. The mod then lets Gemini do the rest without it. The report says what was refused, so that Claude can do it.

If Google turns a task away before Gemini has done anything, the mod tries up to three times in all. If your Gemini limit is used up, it doesn't, and tells Claude when the limit resets.

## What is stored

Claude Code keeps a small store for each mod on your computer. This one holds the switch's position, the list of models your plan offers, when a used-up limit resets, and the conversation number of each Gemini agent, so that it can go on later. A task is kept there only until Gemini has received it. If it never does, it's deleted when ten newer ones wait, and very long tasks aren't stored at all.

Gemini's conversations are stored by `agy`, like the ones you have with it yourself.

## The files

| File | What's in it |
| --- | --- |
| [hooks/register.ts](../hooks/register.ts) | Decides who answers, and turns Gemini's work into an agent's steps |
| [hooks/agy.ts](../hooks/agy.ts) | Runs `agy` and reads what it reports |
| [hooks/switch.tsx](../hooks/switch.tsx) | The button, `/subagents`, and what Claude is told |
| [hooks/config.ts](../hooks/config.ts) | Settings, finding `agy`, and your plan's models |
| [hooks/roles.ts](../hooks/roles.ts) | Reads your own agents' files |
| [hooks/workflow.ts](../hooks/workflow.ts) | Prepares workflow scripts for Gemini |
| [rules.md](../rules.md) | The rules for Claude |
| [skills/gemini-subagents](../skills/gemini-subagents/SKILL.md) | Shows Claude how to change your settings |
| [tests](../tests) | [How to run them](../CONTRIBUTING.md#tests) |

To see everything the mod listens to and does, without running it, download it and run `claude plugin validate .` in its folder.
