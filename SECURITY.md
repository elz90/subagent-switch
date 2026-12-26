# Security

## Report a weakness

Please don't open a public issue. Use [Report a vulnerability](https://github.com/elz90/subagent-switch/security/advisories/new) instead. Only the maintainer can see it.

## What the mod can and can't do

- It runs inside Claude Code with your permissions, like every mod.
- It starts one other program: Google's `agy`, from where its installers put it, from your PATH, or from the place in your settings. It never looks for it in the open project.
- On Linux it ends `agy` when Claude Code crashes, with `setpriv`. On Linux and macOS it also ends what is left of an agent before that agent goes on, with `sh`, `ps`, `grep`, `awk` and `kill`. Elsewhere `agy` ends by itself when it notices that Claude Code is gone, so a step that was running during a crash can still finish.
- It makes no network requests of its own, collects no data and has no dependencies.
- It doesn't change your settings or permission rules in Claude Code or `agy`, and doesn't read your Google or Claude sign-in. A copy of your `agy` settings and a hook, which make it ask first, are in `~/.gemini/antigravity-cli/subagent-switch`.
- With the switch on Gemini, `agy` asks before it runs a command or opens or changes a file, and Claude Code's permission mode and rules decide. This has limits: hooks for Claude's tools don't see Gemini's steps, Claude Code's sandbox doesn't cover them, and web searches are asked about only where a rule of yours is about them. In auto mode, commands run in Google's sandbox, and Google's own check judges those that have to leave it. With `"access": "full"` in your settings, nothing is checked. See [what Gemini may do](docs/configuration.md#access-what-gemini-may-do).
- As in Claude Code, rules compare text. `Bash(git push:*)` stops `git push`, but not a script that pushes. `Read(./.env)` stops `cat .env`, but not a search through all files.

As with any agent, a file or website that Gemini reads can contain text that tries to mislead it. Look at what it did before you rely on it.
