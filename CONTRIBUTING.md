# Help or report a problem

## Something doesn't work?

Open an [issue](https://github.com/elz90/subagent-switch/issues/new/choose). It helps to know your system, the versions (`claude --version` and `agy --version`), and what you did, expected and saw. Please remove private things from logs and pictures first.

Reports from macOS and VS Code are especially welcome, because I can't test there myself.

## Change the code

Try your copy without installing it:

```bash
claude --plugin-dir path/to/subagent-switch
```

Claude Code runs the TypeScript files directly, so there's nothing to build. For the exact types, run `claude plugin validate .` once: it writes them to `.claude-plugin/types`.

### Tests

```bash
claude plugin validate .      # the files are in order, and the types fit
claude plugin test .          # the parts, one by one (about a second)
node tests/e2e/run.mjs        # whole Claude Code sessions (about a minute)
```

None of them need an account or cost anything. The last one runs the real Claude Code, but a small script plays the main Claude, and [a stand-in](tests/e2e/fake-agy.mjs) plays `agy`. GitHub runs all three on Windows, macOS and several kinds of Linux for each change, and once a week with the newest Claude Code.

### Please keep in mind

- **Claude mode has to stay exactly as Anthropic ships it.**
- **Gemini must never turn into Claude unnoticed.** Every way for an agent to start or go on needs a test for that.
- **Claude gets no instructions from this mod,** only the descriptions of the agents. They cost everybody tokens in every chat, so keep them short.
- Explain things in plain words. Many users aren't programmers.

### Release a new version

People only get an update when the version number changes. So raise `version` in [.claude-plugin/plugin.json](.claude-plugin/plugin.json), describe the changes in [CHANGELOG.md](CHANGELOG.md), and create a release with the same number on GitHub.
