# Perch

[![CI](https://github.com/tobiasrobinson/perch/actions/workflows/ci.yml/badge.svg)](https://github.com/tobiasrobinson/perch/actions/workflows/ci.yml)

A small floating **Windows** widget for your **OpenCode sessions in WSL**.

**Based on the concept and interaction design of [Agent Huddle](https://github.com/helloaiwithalex-oss/agent-huddle) by [helloaiwithalex-oss](https://github.com/helloaiwithalex-oss)**, which provides a floating macOS widget for Claude Code. Perch reimplements that idea for Windows and OpenCode in WSL.

One little bot per session. See who's working, who's finished, and who needs an answer without checking every terminal tab.

Previously called OpenCode Huddle. The `opencode-huddle` plugin ID, status-folder name, environment variable, and Windows app ID are intentionally preserved so existing connections, settings, and notifications keep working.

## Features

- Always-on-top, draggable widget with a compact mode and saved position.
- Questions, permission prompts, errors, and completed work rise to the top.
- **Allow once / Deny in the widget**, with a confirmation before saving an **Always allow** pattern.
- **Answer questions inline**: single-choice, multi-select, custom text, numeric, boolean, and conditional form fields.
- **Click a bot for live activity**: recent tools, commands, bounded output, and red/green diffs when supplied by OpenCode or its tool input.
- Windows notifications, optional sound, and a mute button.
- Click ↗ or **Continue in terminal** to attach to the same live session in a new Windows Terminal tab.
- Automatically discovers running WSL distributions; supports multiple distributions and custom status folders.
- System tray, optional start at login, and hidden subagents by default.
- File-based local integration. No companion server, firewall rule, or telemetry.

## Setup

Requires Windows 10/11, WSL, Windows Terminal, and OpenCode V2 in WSL. For building from source, install Node.js 22+ on Windows and Node.js 18+ in WSL.

### 1. Install the plugin in WSL

From this project folder **inside WSL**:

```sh
npm run install:plugin
```

This installs a dependency-free ES-module package into `~/.config/opencode/plugins/opencode-huddle/`. It does not need `npm install`. `XDG_CONFIG_HOME` and `OPENCODE_CONFIG_DIR` are respected. Upgrading replaces the old loose `opencode-huddle.js` entrypoint automatically.

OpenCode reloads plugins automatically; use **`/reload`** if needed. Repeat the plugin installation for each WSL user/distribution you want to monitor. Sessions show up as they emit events; a session already sitting idle may need a new prompt before appearing. Pending permissions and forms are recovered on plugin load and reconciled every 30 seconds, including requests whose initial event was missed.

### 2. Run the widget on Windows

When a release is available, download the **setup** or **portable** Windows x64 executable from [GitHub Releases](https://github.com/tobiasrobinson/perch/releases). These builds are unsigned; Windows may show a SmartScreen warning. The WSL plugin from step 1 is still required: use the matching release's source code archive to install it.

For unreleased test builds, open a successful [CI run](https://github.com/tobiasrobinson/perch/actions/workflows/ci.yml) and download its Windows artifact while it is retained (GitHub sign-in is required). Or build from source below.

If an unpacked build is already present, copy **the entire `dist/win-unpacked` folder** to Windows and run `Perch.exe` inside it. No Windows Node.js installation is needed for that build.

Copy this project to a Windows folder, for example `C:\code\perch`. In **Windows PowerShell**:

```powershell
cd C:\code\perch
npm ci
npm start
```

Use a Windows copy of the project and Windows Node.js for this step. Native Windows Electron provides the floating window, tray, and notifications.

**Updating an existing installation:** run `npm run install:plugin` in WSL again, then quit the Windows widget from its tray menu and replace your Windows copy with the updated build. Inline controls require both the new plugin and the new widget. Older plugins still provide read-only status.

The widget discovers running distributions every 30 seconds. The ↻ button refreshes immediately. It reads snapshots through paths like:

```text
\\wsl.localhost\Ubuntu\home\you\.local\state\opencode-huddle
```

For a non-default WSL user or custom status directory, use **Settings → Add status folder** and select that folder in the WSL network share. Custom folders use the distro name supplied by the plugin.

### 3. Build an installer

On Windows:

```powershell
npm run dist:win
```

The NSIS installer and portable executable are written to `dist/`. Install the NSIS version to use **Start with Windows** reliably. Windows notifications should be enabled for Perch in Windows Settings (an upgraded installation may retain the previous notification name). The initial local build is unsigned.

Cross-building an unpacked Windows folder from Linux/WSL is supported with `npx electron-builder --win --dir -c.win.signAndEditExecutable=false`. Creating the installer on Linux additionally requires Wine; use Windows for the normal installer build. Windows-specific notifications, WSL discovery, and terminal attachment need verification on a Windows desktop.

## Using it

| Bot state | Meaning |
| --- | --- |
| Working away | Running a request, using a tool, or retrying |
| Permission needed | Waiting for approval in OpenCode |
| Has a question | Waiting for an answer in OpenCode |
| Ready for you | Finished the current request |
| Needs a hand | An error needs attention |
| Standing by | Session is present and idle |

- **Allow once / Deny** answers the specific permission request shown. **Saved approval options** shows the patterns OpenCode offers to remember; saving them requires a separate Windows confirmation. Approvals made in the terminal also clear the widget's card.
- **Send answer** submits all fields in the current question form. When multiple requests overlap, the next appears after replying. Unsupported external forms remain answerable in the terminal.
- **Click the bot** or **Live activity** to expand the eight most recent tools. Commands and diffs are scrollable; oversized inputs, outputs, and diffs are explicitly marked as truncated. The widget does not reconstruct historical activity from transcripts.
- **↗ / Open in terminal** attaches another terminal client to the session's running OpenCode server. This opens a new tab rather than selecting an existing tab. Use it for unsupported forms, or whenever you prefer the original prompt.
- **♪** mutes notifications. **⌃** collapses the widget. **×** hides it to the tray; use the tray menu to quit.
- Replies show an acknowledgement or an inline error. If a timeout occurs, check the session before retrying: OpenCode may have received the reply even if the acknowledgement was lost.
- Stopped sessions disappear after their 45-second heartbeat expires. Deleting or archiving a session removes it when OpenCode emits the corresponding event.
- Subagents are hidden unless enabled in Settings.

## How it works

```text
OpenCode plugin in WSL
  └─ status events → atomic JSON snapshots + 10-second heartbeat
       └─ Windows reads \\wsl.localhost\… every 1.5 seconds
            └─ widget + Windows notifications
                 ├─ inline reply → token-protected command file → WSL plugin → OpenCode
                 │                   └─ success/error acknowledgement → widget
                 └─ wt.exe → wsl.exe → opencode attach … --session …
```

The plugin supports OpenCode V2's `id`/`setup` definition, event subscription, and form-based questions. It only tracks sessions that emit relevant events after loading. It records titles, working directories, status, recent tool inputs/outputs, diffs, permission details, and question fields. These details **can contain sensitive project data or secrets present in a command/output**; no full conversation transcript is read. Snapshot and reply files are user-readable only inside WSL and nothing is sent off-machine. Snapshots are overwritten, removed on clean plugin disposal, and ignored when stale. Abandoned snapshots older than a day are cleaned on plugin startup.

Inline replies use per-plugin-instance random tokens, exact session/request IDs, 30-second command expiry, and OpenCode's own validation. Bridge tokens stay in the Electron main process, not the renderer. The plugin handles only its own location's events, preventing another project's plugin instance from receiving an approval. Reply files and acknowledgements are removed after consumption; unread acknowledgements are reaped after a minute while the plugin runs. Local processes with access to your WSL account can access these files, just as they can access OpenCode itself.

On OpenCode 2.4, permissions use the plugin context directly. Form replies use `opencode api` because that release does not expose forms on the plugin context; a PID check ensures the CLI discovered the same shared service as the plugin. Private/standalone services may require answering questions in the terminal instead. No service credentials are copied to Windows.

Set `OPENCODE_HUDDLE_DIR` in the OpenCode process environment to change the snapshot directory. Add that folder in the widget settings. The default is `~/.local/state/opencode-huddle`.

The terminal launcher expects `opencode` on the WSL login-shell PATH, `~/.opencode/bin/opencode`, or `~/.local/bin/opencode`. On V2 it uses `opencode --session ID DIRECTORY`, letting OpenCode discover and authenticate to its background service. V1 uses `opencode attach`; if that server requires authentication, configure `OPENCODE_SERVER_PASSWORD` in the WSL login environment.

## Development

```sh
npm ci
npm run check
npm test
npm run smoke
npm run demo
# Optional: test replies against the running OpenCode service (no model calls)
npm run install:plugin
npm run test:live
```

Demo mode shows four example sessions without a WSL connection, including interactive permission and question cards. Demo replies affect only the examples. The UI can also run on Linux for development; WSL discovery and terminal launching target Windows. Tests cover attention transitions, overlapping requests, deduplication, stale writers, shell quoting, plugin snapshots, reply routing/expiry, and activity bounds. The opt-in live test creates its own disposable session, checks actual form and permission replies, and removes that session in cleanup; it never runs project commands or calls a model.

### GitHub Actions and releases

- **CI** runs on pushes to `main`, pull requests, and manual dispatch. It uses Node.js 24 on Windows to check syntax, run tests, and build the x64 installer and portable app. Build artifacts are retained for seven days.
- **Release** runs when a `v*` tag is pushed. The tag must exactly match `package.json`'s version (for example, `v0.1.0` for version `0.1.0`). It reruns checks, builds both executables, and publishes them with SHA-256 checksums and generated notes. Tags containing a hyphen, such as `v0.2.0-beta.1`, become prereleases.
- CI and the release build job have read-only repository permissions. Only the separate publishing job can write releases. Action dependencies are pinned to commit SHAs. No signing secrets are needed for the initial unsigned builds.
- CI does not run the live OpenCode test or exercise desktop notifications and WSL integration; those still need local testing.

To publish a release, update `package.json` and `package-lock.json` together, commit and push to `main`, then tag that tested commit:

```sh
git tag v0.1.0
git push origin v0.1.0
```

For subsequent versions, `npm version <version> --no-git-tag-version` updates both package files before committing. Release tags should point to commits reviewed on `main`. Publishing does not overwrite existing releases; investigate a failed publishing job before rerunning it or removing anything.

## Remove

Quit the widget from its tray menu and uninstall it through Windows Settings (or delete your source/portable copy).

Inside WSL, delete `~/.config/opencode/plugins/opencode-huddle/`. Older installations may also have `~/.config/opencode/plugins/huddle-support/`, which can be removed. OpenCode reloads automatically; use `/reload` if needed. Optional: remove `~/.local/state/opencode-huddle/`. New Windows installations store settings in `%APPDATA%\Perch\settings.json`; upgraded installations reuse an existing `%APPDATA%\OpenCode Huddle\` or `%APPDATA%\opencode-huddle\` folder when found.

## Credits

Perch is based on the concept and interaction design of **[Agent Huddle](https://github.com/helloaiwithalex-oss/agent-huddle)** by **[helloaiwithalex-oss](https://github.com/helloaiwithalex-oss)**. Credit for the original floating-agent widget idea and interaction patterns belongs to that project.

Agent Huddle is [MIT licensed](https://github.com/helloaiwithalex-oss/agent-huddle/blob/main/LICENSE). Perch is a separate Electron/OpenCode implementation for Windows and WSL; it does not reuse the original Swift app or Claude hooks.

## License

Perch is licensed under the [MIT License](LICENSE).
