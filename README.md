# AI Design Canvas

Design interactive React pages alongside **Codex Desktop**. Describe a change in the native chat, inspect the result on a zoomable canvas, then drag a layer or mark several changes for Codex to handle together.

[Quick start](#quick-start) · [Connect Codex](#connect-codex-desktop) · [Editing](#edit-a-page) · [Comments](#review-several-changes-at-once) · [Shortcuts](#keyboard-and-mouse) · [Roadmap](#roadmap)

![Forma Week on the canvas, with Friday selected on desktop and Saturday selected on mobile](docs/screenshots/forma.png)

*The [Forma Week example](examples/forma/src/pages/Event.tsx) renders one React page at 960 px and 390 px. The frames share source code, but you can try different interactions in each one.*

The plugin runs a local MCP server and exposes the editor through MCP Apps. Codex handles generation through your existing account. The editor has no separate sign-in, model provider, or API key. Your usual Codex access requirements and usage limits still apply.

## Quick start

The tested setup is **Windows x64**, PowerShell, Git, **Node.js 22.19+** and **pnpm 10.33.4**. You can try the editor and the bundled example before registering the plugin.

```powershell
git clone https://github.com/f1ns1ck/cli_design.git
cd cli_design
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node scripts/forma.mjs
pnpm preview
```

Open the loopback URL printed by the terminal and append `#forma`. For example, if it prints `http://127.0.0.1:51000`, open `http://127.0.0.1:51000/#forma`. The port changes on each launch. Keep the terminal open. The preview stops after one hour or when you press **Ctrl+C**.

1. Press **P** to interact with the page. Select **Sat 19** on mobile and check that the desktop schedule stays on Friday.
2. Click **Save the date**. The button changes locally. This fictional event does not register attendees or contact a calendar service.
3. Press **V** to edit. Select the heading and drag a resize handle. Press **Ctrl+Z** to undo.

Run `node scripts/forma.mjs` only once per workspace. It creates a separate project and refuses to replace an existing `forma`. On later visits, run `pnpm preview` and use the same project fragment on the new URL.

For a second example, run `node scripts/nexus.mjs` in a workspace with no existing Nexus sources and open `#nexus`. The [Nexus sample](examples/nexus) includes a landing page, pricing controls, a dashboard and a mobile layout.

## Connect Codex Desktop

Install Codex Desktop and make sure the `codex` command is available in PowerShell. From the built repository, register the local marketplace and install the plugin.

```powershell
codex plugin marketplace add "$PWD"
codex plugin add ai-design-canvas@canvas-local
codex mcp get design-canvas
```

Open this folder in Codex Desktop and start a new chat. Try the following prompt.

> Open AI Design Canvas for project `forma` with `canvas_open`. Show the desktop and mobile frames. Leave the source unchanged for now.

Codex controls where the MCP App appears. A permanent right-hand panel and direct chat delivery depend on the host. If the editor does not appear, open the local preview URL in the built-in browser beside the conversation. The preview and plugin use the same workspace when launched from the same checkout.

**Check the connection.** Open **•••** and click **Ping**. Look for **Pong** and a project revision. The menu also reports whether the host supports messages and selection context.

## Edit a page

![The festival title selected with resize handles beside the layer tree and Properties inspector](docs/screenshots/inspector.png)

The current UI includes Russian labels. The instructions below include the visible labels for the main actions.

| Task | How to do it |
| --- | --- |
| Move or resize | Select a layer and drag it or its handles. Releasing the mouse saves the change. Numeric size and position fields save after a short pause. |
| Change text, layout or photos | Open **Properties**. Edit typography, spacing, Flexbox, Grid, or the image and its focal point. Click **Apply** (`Применить`) when it appears. |
| Inspect an element | Open **Code** to see computed styles, inherited values and the TSX source. |
| Update shared colors | Open **Tweaks**. Edit a token and press **Enter** or the check mark. Frames that use that token update together. |
| Ask Codex about one layer | Select it and click **For Codex** (`Для Codex`). Describe the change in the same conversation. |
| Try an independent design | Duplicate the project from the folder menu before making changes you want to keep separate. |

**Example prompt for the selected heading**

> In `forma`, check the shared selection first. Reduce the heading size only below 640 px. Keep the desktop heading unchanged and verify both frames.

Both Forma frames reference the same [page](examples/forma/src/pages/Event.tsx) and [stylesheet](examples/forma/src/tokens.css). An edit to the shared component can affect both widths. Use a media query for a mobile-only adjustment.

## Review several changes at once

![Two of three festival comments selected across desktop and mobile for one message](docs/screenshots/comments.png)

1. **Alt+click** an element. Write a short request in the popup.
2. Leave **Send to chat** (`Отправить в чат`) unchecked to save it for later. Check it to send just that note. **Ctrl+Enter** runs the selected action.
3. Open **Comments** (`Комментарии`) at the bottom left. The counter includes all unresolved notes, even ones already sent.
4. Select the rows you want. Submit once to send **one message** containing those comments and their IDs. In browser preview, click **Prepare for chat** (`Подготовить для чата`) and paste the result into Codex.
5. After reviewing the change, click **Resolve** (`Решить`). Reopen the note from the resolved tab if needed.

If a source edit invalidates a selection, the note is marked **Confirm target** (`Уточнить объект`). You can still share it as text. Confirm the intended layer before asking Codex to edit it.

## Keyboard and mouse

| Shortcut | Action |
| --- | --- |
| **V** / **H** / **P** | Select, pan, or interact with the page |
| **Middle drag** / **Wheel** | Pan or zoom the canvas |
| **Shift+1** / **Shift+2** | Fit everything or fit the selection |
| **Shift+click** | Add a layer or frame to the selection |
| **Alt+drag** | Temporarily disable snapping |
| **Alt+click** / **C** | Attach a comment or open Ask Codex |
| **Ctrl+Z** / **Ctrl+Shift+Z** | Undo or redo a canvas edit |
| **Ctrl+C** / **Ctrl+V** | Copy and paste a supported layer with its children |
| **M** / **Esc** | Toggle the minimap or return to selection mode |

## Projects, backups and exports

The editor stores each project in `.design-canvas/projects/<project-id>/` under the workspace root.

| Path | Contents |
| --- | --- |
| `project.json` | Brief, revision, frame layout and camera |
| `src/` | Editable React, TypeScript and CSS, including imported design sets |
| `.editor/` | Local snapshots, comments and generated exports |
| `.recovery/` | Recovery records for the project |

**Back up the entire project folder before moving or updating the workspace.** Git ignores `.design-canvas/`. Pushing this repository publishes the editor and bundled examples only. Changes you make to an imported example stay in the local project.

- **Import** a trusted `src` folder from **••• → Variants, Tokens, Import, Export**. Use `App.tsx` or default exports in `pages/*.tsx`, with React and relative TS, TSX or CSS imports. The preview compiler does not install arbitrary dependencies.
- **Export a page** as interactive HTML for offline review, or choose PNG or PDF for a static frame. The editor displays the output path.
- **Export a component** from the **Code** tab. Select a parent block if the element depends on a loop or conditional. Apply pending changes before exporting.

## Development and troubleshooting

Run these checks from the repository root.

```powershell
pnpm test
pnpm test:codex
```

The first command builds the plugin and runs Vitest. The second uses an isolated Codex profile, the Windows desktop app server, Chromium and a test MCP Apps host. Reports and screenshots go under `.test-output/`. This test exercises message delivery through the test host without starting a live generation request.

| Symptom | What to check |
| --- | --- |
| The wrong project opens | Check the URL fragment and the workspace used for the build. The default project is `nexus`. |
| The preview URL stopped working | Run `pnpm preview` again and use the newly printed port. |
| Codex still shows an older build | Run `codex mcp get design-canvas`. For a registered local checkout, run `pnpm update:local` and start a new chat. |
| A save reports a revision conflict | Preserve your draft, reload the project and reselect the layer before retrying. |

The build writes machine-specific paths to `plugin/dist/workspace.json`. Rebuild after moving the checkout. When changing a locally installed build, bump the version in `package.json` before running `pnpm update:local`. The updater checks the installed files against the build.

[Architecture](docs/architecture.md) · [Host compatibility](docs/host-compatibility.md) · [Windows guide](docs/windows.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Roadmap

Proposed priorities for future releases, in no fixed release order.

- [ ] Add an English editor interface and a language switcher.
- [ ] Let reviewers reattach outdated comments to a new layer directly on the canvas.
- [ ] Add a project backup and restore workflow for moving designs between machines.
- [ ] Expand keyboard and focus tests across embedded browsers and MCP Apps hosts.
- [ ] Document verified panel placement and chat capabilities for each tested Codex Desktop release.
