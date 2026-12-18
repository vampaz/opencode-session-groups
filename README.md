# OpenCode Session Groups

An OpenCode Desktop sidebar plugin that replaces the built-in session list with a grouped view.

![Sessions grouped by server in OpenCode Desktop](docs/screenshots/sessions-by-server.png)

## Features

- Groups sessions by server or by project. Toggle the mode in one click from the header button, or use the header menu and command palette. Project names resolve from `/api/project` with directory fallbacks; global and missing project ids stay scoped by server and directory.
- Promotes sessions that need input to a top inbox. The top section is ordered as pinned, needs input (`waiting-permission` and `waiting-question`), running, and unread, with lightweight section headers shown whenever two or more of those categories are populated.
- Keeps blocking statuses promoted at the top until answered, even while the session is active or routed. Pinned sessions stay pinned and preserve unread, running, and attention state.
- Keeps unread sessions spatially stable when clicked: a routed unread session stays in the unread bucket until routing moves to another session or closes.
- Filters to active and unread sessions via the header filter chip, header menu, or command palette. Pinned, attention, running, unread, errored, and routed/anchored sessions stay visible while idle read sessions and empty groups are omitted.
- Sorts groups alphabetically by name (default) or by latest session activity. Manual drag order still takes precedence. The header menu includes **Sort groups by recent activity**.
- Shows honest group counts with a tooltip explaining how many sessions are shown and how many were lifted to the top inbox. Collapsed groups show an active-session dot and semantic indicators for errors or waiting input.
- Lists every configured server in server mode with state badges (`starting`, `offline`, `sign in`, `failed`, `incompatible`) and disables the group `+` button when a server is not ready. Servers without unlifted sessions remain visible as empty groups with their new-session action, while a completely empty workspace renders the dedicated empty state.
- Adds a `+` button to server and project groups. Server groups start a new session on that server in the most recently active directory. Project groups open immediately when the project belongs to one server, or show a quick server picker when it spans multiple servers.
- Hides redundant worktree names inside project groups when the worktree matches the project label, and shows compact relative activity age on each row.
- Renders running sessions ungrouped at the top with a spinner, and shows semantic status icons (`permission`, `question`, `error`) for blocking or failed sessions instead of generic dots.
- Pins sessions at the top above the rest of the inbox, with unread and running state preserved; pinned sessions return to their group when unpinned and viewed.
- Sorts sessions by latest activity first, or oldest first via the header menu.
- Expands and collapses groups by clicking anywhere on the group title. Collapsed state is remembered separately for server and project groupings; collapsing resets the group's paging limit.
- Shows six sessions per expanded group with a **Show more** row that reveals the next six and displays how many remain. Expanded groups offer **Show fewer** both beside **Show more** and as a dedicated row when every session is visible.
- Drag group headers up and down to reorder servers or projects; the order is saved and hidden/offline groups are preserved. Dropping `inside` inserts before or after based on drag direction.
- Shows each session's worktree folder and current git branch, including detached and non-git repositories.
- Swaps right-side badges/spinners cleanly on hover for line-1 action buttons (`+`, pin, delete with danger hover) without overlapping icons or shifting line 2's relative timestamp.
- Shows a rich hover tooltip after a short hover-intent delay to the right of each session row with the wrapped title, relative activity age, project, server, worktree, branch, status, and semantic status icon.
- Shows pending feedback while deleting or archiving: the row dims, actions are disabled, and a loader remains visible even when not hovered.
- Opens a session context menu with new session in folder/on server, pin/unpin, copy directory, copy branch, copy session ID, archive, and delete. Copy actions confirm with an info toast; archive PATCHes `{ archived: true }`, hides optimistically, cleans unread/pin state, and reports success or failure.
- Deletes sessions after confirmation that includes server, worktree, and branch context, hides them optimistically, and reports failures with a toast.
- Highlights the active session and opens/focuses sessions on their own server. **Reveal active session** expands the active session's group and pagination limit and scrolls the list to that row.
- Shows a server badge on ungrouped inbox rows and project-grouped rows; server-grouped rows omit it.
- Hides subagent sessions and the built-in sidebar session list while the grouped view is active.
- Renders clear empty states: **No active or unread sessions** with a **Show all sessions** action when the filter hides everything, **Connecting to servers...** with a loader while a server starts, and **No sessions yet** with a **New session** action that picks the first ready or default server.
- Unread state follows each server's idle/viewed timestamps, updates optimistically from session events, and paginates history with cursor cycle protection. Manual unread marks are desktop-local and not exposed to plugins.
- Memoized rendering and per-row virtual-list versions keep unchanged frames cheap. Tooltip hover intent avoids rebuilds during rapid cursor sweeps.
- Retries failed branch, project, and unread loads when servers become ready or reconnect. Branch, project, and unread caches carry across plugin hot reloads.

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

OpenCode will ask you to enable the local plugin on first load. The plugin requests UI, read, and `server-write` access; `server-write` is used to delete or archive sessions.

## Interactions

- **Click a session:** open and focus it on its server. Clicking an unread session anchors it in the unread section while routing settles.
- **Hover a session:** swap the right side of line 1 for the `+`, pin, and delete buttons (leaving line 2 and its relative timestamp fixed) and, after the hover-intent delay, show the rich session tooltip. The `+` starts a new session in the same folder on that server; pin toggles pinning; delete confirms and removes the session.
- **Right-click a session:** start a new session in the folder/on the server, pin/unpin, copy directory, copy branch (when not detached), copy session ID, archive the session, or delete it.
- **Click a group title or chevron:** expand or collapse the group from the pointer or keyboard.
- **Right-click a group:** expand/collapse, move up/down, show fewer, collapse/expand all, or reset custom order.
- **Group `+` button:** start a new focused session on that server in its most recently active directory. Disabled for non-ready servers. Project groups with multiple servers open a server picker.
- **Drag group headers:** reorder server or project groups.
- **Header group mode button:** switch between server and project grouping in one click.
- **Header filter chip:** appears when **Active & unread only** is active; click to show all sessions.
- **Header options button:** toggle grouping, latest-first session sorting, group sort order, active-only filtering, collapse/expand all, reset order, and reveal the active session when hidden.
- **Show more / Show fewer:** reveal the next page of six sessions, or collapse expanded pagination back to six.

### Commands

Registered in the OpenCode command palette:

- `Session groups: Toggle group by project`
- `Session groups: Toggle latest first`
- `Session groups: Toggle group sort order`
- `Session groups: Toggle active and unread filter`
- `Session groups: Collapse all groups`
- `Session groups: Expand all groups`
- `Session groups: Reveal active session`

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
icons/             Plugin SVG icons (branch, chevrons, error, filter, folder, menu, permission, pin, plus, question, server, sessions, trash, worktree)
docs/screenshots/  Synthetic fixture screenshots for documentation
test/              Node test suite (pure model unit tests and mocked plugin integration tests)
```
