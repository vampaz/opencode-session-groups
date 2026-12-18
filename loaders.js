"use strict";

const model = require("./model");

const MAX_BRANCH_FETCHES = 4;
const MAX_BRANCH_ATTEMPTS = 6;
const MAX_EMPTY_BRANCH_ATTEMPTS = 2;

function createLoaders(options) {
    const ctx = options.ctx;
    const Server = options.Server;
    const Servers = options.Servers;
    const Sessions = options.Sessions;
    const runtime = options.runtime;
    const taskApi = options.task || (typeof task !== "undefined" ? task : null);
    const branchesChanged = options.branchesChanged;
    const projectsChanged = options.projectsChanged;
    const unreadChanged = options.unreadChanged;
    const onSessionDeleted = options.onSessionDeleted;

    let disposed = false;

    function isStopped() {
        return disposed || runtime.isDisposed();
    }

    // Branches ---------------------------------------------------------------

    const branchCache = {};
    const branchQueue = [];
    let branchActive = 0;
    let branchFireScheduled = false;

    function normalizeServerKey(serverKey) {
        return serverKey || "local";
    }

    function scheduleBranchFire() {
        if (branchFireScheduled || isStopped()) return;
        branchFireScheduled = true;
        runtime.delay(0.1, () => {
            branchFireScheduled = false;
            if (!isStopped()) branchesChanged.Fire();
        });
    }

    function enqueueBranch(record) {
        branchQueue.push({
            serverKey: normalizeServerKey(record.serverKey),
            directory: record.directory,
            record,
        });
    }

    function pumpBranchQueue() {
        if (isStopped()) {
            branchQueue.length = 0;
            return;
        }
        while (branchActive < MAX_BRANCH_FETCHES && branchQueue.length > 0) {
            const job = branchQueue.shift();
            if (!job || !job.record) continue;
            branchActive += 1;
            const startRevision = job.record.revision || 0;
            runtime.spawn(async () => {
                let branch = "";
                let status = "failed";
                let resolved = false;
                let emptyResponses = 0;
                try {
                    for (let attempt = 0; attempt < MAX_BRANCH_ATTEMPTS && !resolved; attempt++) {
                        if (isStopped()) break;
                        if (attempt > 0) {
                            const waitSeconds = attempt === 1 ? 0.4 : 0.4 * Math.pow(2, attempt - 1);
                            await taskWait(waitSeconds);
                            if (isStopped()) break;
                        }
                        let res;
                        try {
                            res = await Server.RequestAsync("GET", "/api/vcs", undefined, {
                                server: job.serverKey,
                                directory: job.directory,
                                timeout: 10,
                            });
                        } catch (err) {
                            continue;
                        }
                        if (isStopped()) break;
                        if (!res || !res.ok) {
                            if (
                                res &&
                                res.status >= 400 &&
                                res.status < 500 &&
                                res.status !== 408 &&
                                res.status !== 429
                            ) {
                                break;
                            }
                            continue;
                        }
                        const data = res.json && res.json.data;
                        const current = data && data.branch && data.branch.current;
                        if (current) {
                            branch = String(current);
                            status = "ok";
                            resolved = true;
                        } else if (data && data.provider) {
                            branch = "detached";
                            status = "ok";
                            resolved = true;
                        } else {
                            emptyResponses += 1;
                            if (emptyResponses >= MAX_EMPTY_BRANCH_ATTEMPTS) {
                                status = "ok";
                                resolved = true;
                            }
                        }
                    }
                } finally {
                    if (job.record && (job.record.revision || 0) === startRevision) {
                        job.record.branch = branch;
                        job.record.status = resolved ? status : "failed";
                    }
                    branchActive -= 1;
                    if (!isStopped()) {
                        pumpBranchQueue();
                        if (branch !== "") scheduleBranchFire();
                    }
                }
            });
        }
    }

    function taskWait(seconds) {
        if (taskApi && typeof taskApi.wait === "function") {
            return taskApi.wait(seconds);
        }
        return Promise.resolve(0);
    }

    function branchRecord(serverKey, directory) {
        const normalizedServer = normalizeServerKey(serverKey);
        const key = `${normalizedServer}\n${directory}`;
        const existing = branchCache[key];
        if (existing) return existing;
        const record = {
            branch: "",
            status: "pending",
            serverKey: normalizedServer,
            directory,
            revision: 0,
        };
        branchCache[key] = record;
        enqueueBranch(record);
        pumpBranchQueue();
        return record;
    }

    function serverStates() {
        const states = {};
        if (!Servers || typeof Servers.List !== "function") return states;
        const list = Servers.List() || [];
        for (let i = 0; i < list.length; i++) {
            const server = list[i];
            if (server && server.key) states[server.key] = server.state;
        }
        return states;
    }

    function retryFailedBranches() {
        if (isStopped()) return;
        const states = serverStates();
        let queued = false;
        const keys = Object.keys(branchCache);
        for (let i = 0; i < keys.length; i++) {
            const record = branchCache[keys[i]];
            if (!record || record.status !== "failed") continue;
            const knownState = states[record.serverKey];
            if (knownState !== undefined && knownState !== "ready") continue;
            record.status = "pending";
            record.branch = "";
            enqueueBranch(record);
            queued = true;
        }
        if (queued) pumpBranchQueue();
    }

    function handleBranchEvent(event) {
        if (!event || !event.directory || !event.data) return;
        const serverKey = normalizeServerKey(event.serverId);
        const key = `${serverKey}\n${event.directory}`;
        let record = branchCache[key];
        const raw = event.data.branch;
        const nextBranch = raw ? String(raw) : "detached";
        const created = !record;
        const previousBranch = record ? record.branch : "";
        const previousStatus = record ? record.status : "";
        if (!record) {
            record = {
                branch: nextBranch,
                status: "ok",
                serverKey,
                directory: event.directory,
                revision: 0,
            };
            branchCache[key] = record;
        }
        record.status = "ok";
        record.revision = (record.revision || 0) + 1;
        record.branch = nextBranch;
        if (created || previousBranch !== nextBranch || previousStatus !== "ok") {
            scheduleBranchFire();
        }
    }

    // Projects ---------------------------------------------------------------

    const projectNames = {};
    const projectsLoading = {};
    const projectsLoaded = {};
    const projectsNeedsRetry = {};
    const projectMissing = {};

    function ensureProjects(serverKey, force) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (isStopped()) return;
        if (projectsLoading[normalizedServer]) return;
        if (projectsLoaded[normalizedServer] && !force && !projectsNeedsRetry[normalizedServer]) return;
        projectsLoading[normalizedServer] = true;
        runtime.spawn(async () => {
            let names = null;
            try {
                const res = await Server.RequestAsync("GET", "/api/project", undefined, {
                    server: normalizedServer,
                    timeout: 10,
                });
                if (!isStopped() && res && res.ok && Array.isArray(res.json)) {
                    names = {};
                    for (let i = 0; i < res.json.length; i++) {
                        const project = res.json[i];
                        if (!project || !project.id) continue;
                        const named = project.name ? String(project.name) : "";
                        const dirName = model.worktreeName(project.canonical || project.directory || "");
                        names[project.id] = named || dirName || String(project.id);
                    }
                }
            } catch (err) {
                names = null;
            } finally {
                projectsLoading[normalizedServer] = false;
            }
            if (isStopped()) return;
            if (!names) {
                projectsNeedsRetry[normalizedServer] = true;
                return;
            }
            projectsLoaded[normalizedServer] = true;
            projectsNeedsRetry[normalizedServer] = false;

            let changed = false;
            const prefix = `${normalizedServer}\n`;
            const projectKeys = Object.keys(names);
            for (let i = 0; i < projectKeys.length; i++) {
                const id = projectKeys[i];
                const mapKey = prefix + id;
                if (projectNames[mapKey] !== names[id]) {
                    projectNames[mapKey] = names[id];
                    changed = true;
                }
            }
            const existingKeys = Object.keys(projectNames);
            for (let i = 0; i < existingKeys.length; i++) {
                const mapKey = existingKeys[i];
                if (mapKey.indexOf(prefix) !== 0) continue;
                const id = mapKey.slice(prefix.length);
                if (!Object.prototype.hasOwnProperty.call(names, id)) {
                    delete projectNames[mapKey];
                    changed = true;
                }
            }
            const misses = projectMissing[normalizedServer];
            if (misses) {
                for (let i = 0; i < projectKeys.length; i++) {
                    delete misses[projectKeys[i]];
                }
            }
            if (changed) projectsChanged.Fire();
        });
    }

    function ensureProjectForMissing(serverKey, projectId) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (isStopped() || !projectId) return;
        const mapKey = `${normalizedServer}\n${projectId}`;
        if (projectNames[mapKey]) return;
        if (!projectsLoaded[normalizedServer]) {
            ensureProjects(normalizedServer);
            return;
        }
        if (!projectMissing[normalizedServer]) projectMissing[normalizedServer] = {};
        const misses = projectMissing[normalizedServer];
        if (misses[projectId]) return;
        misses[projectId] = true;
        ensureProjects(normalizedServer, true);
    }

    // Unread -----------------------------------------------------------------

    const unreadByServer = {};
    const unreadLoaded = {};
    const unreadLoading = {};
    const unreadPending = {};
    const unreadRevision = {};
    const unreadRefresh = {};
    const unreadFailed = {};
    let lastRouted = null;

    function bumpUnreadRevision(serverKey) {
        unreadRevision[serverKey] = (unreadRevision[serverKey] || 0) + 1;
        return unreadRevision[serverKey];
    }

    function startUnreadFetch(serverKey) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (isStopped()) return;
        if (unreadLoading[normalizedServer]) {
            unreadPending[normalizedServer] = true;
            return;
        }
        unreadLoading[normalizedServer] = true;
        unreadPending[normalizedServer] = false;
        const revisionAtStart = unreadRevision[normalizedServer] || 0;
        runtime.spawn(async () => {
            let ok = false;
            let found = {};
            try {
                let cursor = "";
                const seenCursors = {};
                let failed = false;
                for (let page = 0; page < 20; page++) {
                    if (isStopped()) {
                        failed = true;
                        break;
                    }
                    let requestPath = "/api/session?parentID=null&archived=false&limit=200&order=desc";
                    if (cursor !== "") requestPath += `&cursor=${Server.EncodeUri(cursor)}`;
                    let res;
                    try {
                        res = await Server.RequestAsync("GET", requestPath, undefined, {
                            server: normalizedServer,
                            timeout: 10,
                        });
                    } catch (err) {
                        failed = true;
                        break;
                    }
                    if (isStopped()) {
                        failed = true;
                        break;
                    }
                    if (!res || !res.ok) {
                        failed = true;
                        break;
                    }
                    const body = res.json || {};
                    const list = Array.isArray(body.data) ? body.data : [];
                    for (let i = 0; i < list.length; i++) {
                        const session = list[i];
                        if (!session || !session.id) continue;
                        const time = session.time || {};
                        const idle = time.idle;
                        const viewed = time.viewed;
                        found[session.id] =
                            typeof idle === "number" && (typeof viewed !== "number" || idle > viewed);
                    }
                    const next = body.cursor && body.cursor.next;
                    if (
                        typeof next !== "string" ||
                        next === "" ||
                        next === cursor ||
                        seenCursors[next] ||
                        list.length < 200
                    ) {
                        break;
                    }
                    seenCursors[next] = true;
                    cursor = next;
                }
                ok = !failed && !isStopped();
            } catch (err) {
                ok = false;
            }
            try {
                if (!isStopped()) {
                    if (ok && (unreadRevision[normalizedServer] || 0) === revisionAtStart) {
                        clearRoutedUnread(found, normalizedServer);
                        unreadByServer[normalizedServer] = found;
                        unreadLoaded[normalizedServer] = true;
                        unreadFailed[normalizedServer] = false;
                        unreadChanged.Fire();
                    } else if (!ok) {
                        unreadFailed[normalizedServer] = true;
                    }
                }
            } finally {
                unreadLoading[normalizedServer] = false;
                const pending = unreadPending[normalizedServer] === true;
                unreadPending[normalizedServer] = false;
                if (!isStopped() && pending) {
                    startUnreadFetch(normalizedServer);
                }
            }
        });
    }

    function ensureUnread(serverKey) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (isStopped()) return;
        if (unreadLoaded[normalizedServer] || unreadLoading[normalizedServer]) return;
        startUnreadFetch(normalizedServer);
    }

    function requestUnreadFetch(serverKey) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (isStopped()) return;
        if (unreadLoading[normalizedServer]) {
            unreadPending[normalizedServer] = true;
            return;
        }
        startUnreadFetch(normalizedServer);
    }

    function refreshUnread(serverKey) {
        const normalizedServer = normalizeServerKey(serverKey);
        if (unreadRefresh[normalizedServer] || isStopped()) return;
        unreadRefresh[normalizedServer] = true;
        runtime.delay(0.25, () => {
            unreadRefresh[normalizedServer] = false;
            if (isStopped()) return;
            requestUnreadFetch(normalizedServer);
        });
    }

    function ensureUnreadMap(serverKey) {
        if (!unreadByServer[serverKey]) unreadByServer[serverKey] = {};
        return unreadByServer[serverKey];
    }

    function removeUnread(serverKey, sessionId) {
        if (!sessionId) return false;
        const normalizedServer = normalizeServerKey(serverKey);
        bumpUnreadRevision(normalizedServer);
        if (unreadLoading[normalizedServer]) unreadPending[normalizedServer] = true;
        const map = unreadByServer[normalizedServer];
        if (!map || !Object.prototype.hasOwnProperty.call(map, sessionId)) return false;
        const wasUnread = map[sessionId] === true;
        delete map[sessionId];
        if (wasUnread) unreadChanged.Fire();
        return wasUnread;
    }

    function isRoutedSession(serverKey, sessionId) {
        if (!Sessions || typeof Sessions.Routed !== "function") return false;
        const routed = Sessions.Routed();
        if (!routed || !routed.id) return false;
        return normalizeServerKey(routed.serverId) === serverKey && routed.id === sessionId;
    }

    function clearRoutedUnread(found, serverKey) {
        if (!Sessions || typeof Sessions.Routed !== "function") return;
        const routed = Sessions.Routed();
        if (!routed || !routed.id) return;
        if (normalizeServerKey(routed.serverId) !== serverKey) return;
        if (found[routed.id] === true) found[routed.id] = false;
    }

    function onSessionEvent(type, event) {
        if (!event || !event.data) return;
        const serverKey = normalizeServerKey(event.serverId);
        const id = event.data.sessionID;
        bumpUnreadRevision(serverKey);
        if (id) {
            const map = ensureUnreadMap(serverKey);
            let changed = false;
            if (type === "session.viewed") {
                const wasUnread = map[id] === true;
                map[id] = false;
                if (wasUnread) changed = true;
            } else if (type === "session.idle") {
                // A session that finishes while it is the routed session is being read now.
                // Do not turn it into an unread inbox item when the user navigates away.
                if (isRoutedSession(serverKey, id)) {
                    if (map[id] === true) {
                        map[id] = false;
                        changed = true;
                    }
                } else if (map[id] !== true) {
                    map[id] = true;
                    changed = true;
                }
            }
            if (unreadLoading[serverKey]) unreadPending[serverKey] = true;
            if (changed) unreadChanged.Fire();
            return;
        }
        refreshUnread(serverKey);
    }

    // Connectivity and hot state --------------------------------------------

    function readyServerKeys() {
        if (!Servers || typeof Servers.List !== "function") return [];
        const list = Servers.List() || [];
        const keys = [];
        for (let i = 0; i < list.length; i++) {
            const server = list[i];
            if (server && server.key && server.state === "ready") keys.push(server.key);
        }
        return keys;
    }

    function handleServersChanged() {
        if (isStopped()) return;
        const keys = readyServerKeys();
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (!projectsLoaded[key] || projectsNeedsRetry[key]) {
                ensureProjects(key, projectsNeedsRetry[key] === true);
            }
            if (!unreadLoaded[key]) ensureUnread(key);
            else if (unreadFailed[key]) requestUnreadFetch(key);
        }
        retryFailedBranches();
    }

    function handleServerConnected(up) {
        if (isStopped()) return;
        if (up === false) return;
        const keys = readyServerKeys();
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (!projectsLoaded[key] || projectsNeedsRetry[key]) {
                ensureProjects(key, projectsNeedsRetry[key] === true);
            }
            requestUnreadFetch(key);
        }
        retryFailedBranches();
    }

    function clonePlain(value) {
        return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    }

    function saveHotState() {
        const branches = {};
        const branchKeys = Object.keys(branchCache);
        for (let i = 0; i < branchKeys.length; i++) {
            const key = branchKeys[i];
            const record = branchCache[key];
            if (!record) continue;
            branches[key] = {
                branch: record.branch || "",
                status: record.status || "pending",
                serverKey: record.serverKey,
                directory: record.directory,
            };
        }
        return clonePlain({
            branchCache: branches,
            projectNames,
            unreadByServer,
        });
    }

    function loadHotState(saved) {
        if (!saved || typeof saved !== "object") return;
        if (saved.branchCache && typeof saved.branchCache === "object") {
            const loaded = [];
            const keys = Object.keys(saved.branchCache);
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                const raw = saved.branchCache[key];
                if (!raw) continue;
                const separator = key.indexOf("\n");
                const keyServer = separator === -1 ? key : key.slice(0, separator);
                const keyDirectory = separator === -1 ? "" : key.slice(separator + 1);
                let record;
                if (typeof raw === "string") {
                    record = {
                        branch: raw,
                        status: raw ? "ok" : "pending",
                        serverKey: keyServer,
                        directory: keyDirectory,
                        revision: 0,
                    };
                } else {
                    const status =
                        raw.status === "ok" || raw.status === "failed" || raw.status === "pending"
                            ? raw.status
                            : "pending";
                    record = {
                        branch: typeof raw.branch === "string" ? raw.branch : "",
                        status,
                        serverKey: normalizeServerKey(raw.serverKey || keyServer),
                        directory: typeof raw.directory === "string" ? raw.directory : keyDirectory,
                        revision: 0,
                    };
                }
                branchCache[key] = record;
                if (record.status === "pending") loaded.push(record);
            }
            for (let i = 0; i < loaded.length; i++) enqueueBranch(loaded[i]);
            if (loaded.length > 0) pumpBranchQueue();
        }
        if (saved.projectNames && typeof saved.projectNames === "object") {
            const keys = Object.keys(saved.projectNames);
            for (let i = 0; i < keys.length; i++) {
                const key = keys[i];
                const value = saved.projectNames[key];
                if (typeof value !== "string") continue;
                projectNames[key] = value;
                const separator = key.indexOf("\n");
                const serverKey = separator === -1 ? "local" : key.slice(0, separator);
                projectsLoaded[serverKey] = true;
            }
        }
        if (saved.unreadByServer && typeof saved.unreadByServer === "object") {
            const servers = Object.keys(saved.unreadByServer);
            for (let i = 0; i < servers.length; i++) {
                const serverKey = servers[i];
                const rawMap = saved.unreadByServer[serverKey];
                if (!rawMap || typeof rawMap !== "object") continue;
                const map = {};
                const ids = Object.keys(rawMap);
                for (let j = 0; j < ids.length; j++) {
                    map[ids[j]] = rawMap[ids[j]] === true;
                }
                unreadByServer[serverKey] = map;
                unreadLoaded[serverKey] = true;
            }
        }
    }

    function wire() {
        if (ctx && ctx.Disposing && typeof ctx.Disposing.Connect === "function") {
            ctx.Disposing.Connect(() => {
                disposed = true;
                branchQueue.length = 0;
                runtime.dispose();
            });
        }
        if (ctx && typeof ctx.BindHotState === "function") {
            ctx.BindHotState(saveHotState, loadHotState);
        }
        if (Server && typeof Server.OnEvent === "function") {
            Server.OnEvent("vcs.branch.updated", { server: "*" }).Connect(handleBranchEvent);
            Server.OnEvent("session.idle", { server: "*" }).Connect((event) =>
                onSessionEvent("session.idle", event)
            );
            Server.OnEvent("session.viewed", { server: "*" }).Connect((event) =>
                onSessionEvent("session.viewed", event)
            );
            Server.OnEvent("session.deleted", { server: "*" }).Connect((event) => {
                if (!event || !event.data) return;
                const sessionId = event.data.sessionID || event.data.id;
                if (!sessionId) return;
                removeUnread(event.serverId, sessionId);
                if (typeof onSessionDeleted === "function") {
                    onSessionDeleted(normalizeServerKey(event.serverId), sessionId);
                }
            });
        }
        if (Servers && Servers.Changed && typeof Servers.Changed.Connect === "function") {
            Servers.Changed.Connect(() => handleServersChanged());
        }
        if (Server && Server.Connected && typeof Server.Connected.Connect === "function") {
            Server.Connected.Connect((up) => handleServerConnected(up));
        }
        if (Sessions && typeof Sessions.Routed === "function") {
            const routed = Sessions.Routed();
            if (routed && routed.id) {
                lastRouted = {
                    serverKey: normalizeServerKey(routed.serverId),
                    id: routed.id,
                };
            }
        }
        if (Sessions && Sessions.RoutedChanged && typeof Sessions.RoutedChanged.Connect === "function") {
            Sessions.RoutedChanged.Connect((session) => {
                const previous = lastRouted;
                lastRouted =
                    session && session.id
                        ? {
                              serverKey: normalizeServerKey(session.serverId),
                              id: session.id,
                          }
                        : null;
                let changed = false;
                if (previous) {
                    const previousMap = unreadByServer[previous.serverKey];
                    if (previousMap && previousMap[previous.id] === true) {
                        previousMap[previous.id] = false;
                        changed = true;
                    }
                }
                if (session && session.id) {
                    const serverKey = normalizeServerKey(session.serverId);
                    const map = unreadByServer[serverKey];
                    if (map && map[session.id] === true) {
                        map[session.id] = false;
                        changed = true;
                    }
                }
                if (changed) unreadChanged.Fire();
            });
        }
    }

    function dispose() {
        disposed = true;
        branchQueue.length = 0;
        runtime.dispose();
    }

    return {
        wire,
        dispose,
        branchRecord,
        retryFailedBranches,
        getBranchCache: () => branchCache,
        ensureProjects,
        ensureProjectForMissing,
        getProjectNames: () => projectNames,
        ensureUnread,
        requestUnreadFetch,
        refreshUnread,
        removeUnread,
        getUnreadByServer: () => unreadByServer,
        saveHotState,
        loadHotState,
        handleServersChanged,
        handleServerConnected,
    };
}

module.exports = { createLoaders };
