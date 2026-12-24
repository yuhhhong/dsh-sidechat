# dsh-sidechat

[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/yuhhhong/dsh-sidechat/)

[中文](<./README.md>) | English

> [!IMPORTANT]
> **Maintenance notice**
>
> We recommend using the official Sidechat plugin if your version of DSH supports it. We have no plans for further updates to this plugin unless special circumstances arise.

A side chat plugin for DeepSeek Harness (DSH). It opens temporary side conversations in the right sidebar with a snapshot of the main conversation's background, so you can investigate questions, clarify details, or explore tangents without adding the discussion process to the main conversation context.

## Key Features

- **Background snapshot and context isolation**: Captures a snapshot of the main conversation up to the latest completed turn when opened. Later progress in the main conversation is not automatically synced, and side chat replies or completion notices are not sent back to the main conversation.
- **On-demand managed subagents**: Runs each side chat on a DSH-managed continuable subagent. Opening a blank tab only saves the background snapshot and settings; the subagent is started only when you send the first message. Collapsing the sidebar or switching conversations keeps active side chats running.
- **Native-style unified composer**: Uses the same composer for the first question and follow-up turns, with support for file uploads, pasted images, `/` skill search and invocation, permission presets, model selection, and reasoning effort.
- **Quote in side chat**: Select text in the main conversation and click **引用到侧聊** (Quote in side chat), beside the native quote action. Quotes stay inline with the draft, show their full text on hover when truncated, support removal with the icon button, Backspace, or Delete, and can be sent without additional text. With no open side chat, the action creates a blank tab first.
- **Live permission and model switching**: New side chats select **Default** (`workspace-write + never`: workspace writes allowed, no approval prompts) instead of inheriting the main conversation's permissions. Switch back to Default or choose a host permission preset, model, and reasoning effort before the first message or while a response is running. Permission changes apply to subsequent tool calls in that side chat, while model and reasoning effort changes take effect on the next model execution step without interrupting in-flight work.
- **Prompt-defined execution boundaries**: Uses boundary instructions to treat inherited history as reference context only rather than active tasks. By default, the assistant performs non-mutating exploration, avoids interacting with subagents, and requires explicit user requests in the side chat before modifying state or messaging the main conversation.
- **Refreshing the page restores open side chats** and sent messages within the same DSH run. Restarting DSH ends those side chats. Closing a tab with `×` stops pending work, releases subagent capacity, and hides the finished entry.

## Installation

