---
name: gemini-subagents
description: Change the user's Gemini subagents (Subagent Switch) - which there are, their order, the default, their models or effort, what they may do, or the rules for using them. Use when the user wants any of that changed.
---

1. Read `${CLAUDE_PLUGIN_ROOT}/docs/configuration.md`. It has the format, the default settings and examples.
2. Look for the user's own `config.json` and `rules.md` in `~/.claude/subagent-switch/` (or `$CLAUDE_CONFIG_DIR/subagent-switch/`). Often there are none yet, and the defaults apply. Change only what the user asked for.
3. Before you use a model, check that the first column of `agy models` lists it. Only those that begin with `gemini-` work. If `agy` isn't found, look in `~/.local/bin`, or on Windows in `%LOCALAPPDATA%\agy\bin` and `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.AntigravityCLI_*`.
4. If the user wants Gemini to do more, or without asking them, explain what is under "access" in that file. Usually a permission rule for Claude Code is enough, because those count for Gemini too. Get a clear yes before you add one or set `"access": "full"`.
5. Write the file. `"agents"` replaces the whole default list, so keep the agents the user didn't mention.
6. Tell the user what changed, and that it applies to new chats. For open ones they have to restart Claude Code.
