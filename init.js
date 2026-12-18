"use strict";

// Sessions by server: a custom sidebar section with sessions grouped under their server
// or project, plus an ungrouped unread inbox at the top. Every group expands and collapses,
// sessions are ordered by activity, and rows show worktree, branch, status, and hover delete.
// Clicking a row opens the session on that server.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const model = require("./model");
const stateModule = require("./state");
const { createLoaders } = require("./loaders");

function resolveTask() {
    return typeof task !== "undefined" ? task : globalThis.task;
}

function createRuntime(task) {
    let disposed = false;
    const handles = new Set();

    return {
        isDisposed() {
            return disposed;
        },
        spawn(fn) {
            if (disposed) return null;
            let settled = false;
            let handle = null;
            handle = task.spawn(async () => {
                try {
                    return await fn();
                } finally {
                    settled = true;
                    if (handle) handles.delete(handle);
                }
            });
            if (!settled && handle) handles.add(handle);
            return handle;
        },
        delay(seconds, fn) {
            if (disposed) return null;
            let done = false;
            let handle = null;
            handle = task.delay(seconds, async () => {
                done = true;
                if (handle) handles.delete(handle);
                if (disposed) return;
                await fn();
            });
            if (!done && handle) handles.add(handle);
            return handle;
        },
        defer(fn) {
            if (disposed) return null;
            let done = false;
            let handle = null;
            handle = task.defer(async () => {
                done = true;
                if (handle) handles.delete(handle);
                if (disposed) return;
                await fn();
            });
            if (!done && handle) handles.add(handle);
            return handle;
        },
        cancel(handle) {
            if (!handle) return;
            handles.delete(handle);
            try {
                if (task && typeof task.cancel === "function") task.cancel(handle);
                else if (handle && typeof handle.cancel === "function") handle.cancel();
            } catch (err) {
                // The host may already have released the handle.
            }
        },
        cancelAll() {
            const active = Array.from(handles);
            handles.clear();
            for (let i = 0; i < active.length; i++) {
                const handle = active[i];
                try {
                    if (task && typeof task.cancel === "function") task.cancel(handle);
                    else if (handle && typeof handle.cancel === "function") handle.cancel();
                } catch (err) {
                    // The host may already have released the handle.
                }
            }
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            this.cancelAll();
        },
    };
}

