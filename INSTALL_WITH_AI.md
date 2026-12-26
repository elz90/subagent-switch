# Install with AI

This page is for the AI agent (usually Claude Code) that a person asked to install the Subagent Switch. It's also fine for people to read: it lists everything the installation does.

## What you're installing

The Subagent Switch is a mod (a plugin with code) for Claude Code. It adds a button that switches all subagents and workflows between Claude's own and Gemini. Gemini runs through Google's Antigravity CLI, `agy`, with the user's own Google sign-in.

**Tell the user this before you change anything, in their language and in your own words, and wait for their OK:**

- It's code that runs inside Claude Code with the user's permissions. It's open source, and all of it is in https://github.com/elz90/subagent-switch/tree/main/hooks.
- After the installation nothing is different yet: the switch starts on Claude.
- When they switch to Gemini, what Gemini works with goes to Google, under their Google plan: the tasks, their `CLAUDE.md` files, and the files and command outputs Gemini reads.
- Gemini may do what Claude may: Claude Code's permission mode and rules count for both, and where Claude would have to ask the user, they're asked about Gemini's step too. If they use "Bypass permissions" mode, Gemini also does almost everything unasked.

If the user would like a check first, download the repository to a temporary folder, read the code in `hooks/`, and tell them what you found.

## Rules for you

- Run only the commands on this page. If something else is needed, explain it and ask.
- Don't change the user's Claude Code settings, permission rules or `CLAUDE.md`. The mod needs none of that.
- Never ask for a password, code or key, and never type one in. The user signs in to Google alone, in their own browser.
- Say honestly what worked and what didn't.

## 1. Check Claude Code

Find the `claude` command. In the Claude desktop app it may not be on the PATH. Then use the program in the environment variable `CLAUDE_CODE_EXECPATH` wherever this page says `claude`:

- Bash (Linux, macOS, Git Bash): `"$CLAUDE_CODE_EXECPATH" --version`
- PowerShell: `& "$env:CLAUDE_CODE_EXECPATH" --version`

It has to be 2.1.336 or newer. With an older one the mod doesn't work. Then ask the user to update Claude Code first (in the desktop app, by updating the app). In a cloud session, or a desktop app session over SSH or in WSL, stop and tell the user to start a normal, local chat: mods don't work there.

## 2. Check Google's `agy`

```bash
agy --version
agy login --status
```

It has to be version 1.6 or newer. `agy update` brings an older one up to date.

If the command isn't found, look for it where its installers put it, because the PATH of a running app can be out of date:

- Linux and macOS: `~/.local/bin/agy`
- Windows: `%LOCALAPPDATA%\agy\bin\agy.exe`, or `agy.exe` in `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Google.AntigravityCLI_*`

**Not installed?** Ask the user if you may run Google's official installer:

- Linux and macOS: `curl -fsSL https://antigravity.google/cli/install.sh | bash`
- Windows, in PowerShell: `irm https://antigravity.google/cli/install.ps1 | iex`

**Not signed in?** Only the user can do that. Ask them to open a terminal, run `agy login`, sign in with Google in the browser window that opens, and tell you when it's done. Then check `agy login --status` again.

The mod can also be installed first. Until `agy` is ready, the switch stays on Claude and says what's missing.

## 3. Install the mod

```bash
claude plugin marketplace add elz90/subagent-switch
claude plugin install subagent-switch@subagent-switch
```

Claude Code then warns that "a hook may approve or rewrite every tool call" and that it "couldn't check what this hook does". Show that to the user. It says so about every mod, even one that does nothing. This mod steps in when a subagent or a workflow starts, and shows the steps of its own Gemini agents. It doesn't touch the other tool calls of the user's chat.

## 4. Check it

```bash
claude plugin list
```

`subagent-switch@subagent-switch` has to be there and enabled. You can't see or click the button yourself, so don't claim that it works before the user has seen it.

## 5. Tell the user what to do next

In their language, short, and with exact clicks:

1. **Look for the button.** In the desktop app it's under the message box, next to the model's name: **Subagents: Claude**. In the terminal and in VS Code there are two buttons above the message box. If it isn't there yet, start a new chat and send any message. (In a terminal, `/reload-plugins` also works.)
2. **Click it** when you want Gemini. Then it says **Subagents: Gemini**. `/subagents gemini` and `/subagents claude` do the same everywhere.
3. It counts for all chats, and they can switch back at any time.

Then offer to change the Gemini agents for them: the order, the default, the models, and what the agents may do. The skill `subagent-switch:gemini-subagents`, which comes with the mod, explains how. The default settings are a good start, so don't change anything unasked.

## If something goes wrong

- **`claude plugin` isn't a known command:** Claude Code is too old. See step 1.
- **The marketplace can't be added:** check the internet connection, and that `git --version` works. Without Git, ask the user to install it from https://git-scm.com/downloads. Show them the error.
- **The user sees no button:** it has to be a new chat with at least one message sent. Then see "I can't see the button" in https://raw.githubusercontent.com/elz90/subagent-switch/main/README.md.
- **"Gemini isn't set up yet":** go back to step 2.

## Update or remove

```bash
claude plugin update subagent-switch@subagent-switch
claude plugin uninstall subagent-switch@subagent-switch
claude plugin marketplace remove subagent-switch
```

The user's own settings for the mod, if there are any, are in `~/.claude/subagent-switch` (Windows: `C:\Users\<you>\.claude\subagent-switch`). Delete that folder only if the user asks for it. Leave `agy` installed: they may use it for other things. The mod's copies of its settings, in `~/.gemini/antigravity-cli/subagent-switch`, can go.
