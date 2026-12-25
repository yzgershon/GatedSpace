<div align="center">

<img src=".github/assets/icon.png" width="92" alt="GatedSpace icon" />

# GatedSpace

### An agentic development environment for Windows and macOS

Bring Claude Code, Codex, your terminal, and a browser into one workspace.
Follow edits in Live code, work with agents side by side, and keep each
project's conversations and tools together. Other CLI agents, including
Gemini and Copilot, can run in terminal panes.

**Free. No GatedSpace account required. Your workspace stays local.**

[![Release](https://img.shields.io/github/v/release/yzgershon/GatedSpace?label=release&color=2b4fd7)](https://github.com/yzgershon/GatedSpace/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/yzgershon/GatedSpace/total?color=2b4fd7)](https://github.com/yzgershon/GatedSpace/releases)
[![CI](https://github.com/yzgershon/GatedSpace/actions/workflows/ci.yml/badge.svg)](https://github.com/yzgershon/GatedSpace/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Windows%2010%2F11-x64-0078D6)](https://github.com/yzgershon/GatedSpace/releases/latest)
[![Mac](https://img.shields.io/badge/macOS%2015%2B-Intel%20%7C%20Apple%20silicon-24292f)](https://github.com/yzgershon/GatedSpace/releases/tag/mac-v1.18.85)
[![License](https://img.shields.io/badge/license-Elastic%202.0-blue)](./LICENSE.md)

[**Windows**](#windows) &nbsp;&bull;&nbsp;
[**Mac**](#mac) &nbsp;&bull;&nbsp;
[What it does](#what-it-does) &nbsp;&bull;&nbsp;
[Build from source](#build-from-source) &nbsp;&bull;&nbsp;
[Report an issue](https://github.com/yzgershon/GatedSpace/issues)

<br />

![GatedSpace in Dracula with Codex Live code, Claude Code in a terminal, and the built-in browser](.github/assets/hero-dracula.png)

<sub>One project, multiple perspectives. The Dracula theme brings conversations, tools, and previews into the same workspace.</sub>

</div>

## Download

### Mac

Choose **Apple menu → About This Mac**. Look for **Processor** or **Chip** and check that you're running macOS 15 Sequoia or later.

| What you see | GatedSpace 1.18.85 |
|---|---|
| Intel Core, including the [16-inch MacBook Pro from 2019](https://support.apple.com/en-us/111932) | [Download for Intel (x64)](https://github.com/yzgershon/GatedSpace/releases/download/mac-v1.18.85/GatedSpace-1.18.85-mac-x64.dmg) |
| Apple M-series | [Download for Apple silicon (arm64)](https://github.com/yzgershon/GatedSpace/releases/download/mac-v1.18.85/GatedSpace-1.18.85-mac-arm64.dmg) |

1. If you need Git, run `xcode-select --install` in Terminal and finish [Apple’s Command Line Tools setup](https://developer.apple.com/documentation/xcode/installing-the-command-line-tools). Full Xcode, Homebrew, Node.js and Bun are unnecessary for the packaged app.
2. Open the disk image, drag **GatedSpace** into **Applications**, then eject the image. Launch GatedSpace from Applications.
3. These builds are **ad-hoc signed** and lack Apple notarization. If macOS cannot verify the developer, check the [release and checksums](https://github.com/yzgershon/GatedSpace/releases/tag/mac-v1.18.85). Only if you trust the download, follow [Apple’s instructions](https://support.apple.com/en-us/102445) to choose **System Settings → Privacy & Security → Open Anyway** after trying to open the app. Stop if the file is damaged or macOS reports malware.
4. Choose **Use this Mac without an account** to work locally. Select **Install & connect** for Codex or Claude Code, then sign in with your provider. You can also skip setup and open a folder.

Install Mac updates manually from [Releases](https://github.com/yzgershon/GatedSpace/releases). Quit the app and replace the copy in Applications. The Ollama pane, offline Flow dictation and GatedSpace computer control are available on Windows only.

### Windows

Download the [Windows x64 installer](https://github.com/yzgershon/GatedSpace/releases/latest/download/GatedSpace-x64.exe) for Intel or AMD PCs.
For the last native Windows ARM64 installer, see [release 1.18.71](https://github.com/yzgershon/GatedSpace/releases/tag/desktop-v1.18.71).

The public Windows x64 app auto-updates from this repository's releases after install.

### "Windows protected your PC"?

The Windows installers are unsigned, so SmartScreen may show a warning on first
run. Click **More info**, then **Run anyway**. Every installer is built from
this repository's source by GitHub Actions, and you can audit the exact build in
the [Actions tab](https://github.com/yzgershon/GatedSpace/actions).

## What it does

- **Parallel agents.** Open native Claude Code and Codex conversations side
  by side. Use separate git worktrees when agents need isolated changes.
  Terminal panes support other CLI agents, including Gemini and Copilot.
- **Live code.** Watch real file edits with syntax highlighting, line numbers,
  file tabs, and diffs while keeping the conversation alongside the code.
- **Built-in browser.** Preview your project beside the agents working on it.
  Recognizable favicons, resizable previews, and Open in Chrome keep browsing
  close to your work.
- **Floating tabs.** Switch between arrangements of panes, with compact
  thumbnails on hover and independent layouts for each tab.
- **Workspaces.** One project, many worktrees. Create, switch, and tear down
  branches without touching your main checkout.
- **Built-in terminals.** Run commands and inspect output beside your
  conversations. Terminal history and workspace state can be restored.
- **Review before you merge.** Built-in diff view for each workspace, then
  open in your editor of choice.
- **Find your work.** Search files by name or words, and search recent sessions
  by their title, project, or conversation content. Opening a session that is
  already running takes you to its existing pane.
- **Named accounts.** Add Claude and Codex accounts with recognizable
  nicknames, inspect their available usage, and switch accounts from a session.
- **Built-in voice typing.** The Windows installer includes offline Flow dictation
  and its speech model.
- **Local workspace storage.** Public builds do not require a GatedSpace cloud
  account. Agent requests still use your selected provider and its account.

## How it relates to Superset

GatedSpace is a fork of [Superset](https://github.com/superset-sh/superset)
(see [NOTICE.md](./NOTICE.md); this project is not affiliated with Superset, Inc.).

| | Superset (upstream) | GatedSpace |
|---|---|---|
| Platforms | macOS, Linux | Windows 10/11 x64 and macOS 15+ Intel and Apple silicon |
| Account | Sign-in + cloud backend | None. Fully local |
| Price | Free tier + paid plans | Free. Every feature unlocked |

## Requirements

- **Windows 10/11** on x64 or **macOS 15+** on Intel or Apple silicon.
- **Your own ChatGPT or Claude account** with access to the selected agent and an internet connection for cloud agent work.

Windows bundles Git. Mac uses the Git installation on your computer. Both support
existing repositories and can open a local project without a GitHub account or
configured Git identity.

### First run

1. Open GatedSpace and follow the setup screen. A GatedSpace account is optional.
2. Choose **Install & connect** beside [Codex](https://github.com/openai/codex)
   or [Claude Code](https://code.claude.com/docs/en/setup). GatedSpace runs the official
   installer and offers browser sign-in. If the CLI is already installed, choose
   **Connect account**. Use **Recheck** to refresh installation status.
3. Choose **Open folder** or **New project**. GatedSpace prepares local history
   when needed without uploading or committing your existing files.

Return to setup through **Settings → Account → Agent accounts**. Public releases do not
require a GatedSpace cloud sign-in or an Electron account callback. Native agent
installs are detected without restarting GatedSpace.

**Optional:** [GitHub CLI](https://cli.github.com/) (`gh`) is used for GitHub
features such as pull requests and private repositories. Use the [Mac instructions](https://github.com/cli/cli/blob/trunk/docs/install_macos.md)
or run `winget install --id GitHub.cli -e` on Windows, then run `gh auth login`. It is not required
to open a local folder or use an agent. Terminal-based workflows that specifically
need Bash can use [Git for Windows](https://git-scm.com/download/win).

## Build from source

For macOS, see the [native Mac build workflow](.github/workflows/build-macos.yml) and [Mac release instructions](docs/RELEASING.md#mac-installers). For Windows, run the following commands.

```bash
git clone https://github.com/yzgershon/GatedSpace.git
cd GatedSpace
bun install
cd apps/desktop
bun run compile:app
bun run package -- --publish never
```

Requires [Bun](https://bun.sh) (see `.bun-version`), Node.js, and on Windows
the Visual Studio 2022 C++ build tools for native modules. Public builds set
`NEXT_PUBLIC_LOCAL_ONLY=1` at compile time to bake in local-only mode.

## Inside the workspace

These screenshots use Orbit, a fictional example project, in the actual desktop
app. Conversations, code, the browser, and terminals share the Dracula theme.
Codex's edit and test results are real; Claude Code is shown ready for input.

### Follow the code

Live code keeps the edited file and its conversation together. Switch files,
inspect a diff, or follow the agent's next edit.

![Live code with syntax highlighting and the agent conversation alongside it](.github/assets/live-code.png)

### Keep the browser close

Inspect the project where you are working. The sidebar browser has its own tabs,
favicons, navigation controls, and preview sizing.

![The Orbit example project running in GatedSpace's built-in browser](.github/assets/browser.png)

### Work across agents and tools

Give Claude Code and Codex their own panes, and keep a terminal nearby for tests
and commands. Resize the arrangement to suit the task.

![Codex's completed change, Claude Code ready for input, and six passing tests in a terminal](.github/assets/agents-terminal.png)

## Contributing

Bug reports and pull requests are welcome. Start with
[CONTRIBUTING.md](./.github/CONTRIBUTING.md) for the PR process,
[DEVELOPMENT.md](./docs/DEVELOPMENT.md) for the dev setup, and
[SECURITY.md](./.github/SECURITY.md) for reporting vulnerabilities.

## Credits & license

GatedSpace is a modified version of [Superset](https://github.com/superset-sh/superset)
by Superset, Inc. The upstream team deserves the credit for the product
design and the vast majority of the code. This fork adds the Windows port,
the local-only mode, and the rebrand; it is **not affiliated with or endorsed
by Superset, Inc.**

Licensed under the [Elastic License 2.0](./LICENSE.md), same as upstream.
See [NOTICE.md](./NOTICE.md) for details.
