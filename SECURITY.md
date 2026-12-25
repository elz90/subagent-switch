# Security

## Report a weakness

Please don't open a public issue. Use [Report a vulnerability](https://github.com/elz90/subagent-switch/security/advisories/new) instead. Only the maintainer can see it.

## What the mod can and can't do

- It runs inside Claude Code with your permissions, like every mod.
- It starts one other program: Google's `agy`, from where its installers put it, from your PATH, or from the place in your settings. It never looks for it in the open project.
- On Linux it ends `agy` when Claude Code crashes, with `setpriv`. On Linux and macOS it also ends what is left of an agent before that agent goes on, with `sh`, `ps`, `grep`, `awk` and `kill`. Elsewhere `agy` ends by itself when it notices that Claude Code is gone, so a step that was running during a crash can still finish.
- It makes no network requests of its own, collects no data and has no dependencies.
- It doesn't change your Claude Code settings or permission rules, and doesn't read your Google or Claude sign-in.
- With the switch on Gemini, `agy` decides what Gemini's steps may do, not Claude Code's permission rules and hooks. Bans on a single agent or workflow in Claude Code (`permissions.deny`) stay in force. With `"access": "full"` in your settings, nothing is checked. See [Change your Gemini subagents](docs/configuration.md#access-what-gemini-may-do-without-asking).

As with any agent, a file or website that Gemini reads can contain text that tries to mislead it. Look at what it did before you rely on it.
