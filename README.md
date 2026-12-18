# OpenCode Session Groups

An OpenCode Desktop sidebar plugin that replaces the built-in session list with a grouped view.

## Features

- Groups sessions by server, or by project via the header menu. Project names resolve from `/api/project` with directory fallbacks; global and missing project ids stay scoped by server and directory.
- Pins sessions at the top under **Sessions**, above unread sessions and groups, keeping them pinned when active or routed; pinned sessions show their server badge and stay unread if also unread.
- Renders unread sessions at the top under **Sessions**, ungrouped like an inbox, with an accent dot and a divider before the first group.
- Sorts sessions by latest activity first, or oldest first via the header menu.
- Adds a `+` button to each server group header to start a new session on that server in its most recently active directory (or no directory when none is set). Project groups omit it.
- Adds a hover `+` button to each session row to start a new session on that session's server in the same folder.
- Expands and collapses groups; collapsed state is remembered separately for server and project groupings. Collapsing a group resets its paging limit.
- Shows six sessions per expanded group with a **Show more** row that reveals the next six; group context menus also offer **Show fewer**.
- Drag group headers up and down to reorder servers or projects; the order is saved and hidden/offline groups are preserved. Dropping `inside` inserts before or after based on drag direction.
- Shows each session's worktree folder and current git branch, including detached and non-git repositories.
- Shows a rich hover tooltip to the right of each session row with the title, relative activity age, project, server, worktree, branch, and status.
- Shows a spinner in the right-side action slot for busy sessions and accessible semantic indicators for `waiting-permission`, `waiting-question`, and `error` statuses.
- Deletes sessions from a hover trash button (replacing the running spinner while hovered) or the session context menu after confirmation, hides them optimistically, and reports failures with a toast.
- Highlights the active session and opens/focuses sessions on their own server.
- Shows a server badge on ungrouped inbox rows and project-grouped rows; server-grouped rows omit it.
- Hides subagent sessions and the built-in sidebar session list while the grouped view is active.
- Unread state follows each server's idle/viewed timestamps, updates optimistically from session events, and paginates history with cursor cycle protection. Manual unread marks are desktop-local and not exposed to plugins.
- Memoized rendering and per-row virtual-list versions keep unchanged frames cheap.
- Retries failed branch, project, and unread loads when servers become ready or reconnect. Branch, project, and unread caches carry across plugin hot reloads.
- Localizes the interface through OpenCode's language setting, with English and Russian catalogs and automatic English fallback for unsupported languages or missing keys.

## Installation

Requires OpenCode Desktop `2.6.0` or later (plugin contract `1.21`).

Clone this repository into your OpenCode plugins directory:

```sh
git clone https://github.com/vampaz/opencode-session-groups.git ~/.config/opencode/plugins/session-groups
```

Or clone anywhere and add the directory to the `plugins` array in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    "/absolute/path/to/session-groups"
  ]
}
```

OpenCode will ask you to enable the local plugin on first load. The plugin requests UI, read, and `server-write` access; `server-write` is used to delete sessions after you confirm.

## Interactions

- **Click a session:** open and focus it on its server.
- **Hover or focus a session:** show the rich session tooltip and reveal the `+` button to start a new session in the same folder on that server, followed by the pin button and the trash button (replacing any running spinner while hovered) to pin or unpin the session or delete it after confirmation.
- **Right-click a session:** pin/unpin, copy directory, copy session ID, or delete the session.
- **Right-click a group:** expand/collapse, move up/down, show fewer, collapse/expand all, or reset custom order.
- **Group chevron:** expand or collapse the group from the keyboard or pointer.
- **Group `+` button:** start a new focused session on that server, scoped to the group's most recently active session directory when available (server groups only).
- **Header options button:** toggle group by project and latest-first sorting.
- **Drag group headers:** reorder server or project groups.

### Commands

Registered in the OpenCode command palette:

- `Session groups: Toggle group by project`
- `Session groups: Toggle latest first`
- `Session groups: Collapse all groups`
- `Session groups: Expand all groups`

## Options

The defaults work with the default navigation layout. Both options can be set in the plugin entry if you need to adjust the list height for another layout or OS:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/to/session-groups",
      "options": {
        "listHeight": 800,
        "offset": 237
      }
    }
  ]
}
```

- `listHeight`: explicit height of the grouped session list in points. Overrides `offset`.
- `offset`: chrome height subtracted from the measured window height when `listHeight` is not set. Defaults to `237`; `0` is valid. Empty, negative, non-finite, and non-numeric values are ignored.

## Localization

The plugin uses OpenCode's `I18n` service, so it follows the app's interface language automatically. `locales/en.json` is the source and fallback catalog; `locales/ru.json` provides the Russian translation. A language OpenCode supports can be added by dropping a `locales/<id>.json` file with the same keys; no code change is needed. Missing keys fall back to English, and missing catalogs fall back to English as well.

Plural forms use the host's `key.<category>` convention (`one`, `few`, `many`, `other`) with a `count` argument. The bundled `i18n.js` also keeps the English and Russian source catalogs for tests and as an English fallback when the `I18n` service is unavailable. After editing those source catalogs, regenerate the JSON files:

```sh
node scripts/sync-locales.js
```

## Development

The plugin is plain CommonJS JavaScript using the Psychoscript plugin API. It has no dependencies.

Run the tests with Node's built-in test runner:

```sh
node --test
```

## Structure

```text
plugin.toml        Plugin manifest, capabilities, and declared store
init.js            Window half: layout probe, slots, commands, and UI rendering
model.js           Pure formatting, option parsing, grouping, sorting, reordering, and row model
state.js           Store normalization and immutable state updates
loaders.js         Branch queue, project resolver, unread tracker, lifecycle and hot-state wiring
i18n.js            Source catalogs, locale fallback, and host I18n integration
locales/           Host-readable English and Russian message catalogs
scripts/           Locale catalog generator
icons/             Plugin SVG icons (branch, chevrons, folder, vertical menu, pin, plus, server, sessions header, trash, worktree)
test/              Node test suite (pure model unit tests, i18n checks, and mocked plugin integration tests)
```