**Option 1: Install from the plugin market.** After installing [dsh-market](https://github.com/dsh-market/dsh-market#install), open **Plugins → Plugin Market** in DSH, search for `dsh-sidechat` under **Discover**, and click **Install**.

**Option 2: Install from npm using the command line.** Run this command for the DSH web profile:

```sh
dsh plugin --profile web add @yuhhhong/dsh-sidechat
```

**Option 3: Install from GitHub using the command line.**

```sh
dsh plugin --profile web add github:yuhhhong/dsh-sidechat
```

**Option 4: Install from npm in DSH.** Open **Plugins**, click **Add plugin**, and enter the npm package name `@yuhhhong/dsh-sidechat`.

After installation, restart DSH and refresh the DSH page.

To uninstall:

```sh
dsh plugin --profile web remove @yuhhhong/dsh-sidechat
```

## DSH compatibility

The plugin declares no DSH version requirement for installation or loading. Features depend on the host APIs available, which the plugin detects automatically.

- **DSH 0.3 / 0.4**: The plugin reads history asynchronously when available and falls back to synchronous reads on older hosts. Opening a side chat captures visible text from user messages, assistant replies and tool results through the last completed turn. The first question sends this snapshot as reference context. It excludes images, reasoning, tool arguments and system instructions. Upload any images you need directly in the side chat.
- **DSH 0.2** retains the history seed and header catalog.

## Usage

1. In a main conversation, open the **开始** (Start) page in the right sidebar and click **新建侧边聊天** (New side chat).
2. Enter a question, upload files or paste images, type `/` to select a skill, or adjust the permission preset, model, and reasoning effort. A blank tab starts its managed subagent only when the first message is sent.
3. While the assistant is replying, you can queue follow-up messages, stop the current turn, or switch permissions, models, and reasoning effort.
4. When finished, click `×` on the side chat tab to close it and release subagent capacity. If cleanup fails, the tab reopens and displays the error.
5. Select text in the main conversation and click **引用到侧聊** (Quote in side chat). It uses the active side chat when expanded; otherwise it uses the first available side chat in tab-bar order. The quote is inserted at the saved caret, or at the end of a selection without replacing it. The target opens and its composer receives focus. Send the draft manually when ready.

## Subagent Capacity and Behavior

> **侧聊会占用子代理名额，用完请及时关闭。**
> (Side chats consume subagent capacity. Close them when finished.)

- **Per-conversation limit**: Each main conversation can keep at most **3 open side chats** (including tabs being created or closed). The area below the composer displays the capacity reminder and the current count (for example, `侧聊 2/3`).
- **Shared host quota**: Active side chats share the host's subagent quota with other tasks in the same subagent tree. Even with fewer than 3 side chats open, host capacity may already be occupied by other subagents.
- **Residency and release**: To prevent DSH from automatically delivering completion notices back to the main conversation when a turn ends, an activated side chat keeps its managed instance resident while the tab remains open. Collapsing the sidebar, switching tabs, switching main conversations, or stopping the current turn does not release subagent capacity; click `×` on the tab to close and clean it up.
- **Tab naming**: Each tab keeps its initial name **侧边聊天 n** (`n` is the number of open side chats in the main conversation plus one at creation time). Existing tabs are not renumbered, and sending messages or changing subsession titles does not rename the tab.
- **Drafts and recovery**: Refreshing the page restores the side chat identity and sent messages for the current DSH run. Unsent text and attachment drafts are kept in memory for the current page session across tab switches.
- **Session logs remain searchable** under the host's default history rules after cleanup removes the side chat from the session panel or legacy header catalog.

## Local Development

Search for `TODO(dsh-0.2)` when retiring 0.2 support. Remove the legacy provider, history seed, service fallbacks and header catalog integration and drop legacy-only tests. Keep the breadcrumb filter for newer hosts.

Run syntax checks and tests:

```sh
npm run check
npm test
```

After changing Host or client files, exit and restart DSH to republish and reload the plugin. Restarting DSH ends temporary side chats from the previous run.

| File | Purpose |
| --- | --- |
| [index.js](<./index.js>) | Host plugin entry; registers the subagent provider, Remote endpoints, and the `sidechat_manage` tool |
| [client.js](<./client.js>) | Web client entry; manages right-sidebar tabs, history boundary clipping, the unified composer, and subagent catalog filtering |
| [src/host/controller.js](<./src/host/controller.js>) | Side chat state management, managed subagent lifecycle, model/permission switching, and context leases |
| [src/host/background.js](<./src/host/background.js>) | Main conversation background snapshot capture and boundary prompt generation |
| [src/host/input.js](<./src/host/input.js>) | Model validation, file and image upload staging, and continuation content preparation |
| [src/host/remote.js](<./src/host/remote.js>) | Typert Remote contract and request validation |
| [cordis.patch.yml](<./cordis.patch.yml>) | DSH bundle patch configuration |

## CI and Releases

Branch pushes and pull requests trigger the [CI workflow](<./.github/workflows/ci.yml>), which runs syntax checks and tests on Node.js 24. These checks use Node.js built-in modules and require no dependency installation. The host integration test that requires Electron and a DSH installation directory is skipped in a regular Node.js environment.

Pushing a `v`-prefixed tag triggers the [release workflow](<./.github/workflows/release.yml>). It verifies the tag against the version in [package.json](<./package.json>), extracts the release notes from the [changelog](<./CHANGELOG.md>), and runs syntax checks and tests. Once all checks pass, it packs and publishes the public npm package, requests an npmmirror sync, then creates a GitHub Release without an attached archive. Mirror updates may take time. A failed sync request produces a warning but does not block the GitHub Release.

The workflow uses npm [Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). In the npm package settings, authorize GitHub Actions for owner `yuhhhong`, repository `dsh-sidechat`, and workflow `release.yml`. Allow `npm publish` and leave Environment blank. No `NPM_TOKEN` is needed.

Before releasing, update the package version, the current version in both READMEs, and the corresponding changelog section, then commit the changes before creating the tag. A mismatched tag or a missing or empty changelog section fails the release.

```sh
git tag -a v0.1.19 -m "Release v0.1.19"
git push origin main
git push origin v0.1.19
```

The commands above use the current version as an example; replace it for subsequent releases. Preview the Release body before publishing:

```sh
node scripts/release-notes.mjs
```

## License

Licensed under the MIT License. Copyright (c) 2026 yu.
