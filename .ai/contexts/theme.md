---
verified: a024e9ef 2026-11-29
covers:
  - "public/setting-defaults.js"
  - "public/style.css"
  - "public/terminal-themes.js"
  - "public/theme.js"
  - "src/main/app/window-theme.js"
---

# App appearance (#1176)

The global `theme` setting (`SETTING_DEFAULTS.theme`, `dark`; also `light`,
`system`) sets `data-theme` on the root. Settings → General → Appearance saves it
with the other global preferences.

## Tokens

- `public/style.css` owns the color tokens: the default `:root` keeps the dark
  values, `:root[data-theme="light"]` swaps them. Distinct old shades keep
  distinct tokens so Dark does not change. White on solid action buttons, fixed black
  shadows/backdrops, brand artwork and fixed search highlights keep their colors;
  `--notice-shadow` is a token and is lighter in Light.
- The Stats heatmap is CSS classes, not a canvas, so it follows the tokens.
  Sidebar subagent colors, transcript tool bullets and toolbar success flashes
  use CSS variables in their inline styles.
- `THEME_CHOICES` in `public/setting-defaults.js` supplies both normalization and
  the Appearance select (`#sv-theme`). Native selects use `--control-color-scheme`,
  applied by `.control-select`. Schedule field errors keep dark `#e06060` through
  `--state-error`.

## Startup and live changes

- `public/setting-defaults.js` and `public/theme.js` are blocking head scripts
  before stylesheets and body content. Preload's `getInitialTheme()` asks main
  synchronously (`get-initial-theme`), which reads only the already-loaded
  settings cache: no localStorage mirror to drift on reload. `data-theme` is set
  before content is parsed.
- System watches `matchMedia('(prefers-color-scheme: dark)')` live; explicit
  choices ignore changes. Settings applies the chosen theme through
  `window.appTheme.apply` after the save call, including when a pending project
  deletion defers the global write (`'deferred'`): the renderer then shows the
  unsaved choice while native colors keep the persisted one until the deferred
  write lands. `app-theme-changed` is emitted only when the effective
  palette changes.
- `public/theme.js` is dual-mode: under `require()` it exports `normalize`,
  `resolve` and `colors` (native background, caption and symbol colors per
  palette); in the renderer it installs `window.appTheme`.

## Native window

`installWindowTheme` in `src/main/app/window-theme.js` (wired in `main.js`) owns
the native colors with the same normalizer and resolver, and observes
`nativeTheme.updated`. The initial BrowserWindow options carry the background and
themed caption overlay before construction; Dark explicitly sets `#111118` before
first paint (accepted startup difference). macOS keeps its native traffic lights.
Saved global changes call `windowTheme.refresh()` in `writeGlobalSettings`, shared
by `set-setting` (global key) and `merge-global-settings`: after persistence, not
for project saves. The synchronous IPC carries only the normalized theme name and
does no filesystem IO.

## Terminals and editors

- The Terminal Theme setting stays the selected dark palette. Under Light,
  `getTerminalTheme()` returns `LIGHT_TERMINAL_THEME` whatever that palette is;
  returning to Dark restores it. New terminals read the same effective palette.
- `bindTerminalThemes(() => openSessions)` installs `window._applyTerminalTheme`,
  which updates xterm options and container backgrounds for every entry in
  `openSessions`, including hidden terminals and panel shells.
- CodeMirror's theme compartment selects Dracula or GitHub Light. A view plugin
  reconfigures each live editor on the event and removes its listener on destroy;
  documents, selections, undo history and merge state are not replaced. The
  Markdown diagram observer follows the root's `data-theme`.

## Tests

- `test/theme.test.js` drives the renderer in jsdom and the native controller
  with plain Node dependencies, and checks head/preload/main wiring by reading
  sources.
- `test/fixtures/theme-dark.json` holds the pre-change dark root tokens (captured
  at `be60eb4a`) and hashes of every resolved CSS declaration and of `sidebar.js`, `jsonl-viewer.js` and
  `viewer-toolbar.js`. Resolution of `var(--token)` and `var(--token, fallback)`
  against the dark root tokens is shared with the jsdom assertions
  (`test/css-vars.js`); whitespace and decimal alpha spellings (`0.10`/`0.1`) are
  normalized, selectors and declaration order count. The hashes cover the resolved, normalized text, so an
  edit that changes it changes the hash until the fixture is regenerated; an edit
  that resolves to the same text (a `var(--ok)` replaced by its dark value) does
  not, even when it breaks Light.
- This is a static resolved-color guarantee, not a rendering measurement. Settings
  and real CodeMirror integration tests exercise Save and live changes. Native
  painting, startup flash, all-screen contrast and real xterm rendering need
  manual verification.
