<div align="center">

<img src=".claude-plugin/icon.png" width="96" alt="">

# Subagent Switch

**One click decides who works for you in Claude Code: Claude's own subagents, or Gemini.**

[![Tests](https://github.com/elz90/subagent-switch/actions/workflows/test.yml/badge.svg)](https://github.com/elz90/subagent-switch/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Linux, Windows, macOS](https://img.shields.io/badge/works%20on-Linux%20%7C%20Windows%20%7C%20macOS-555.svg)

<img src="docs/images/demo.webp" width="860" alt="A click on the button under the message box switches Claude Code's subagents to Gemini. Three Gemini subagents fix the bugs in three folders, Claude checks their work and runs the tests, and another click switches back.">

</div>
<br>

Claude Code gives big jobs to subagents: research, searching a whole project, changes in many files. All of them use up the same Claude limit as your chat. If you also have a Google plan with Gemini, you have a second limit that this work could use.

Subagent Switch puts a button under the message box:

- **Subagents: Claude** – everything is exactly as Anthropic ships it.
- **Subagents: Gemini** – every subagent and workflow runs on Gemini. Claude stays in charge: it writes the tasks and checks the results.

It uses your normal Claude and Google sign-ins. There's no API key and nothing extra to pay. Gemini runs in Google's own [Antigravity CLI](https://antigravity.google/docs/cli/getting-started) (`agy`), unmodified, which is a use [Google permits](https://antigravity.google/docs/faq).

## Install

### Let Claude do it

Paste this into Claude Code:

```text
Please install the Subagent Switch for me. Read this file completely and follow it:
https://raw.githubusercontent.com/elz90/subagent-switch/main/INSTALL_WITH_AI.md

First tell me in a few plain sentences what it does and what it may do on my
computer, and wait for my OK. Then set it up, and tell me what I have to do myself.
```

### Or do it yourself

**1. Get Google's `agy` and sign in.** Skip this if you already use it.

Windows, in PowerShell:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

Linux and macOS:

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
```

Then open a new terminal and run `agy login`. Your browser opens, and you sign in with Google there.

**2. Add the switch to Claude Code.**

- **Desktop app:** click **Plugins** in the sidebar, then **Add** → **Add marketplace** → **Add from a repository**. Type `elz90/subagent-switch`, click the line **Use "elz90/subagent-switch"** below it, and then **Sync**. Next to **Subagent Switch**, click **Add to this computer** and **Continue**.
- **VS Code:** type `/plugins` into Claude Code. On the **Marketplaces** tab, add `elz90/subagent-switch`. Then install **Subagent Switch** on the **Plugins** tab.
- **Terminal:** type this into Claude Code:

  ```text
  /plugin install subagent-switch --marketplace elz90/subagent-switch
  ```

If Claude Code says that `git` is missing, install [Git](https://git-scm.com/downloads) first.

**3. Look under the message box.** If the button isn't there yet, start a new chat and send a message. It appears as soon as Claude is running in that chat.

You need Claude Code 2.1.336 or newer, which came out on 30 November 2026. It normally updates itself.

> [!NOTE]
> During the installation, Claude Code warns that "a hook may approve or rewrite every tool call". It says that about every mod, because it can't check what code does. This one steps in only when a subagent or a workflow starts, and shows the steps of its own Gemini agents. It doesn't touch what Claude does in your chat.

## Use

**Click the button.** It switches all your chats at once, without a restart. Agents that are already working finish first.

| | Where the button is |
| --- | --- |
| **Desktop app** | <img src="docs/images/desktop-app.png" width="560" alt="The button “Subagents: Gemini” under the message box, left of the model's name"> |
| **Terminal** | <img src="docs/images/terminal.png" width="560" alt="Two buttons above the message box: Gemini, which is ticked, and Claude"> |
| **VS Code** | <img src="docs/images/vscode.png" width="286" alt="Two buttons above the message box: Gemini, which is ticked, and Claude"> |

`/subagents gemini` and `/subagents claude` do the same everywhere.

Then just work as usual. Claude knows when a job is worth a Gemini agent, and you can ask for one too: *"Have three subagents look for bugs, one in each folder."*

<img src="docs/images/agents.png" width="620" alt="Claude says that three Gemini subagents are now looking for bugs, one in each folder, and that it will check what they report">

- **You see what Gemini does**, step by step: its commands, edits and searches appear like those of Claude's agents. You can stop an agent or send it a message.
- **You know who did the work.** Every report ends with the model's name.
- **Gemini can watch and listen.** Claude can't see videos or hear recordings, but Gemini can: *"Have a subagent watch demo.mp4 and tell me where it gets stuck."*
- **Plan mode is respected.** While Claude Code is in plan mode, Gemini may only look.
- **When your Gemini limit is used up**, you see until when, and one click brings back Claude's own agents. Nothing switches behind your back.

  <img src="docs/images/limit.png" width="560" alt="Above the message box: “Gemini's limit is used up until 16:36”, with the button “Use Claude's subagents”">

## What it saves

A small test: three jobs, each done from scratch several times. The dollars aren't a bill. They're what Claude's part would cost at Anthropic's list prices, and show how much of your Claude limit a job uses.

| Job | Claude alone | With Claude's subagents | With Gemini's subagents |
| --- | --- | --- | --- |
| Find 12 real quotes on the web | $0.85, 1 to 3 min | $2.05, 3 min | $0.82, 11 min |
| Fix 15 bugs in Django | $0.65, 1 to 3 min | $2.94, 3 to 16 min | $0.49, 20 min |
| Make 30 files translatable | $0.97, 3 min | $1.88, 3 min | $0.75, 6 min |

A script checked every result, and all of them were right.

- **Compared with Claude's own subagents**, Gemini's took 60 to 83% off Claude's usage. The prompts were the same.
- **Compared with Claude working alone**, they took only 3 to 25% off, and the job took 2 to 10 times as long. For jobs of this size, you don't need subagents.
- **Gemini's limit gets used up too:** one such job takes about 10 to 25% of the 5-hour limit of Google AI Pro.

<sub>Measured on 26 December 2026 on Linux, with three subagents for each job, Opus 5.6 at medium effort and Gemini Neon at extra high effort. The table shows the middle value: three runs of Claude alone, two with Claude's subagents, and one or two with Gemini's.</sub>

## The Gemini agents

| Agent | Model | Claude uses it for |
| --- | --- | --- |
| **`gemini-neon`** (default) | Gemini Neon, extra high effort | any subagent work: coding, debugging, review, research |
| `gemini-helium` | Gemini Helium, medium | fast, small things: finding files, short summaries |
| `gemini-hydrogen` | Gemini Hydrogen, extra high | when Neon is slow or limited |
| `gemini-carbon` | Gemini Carbon, high | a second opinion |

**You can change all of it:** the order, the default, the models, the effort, what the agents may do, and the rules that tell Claude when to use them. The easiest way is to tell Claude, for example *"Make Helium my default Gemini subagent."* Or edit one small file: **[Change your Gemini subagents](docs/configuration.md)**.

## What Gemini may do on your computer

Please read this before you switch it on.

- **Gemini may do what Claude may.** Before Gemini runs a command or opens or changes a file, Claude Code's own rules decide: your permission mode, what you've allowed and what you've banned. Where Claude would have to ask you, you're asked about Gemini's step too. In "Bypass permissions" mode, that means Gemini does almost everything unasked. You can [choose something else](docs/configuration.md#access-what-gemini-may-do).
- **In auto mode**, Gemini's commands run in Google's sandbox, and Google's own check judges those that have to leave it, as Anthropic's does with Claude's. What looks risky is refused. What you've banned stays banned, and where you want to be asked first, you're asked.
- **What Gemini works with goes to Google**, under the terms of your Google plan: the task, your `CLAUDE.md` files (the project's, your personal one and `CLAUDE.local.md`), the instructions of your own agents, and the files, command outputs and search results Gemini sees.
- **The mod itself sends nothing anywhere.** It has no server and collects no data. It never sees your passwords or sign-in keys, because `agy` handles the Google sign-in itself.

## Good to know

<details>
<summary><b>I can't see the button</b></summary>

- Start a **new** chat and send a message. The button comes when Claude is running, which can take a few seconds.
- In VS Code, Claude Code first has to trust your folder. Send a message and confirm its question.
- Check your version. It has to be 2.1.336 or newer. Type `/status` into a chat, or run `claude --version` in a terminal.
- In the desktop app, mods don't work in SSH and WSL sessions, or in cloud sessions.
- `/subagents` works even where there's no button. If Claude Code doesn't know the command, the mod isn't installed or is turned off. Look under **Plugins** in the desktop app's sidebar, or run `claude plugin list` in a terminal.
</details>

<details>
<summary><b>It says that Gemini isn't set up yet</b></summary>

Open a terminal and run `agy login`. If the command isn't found, install `agy` first (see above). When you've signed in, click the button again.
</details>

<details>
<summary><b>Gemini isn't allowed to do something</b></summary>

Then Claude Code's rules don't allow it, you said no, or nobody could be asked, as in `claude -p`. The agent's report says which steps were refused, and Claude can do them instead. To allow more, change Claude Code's permissions, as you would for Claude itself. [All the details](docs/configuration.md#access-what-gemini-may-do).
</details>

<details>
<summary><b>"The safety classifier was unavailable when reviewing this subagent's work"</b></summary>

You see this note in auto mode, with every Gemini report. Claude Code's safety check covers only what Claude does, so it asks Claude to check Gemini's work carefully. Claude is told to do that anyway.
</details>

<details>
<summary><b>Which Google plan do I need?</b></summary>

Any personal plan works with `agy`, even the free one. The free plan and AI Plus have a weekly limit. AI Pro and Ultra have much higher limits, one that refreshes every five hours and a weekly one ([Google's overview](https://antigravity.google/docs/plans)). `agy usage` shows what's left. The mod uses only models that your plan offers.

The default agent thinks as hard as it can. That gives the best results, but uses a lot of your limit. If yours runs out quickly, tell Claude: *"Set my Gemini subagents to medium effort."*

If you've bought AI credits from Google and allowed `agy` to use them after your limit, Gemini agents can use them up too.
</details>

<details>
<summary><b>Does it save Claude usage?</b></summary>

Yes, when Claude would use its own subagents otherwise: in [a small test](#what-it-saves), its usage went down by 60 to 83%. What Gemini's agents do runs on your Google plan. Claude still writes the tasks, reads web pages and checks the results, and that part uses your Claude limit.
</details>

<details>
<summary><b>What about my own agents, plugins, workflows and "ultracode"?</b></summary>

With the switch on Gemini, they run on Gemini. Your own agents and those of your plugins take their instructions along. If they have no tools for changing files, Gemini's are locked too.

A few things can't run on Gemini: agents that need your connected tools (MCP) or exist only in a command line, copies of the current chat ("fork"), workflows inside a workflow, and Claude Code's built-in ones, whose code can't be read. Claude is told so and finds another way. Claude's small helper for opening web pages (`web-fetch`) stays with Claude.
</details>

<details>
<summary><b>What if something fails?</b></summary>

The agent reports the error, and Claude tells you. A Gemini agent never turns into a Claude one unnoticed.
</details>

## Tested on

| | Linux | Windows 11 | macOS |
| --- | --- | --- | --- |
| Desktop app, by hand | ✅ | ✅ | not yet |
| Terminal | ✅ | ✅ | automatic tests |
| VS Code | ✅ | ✅ | not yet |

The [automatic tests](https://github.com/elz90/subagent-switch/actions/workflows/test.yml) run real Claude Code sessions with a stand-in for Gemini, on Windows, macOS, Ubuntu, Debian, Fedora and Arch Linux. If you try it where it says "not yet", [tell me how it went](https://github.com/elz90/subagent-switch/issues). Alpine Linux isn't possible, because `agy` doesn't run there.

## Update or remove it

The easiest way: tell Claude *"Update the Subagent Switch plugin"*, or *"Remove"* it.

You can also turn it off or remove it yourself. In the desktop app, click **Plugins** in the sidebar and **Show all** next to **Your plugins**, and open the **⋯** menu of Subagent Switch. In VS Code, type `/plugins`. In a terminal:

```bash
claude plugin update subagent-switch@subagent-switch
claude plugin disable subagent-switch@subagent-switch
claude plugin uninstall subagent-switch@subagent-switch
claude plugin marketplace remove subagent-switch
```

After an update, restart Claude Code.

The mod doesn't change your other settings, so there's nothing to undo. If you made your own settings for it, they're in `~/.claude/subagent-switch` (Windows: `C:\Users\<you>\.claude\subagent-switch`). Google's `agy` stays installed, with the conversations it had. Only its folder `~/.gemini/antigravity-cli/subagent-switch` belongs to the mod.

## More

- [How it works](docs/how-it-works.md)
- [Change your Gemini subagents](docs/configuration.md)
- [Help or report a problem](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md)

**Similar projects.** [cc-multi-cli-plugin](https://github.com/greenpolo/cc-multi-cli-plugin) brings ChatGPT, Gemini and Grok into Claude Code, also as the main AI of a chat. The idea that Claude Code's rules should count for Gemini as well comes from there. [agy-staff](https://github.com/keli-wen/agy-staff) gives Gemini single jobs with commands of its own, and has measured when that pays off. [antigravity-for-claude-code](https://github.com/yuting0624/antigravity-for-claude-code), [GeminiClaude](https://github.com/Tu2525/GeminiClaude) and [clauderipple](https://github.com/PBJ-2/clauderipple) connect the two in yet other ways.

## License

[MIT](LICENSE). This is a community project. It isn't made or endorsed by Anthropic or Google. Claude and Gemini are trademarks of their owners.
