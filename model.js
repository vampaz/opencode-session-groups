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
            needsAttention: false,
            isError: false,
            icon: null,
            fill: null,
            text: "running",
        };
    }
    if (status === "waiting-permission") {
        return {
            kind: status,
            running: false,
            needsAttention: true,
            isError: false,
            icon: "permission",
            fill: "status-warning",
            text: "waiting for permission",
        };
    }
    if (status === "waiting-question") {
        return {
            kind: status,
            running: false,
            needsAttention: true,
            isError: false,
            icon: "question",
            fill: "status-info",
            text: "waiting for question",
        };
    }
    if (status === "error") {
        return {
            kind: status,
            running: false,
            needsAttention: false,
            isError: true,
            icon: "error",
            fill: "status-danger",
            text: "error",
        };
    }
    return {
        kind: "idle",
        running: false,
        needsAttention: false,
        isError: false,
        icon: null,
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
        row.worktree,
        row.projectLabel,
        row.groupLabel || "",
        row.grouped ? 1 : 0,
        row.inProjectGroup ? 1 : 0,
        row.hideWorktree ? 1 : 0,
        row.age || "",
        row.showServer ? 1 : 0,
        row.pinned ? 1 : 0,
        row.unread ? 1 : 0,
        row.active ? 1 : 0,
        row.deleting ? 1 : 0,
        row.archiving ? 1 : 0,
        row.hovered ? 1 : 0,
        row.tooltipOpen ? 1 : 0,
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
    const archivedSessions = input.archivedSessions || {};
    const archivingSessions = input.archivingSessions || {};
    const anchoredUnreadKey =
        typeof input.anchoredUnreadKey === "string" ? input.anchoredUnreadKey : "";
    const nowMs =
        typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : 0;
    const hoveredRowKey = typeof input.hoveredRowKey === "string" ? input.hoveredRowKey : "";
    const tooltipRowKey = typeof input.tooltipRowKey === "string" ? input.tooltipRowKey : "";
    const branchFor = typeof input.branchFor === "function" ? input.branchFor : () => "";

    const byProject = uiState.groupByProject === true;
    const activeOnly = uiState.activeOnly === true;
    const groupSort = uiState.groupSort === "activity" ? "activity" : "name";
    const names = {};
    const serverStates = {};
    for (let i = 0; i < servers.length; i++) {
        const server = servers[i];
        if (!server || !server.key) continue;
        names[server.key] = serverName(server, server.key);
        serverStates[server.key] = typeof server.state === "string" ? server.state : "";
    }

    const routedKey = routed ? `${routed.serverId || "local"}\n${routed.id}` : "";
    const pinnedMap = uiState.pinnedSessions || {};

    const groups = new Map();
    const order = [];
    const groupMeta = {};
    const pinnedSessions = [];
    const attentionSessions = [];
    const runningSessions = [];
    const unreadSessions = [];
    const ensureUnread = new Map();
    const missingProjects = new Map();
    let hasAnySession = false;

    function ensureMeta(groupKey) {
        let meta = groupMeta[groupKey];
        if (!meta) {
            meta = {
                liftedCount: 0,
                latestActivity: 0,
                hasError: false,
                hasAttention: false,
                attentionKind: "",
                sessionRefs: [],
            };
            groupMeta[groupKey] = meta;
        }
        return meta;
    }

    function resolveGroupInfo(serverKey, session) {
        if (byProject) {
            const info = projectGroupInfo(serverKey, session, projectNames);
            return {
                key: info.key,
                label: info.label,
                resolved: info.resolved,
                projectId: info.projectId,
            };
        }
        return {
            key: serverKey,
            label: names[serverKey] || String(serverKey),
            resolved: true,
            projectId: null,
        };
    }

    function noteGroupSession(groupKey, serverKey, session, status, lifted) {
        const meta = ensureMeta(groupKey);
        if (lifted) meta.liftedCount += 1;
        const activity = lastActivity(session);
        if (activity > meta.latestActivity) meta.latestActivity = activity;
        if (!lifted) {
            if (status.kind === "error") meta.hasError = true;
            if (status.needsAttention) {
                meta.hasAttention = true;
                if (status.kind === "waiting-permission") meta.attentionKind = "permission";
                else if (status.kind === "waiting-question" && meta.attentionKind === "") {
                    meta.attentionKind = "question";
                }
            }
        }
        meta.sessionRefs.push({ serverKey, session });
    }

    for (let i = 0; i < sessions.length; i++) {
        const session = sessions[i];
        if (!session || !session.id || session.parentId) continue;
        const serverKey = session.serverId || "local";
        const sessionKey = `${serverKey}\n${session.id}`;
        if (deletedSessions[sessionKey] === true) continue;
        if (archivedSessions[sessionKey] === true) continue;
        hasAnySession = true;
        ensureUnread.set(serverKey, true);
        const routedHere = routedKey !== "" && routedKey === sessionKey;
        const unreadMap = unreadByServer[serverKey];
        const isUnread = Boolean(unreadMap && unreadMap[session.id] === true && !routedHere);
        const status = sessionStatusInfo(session);
        const isRunning = status.running;
        const groupInfo = resolveGroupInfo(serverKey, session);

        if (pinnedMap[sessionKey] === true) {
            noteGroupSession(groupInfo.key, serverKey, session, status, true);
            pinnedSessions.push({ session, unread: isUnread && !isRunning });
            continue;
        }
        if (status.needsAttention) {
            noteGroupSession(groupInfo.key, serverKey, session, status, true);
            attentionSessions.push({ session, unread: isUnread });
            continue;
        }
        if (isRunning) {
            noteGroupSession(groupInfo.key, serverKey, session, status, true);
            runningSessions.push(session);
            continue;
        }
        if (isUnread) {
            noteGroupSession(groupInfo.key, serverKey, session, status, true);
            unreadSessions.push({ session, unread: true });
            continue;
        }
        const anchoredMatch =
            anchoredUnreadKey !== "" &&
            (anchoredUnreadKey === sessionKey ||
                anchoredUnreadKey === `session:${serverKey}:${session.id}`);
        if (anchoredMatch && routedHere) {
            noteGroupSession(groupInfo.key, serverKey, session, status, true);
            unreadSessions.push({ session, unread: false });
            continue;
        }
        if (activeOnly && !routedHere && !status.isError) {
            continue;
        }
        noteGroupSession(groupInfo.key, serverKey, session, status, false);
        if (byProject && groupInfo.projectId && !groupInfo.resolved) {
            missingProjects.set(`${serverKey}\n${groupInfo.projectId}`, {
                serverKey,
                projectId: groupInfo.projectId,
            });
        }

        let group = groups.get(groupInfo.key);
        if (!group) {
            group = {
                sessions: [],
                labelInfo: { label: groupInfo.label, resolved: groupInfo.resolved },
            };
            groups.set(groupInfo.key, group);
            order.push(groupInfo.key);
        } else if (byProject) {
            group.labelInfo = pickGroupLabel(group.labelInfo, groupInfo);
        }
        group.sessions.push(session);
    }

    const latestFirst = uiState.latestFirst !== false;
    const compare = compareSessions(latestFirst);
    pinnedSessions.sort((a, b) => compare(a.session, b.session));
    attentionSessions.sort((a, b) => compare(a.session, b.session));
    runningSessions.sort(compare);
    unreadSessions.sort((a, b) => compare(a.session, b.session));
    for (let i = 0; i < order.length; i++) {
        groups.get(order[i]).sessions.sort(compare);
    }

    if (!byProject && !activeOnly && hasAnySession) {
        for (let i = 0; i < servers.length; i++) {
            const server = servers[i];
            if (!server || !server.key) continue;
            if (groups.has(server.key)) continue;
            ensureMeta(server.key);
            groups.set(server.key, {
                sessions: [],
                labelInfo: {
                    label: names[server.key] || serverName(server, server.key),
                    resolved: true,
                },
            });
            order.push(server.key);
        }
    }

    const savedOrder = byProject
        ? Array.isArray(uiState.projectOrder)
            ? uiState.projectOrder
            : []
        : Array.isArray(uiState.serverOrder)
          ? uiState.serverOrder
          : [];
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
        if (groupSort === "activity") {
            const aActivity = groupMeta[a] ? groupMeta[a].latestActivity : 0;
            const bActivity = groupMeta[b] ? groupMeta[b].latestActivity : 0;
            if (aActivity !== bActivity) return bActivity - aActivity;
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
    const sectionMode =
        [pinnedSessions.length, attentionSessions.length, runningSessions.length, unreadSessions.length].filter(
            (count) => count > 0
        ).length >= 2;

    let sectionCount = 0;
    function pushSection(key, label, count) {
        if (!sectionMode) return;
        const firstSection = sectionCount === 0;
        sectionCount += 1;
        rows.push({
            kind: "section",
            key: `section:${key}`,
            label,
            count,
            firstSection,
            version: `section:${key}:${count}:${firstSection ? 1 : 0}`,
        });
    }

    function sessionEntry(session, options) {
        const opts = options || {};
        const showServer = opts.showServer === true;
        const unread = opts.unread === true;
        const pinned = opts.pinned === true;
        const grouped = opts.grouped === true;
        const inProjectGroup = opts.inProjectGroup === true;
        const groupLabel = opts.groupLabel || "";
        const serverKey = session.serverId || "local";
        const directory = session.directory || "";
        const branch = directory ? String(branchFor(serverKey, directory) || "") : "";
        const title = sessionTitle(session);
        const status = sessionStatusInfo(session);
        const sessionKey = `${serverKey}\n${session.id}`;
        const active = routedKey !== "" && routedKey === sessionKey;
        const deleting = deletingSessions[sessionKey] === true;
        const archiving = archivingSessions[sessionKey] === true;
        const rowKey = `session:${serverKey}:${session.id}`;
        const hovered = hoveredRowKey !== "" && hoveredRowKey === rowKey;
        const tooltipOpen = tooltipRowKey !== "" && tooltipRowKey === rowKey;
        const serverLabel = names[serverKey] || String(serverKey);
        const worktree = worktreeName(directory);
        const projectLabel =
            session.projectId && session.projectId !== "global"
                ? projectGroupInfo(serverKey, session, projectNames).label
                : worktree;
        const activity = lastActivity(session);
        const age = formatRelativeAge(activity, nowMs);
        const row = {
            kind: "session",
            key: rowKey,
            session,
            serverKey,
            serverLabel,
            worktree,
            projectLabel,
            activity,
            age,
            branch,
            showServer,
            grouped,
            inProjectGroup,
            groupLabel: inProjectGroup ? groupLabel : "",
            hideWorktree: inProjectGroup ? Boolean(worktree && worktree === groupLabel) : false,
            pinned,
            unread,
            title,
            status,
            active,
            deleting,
            archiving,
            hovered,
            tooltipOpen,
        };
        row.version = sessionRowVersion(row);
        return row;
    }

    if (pinnedSessions.length > 0) {
        pushSection("pinned", "Pinned", pinnedSessions.length);
        for (let i = 0; i < pinnedSessions.length; i++) {
            rows.push(
                sessionEntry(pinnedSessions[i].session, {
                    showServer: true,
                    unread: pinnedSessions[i].unread,
                    pinned: true,
                })
            );
        }
    }
    if (attentionSessions.length > 0) {
        pushSection("attention", "Needs input", attentionSessions.length);
        for (let i = 0; i < attentionSessions.length; i++) {
            rows.push(
                sessionEntry(attentionSessions[i].session, {
                    showServer: true,
                    unread: attentionSessions[i].unread,
                })
            );
        }
    }
    if (runningSessions.length > 0) {
        pushSection("running", "Running", runningSessions.length);
        for (let i = 0; i < runningSessions.length; i++) {
            rows.push(
                sessionEntry(runningSessions[i], {
                    showServer: true,
                    unread: false,
                    pinned: false,
                })
            );
        }
    }
    if (unreadSessions.length > 0) {
        pushSection("unread", "Unread", unreadSessions.length);
        for (let i = 0; i < unreadSessions.length; i++) {
            rows.push(
                sessionEntry(unreadSessions[i].session, {
                    showServer: true,
                    unread: unreadSessions[i].unread,
                    pinned: false,
                })
            );
        }
    }
    if (
        (pinnedSessions.length > 0 ||
            attentionSessions.length > 0 ||
            runningSessions.length > 0 ||
            unreadSessions.length > 0) &&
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
        const meta = ensureMeta(groupKey);
        const collapsed = collapsedMap[groupKey] === true;
        const savedLimit = visibleMap[groupKey];
        const limit = typeof savedLimit === "number" && savedLimit > 0 ? savedLimit : SESSIONS_PER_PAGE;
        const label = group.labelInfo.label || String(groupKey);
        const count = group.sessions.length;
        const totalCount = count + meta.liftedCount;

        let defaultServerKey = "";
        let defaultDirectory = "";
        let serverTargets = [];
        const refs = meta.sessionRefs || [];
        if (byProject) {
            const targetMap = new Map();
            for (let r = 0; r < refs.length; r++) {
                const ref = refs[r];
                const serverKey = ref.serverKey || "local";
                const refSession = ref.session;
                const directory = (refSession && refSession.directory) || "";
                const activity = lastActivity(refSession);
                let target = targetMap.get(serverKey);
                if (!target) {
                    target = {
                        serverKey,
                        serverLabel: names[serverKey] || String(serverKey),
                        directory: "",
                        latest: -Infinity,
                        dirLatest: -Infinity,
                    };
                    targetMap.set(serverKey, target);
                }
                if (activity > target.latest) target.latest = activity;
                if (directory && activity > target.dirLatest) {
                    target.dirLatest = activity;
                    target.directory = String(directory);
                }
            }
            serverTargets = Array.from(targetMap.values())
                .sort((a, b) => {
                    if (b.latest !== a.latest) return b.latest - a.latest;
                    const aLabel = String(a.serverLabel || a.serverKey).toLowerCase();
                    const bLabel = String(b.serverLabel || b.serverKey).toLowerCase();
                    if (aLabel < bLabel) return -1;
                    if (aLabel > bLabel) return 1;
                    return a.serverKey < b.serverKey ? -1 : a.serverKey > b.serverKey ? 1 : 0;
                })
                .map((target) => ({
                    serverKey: target.serverKey,
                    serverLabel: target.serverLabel,
                    serverState: serverStates[target.serverKey] || "",
                    directory: target.directory,
                }));
            defaultServerKey = serverTargets.length > 0 ? serverTargets[0].serverKey : "";
            defaultDirectory = defaultGroupDirectory(refs.map((ref) => ref.session));
        } else {
            const refSessions = refs.map((ref) => ref.session);
            defaultDirectory = defaultGroupDirectory(
                refSessions.length > 0 ? refSessions : group.sessions
            );
            defaultServerKey = groupKey;
            serverTargets = [
                {
                    serverKey: groupKey,
                    serverLabel: names[groupKey] || String(groupKey),
                    serverState: serverStates[groupKey] || "",
                    directory: defaultDirectory,
                },
            ];
        }

        let activeIndex = -1;
        if (routedKey !== "") {
            for (let j = 0; j < group.sessions.length; j++) {
                const candidate = group.sessions[j];
                if (`${candidate.serverId || "local"}\n${candidate.id}` === routedKey) {
                    activeIndex = j;
                    break;
                }
            }
        }
        const hasActive = activeIndex !== -1;
        const activeHidden = hasActive && (collapsed || activeIndex >= limit);
        const serverState = byProject ? "" : serverStates[groupKey] || "";
        const groupRow = {
            kind: "group",
            key: `group:${byProject ? "p" : "s"}:${groupKey}`,
            groupKey,
            groupByProject: byProject,
            label,
            count,
            liftedCount: meta.liftedCount,
            totalCount,
            hasActive,
            activeHidden,
            hasError: meta.hasError === true,
            hasAttention: meta.hasAttention === true,
            attentionKind: meta.attentionKind || "",
            serverState,
            latestActivity: meta.latestActivity,
            defaultServerKey,
            defaultDirectory,
            serverTargets,
            collapsed,
            firstGroup: i === 0,
            canMoveUp: i > 0,
            canMoveDown: i < sortedOrder.length - 1,
            canShowFewer: limit > SESSIONS_PER_PAGE,
            limit,
            version: [
                groupKey,
                byProject ? "p" : "s",
                label,
                count,
                meta.liftedCount,
                totalCount,
                hasActive ? 1 : 0,
                activeHidden ? 1 : 0,
                meta.hasError ? 1 : 0,
                meta.hasAttention ? 1 : 0,
                meta.attentionKind || "",
                serverState,
                meta.latestActivity,
                collapsed ? 1 : 0,
                i > 0 ? 1 : 0,
                i < sortedOrder.length - 1 ? 1 : 0,
                limit,
                defaultServerKey,
                defaultDirectory,
                serverTargets
                    .map(
                        (target) =>
                            `${target.serverKey}:${target.serverState || ""}:${target.directory || ""}`
                    )
                    .join(","),
            ].join(":"),
        };
        rows.push(groupRow);
        if (!collapsed) {
            const visibleCount = Math.min(group.sessions.length, limit);
            for (let j = 0; j < visibleCount; j++) {
                rows.push(
                    sessionEntry(group.sessions[j], {
                        showServer: byProject,
                        unread: false,
                        pinned: false,
                        grouped: true,
                        inProjectGroup: byProject,
                        groupLabel: label,
                    })
                );
            }
            const remaining = group.sessions.length - visibleCount;
            if (remaining > 0) {
                const nextStep = Math.min(SESSIONS_PER_PAGE, remaining);
                const canShowFewer = limit > SESSIONS_PER_PAGE;
                rows.push({
                    kind: "more",
                    key: `more:${byProject ? "p" : "s"}:${groupKey}`,
                    groupKey,
                    groupByProject: byProject,
                    remaining,
                    nextStep,
                    canShowFewer,
                    version: `${groupKey}:${remaining}:${limit}:${canShowFewer ? 1 : 0}`,
                });
            } else if (limit > SESSIONS_PER_PAGE) {
                rows.push({
                    kind: "fewer",
                    key: `fewer:${byProject ? "p" : "s"}:${groupKey}`,
                    groupKey,
                    groupByProject: byProject,
                    version: `fewer:${groupKey}:${limit}`,
                });
            }
        }
    }

    return {
        rows,
        order: sortedOrder,
        byProject,
        groups,
        hasAnySession,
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
