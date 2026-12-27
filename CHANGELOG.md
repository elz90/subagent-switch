# Changes

## 1.2.0 – 2026-12-27

**Claude gets no more instructions.**

- With the switch on Gemini, Claude used to get a page of rules: when to use subagents, how to describe a task, and to check the results. Today's models know all that, and [Anthropic advises](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices#subagent-orchestration) to let them decide. So Claude now uses Gemini's agents as it does its own. The few things it can't know are in their descriptions.
- Because of that, Claude may do more jobs itself. If you'd like it to hand over more, [tell it so](docs/configuration.md#rulesmd-have-claude-hand-over-more) in a sentence. Your own `rules.md` works as before.
- If your Gemini limit runs out, Claude hears that only you can switch back.

## 1.1.1 – 2026-12-26

- On Windows, Gemini can look around again in tasks that may only look, as in plan mode. In the desktop app, every command was refused there, even `Get-ChildItem`, so Gemini had to guess the names of files.
- If your Gemini limit runs out in the middle of a job, the report says that the job isn't finished. Before, it ended with `SUCCESS`, and Claude or a workflow could take half a job for a whole one.
- Claude no longer gives web research to Gemini as a job that may only look. Gemini can't open any pages then, and in a test it made up addresses.
- In the desktop app on Windows, you're asked less often about steps that only look, such as a search with `Select-String`
- On Windows, `expand` and `sort.exe /O` no longer count as commands that only look. They can write files.

## 1.1.0 – 2026-12-26

**Gemini now follows Claude Code's rules.**

- Your permission mode, and what you've allowed or banned in Claude Code, count for Gemini's steps too. Where Claude would have to ask you, you're asked about Gemini as well. Before, only the settings of Google's `agy` counted. [What that means for you](docs/configuration.md#access-what-gemini-may-do)
- On Windows, your rules for `Bash` count for Gemini's PowerShell commands, whatever they're called there
- Gemini can run commands on computers without Google's sandbox, such as those with Windows 10. Before, `agy` refused them all there.
- Read-only tasks can only run commands that look
- A message reaches an agent in the middle of its work, without interrupting it
- Switching to Gemini, and `/subagents`, tell you how much of your Gemini limit is left
- Claude knows that Gemini can watch videos and listen to recordings, and can have it do that
- You see what Gemini is thinking
- After you've changed your Google plan, its models are used at once
- Needs Claude Code 2.1.336 and `agy` 1.6

If you've chosen `"access": "agy"` or `"full"` yourself, that stays as it is.

Thanks to [cc-multi-cli-plugin](https://github.com/greenpolo/cc-multi-cli-plugin) and [antigravity-for-claude-code](https://github.com/yuting0624/antigravity-for-claude-code) for ideas.

## 1.0.0 – 2026-12-25

The first public version.

- A button that switches all subagents and workflows between Claude and Gemini, in every open chat, without a restart
- `/subagents` does the same in every app
- Four Gemini agents that you can change, reorder and replace
- Works on Linux, Windows and macOS, and finds Google's `agy` by itself