module.exports = plugin.defineWindow((ctx) => {
    const Sessions = ctx.GetService("Sessions");
    const Servers = ctx.GetService("Servers");
    const Tabs = ctx.GetService("Tabs");
    const Store = ctx.GetService("Store");
    const Theme = ctx.GetService("Theme");
    const Server = ctx.GetService("Server");
    const Menu = ctx.GetService("Menu");
    function getServiceSafe(name) {
        try {
            return ctx.GetService(name) || null;
        } catch (err) {
            return null;
        }
    }
    const System = getServiceSafe("System");
    const Dialog = getServiceSafe("Dialog");
    const Toast = getServiceSafe("Toast");

    const taskApi = resolveTask();
    const runtime = createRuntime(taskApi);
    const pluginId = ctx.id || "session-groups";
    function pluginIcon(name) {
        return `${pluginId}:${name}`;
    }
    const layoutChanged = ctx.CreateSignal();
    const branchesChanged = ctx.CreateSignal();
    const projectsChanged = ctx.CreateSignal();
    const unreadChanged = ctx.CreateSignal();
    const deletionsChanged = ctx.CreateSignal();
    const hoverChanged = ctx.CreateSignal();
    const scrollChanged = ctx.CreateSignal();
    let hoveredRowKey = "";
    let tooltipRowKey = "";
    let tooltipTimer = null;
    let tooltipTimerKey = "";
    let anchoredUnreadKey = "";
    let lastRoutedKey = "";
    let scrollTargetIndex = null;

    function cancelTooltipTimer() {
        if (tooltipTimer) {
            runtime.cancel(tooltipTimer);
            tooltipTimer = null;
        }
        tooltipTimerKey = "";
    }

    function handleRowHover(rowKey, entered) {
        if (entered) {
            cancelTooltipTimer();
            let changed = false;
            if (hoveredRowKey !== rowKey) {
                hoveredRowKey = rowKey;
                changed = true;
            }
            if (tooltipRowKey !== "" && tooltipRowKey !== rowKey) {
                tooltipRowKey = "";
                changed = true;
            }
            if (changed) hoverChanged.Fire();
            if (tooltipRowKey === rowKey) return;
            tooltipTimerKey = rowKey;
            tooltipTimer = runtime.delay(0.35, () => {
                tooltipTimer = null;
                tooltipTimerKey = "";
                if (runtime.isDisposed()) return;
                if (hoveredRowKey === rowKey && tooltipRowKey !== rowKey) {
                    tooltipRowKey = rowKey;
                    hoverChanged.Fire();
                }
            });
        } else {
            if (tooltipTimer && tooltipTimerKey === rowKey) cancelTooltipTimer();
            let changed = false;
            if (hoveredRowKey === rowKey) {
                hoveredRowKey = "";
                changed = true;
            }
            if (tooltipRowKey === rowKey) {
                tooltipRowKey = "";
                changed = true;
            }
            if (changed) hoverChanged.Fire();
        }
    }

    const state = Store.Value("ui", stateModule.defaultState());

    const loaders = createLoaders({
        ctx,
        Server,
        Servers,
        task: taskApi,
        runtime,
        branchesChanged,
        projectsChanged,
        unreadChanged,
        onSessionDeleted: (serverKey, sessionId) =>
            stateModule.unpinSession(state, serverKey, sessionId),
    });
    loaders.wire();

    let rightHeight = 0;
    ctx.AddSlot({
        id: "layout-probe",
        at: "window.right",
        render: (view, props) => {
            if (runtime.isDisposed()) return null;
            const h = typeof props.height === "number" ? Math.round(props.height) : 0;
            if (h > 0 && h !== rightHeight) {
                rightHeight = h;
                runtime.defer(() => {
                    if (!runtime.isDisposed()) layoutChanged.Fire();
                });
            }
            return null;
        },
    });

    const parsedOptions = model.parseOptions(ctx.options);

    function stateValue() {
        return stateModule.stateValue(state);
    }

    function storeVersion() {
        if (state && typeof state.Version === "function") return String(state.Version());
        return JSON.stringify(stateValue());
    }

    const deletedSessions = {};
    const deletingSessions = {};
    const deleteGuards = {};
    const archivedSessions = {};
    const archivingSessions = {};
    const archiveGuards = {};

    function buildModelData(options) {
        const opts = options || {};
        const value = opts.uiState || stateValue();
        return model.buildRowModel({
            sessions:
                opts.sessions !== undefined ? opts.sessions : Sessions.List({ server: "*" }) || [],
            servers: opts.servers !== undefined ? opts.servers : Servers.List() || [],
            routed: opts.routed !== undefined ? opts.routed : Sessions.Routed() || null,
            uiState: value,
            unreadByServer: loaders.getUnreadByServer(),
            projectNames: loaders.getProjectNames(),
            deletedSessions,
            deletingSessions,
            archivedSessions,
            archivingSessions,
            anchoredUnreadKey:
                opts.anchoredUnreadKey !== undefined ? opts.anchoredUnreadKey : anchoredUnreadKey,
            hoveredRowKey: opts.hoveredRowKey !== undefined ? opts.hoveredRowKey : hoveredRowKey,
            tooltipRowKey: opts.tooltipRowKey !== undefined ? opts.tooltipRowKey : tooltipRowKey,
            nowMs: opts.nowMs,
            branchFor: opts.branchFor || (() => ""),
        });
    }

    function currentGroupKeys(projectMode) {
        const value = stateValue();
        const data = buildModelData({
            uiState: Object.assign({}, value, { groupByProject: projectMode }),
        });
        return data.order;
    }

    function showDeleteError(detail) {
        if (Toast && typeof Toast.Error === "function") {
            Toast.Error("Failed to delete session", detail || "Try again.");
        }
    }

    function showArchiveError(detail) {
        if (Toast && typeof Toast.Error === "function") {
            Toast.Error("Failed to archive session", detail || "Try again.");
        }
    }

    function cleanupGoneSessions(sessionList) {
        const present = {};
        for (let i = 0; i < sessionList.length; i++) {
            const session = sessionList[i];
            if (!session || !session.id) continue;
            present[`${session.serverId || "local"}\n${session.id}`] = true;
        }
        const deletedKeys = Object.keys(deletedSessions);
        for (let i = 0; i < deletedKeys.length; i++) {
            if (!present[deletedKeys[i]]) delete deletedSessions[deletedKeys[i]];
        }
        const archivedKeys = Object.keys(archivedSessions);
        for (let i = 0; i < archivedKeys.length; i++) {
            if (!present[archivedKeys[i]]) delete archivedSessions[archivedKeys[i]];
        }
    }

    function deleteContext(row, session) {
        const parts = [];
        if (row.serverLabel) parts.push(row.serverLabel);
        if (row.worktree) parts.push(row.worktree);
        if (row.branch) parts.push(row.branch);
        return parts.join(" · ");
    }

    async function deleteSession(row) {
        if (!row || !row.session || !row.session.id) return false;
        const session = row.session;
        const serverKey = row.serverKey || session.serverId || "local";
        const sessionId = session.id;
        const sessionKey = `${serverKey}\n${sessionId}`;
        if (
            deleteGuards[sessionKey] ||
            archiveGuards[sessionKey] ||
            deletingSessions[sessionKey] ||
            deletedSessions[sessionKey] ||
            archivingSessions[sessionKey] ||
            archivedSessions[sessionKey]
        ) {
            return false;
        }
        deleteGuards[sessionKey] = true;
        try {
            if (Dialog && typeof Dialog.ConfirmAsync === "function") {
                let confirmed = false;
                const title = row.title || model.sessionTitle(session);
                const meta = deleteContext(row, session);
                try {
                    confirmed = await Dialog.ConfirmAsync({
                        title: "Delete session?",
                        body:
                            meta && meta.length > 0
                                ? `Delete "${title}" (${meta})? This cannot be undone.`
                                : `Delete "${title}"? This cannot be undone.`,
                        confirmLabel: "Delete",
                        cancelLabel: "Cancel",
                        destructive: true,
                    });
                } catch (err) {
                    confirmed = false;
                }
                if (!confirmed) return false;
            }
            if (runtime.isDisposed()) return false;
            deletingSessions[sessionKey] = true;
            deletionsChanged.Fire();
            let ok = false;
            let detail = "Try again.";
            try {
                const res = await Server.RequestAsync(
                    "DELETE",
                    `/api/session/${Server.EncodeUri(sessionId)}`,
                    undefined,
                    { server: serverKey, timeout: 10 }
                );
                if (res && res.ok) {
                    ok = true;
                } else if (res && res.status) {
                    detail = `Server returned ${res.status}`;
                }
            } catch (err) {
                detail = err && err.message ? String(err.message) : "Try again.";
            }
            delete deletingSessions[sessionKey];
            if (runtime.isDisposed()) return ok;
            if (ok) {
                deletedSessions[sessionKey] = true;
                loaders.removeUnread(serverKey, sessionId);
                stateModule.unpinSession(state, serverKey, sessionId);
                deletionsChanged.Fire();
                return true;
            }
            deletionsChanged.Fire();
            showDeleteError(detail);
            return false;
        } finally {
            delete deleteGuards[sessionKey];
        }
    }

    async function archiveSession(row) {
        if (!row || !row.session || !row.session.id) return false;
        const session = row.session;
        const serverKey = row.serverKey || session.serverId || "local";
        const sessionId = session.id;
        const sessionKey = `${serverKey}\n${sessionId}`;
        if (
            deleteGuards[sessionKey] ||
            archiveGuards[sessionKey] ||
            deletingSessions[sessionKey] ||
            deletedSessions[sessionKey] ||
            archivingSessions[sessionKey] ||
            archivedSessions[sessionKey]
        ) {
            return false;
        }
        archiveGuards[sessionKey] = true;
        try {
            if (runtime.isDisposed()) return false;
            archivingSessions[sessionKey] = true;
            deletionsChanged.Fire();
            let ok = false;
            let detail = "Try again.";
            try {
                const res = await Server.RequestAsync(
                    "PATCH",
                    `/api/session/${Server.EncodeUri(sessionId)}`,
                    { archived: true },
                    { server: serverKey, timeout: 10 }
                );
                if (res && res.ok) {
                    ok = true;
                } else if (res && res.status) {
                    detail = `Server returned ${res.status}`;
                }
            } catch (err) {
                detail = err && err.message ? String(err.message) : "Try again.";
            }
            delete archivingSessions[sessionKey];
            if (runtime.isDisposed()) return ok;
            if (ok) {
                archivedSessions[sessionKey] = true;
                loaders.removeUnread(serverKey, sessionId);
                stateModule.unpinSession(state, serverKey, sessionId);
                deletionsChanged.Fire();
                if (Toast && typeof Toast.Success === "function") {
                    Toast.Success("Session archived");
                } else if (Toast && typeof Toast.Info === "function") {
                    Toast.Info("Session archived");
                }
                return true;
            }
            deletionsChanged.Fire();
            showArchiveError(detail);
            return false;
        } finally {
            delete archiveGuards[sessionKey];
        }
    }

    function revealActiveSession() {
        const routed = Sessions.Routed() || null;
        if (!routed || !routed.id) return false;
        const routedServer = routed.serverId || "local";
        const routedKey = `${routedServer}\n${routed.id}`;
        let value = stateValue();
        const byProject = value.groupByProject === true;
        let data = buildModelData({ uiState: value });
        let targetGroupKey = "";
        let targetIndex = -1;
        const groupKeys = Array.from(data.groups.keys());
        for (let i = 0; i < groupKeys.length; i++) {
            const groupKey = groupKeys[i];
            const group = data.groups.get(groupKey);
            if (!group) continue;
            for (let j = 0; j < group.sessions.length; j++) {
                const session = group.sessions[j];
                if (`${session.serverId || "local"}\n${session.id}` === routedKey) {
                    targetGroupKey = groupKey;
                    targetIndex = j;
                    break;
                }
            }
            if (targetGroupKey) break;
        }
        if (targetGroupKey) {
            const groupRow = data.rows.find(
                (row) => row.kind === "group" && row.groupKey === targetGroupKey
            );
            if (groupRow && groupRow.activeHidden) {
                stateModule.ensureGroupVisible(state, targetGroupKey, byProject, targetIndex + 1);
                value = stateValue();
                data = buildModelData({ uiState: value });
            }
        }
        const rowIndex = data.rows.findIndex(
            (row) =>
                row.kind === "session" &&
                row.session &&
                row.active &&
                row.session.id === routed.id &&
                (row.serverKey || "local") === routedServer
        );
        if (rowIndex === -1) return false;
        scrollTargetIndex = rowIndex;
        scrollChanged.Fire();
        return true;
    }

    if (typeof ctx.AddCommand === "function") {
        ctx.AddCommand({
            id: "toggle-group-by-project",
            title: "Session groups: Toggle group by project",
            description: "Switch between server groups and project groups",
            run: () => {
                stateModule.toggleGroupByProject(state);
            },
        });
        ctx.AddCommand({
            id: "toggle-latest-first",
            title: "Session groups: Toggle latest first",
            description: "Sort sessions newest or oldest first",
            run: () => {
                stateModule.toggleLatestFirst(state);
            },
        });
        ctx.AddCommand({
            id: "toggle-group-sort",
            title: "Session groups: Toggle group sort order",
            description: "Sort groups alphabetically or by recent activity",
            run: () => {
                stateModule.toggleGroupSort(state);
            },
        });
        ctx.AddCommand({
            id: "toggle-active-only",
            title: "Session groups: Toggle active and unread filter",
            description: "Show only pinned, attention, running, unread, and errored sessions",
            run: () => {
                stateModule.toggleActiveOnly(state);
            },
        });
        ctx.AddCommand({
            id: "collapse-all-groups",
            title: "Session groups: Collapse all groups",
            description: "Collapse every group in the current grouping",
            run: () => {
                const value = stateValue();
                const keys = currentGroupKeys(value.groupByProject);
                stateModule.collapseAllGroups(state, value.groupByProject, keys);
            },
        });
        ctx.AddCommand({
            id: "expand-all-groups",
            title: "Session groups: Expand all groups",
            description: "Expand every group in the current grouping",
            run: () => {
                const value = stateValue();
                stateModule.expandAllGroups(state, value.groupByProject);
            },
        });
        ctx.AddCommand({
            id: "reveal-active-session",
            title: "Session groups: Reveal active session",
            description: "Expand the active session's group and scroll to it",
            run: () => {
                revealActiveSession();
            },
        });
    }

    ctx.AddSlot({
        id: "sidebar-session-groups",
        at: "sidebar.section",
        order: 0,
        render: (view) => {
            const servers = Servers.List() || [];
            const sessions = Sessions.List({ server: "*" }) || [];
            const routed = Sessions.Routed() || null;
            const theme = Theme.Current();
            const routedKey = routed ? `${routed.serverId || "local"}\n${routed.id}` : "";
            if (routedKey !== lastRoutedKey) {
                if (routedKey === "") {
                    anchoredUnreadKey = "";
                } else if (anchoredUnreadKey && anchoredUnreadKey !== routedKey) {
                    anchoredUnreadKey = "";
                }
                lastRoutedKey = routedKey;
            }
            const nowMs =
                System && typeof System.Now === "function" ? System.Now() : Date.now();
            const themeKey = theme ? `${theme.id}:${theme.scheme || ""}` : "";
            const serverDigest = servers
                .map((server) =>
                    server
                        ? `${server.key}:${server.name || ""}:${server.label || ""}:${server.state || ""}`
                        : ""
                )
                .join("|");
            const sessionDigest = sessions
                .map((session) => {
                    if (!session) return "";
                    return [
                        session.serverId || "local",
                        session.id,
                        session.version,
                        session.title || "",
                        session.directory || "",
                        session.projectId || "",
                        session.parentId ? 1 : 0,
                        session.updated || 0,
                        session.created || 0,
                        session.usageCreated || 0,
                        session.busy ? 1 : 0,
                        session.status || "",
                    ].join(":");
                })
                .join("|");
            const stateVersion = storeVersion();
            const layoutHeight = model.resolveListHeight(parsedOptions, rightHeight);
            const version = [
                stateVersion,
                serverDigest,
                sessionDigest,
                `r:${routedKey}:${routed ? routed.version || "" : ""}`,
                `t:${themeKey}`,
                `h:${layoutHeight}:${rightHeight}:${layoutChanged.Version()}:${branchesChanged.Version()}:${projectsChanged.Version()}:${unreadChanged.Version()}:${deletionsChanged.Version()}:${hoverChanged.Version()}:${scrollChanged.Version()}`,
                `a:${anchoredUnreadKey}:${scrollTargetIndex === null ? "" : scrollTargetIndex}`,
            ].join("#");

            return view.Memo("session-groups-section", version, () => {
                cleanupGoneSessions(sessions);
                const currentState = stateValue();
                const modelData = buildModelData({
                    sessions,
                    servers,
                    routed,
                    uiState: currentState,
                    nowMs,
                    hoveredRowKey,
                    tooltipRowKey,
                    anchoredUnreadKey,
                    branchFor: (serverKey, directory) => loaders.branchRecord(serverKey, directory).branch,
                });
                const rows = modelData.rows;
                const order = modelData.order;

                for (let i = 0; i < modelData.ensureUnreadServers.length; i++) {
                    loaders.ensureUnread(modelData.ensureUnreadServers[i]);
                }
                for (let i = 0; i < modelData.missingProjects.length; i++) {
                    const missing = modelData.missingProjects[i];
                    loaders.ensureProjectForMissing(missing.serverKey, missing.projectId);
                }

                function openNewSession(serverKey, directory) {
                    const spec = { server: serverKey, focus: true };
                    if (directory) spec.directory = directory;
                    Tabs.Open(spec);
                }

                function openSession(row) {
                    if (!row || !row.session) return;
                    if (row.deleting || row.archiving) return;
                    const status = row.status || {};
                    if (row.unread && !row.pinned && !status.running && !status.needsAttention) {
                        anchoredUnreadKey = `${row.serverKey || row.session.serverId || "local"}\n${row.session.id}`;
                    }
                    Tabs.Open({
                        server: row.serverKey,
                        sessionId: row.session.id,
                        focus: true,
                    });
                }

                function newSessionForRow(row) {
                    if (!row || !row.session) return;
                    const spec = { server: row.serverKey, focus: true };
                    if (row.session.directory) spec.directory = row.session.directory;
                    Tabs.Open(spec);
                }

                async function pickServerForProject(row, targets) {
                    let picked;
                    try {
                        picked = await Menu.OpenAsync({
                            anchorKey: `${row.key}:new-session`,
                            label: "New session server",
                            items: targets.map((target) => {
                                const unavailable = Boolean(
                                    target.serverState && target.serverState !== "ready"
                                );
                                const stateDetail = unavailable
                                    ? serverStateLabel(target.serverState)
                                    : "";
                                const detail = unavailable
                                    ? target.directory
                                        ? `${stateDetail} · ${target.directory}`
                                        : stateDetail
                                    : target.directory || undefined;
                                return {
                                    id: target.serverKey,
                                    title: target.serverLabel,
                                    detail,
                                    enabled: !unavailable,
                                };
                            }),
                        });
                    } catch (err) {
                        return;
                    }
                    if (!picked) return;
                    const target = targets.find((candidate) => candidate.serverKey === picked);
                    if (!target) return;
                    if (target.serverState && target.serverState !== "ready") return;
                    openNewSession(target.serverKey, target.directory);
                }

                function newSessionForGroup(row) {
                    if (!row || !row.defaultServerKey) return;
                    if (row.groupByProject) {
                        const targets = Array.isArray(row.serverTargets) ? row.serverTargets : [];
                        if (targets.length > 1) {
                            return pickServerForProject(row, targets);
                        }
                        const target = targets[0] || null;
                        if (target) {
                            openNewSession(target.serverKey, target.directory);
                        } else {
                            openNewSession(row.defaultServerKey, row.defaultDirectory);
                        }
                        return;
                    }
                    openNewSession(row.defaultServerKey, row.defaultDirectory);
                }

                function openNewSessionFromEmpty() {
                    let target = null;
                    for (let i = 0; i < servers.length; i++) {
                        const server = servers[i];
                        if (server && server.key && server.state === "ready") {
                            target = server;
                            break;
                        }
                    }
                    if (!target) {
                        for (let i = 0; i < servers.length; i++) {
                            const server = servers[i];
                            if (server && server.key) {
                                target = server;
                                break;
                            }
                        }
                    }
                    openNewSession(target ? target.key : "local", "");
                }

                function copyText(text, label) {
                    if (!text) return;
                    if (System && typeof System.CopyText === "function") System.CopyText(text);
                    if (Toast && typeof Toast.Info === "function") {
                        Toast.Info(label || "Copied");
                    }
                }

                async function openContextMenu(event, label, items) {
                    if (!items || items.length === 0) return null;
                    const x = event && typeof event.x === "number" ? event.x : 0;
                    const y = event && typeof event.y === "number" ? event.y : 0;
                    try {
                        return await Menu.OpenAsync({ x, y, label, items });
                    } catch (err) {
                        return null;
                    }
                }

                async function handleSessionContextMenu(row, event) {
                    if (!row || !row.session) return;
                    if (row.deleting || row.archiving) return;
                    const items = [];
                    const directory = row.session.directory || "";
                    items.push({
                        id: "new-session",
                        title: directory
                            ? "New session in this folder"
                            : `New session on ${row.serverLabel}`,
                    });
                    items.push({
                        id: "toggle-pin",
                        title: row.pinned ? "Unpin session" : "Pin session",
                    });
                    items.push({ kind: "separator" });
                    if (directory) {
                        items.push({ id: "copy-directory", title: "Copy directory" });
                    }
                    if (row.branch && row.branch !== "detached") {
                        items.push({ id: "copy-branch", title: "Copy branch" });
                    }
                    items.push({ id: "copy-session-id", title: "Copy session ID" });
                    items.push({ kind: "separator" });
                    items.push({ id: "archive-session", title: "Archive session" });
                    items.push({ id: "delete-session", title: "Delete session", danger: true });
                    const picked = await openContextMenu(event, "Session actions", items);
                    if (!picked) return;
                    if (picked === "new-session") {
                        newSessionForRow(row);
                    } else if (picked === "toggle-pin") {
                        stateModule.togglePinSession(state, row.serverKey, row.session.id);
                    } else if (picked === "copy-directory") {
                        copyText(row.session.directory, "Directory copied");
                    } else if (picked === "copy-branch") {
                        copyText(row.branch, "Branch copied");
                    } else if (picked === "copy-session-id") {
                        copyText(row.session.id, "Session ID copied");
                    } else if (picked === "archive-session") {
                        await archiveSession(row);
                    } else if (picked === "delete-session") {
                        await deleteSession(row);
                    }
                }

                async function handleGroupContextMenu(row, event) {
                    const current = stateValue();
                    const field = row.groupByProject ? "projectOrder" : "serverOrder";
                    const hasCustomOrder =
                        Array.isArray(current[field]) && current[field].length > 0;
                    const index = order.indexOf(row.groupKey);
                    const items = [
                        {
                            id: "toggle",
                            title: row.collapsed ? "Expand group" : "Collapse group",
                        },
                    ];
                    if (index > 0) items.push({ id: "move-up", title: "Move up" });
                    if (index !== -1 && index < order.length - 1) {
                        items.push({ id: "move-down", title: "Move down" });
                    }
                    if (row.canShowFewer) {
                        items.push({ id: "show-fewer", title: "Show fewer" });
                    }
                    items.push({ id: "collapse-all", title: "Collapse all groups" });
                    items.push({ id: "expand-all", title: "Expand all groups" });
                    if (hasCustomOrder) {
                        items.push({ id: "reset-order", title: "Reset group order" });
                    }
                    const picked = await openContextMenu(event, "Group actions", items);
                    if (!picked) return;
                    if (picked === "toggle") {
                        stateModule.toggleGroup(state, row.groupKey, row.groupByProject);
                    } else if (picked === "move-up" && index > 0) {
                        stateModule.reorderGroups(
                            state,
                            row.groupByProject,
                            order,
                            row.groupKey,
                            order[index - 1],
                            "before"
                        );
                    } else if (picked === "move-down" && index !== -1 && index < order.length - 1) {
                        stateModule.reorderGroups(
                            state,
                            row.groupByProject,
                            order,
                            row.groupKey,
                            order[index + 1],
                            "after"
                        );
                    } else if (picked === "show-fewer") {
                        stateModule.resetVisibleLimit(state, row.groupKey, row.groupByProject);
                    } else if (picked === "collapse-all") {
                        stateModule.collapseAllGroups(state, row.groupByProject, order);
                    } else if (picked === "expand-all") {
                        stateModule.expandAllGroups(state, row.groupByProject);
                    } else if (picked === "reset-order") {
                        stateModule.resetGroupOrder(state, row.groupByProject);
                    }
                }

                function sessionTooltip(row) {
                    const tipNowMs =
                        System && typeof System.Now === "function" ? System.Now() : Date.now();
                    const tipAge = model.formatRelativeAge(row.activity, tipNowMs);
                    const headerChildren = [
                        ui.text(row.title, {
                            key: `${row.key}:tip-title`,
                            size: 13,
                            weight: "medium",
                            color: "text-strong",
                            wrap: true,
                            maxLines: 3,
                            grow: 1,
                            shrink: true,
                            minW: 0,
                        }),
                    ];
                    if (tipAge) {
                        headerChildren.push(
                            ui.text(tipAge, {
                                key: `${row.key}:tip-age`,
                                size: 11,
                                color: "text-faint",
                                noWrap: true,
                                shrink: false,
                                pt: 1,
                            })
                        );
                    }

                    const metaChildren = [];

                    function pushIconMeta(key, icon, iconColor, text) {
                        metaChildren.push(
                            ui.row({ key, w: "full", minW: 0, gap: 8, align: "center" }, [
                                ui.icon(pluginIcon(icon), {
                                    key: `${key}:icon`,
                                    size: 13,
                                    color: iconColor,
                                    shrink: true,
                                }),
                                ui.text(text, {
                                    key: `${key}:text`,
                                    size: 12,
                                    color: "text-weak",
                                    noWrap: true,
                                    truncate: true,
                                    grow: 1,
                                    shrink: true,
                                    minW: 0,
                                }),
                            ])
                        );
                    }

                    if (row.projectLabel) {
                        pushIconMeta(
                            `${row.key}:tip-project`,
                            "folder",
                            "icon-weak",
                            row.projectLabel
                        );
                    }
                    pushIconMeta(`${row.key}:tip-server`, "server", "status-info", row.serverLabel);
                    if (
                        row.worktree &&
                        !row.hideWorktree &&
                        row.worktree !== row.projectLabel &&
                        row.worktree !== row.groupLabel
                    ) {
                        pushIconMeta(
                            `${row.key}:tip-worktree`,
                            "worktree",
                            "icon-weak",
                            row.worktree
                        );
                    }
                    if (row.branch) {
                        pushIconMeta(`${row.key}:tip-branch`, "branch", "icon-weak", row.branch);
                    }
                    const tipStatusText = row.deleting
                        ? "deleting"
                        : row.archiving
                          ? "archiving"
                          : row.status.text;
                    if (tipStatusText) {
                        const statusChildren = [];
                        if (!row.deleting && !row.archiving && row.status.icon) {
                            statusChildren.push(
                                ui.icon(pluginIcon(row.status.icon), {
                                    key: `${row.key}:tip-status-icon`,
                                    size: 13,
                                    color: row.status.fill || "accent",
                                    role: "status",
                                    label: tipStatusText,
                                    help: tipStatusText,
                                    shrink: true,
                                })
                            );
                        } else {
                            statusChildren.push(
                                ui.box(
                                    {
                                        key: `${row.key}:tip-status-slot`,
                                        w: 13,
                                        h: 13,
                                        center: true,
                                        shrink: true,
                                    },
                                    [
                                        ui.box({
                                            key: `${row.key}:tip-status-dot`,
                                            w: 6,
                                            h: 6,
                                            radius: 3,
                                            fill:
                                                row.deleting
                                                    ? "status-danger"
                                                    : row.archiving
                                                      ? "text-faint"
                                                      : row.status.fill || "accent",
                                            shrink: true,
                                        }),
                                    ]
                                )
                            );
                        }
                        statusChildren.push(
                            ui.text(tipStatusText, {
                                key: `${row.key}:tip-status-text`,
                                size: 12,
                                color: "text-weak",
                                noWrap: true,
                                truncate: true,
                                grow: 1,
                                shrink: true,
                                minW: 0,
                            })
                        );
                        metaChildren.push(
                            ui.row(
                                {
                                    key: `${row.key}:tip-status`,
                                    w: "full",
                                    minW: 0,
                                    gap: 8,
                                    align: "center",
                                },
                                statusChildren
                            )
                        );
                    }

                    return ui.col(
                        {
                            key: `${row.key}:tip-card`,
                            w: 260,
                            gap: 6,
                            pad: 6,
                        },
                        [
                            ui.row(
                                {
                                    key: `${row.key}:tip-header`,
                                    w: "full",
                                    minW: 0,
                                    gap: 8,
                                    align: "start",
                                },
                                headerChildren
                            ),
                            ui.divider({
                                key: `${row.key}:tip-div`,
                                w: "full",
                                color: "border-weak",
                            }),
                            ui.col(
                                { key: `${row.key}:tip-meta`, w: "full", gap: 6 },
                                metaChildren
                            ),
                        ]
                    );
                }

                function sessionRow(row) {
                    const active = row.active;
                    const status = row.status;
                    const deleting = row.deleting === true;
                    const archiving = row.archiving === true;
                    const busy = deleting || archiving;
                    const showWorktree = Boolean(row.worktree && !row.hideWorktree);
                    const titleChildren = [];
                    if (row.unread) {
                        titleChildren.push(
                            ui.box({
                                key: `${row.key}:unread`,
                                w: 6,
                                h: 6,
                                radius: 3,
                                fill: "accent",
                                label: "Unread",
                                help: "Unread",
                            })
                        );
                    }
                    titleChildren.push(
                        ui.text(row.title, {
                            key: `${row.key}:title`,
                            size: 13,
                            color: active ? "text-strong" : "text-chrome",
                            weight: active ? "medium" : undefined,
                            noWrap: true,
                            truncate: true,
                            shrink: true,
                            grow: 1,
                            minW: 0,
                        })
                    );
                    if (status.icon) {
                        titleChildren.push(
                            ui.icon(pluginIcon(status.icon), {
                                key: `${row.key}:status`,
                                size: 12,
                                color: status.fill,
                                role: "status",
                                label: status.text,
                                help: status.text,
                            })
                        );
                    }
                    if (row.showServer && !row.hovered) {
                        titleChildren.push(
                            ui.row(
                                {
                                    key: `${row.key}:server`,
                                    px: 4,
                                    h: 16,
                                    radius: 4,
                                    fill: active ? "surface-2" : "surface-1",
                                    align: "center",
                                    shrink: true,
                                    maxW: 78,
                                },
                                [
                                    ui.text(row.serverLabel, {
                                        size: 10,
                                        color: active ? "text-weak" : "text-weaker",
                                        noWrap: true,
                                        truncate: true,
                                    }),
                                ]
                            )
                        );
                    }

                    const metaChildren = [];
                    if (showWorktree) {
                        metaChildren.push(
                            ui.text(row.worktree, {
                                key: `${row.key}:worktree`,
                                size: 10,
                                color: active ? "text-weak" : "text-weaker",
                                noWrap: true,
                                truncate: true,
                                shrink: true,
                                minW: 0,
                                maxW: row.branch ? 96 : undefined,
                            })
                        );
                    }
                    if (row.branch) {
                        if (showWorktree) {
                            metaChildren.push(
                                ui.text("·", {
                                    key: `${row.key}:sep`,
                                    size: 10,
                                    color: "text-faint",
                                    noWrap: true,
                                })
                            );
                        }
                        metaChildren.push(
                            ui.text(row.branch, {
                                key: `${row.key}:branch`,
                                size: 10,
                                color: active ? "text-weak" : "text-weaker",
                                noWrap: true,
                                truncate: true,
                                shrink: true,
                                grow: 1,
                                minW: 0,
                            })
                        );
                    }
                    if (row.age) {
                        if (!row.branch) {
                            metaChildren.push(
                                ui.box({
                                    key: `${row.key}:meta-spacer`,
                                    grow: 1,
                                    shrink: true,
                                })
                            );
                        }
                        metaChildren.push(
                            ui.text(row.age, {
                                key: `${row.key}:age`,
                                size: 10,
                                color: "text-faint",
                                noWrap: true,
                                tabular: true,
                                shrink: false,
                                textAlign: "end",
                            })
                        );
                    }

                    const visibleWorktree = showWorktree ? row.worktree : "";
                    const metaText = [visibleWorktree, row.branch].filter(Boolean).join(" · ");
                    const labelParts = [row.title];
                    if (metaText) labelParts.push(metaText);
                    if (status.text) labelParts.push(status.text);
                    labelParts.push(row.serverLabel);
                    if (row.pinned) labelParts.push("pinned");

                    function newSessionButton() {
                        const newSessionLabel = row.worktree
                            ? `New session in ${row.worktree}`
                            : `New session on ${row.serverLabel}`;
                        return ui.box(
                            {
                                key: `${row.key}:new-session`,
                                role: "button",
                                w: 18,
                                h: 18,
                                center: true,
                                radius: 4,
                                focusable: true,
                                disabled: busy,
                                hover: "surface-hover",
                                press: "surface-press",
                                label: newSessionLabel,
                                help: newSessionLabel,
                                onPress: view.Handler(() => {
                                    if (busy) return;
                                    newSessionForRow(row);
                                }),
                            },
                            [
                                ui.icon(pluginIcon("plus"), {
                                    key: `${row.key}:new-session-icon`,
                                    size: 12,
                                    color: "icon-weak",
                                }),
                            ]
                        );
                    }

                    function pinButton() {
                        return ui.box(
                            {
                                key: `${row.key}:pin`,
                                role: "button",
                                w: 18,
                                h: 18,
                                center: true,
                                radius: 4,
                                focusable: true,
                                disabled: busy,
                                hover: "surface-hover",
                                press: "surface-press",
                                label: row.pinned
                                    ? `Unpin ${row.title}`
                                    : `Pin ${row.title}`,
                                help: row.pinned ? "Unpin session" : "Pin session",
                                onPress: view.Handler(() => {
                                    if (busy) return;
                                    stateModule.togglePinSession(
                                        state,
                                        row.serverKey,
                                        row.session.id
                                    );
                                }),
                            },
                            [
                                ui.icon(pluginIcon("pin"), {
                                    key: `${row.key}:pin-icon`,
                                    size: 12,
                                    color: row.pinned ? "accent" : "icon-weak",
                                }),
                            ]
                        );
                    }

                    function deleteButton() {
                        return ui.box(
                            {
                                key: `${row.key}:delete`,
                                role: "button",
                                label: `Delete ${row.title}`,
                                help: "Delete session",
                                ml: 2,
                                w: 18,
                                h: 18,
                                center: true,
                                radius: 4,
                                focusable: true,
                                disabled: busy,
                                hover: "status-danger-bg",
                                press: "surface-press",
                                onPress: view.Handler(() => {
                                    if (busy) return false;
                                    return deleteSession(row);
                                }),
                            },
                            [
                                ui.icon(pluginIcon("trash"), {
                                    key: `${row.key}:delete-icon`,
                                    size: 12,
                                    color: "icon-weak",
                                }),
                            ]
                        );
                    }

                    function staticLoader() {
                        const help = deleting
                            ? "Deleting..."
                            : archiving
                              ? "Archiving..."
                              : "Running";
                        return ui.box(
                            {
                                key: `${row.key}:action`,
                                w: 18,
                                h: 18,
                                center: true,
                                shrink: false,
                            },
                            [
                                ui.loader({
                                    key: `${row.key}:loader`,
                                    size: 12,
                                    help,
                                }),
                            ]
                        );
                    }

                    const rightActions = [];
                    let rightActionsWidth = 0;
                    if (busy) {
                        rightActions.push(staticLoader());
                        rightActionsWidth = 18;
                    } else if (row.hovered) {
                        rightActions.push(newSessionButton(), pinButton(), deleteButton());
                        rightActionsWidth = 60;
                    } else {
                        if (row.pinned) rightActions.push(pinButton());
                        if (status.running) rightActions.push(staticLoader());
                        if (rightActions.length > 0) {
                            rightActionsWidth = rightActions.length === 2 ? 38 : 18;
                        }
                    }

                    const topRowChildren = [
                        ui.row(
                            {
                                key: row.key,
                                role: "button",
                                label: labelParts.join(" — "),
                                grow: 1,
                                shrink: true,
                                minW: 0,
                                h: 18,
                                align: "center",
                                focusable: true,
                                disabled: busy,
                                onPress: view.Handler(() => openSession(row)),
                            },
                            [
                                ui.row(
                                    {
                                        key: `${row.key}:line1`,
                                        w: "full",
                                        minW: 0,
                                        h: 18,
                                        gap: 6,
                                        align: "center",
                                    },
                                    titleChildren
                                ),
                            ]
                        ),
                    ];
                    if (rightActions.length > 0) {
                        topRowChildren.push(
                            ui.row(
                                {
                                    key: `${row.key}:actions`,
                                    w: rightActionsWidth,
                                    h: 18,
                                    gap: 2,
                                    align: "center",
                                    shrink: false,
                                },
                                rightActions
                            )
                        );
                    }

                    const rowContainerChildren = [
                        ui.row(
                            {
                                key: `${row.key}:top`,
                                w: "full",
                                minW: 0,
                                h: 18,
                                gap: 4,
                                align: "center",
                            },
                            topRowChildren
                        ),
                    ];
                    if (metaChildren.length > 0) {
                        rowContainerChildren.push(
                            ui.row(
                                {
                                    key: `${row.key}:line2`,
                                    w: "full",
                                    minW: 0,
                                    h: 14,
                                    gap: 4,
                                    align: "center",
                                    disabled: busy,
                                    onPress: view.Handler(() => openSession(row)),
                                },
                                metaChildren
                            )
                        );
                    }
                    if (typeof ui.tooltip === "function") {
                        rowContainerChildren.push(
                            ui.tooltip(
                                {
                                    key: `${row.key}:tip`,
                                    pin: { top: 0, right: 0, bottom: 0 },
                                    w: 0,
                                    side: "right",
                                    align: "start",
                                    gap: 8,
                                    open: row.tooltipOpen,
                                },
                                [
                                    ui.box({ key: `${row.key}:tip-anchor`, w: 0, h: "full" }),
                                    sessionTooltip(row),
                                ]
                            )
                        );
                    }

                    return ui.frame(
                        {
                            key: `${row.key}:frame`,
                            w: "full",
                            minW: 0,
                            onContextMenu: view.Handler((event) =>
                                handleSessionContextMenu(row, event)
                            ),
                        },
                        [
                            ui.col(
                                {
                                    key: `${row.key}:row`,
                                    w: "full",
                                    minW: 0,
                                    py: 3,
                                    pl: row.grouped ? 14 : 6,
                                    pr: 6,
                                    gap: 1,
                                    radius: 4,
                                    selected: active,
                                    hover: active ? undefined : "surface-hover",
                                    hoverGroup: true,
                                    opacity: busy ? 0.55 : 1,
                                    onHover: view.Handler((event) => {
                                        const entered = Boolean(event && event.entered);
                                        if (entered) {
                                            if (
                                                row.session.projectId &&
                                                row.session.projectId !== "global"
                                            ) {
                                                loaders.ensureProjectForMissing(
                                                    row.serverKey,
                                                    row.session.projectId
                                                );
                                            }
                                        }
                                        handleRowHover(row.key, entered);
                                    }),
                                },
                                rowContainerChildren
                            ),
                        ]
                    );
                }

                function serverStateLabel(state) {
                    if (state === "starting") return "starting";
                    if (state === "stopped") return "offline";
                    if (state === "auth") return "sign in";
                    if (state === "failed") return "failed";
                    if (state === "incompatible") return "incompatible";
                    return state || "";
                }

                function serverStateColor(state) {
                    if (state === "failed" || state === "incompatible") return "status-danger";
                    if (state === "starting" || state === "auth") return "status-warning";
                    return "text-faint";
                }

                function groupRow(row) {
                    const dragGroup = row.groupByProject
                        ? "session-groups-project"
                        : "session-groups-server";
                    const isUnavailable =
                        !row.groupByProject && Boolean(row.serverState && row.serverState !== "ready");
                    const toggleLabel = row.collapsed
                        ? `Show ${row.label} sessions`
                        : `Hide ${row.label} sessions`;
                    const headerChildren = [
                        ui.row(
                            {
                                key: `${row.key}:toggle`,
                                role: "button",
                                label: toggleLabel,
                                help: toggleLabel,
                                grow: 1,
                                shrink: true,
                                minW: 0,
                                h: 24,
                                gap: 4,
                                align: "center",
                                radius: 4,
                                focusable: true,
                                press: "surface-press",
                                onPress: view.Handler(() =>
                                    stateModule.toggleGroup(
                                        state,
                                        row.groupKey,
                                        row.groupByProject
                                    )
                                ),
                            },
                            [
                                ui.box(
                                    {
                                        key: `${row.key}:chevron-box`,
                                        w: 16,
                                        h: 16,
                                        center: true,
                                        shrink: true,
                                    },
                                    [
                                        ui.icon(
                                            pluginIcon(
                                                row.collapsed ? "chevron-right" : "chevron-down"
                                            ),
                                            {
                                                key: `${row.key}:chevron`,
                                                size: 12,
                                                color: "icon-weak",
                                                shrink: true,
                                            }
                                        ),
                                    ]
                                ),
                                ui.text(row.label, {
                                    key: `${row.key}:label`,
                                    size: 12,
                                    weight: "medium",
                                    color: isUnavailable ? "text-faint" : "text-weak",
                                    noWrap: true,
                                    truncate: true,
                                    shrink: true,
                                    grow: 1,
                                    minW: 0,
                                }),
                            ]
                        ),
                    ];
                    if (!row.groupByProject && row.serverState && row.serverState !== "ready") {
                        headerChildren.push(
                            ui.row(
                                {
                                    key: `${row.key}:server-state`,
                                    px: 4,
                                    h: 16,
                                    radius: 4,
                                    fill: "surface-2",
                                    align: "center",
                                    shrink: false,
                                },
                                [
                                    ui.text(serverStateLabel(row.serverState), {
                                        key: `${row.key}:server-state-text`,
                                        size: 10,
                                        color: serverStateColor(row.serverState),
                                        noWrap: true,
                                    }),
                                ]
                            )
                        );
                    }
                    if (row.collapsed && row.hasActive) {
                        headerChildren.push(
                            ui.box({
                                key: `${row.key}:active-dot`,
                                w: 6,
                                h: 6,
                                radius: 3,
                                fill: "accent",
                                shrink: true,
                                label: "Active session inside",
                                help: "Active session inside",
                            })
                        );
                    }
                    if (row.collapsed && row.hasError) {
                        headerChildren.push(
                            ui.icon(pluginIcon("error"), {
                                key: `${row.key}:error-indicator`,
                                size: 12,
                                color: "status-danger",
                                role: "status",
                                label: "Session error inside",
                                help: "Session error inside",
                                shrink: true,
                            })
                        );
                    } else if (row.collapsed && row.hasAttention) {
                        const attentionKind =
                            row.attentionKind === "question" ? "question" : "permission";
                        headerChildren.push(
                            ui.icon(pluginIcon(attentionKind), {
                                key: `${row.key}:attention-indicator`,
                                size: 12,
                                color:
                                    attentionKind === "question"
                                        ? "status-info"
                                        : "status-warning",
                                role: "status",
                                label:
                                    attentionKind === "question"
                                        ? "Waiting for question"
                                        : "Waiting for permission",
                                help:
                                    attentionKind === "question"
                                        ? "Waiting for question"
                                        : "Waiting for permission",
                                shrink: true,
                            })
                        );
                    }

                    const actionChildren = [];
                    if (row.defaultServerKey) {
                        const buttonLabel = row.groupByProject
                            ? `New session in ${row.label}`
                            : `New session on ${row.label}`;
                        const buttonHelp = isUnavailable
                            ? `Server is ${serverStateLabel(row.serverState)}`
                            : buttonLabel;
                        actionChildren.push(
                            ui.box(
                                {
                                    key: `${row.key}:new-session`,
                                    role: "button",
                                    label: buttonLabel,
                                    help: buttonHelp,
                                    w: 18,
                                    h: 18,
                                    center: true,
                                    pb: 1,
                                    radius: 4,
                                    focusable: true,
                                    disabled: isUnavailable,
                                    hover: "surface-hover",
                                    press: "surface-press",
                                    onPress: view.Handler(() => {
                                        if (isUnavailable) return;
                                        return newSessionForGroup(row);
                                    }),
                                },
                                [
                                    ui.icon(pluginIcon("plus"), {
                                        key: `${row.key}:new-session-icon`,
                                        size: 12,
                                        color: isUnavailable ? "icon-weaker" : "icon-weak",
                                    }),
                                ]
                            )
                        );
                    }
                    const countHelp =
                        row.liftedCount > 0
                            ? `${model.countLabel(row.count)} · ${row.liftedCount} in inbox`
                            : model.countLabel(row.count);
                    actionChildren.push(
                        ui.row(
                            {
                                key: `${row.key}:count`,
                                minW: 18,
                                h: 18,
                                pt: 2,
                                pr: 2,
                                justify: "end",
                                align: "center",
                                shrink: false,
                                help: countHelp,
                            },
                            [
                                ui.text(String(row.count), {
                                    key: `${row.key}:count-text`,
                                    size: 11,
                                    color: "text-faint",
                                    noWrap: true,
                                    tabular: true,
                                    textAlign: "end",
                                }),
                            ]
                        )
                    );
                    headerChildren.push(
                        ui.row(
                            {
                                key: `${row.key}:actions`,
                                gap: 2,
                                align: "center",
                                shrink: false,
                            },
                            actionChildren
                        )
                    );
                    return ui.dropZone(
                        {
                            key: row.key,
                            group: dragGroup,
                            w: "full",
                            onDrop: view.Handler((event) => {
                                if (!event || typeof event.data !== "string") return;
                                stateModule.reorderGroups(
                                    state,
                                    row.groupByProject,
                                    order,
                                    event.data,
                                    row.groupKey,
                                    event.placement
                                );
                            }),
                        },
                        [
                            ui.dragItem(
                                {
                                    key: `${row.key}:drag`,
                                    group: dragGroup,
                                    data: row.groupKey,
                                    label: row.label,
                                    w: "full",
                                },
                                [
                                    ui.frame(
                                        {
                                            key: `${row.key}:frame`,
                                            w: "full",
                                            pt: row.firstGroup ? 0 : 6,
                                            onContextMenu: view.Handler((event) =>
                                                handleGroupContextMenu(row, event)
                                            ),
                                        },
                                        [
                                            ui.row(
                                                {
                                                    key: `${row.key}:row`,
                                                    role: "group",
                                                    label: `${row.label}, ${model.countLabel(row.count)}`,
                                                    w: "full",
                                                    h: 28,
                                                    px: 6,
                                                    gap: 6,
                                                    align: "center",
                                                    radius: 4,
                                                    hoverGroup: true,
                                                    hover: "surface-hover",
                                                },
                                                headerChildren
                                            ),
                                        ]
                                    ),
                                ]
                            ),
                        ]
                    );
                }

                function sectionRow(row) {
                    return ui.row(
                        {
                            key: row.key,
                            role: "group",
                            label: row.label,
                            w: "full",
                            h: row.firstSection ? 18 : 22,
                            pt: row.firstSection ? 0 : 4,
                            px: 6,
                            align: "center",
                            gap: 6,
                        },
                        [
                            ui.text(row.label, {
                                key: `${row.key}:label`,
                                size: 10,
                                weight: "medium",
                                color: "text-faint",
                                noWrap: true,
                                shrink: true,
                                grow: 1,
                            }),
                            ui.text(String(row.count), {
                                key: `${row.key}:count`,
                                size: 10,
                                color: "text-faint",
                                noWrap: true,
                                tabular: true,
                                textAlign: "end",
                                shrink: true,
                            }),
                        ]
                    );
                }

                function moreRow(row) {
                    const moreLabel =
                        row.remaining <= model.SESSIONS_PER_PAGE
                            ? `Show ${row.remaining} more`
                            : `Show ${row.nextStep} more (${row.remaining} left)`;
                    const children = [
                        ui.box(
                            {
                                key: `${row.key}:more`,
                                role: "button",
                                label: `Show more, ${row.remaining} remaining`,
                                help: "Show more sessions",
                                h: 24,
                                px: 8,
                                center: true,
                                radius: 4,
                                focusable: true,
                                hover: "surface-hover",
                                press: "surface-press",
                                onPress: view.Handler(() =>
                                    stateModule.showMore(state, row.groupKey, row.groupByProject)
                                ),
                            },
                            [
                                ui.text(moreLabel, {
                                    key: `${row.key}:label`,
                                    size: 12,
                                    weight: "medium",
                                    color: "text-weak",
                                    noWrap: true,
                                    textAlign: "center",
                                }),
                            ]
                        ),
                    ];
                    if (row.canShowFewer) {
                        children.push(
                            ui.box(
                                {
                                    key: `${row.key}:fewer`,
                                    role: "button",
                                    label: "Show fewer sessions",
                                    help: "Show fewer sessions",
                                    h: 24,
                                    px: 8,
                                    center: true,
                                    radius: 4,
                                    focusable: true,
                                    hover: "surface-hover",
                                    press: "surface-press",
                                    onPress: view.Handler(() =>
                                        stateModule.resetVisibleLimit(
                                            state,
                                            row.groupKey,
                                            row.groupByProject
                                        )
                                    ),
                                },
                                [
                                    ui.text("Show fewer", {
                                        key: `${row.key}:fewer-label`,
                                        size: 11,
                                        color: "text-faint",
                                        noWrap: true,
                                        textAlign: "center",
                                    }),
                                ]
                            )
                        );
                    }
                    return ui.row(
                        {
                            key: row.key,
                            w: "full",
                            h: 28,
                            px: 6,
                            gap: 4,
                            align: "center",
                            justify: "center",
                        },
                        children
                    );
                }

                function fewerRow(row) {
                    return ui.row(
                        {
                            key: row.key,
                            role: "button",
                            label: "Show fewer sessions",
                            help: "Show fewer sessions",
                            w: "full",
                            h: 28,
                            px: 6,
                            align: "center",
                            justify: "center",
                            radius: 4,
                            focusable: true,
                            hover: "surface-hover",
                            press: "surface-press",
                            onPress: view.Handler(() =>
                                stateModule.resetVisibleLimit(
                                    state,
                                    row.groupKey,
                                    row.groupByProject
                                )
                            ),
                        },
                        [
                            ui.text("Show fewer", {
                                key: `${row.key}:label`,
                                size: 12,
                                weight: "medium",
                                color: "text-faint",
                                noWrap: true,
                                textAlign: "center",
                            }),
                        ]
                    );
                }

                function dividerRow(row) {
                    return ui.divider({
                        key: row.key,
                        w: "full",
                        my: 2,
                        color: "border-weak",
                    });
                }

                const headerChildren = [
                    ui.icon(pluginIcon("sessions"), {
                        key: "session-groups-icon",
                        size: 16,
                        color: "icon-weak",
                        shrink: true,
                    }),
                    ui.text("Sessions", {
                        key: "session-groups-title",
                        size: 13,
                        weight: "medium",
                        color: "text-weak",
                        noWrap: true,
                        shrink: true,
                        grow: 1,
                    }),
                ];
                const headerActions = [];
                if (currentState.activeOnly) {
                    headerActions.push(
                        ui.iconButton({
                            key: "session-groups-filter",
                            icon: pluginIcon("filter"),
                            label: "Active and unread only",
                            help: "Showing active & unread only — click to show all",
                            variant: "ghost",
                            size: "small",
                            w: 20,
                            h: 20,
                            pressed: true,
                            color: "accent",
                            onPress: view.Handler(() => stateModule.toggleActiveOnly(state)),
                        })
                    );
                }
                headerActions.push(
                    ui.iconButton({
                        key: "session-groups-group-mode",
                        icon: pluginIcon(currentState.groupByProject ? "folder" : "server"),
                        label: currentState.groupByProject
                            ? "Grouped by project"
                            : "Grouped by server",
                        help: currentState.groupByProject
                            ? "Grouped by project — click to group by server"
                            : "Grouped by server — click to group by project",
                        variant: "ghost",
                        size: "small",
                        w: 20,
                        h: 20,
                        color: "icon-weak",
                        onPress: view.Handler(() => stateModule.toggleGroupByProject(state)),
                    })
                );
                headerActions.push(
                    ui.iconButton({
                        key: "session-groups-menu",
                        icon: pluginIcon("menu"),
                        label: "Session options",
                        help: "Options",
                        variant: "ghost",
                        size: "small",
                        w: 20,
                        h: 20,
                        menuTrigger: true,
                        onPress: view.Handler(async () => {
                            const current = stateValue();
                            const field = current.groupByProject ? "projectOrder" : "serverOrder";
                            const hasCustomOrder =
                                Array.isArray(current[field]) && current[field].length > 0;
                            const hiddenActive = rows.some(
                                (row) => row.kind === "group" && row.activeHidden
                            );
                            const menuItems = [
                                {
                                    id: "group-by-server",
                                    title: "Group by server",
                                    detail: current.groupByProject ? "Off" : "On",
                                    checked: !current.groupByProject,
                                },
                                {
                                    id: "group-by-project",
                                    title: "Group by project",
                                    detail: current.groupByProject ? "On" : "Off",
                                    checked: current.groupByProject,
                                },
                                { kind: "separator" },
                                {
                                    id: "latest-first",
                                    title: "Latest first",
                                    detail: current.latestFirst ? "On" : "Off",
                                    checked: current.latestFirst,
                                },
                                {
                                    id: "group-sort",
                                    title: "Sort groups by recent activity",
                                    detail: current.groupSort === "activity" ? "On" : "Off",
                                    checked: current.groupSort === "activity",
                                },
                                {
                                    id: "active-only",
                                    title: "Active & unread only",
                                    detail: current.activeOnly ? "On" : "Off",
                                    checked: current.activeOnly,
                                },
                                { kind: "separator" },
                                { id: "collapse-all", title: "Collapse all groups" },
                                { id: "expand-all", title: "Expand all groups" },
                            ];
                            if (hasCustomOrder) {
                                menuItems.push({ id: "reset-order", title: "Reset group order" });
                            }
                            if (hiddenActive) {
                                menuItems.push({ id: "reveal-active", title: "Reveal active session" });
                            }
                            let picked;
                            try {
                                picked = await Menu.OpenAsync({
                                    anchorKey: "session-groups-menu",
                                    label: "Session options",
                                    items: menuItems,
                                });
                            } catch (err) {
                                return;
                            }
                            if (picked === "group-by-server") {
                                if (current.groupByProject) stateModule.toggleGroupByProject(state);
                            } else if (picked === "group-by-project") {
                                if (!current.groupByProject) stateModule.toggleGroupByProject(state);
                            } else if (picked === "latest-first") {
                                stateModule.toggleLatestFirst(state);
                            } else if (picked === "group-sort") {
                                stateModule.toggleGroupSort(state);
                            } else if (picked === "active-only") {
                                stateModule.toggleActiveOnly(state);
                            } else if (picked === "collapse-all") {
                                const keys = currentGroupKeys(current.groupByProject);
                                stateModule.collapseAllGroups(state, current.groupByProject, keys);
                            } else if (picked === "expand-all") {
                                stateModule.expandAllGroups(state, current.groupByProject);
                            } else if (picked === "reset-order") {
                                stateModule.resetGroupOrder(state, current.groupByProject);
                            } else if (picked === "reveal-active") {
                                revealActiveSession();
                            }
                        }),
                    })
                );
                headerChildren.push(
                    ui.row(
                        {
                            key: "session-groups-header-actions",
                            gap: 2,
                            align: "center",
                            shrink: false,
                        },
                        headerActions
                    )
                );

                const header = ui.row(
                    {
                        key: "session-groups-header",
                        w: "full",
                        h: 28,
                        pl: 8,
                        pr: 0,
                        gap: 8,
                        align: "center",
                    },
                    headerChildren
                );

                function emptyState() {
                    const hasAnySessions = sessions.some((session) => {
                        if (!session || !session.id || session.parentId) return false;
                        const key = `${session.serverId || "local"}\n${session.id}`;
                        return (
                            deletedSessions[key] !== true && archivedSessions[key] !== true
                        );
                    });
                    if (currentState.activeOnly && hasAnySessions) {
                        return ui.col(
                            {
                                key: "session-groups-empty",
                                w: "full",
                                h: layoutHeight,
                                gap: 4,
                                px: 6,
                                py: 4,
                            },
                            [
                                ui.text("No active or unread sessions", {
                                    key: "session-groups-empty-text",
                                    size: 12,
                                    color: "text-faint",
                                }),
                                ui.button({
                                    key: "session-groups-empty-show-all",
                                    text: "Show all sessions",
                                    size: "small",
                                    onPress: view.Handler(() => stateModule.toggleActiveOnly(state)),
                                }),
                            ]
                        );
                    }
                    const starting = servers.some(
                        (server) => server && server.state === "starting"
                    );
                    if (starting) {
                        return ui.col(
                            {
                                key: "session-groups-empty",
                                w: "full",
                                h: layoutHeight,
                                gap: 4,
                                px: 6,
                                py: 4,
                            },
                            [
                                ui.row(
                                    {
                                        key: "session-groups-empty-row",
                                        gap: 6,
                                        align: "center",
                                    },
                                    [
                                        ui.loader({
                                            key: "session-groups-empty-loader",
                                            size: 12,
                                            help: "Connecting",
                                        }),
                                        ui.text("Connecting to servers...", {
                                            key: "session-groups-empty-text",
                                            size: 12,
                                            color: "text-faint",
                                        }),
                                    ]
                                ),
                            ]
                        );
                    }
                    return ui.col(
                        {
                            key: "session-groups-empty",
                            w: "full",
                            h: layoutHeight,
                            gap: 6,
                            px: 6,
                            py: 4,
                        },
                        [
                            ui.text("No sessions yet", {
                                key: "session-groups-empty-text",
                                size: 12,
                                color: "text-faint",
                            }),
                            ui.button({
                                key: "session-groups-empty-new",
                                text: "New session",
                                size: "small",
                                onPress: view.Handler(() => openNewSessionFromEmpty()),
                            }),
                        ]
                    );
                }

                const activeScrollIndex =
                    typeof scrollTargetIndex === "number" &&
                    scrollTargetIndex >= 0 &&
                    scrollTargetIndex < rows.length
                        ? scrollTargetIndex
                        : undefined;
                if (scrollTargetIndex !== null) {
                    const delivered = scrollTargetIndex;
                    runtime.defer(() => {
                        if (runtime.isDisposed()) return;
                        if (scrollTargetIndex === delivered) {
                            scrollTargetIndex = null;
                            scrollChanged.Fire();
                        }
                    });
                }

                const body =
                    rows.length === 0
                        ? emptyState()
                        : ui.virtualList({
                              key: "session-groups-list",
                              w: "full",
                              h: layoutHeight,
                              count: rows.length,
                              estimatedRowHeight: 36,
                              gap: 1,
                              version,
                              rowVersions: rows.map((row) => row.version),
                              rowKey: (index) => rows[index].key,
                              scrollToIndex: activeScrollIndex,
                              renderRow: (index) => {
                                  const row = rows[index];
                                  if (row.kind === "group") return groupRow(row);
                                  if (row.kind === "section") return sectionRow(row);
                                  if (row.kind === "more") return moreRow(row);
                                  if (row.kind === "fewer") return fewerRow(row);
                                  if (row.kind === "divider") return dividerRow(row);
                                  return sessionRow(row);
                              },
                          });

                return ui.col({ key: "session-groups", w: "full", gap: 2 }, [header, body]);
            });
        },
    });
});
