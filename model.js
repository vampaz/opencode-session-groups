"use strict";

// Window-right height is the window content height; the sidebar chrome above the list
// (header, actions, tabs gap, padding) takes the rest. Tuned for the Tabs side layout.
const LIST_HEIGHT_OFFSET = 237;
const MIN_LIST_HEIGHT = 120;
const SESSIONS_PER_PAGE = 6;

function serverName(server, key) {
    if (server && server.name) return server.name;
    if (server && server.label) return server.label;
    if (!key || key === "local") return "local";
    return String(key).replace(/^https?:\/\//, "");
}

function sessionTitle(session) {
    return session.title && session.title.length > 0 ? session.title : "Untitled session";
}

function lastActivity(session) {
    return session.updated || session.usageCreated || session.created || 0;
}

function countLabel(count) {
    return `${count} ${count === 1 ? "session" : "sessions"}`;
}

function formatRelativeAge(timestamp, nowMs) {
    if (!timestamp || timestamp <= 0 || !Number.isFinite(timestamp) || !Number.isFinite(nowMs)) {
        return "";
    }
    const diffMs = Math.max(0, nowMs - timestamp);
    if (diffMs < 60000) return "now";
    if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m`;
    if (diffMs < 86400000) return `${Math.floor(diffMs / 3600000)}h`;
    if (diffMs < 7 * 86400000) return `${Math.floor(diffMs / 86400000)}d`;
    if (diffMs < 30 * 86400000) return `${Math.floor(diffMs / (7 * 86400000))}w`;
    if (diffMs < 365 * 86400000) return `${Math.floor(diffMs / (30 * 86400000))}mo`;
    return `${Math.floor(diffMs / (365 * 86400000))}y`;
}

function worktreeName(directory) {
    if (!directory) return "";
    const trimmed = String(directory).replace(/[\\/]+$/, "");
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || trimmed;
}

function parseOption(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === "string") {
        if (value.trim() === "") return null;
    } else if (typeof value !== "number") {
        return null;
    }
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return null;
    return number;
}

function parseOptions(options) {
    const source = options && typeof options === "object" ? options : {};
    return {
        listHeight: parseOption(source.listHeight),
        offset: parseOption(source.offset),
    };
}

function resolveListHeight(options, measuredHeight) {
    const parsed = options || {};
    if (parsed.listHeight !== null && parsed.listHeight !== undefined && parsed.listHeight > 0) {
        return parsed.listHeight;
    }
    const offset = parsed.offset !== null && parsed.offset !== undefined ? parsed.offset : LIST_HEIGHT_OFFSET;
    const height = typeof measuredHeight === "number" && Number.isFinite(measuredHeight) ? measuredHeight : 0;
    return Math.max(MIN_LIST_HEIGHT, Math.round(height - offset));
}

function sessionStatusInfo(session) {
    const status = session && typeof session.status === "string" ? session.status : "";
    if ((session && session.busy === true) || status === "busy") {
        return {
            kind: "busy",
            running: true,
            fill: null,
            text: "running",
        };
    }
    if (status === "waiting-permission") {
        return {
            kind: status,
            running: false,
            fill: "status-warning",
            text: "waiting for permission",
        };
    }
    if (status === "waiting-question") {
        return {
            kind: status,
            running: false,
            fill: "status-info",
            text: "waiting for question",
        };
    }
    if (status === "error") {
        return {
            kind: status,
            running: false,
            fill: "status-danger",
            text: "error",
        };
    }
    return {
        kind: "idle",
        running: false,
        fill: null,
        text: "",
    };
}

function isDirectoryProject(session) {
    return !session || !session.projectId || session.projectId === "global";
}

function projectGroupInfo(serverKey, session, projectNames) {
    if (isDirectoryProject(session)) {
        const directory = (session && session.directory) || "";
        return {
            key: `dir:${serverKey}:${directory}`,
            label: worktreeName(directory) || "No project",
            resolved: false,
            projectId: null,
        };
    }
    const projectId = session.projectId;
    const key = projectId;
    const mapKey = `${serverKey}\n${projectId}`;
    const resolved = projectNames && projectNames[mapKey];
    if (resolved) {
        return {
            key,
            label: String(resolved),
            resolved: true,
            projectId,
        };
    }
    return {
        key,
        label: worktreeName(session.directory) || String(projectId),
        resolved: false,
        projectId,
    };
}

function pickGroupLabel(current, candidate) {
    if (!current) return candidate;
    if (!candidate) return current;
    if (current.resolved !== candidate.resolved) {
        return candidate.resolved ? candidate : current;
    }
    const currentLower = String(current.label || "").toLowerCase();
    const candidateLower = String(candidate.label || "").toLowerCase();
    if (candidateLower < currentLower) return candidate;
    if (candidateLower > currentLower) return current;
    const currentRaw = String(current.label || "");
    const candidateRaw = String(candidate.label || "");
    if (candidateRaw < currentRaw) return candidate;
    return current;
}

function uniqueKeys(list) {
    const result = [];
    const seen = {};
    if (!Array.isArray(list)) return result;
    for (let i = 0; i < list.length; i++) {
        const key = list[i];
        if (!key || seen[key]) continue;
        seen[key] = true;
        result.push(key);
    }
    return result;
}

function reorderOrder(savedOrder, displayedOrder, draggedKey, targetKey, placement) {
    if (!draggedKey || !targetKey || draggedKey === targetKey) return null;
    const saved = Array.isArray(savedOrder) ? savedOrder : [];
    const displayed = Array.isArray(displayedOrder) && displayedOrder.length > 0 ? displayedOrder : saved;
    const source = uniqueKeys(displayed);
    const from = source.indexOf(draggedKey);
    const targetOriginal = source.indexOf(targetKey);
    if (from === -1 || targetOriginal === -1) return null;

    let effectivePlacement = placement;
    if (effectivePlacement === "inside") {
        effectivePlacement = from > targetOriginal ? "before" : "after";
    }

    const without = source.filter((key) => key !== draggedKey);
    const targetIndex = without.indexOf(targetKey);
    if (targetIndex === -1) return null;
    const insertAt = effectivePlacement === "before" ? targetIndex : targetIndex + 1;
    without.splice(insertAt, 0, draggedKey);

    const visibleSet = {};
    for (let i = 0; i < source.length; i++) visibleSet[source[i]] = true;
    const hidden = [];
    const seenHidden = {};
    for (let i = 0; i < saved.length; i++) {
        const key = saved[i];
        if (!key || visibleSet[key] || seenHidden[key]) continue;
        seenHidden[key] = true;
        hidden.push(key);
    }
    if (hidden.length === 0) return without;

    const result = without.slice();
    for (let i = 0; i < hidden.length; i++) {
        const key = hidden[i];
        const savedIndex = saved.indexOf(key);
        let insertIndex = result.length;
        let anchored = false;
        for (let j = savedIndex + 1; j < saved.length; j++) {
            const index = result.indexOf(saved[j]);
            if (index !== -1) {
                insertIndex = index;
                anchored = true;
                break;
            }
        }
        if (!anchored) {
            for (let j = savedIndex - 1; j >= 0; j--) {
                const index = result.indexOf(saved[j]);
                if (index !== -1) {
                    insertIndex = index + 1;
                    anchored = true;
                    break;
                }
            }
        }
        result.splice(insertIndex, 0, key);
    }
    return result;
}

function compareSessions(latestFirst) {
    return function compare(a, b) {
        return latestFirst ? lastActivity(b) - lastActivity(a) : lastActivity(a) - lastActivity(b);
    };
}

function defaultGroupDirectory(sessions) {
    let bestDirectory = "";
    let bestActivity = -Infinity;
    for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i];
        if (!session || !session.directory) continue;
        const activity = lastActivity(session);
        if (activity > bestActivity) {
            bestActivity = activity;
            bestDirectory = String(session.directory);
        }
    }
    return bestDirectory;
}

function sessionRowVersion(row) {
    return [
        row.serverKey,
        row.serverLabel,
        row.session.id,
        row.session.version,
        row.title,
        row.session.directory || "",
        row.session.projectId || "",
        row.session.updated || 0,
        row.session.created || 0,
        row.session.usageCreated || 0,
        row.session.busy ? 1 : 0,
        row.session.status || "",
        row.branch,
        row.projectLabel,
        row.showServer ? 1 : 0,
        row.pinned ? 1 : 0,
        row.unread ? 1 : 0,
        row.active ? 1 : 0,
        row.deleting ? 1 : 0,
        row.hovered ? 1 : 0,
        row.status.kind,
    ].join(":");
}

function buildRowModel(input) {
    const sessions = Array.isArray(input.sessions) ? input.sessions : [];
    const servers = Array.isArray(input.servers) ? input.servers : [];
    const routed = input.routed || null;
    const uiState = input.uiState || {};
    const unreadByServer = input.unreadByServer || {};
    const projectNames = input.projectNames || {};
    const deletedSessions = input.deletedSessions || {};
    const deletingSessions = input.deletingSessions || {};
    const hoveredRowKey = typeof input.hoveredRowKey === "string" ? input.hoveredRowKey : "";
    const branchFor = typeof input.branchFor === "function" ? input.branchFor : () => "";

    const byProject = uiState.groupByProject === true;
    const names = {};
    for (let i = 0; i < servers.length; i++) {
        const server = servers[i];
        if (!server || !server.key) continue;
        names[server.key] = serverName(server, server.key);
    }

    const routedKey = routed ? `${routed.serverId || "local"}\n${routed.id}` : "";
    const pinnedMap = uiState.pinnedSessions || {};

    const groups = new Map();
    const order = [];
    const pinnedSessions = [];
    const runningSessions = [];
    const unreadSessions = [];
    const ensureUnread = new Map();
    const missingProjects = new Map();

    for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i];
        if (!session || !session.id || session.parentId) continue;
        const serverKey = session.serverId || "local";
        const sessionKey = `${serverKey}\n${session.id}`;
        if (deletedSessions[sessionKey] === true) continue;
        ensureUnread.set(serverKey, true);
        const routedHere = routed && (routed.serverId || "local") === serverKey && routed.id === session.id;
        const unreadMap = unreadByServer[serverKey];
        const isUnread = Boolean(unreadMap && unreadMap[session.id] === true && !routedHere);
        const isRunning = sessionStatusInfo(session).running;
        if (pinnedMap[sessionKey] === true) {
            pinnedSessions.push({ session, unread: isUnread && !isRunning });
            continue;
        }
        if (isRunning) {
            runningSessions.push(session);
            continue;
        }
        if (isUnread) {
            unreadSessions.push(session);
            continue;
        }

        let key;
        let labelInfo;
        if (byProject) {
            labelInfo = projectGroupInfo(serverKey, session, projectNames);
            key = labelInfo.key;
            if (labelInfo.projectId && !labelInfo.resolved) {
                missingProjects.set(`${serverKey}\n${labelInfo.projectId}`, {
                    serverKey,
                    projectId: labelInfo.projectId,
                });
            }
        } else {
            key = serverKey;
            labelInfo = {
                label: names[serverKey] || String(serverKey),
                resolved: true,
            };
        }

        let group = groups.get(key);
        if (!group) {
            group = {
                sessions: [],
                labelInfo: { label: labelInfo.label, resolved: labelInfo.resolved },
            };
            groups.set(key, group);
            order.push(key);
        } else if (byProject) {
            group.labelInfo = pickGroupLabel(group.labelInfo, labelInfo);
        }
        group.sessions.push(session);
    }

    const latestFirst = uiState.latestFirst !== false;
    const compare = compareSessions(latestFirst);
    pinnedSessions.sort((a, b) => compare(a.session, b.session));
    runningSessions.sort(compare);
    unreadSessions.sort(compare);
    for (let i = 0; i < order.length; i++) {
        groups.get(order[i]).sessions.sort(compare);
    }

    const savedOrder = byProject
        ? Array.isArray(uiState.projectOrder) ? uiState.projectOrder : []
        : Array.isArray(uiState.serverOrder) ? uiState.serverOrder : [];
    const orderIndex = {};
    for (let i = 0; i < savedOrder.length; i++) {
        orderIndex[savedOrder[i]] = i;
    }
    const sortedOrder = order.slice().sort((a, b) => {
        const ai = orderIndex[a];
        const bi = orderIndex[b];
        if (ai !== undefined || bi !== undefined) {
            if (ai === undefined) return 1;
            if (bi === undefined) return -1;
            return ai - bi;
        }
        const aName = String(groups.get(a).labelInfo.label || a).toLowerCase();
        const bName = String(groups.get(b).labelInfo.label || b).toLowerCase();
        if (aName < bName) return -1;
        if (aName > bName) return 1;
        return a < b ? -1 : a > b ? 1 : 0;
    });

    const collapsedMap = byProject
        ? uiState.collapsedProjects || {}
        : uiState.collapsedServers || {};
    const visibleMap = byProject
        ? uiState.visibleProjects || {}
        : uiState.visibleServers || {};

    const rows = [];

    function sessionEntry(session, showServer, unread, pinned) {
        const serverKey = session.serverId || "local";
        const directory = session.directory || "";
        const branch = directory ? String(branchFor(serverKey, directory) || "") : "";
        const title = sessionTitle(session);
        const status = sessionStatusInfo(session);
        const active = routedKey !== "" && routedKey === `${serverKey}\n${session.id}`;
        const deleting = deletingSessions[`${serverKey}\n${session.id}`] === true;
        const rowKey = `session:${serverKey}:${session.id}`;
        const hovered = hoveredRowKey !== "" && hoveredRowKey === rowKey;
        const serverLabel = names[serverKey] || String(serverKey);
        const projectLabel =
            session.projectId && session.projectId !== "global"
                ? projectGroupInfo(serverKey, session, projectNames).label
                : worktreeName(directory);
        const row = {
            kind: "session",
            key: rowKey,
            session,
            serverKey,
            serverLabel,
            worktree: worktreeName(directory),
            projectLabel,
            activity: lastActivity(session),
            branch,
            showServer,
            pinned: pinned === true,
            unread: unread === true,
            title,
            status,
            active,
            deleting,
            hovered,
        };
        row.version = sessionRowVersion(row);
        return row;
    }

    for (let i = 0; i < pinnedSessions.length; i++) {
        rows.push(sessionEntry(pinnedSessions[i].session, true, pinnedSessions[i].unread, true));
    }
    for (let i = 0; i < runningSessions.length; i++) {
        rows.push(sessionEntry(runningSessions[i], true, false, false));
    }
    for (let i = 0; i < unreadSessions.length; i++) {
        rows.push(sessionEntry(unreadSessions[i], true, true, false));
    }
    if (
        (pinnedSessions.length > 0 || runningSessions.length > 0 || unreadSessions.length > 0) &&
        sortedOrder.length > 0
    ) {
        rows.push({
            kind: "divider",
            key: "session-groups-top-divider",
            version: "divider",
        });
    }

    for (let i = 0; i < sortedOrder.length; i++) {
        const groupKey = sortedOrder[i];
        const group = groups.get(groupKey);
        const collapsed = collapsedMap[groupKey] === true;
        const savedLimit = visibleMap[groupKey];
        const limit = typeof savedLimit === "number" && savedLimit > 0 ? savedLimit : SESSIONS_PER_PAGE;
        const label = group.labelInfo.label || String(groupKey);
        const defaultDirectory = byProject ? "" : defaultGroupDirectory(group.sessions);
        const groupRow = {
            kind: "group",
            key: `group:${byProject ? "p" : "s"}:${groupKey}`,
            groupKey,
            groupByProject: byProject,
            label,
            count: group.sessions.length,
            defaultDirectory,
            collapsed,
            canMoveUp: i > 0,
            canMoveDown: i < sortedOrder.length - 1,
            canShowFewer: limit > SESSIONS_PER_PAGE,
            limit,
            version: [
                groupKey,
                byProject ? "p" : "s",
                label,
                group.sessions.length,
                collapsed ? 1 : 0,
                i > 0 ? 1 : 0,
                i < sortedOrder.length - 1 ? 1 : 0,
                limit,
                defaultDirectory,
            ].join(":"),
        };
        rows.push(groupRow);
        if (!collapsed) {
            const visibleCount = Math.min(group.sessions.length, limit);
            for (let j = 0; j < visibleCount; j++) {
                rows.push(sessionEntry(group.sessions[j], byProject, false, false));
            }
            if (group.sessions.length > visibleCount) {
                const remaining = group.sessions.length - visibleCount;
                rows.push({
                    kind: "more",
                    key: `more:${byProject ? "p" : "s"}:${groupKey}`,
                    groupKey,
                    groupByProject: byProject,
                    remaining,
                    version: `${groupKey}:${remaining}`,
                });
            }
        }
    }

    return {
        rows,
        order: sortedOrder,
        byProject,
        groups,
        ensureUnreadServers: Array.from(ensureUnread.keys()),
        missingProjects: Array.from(missingProjects.values()),
    };
}

module.exports = {
    LIST_HEIGHT_OFFSET,
    MIN_LIST_HEIGHT,
    SESSIONS_PER_PAGE,
    serverName,
    sessionTitle,
    lastActivity,
    countLabel,
    formatRelativeAge,
    worktreeName,
    defaultGroupDirectory,
    parseOption,
    parseOptions,
    resolveListHeight,
    sessionStatusInfo,
    isDirectoryProject,
    projectGroupInfo,
    pickGroupLabel,
    reorderOrder,
    buildRowModel,
};
