"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const PLUGIN_PATH = path.join(__dirname, "..", "init.js");
const ICONS_PATH = path.join(__dirname, "..", "icons");
const MANIFEST_PATH = path.join(__dirname, "..", "plugin.toml");

function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeNode(type, props, children) {
    return {
        type,
        props: props || {},
        children: children === undefined ? [] : Array.from(children),
    };
}

function createSignal() {
    let version = 0;
    const listeners = new Set();
    return {
        Connect(callback) {
            listeners.add(callback);
            return {
                Disconnect() {
                    listeners.delete(callback);
                },
            };
        },
        Once(callback) {
            const connection = this.Connect((...args) => {
                connection.Disconnect();
                callback(...args);
            });
            return connection;
        },
        Fire(...args) {
            version += 1;
            const active = Array.from(listeners);
            for (const callback of active) callback(...args);
        },
        Version() {
            return version;
        },
    };
}

function createUi() {
    return {
        row: (props, children) => makeNode("row", props, children),
        col: (props, children) => makeNode("col", props, children),
        box: (props, children) => makeNode("box", props, children),
        frame: (props, children) => makeNode("frame", props, children),
        tooltip: (props, children) => makeNode("tooltip", props, children),
        divider: (props) => makeNode("divider", props),
        text: (content, props) => makeNode("text", Object.assign({}, props, { content })),
        icon: (name, props) => makeNode("icon", Object.assign({}, props, { name })),
        iconButton: (props) => makeNode("icon-button", props),
        button: (props) => makeNode("button", props),
        loader: (props) => makeNode("loader", props),
        dragItem: (props, children) => makeNode("drag-item", props, children),
        dropZone: (props, children) => makeNode("drop-zone", props, children),
        virtualList: (props) => makeNode("virtual-list", props),
    };
}

function createView(env) {
    return {
        dark: true,
        Handler(fn) {
            return fn;
        },
        Memo(key, version, build) {
            const cached = env.memoCache.get(key);
            if (cached && cached.version === version) return cached.node;
            env.memoBuilds += 1;
            const node = build();
            env.memoCache.set(key, { version, node });
            return node;
        },
    };
}

function createTask(env) {
    function makeHandle() {
        const handle = {
            cancelled: false,
            cancel() {
                if (handle.cancelled) return;
                handle.cancelled = true;
            },
        };
        return handle;
    }
    return {
        defer(fn) {
            const handle = makeHandle();
            queueMicrotask(() => {
                if (!handle.cancelled) fn();
            });
            return handle;
        },
        delay(seconds, fn) {
            const handle = makeHandle();
            queueMicrotask(() => {
                if (!handle.cancelled) fn();
            });
            return handle;
        },
        async wait() {
            return 0;
        },
        spawn(fn) {
            const handle = makeHandle();
            Promise.resolve()
                .then(() => {
                    if (!handle.cancelled) return fn();
                })
                .catch((error) => env.taskErrors.push(error));
            return handle;
        },
        cancel(handle) {
            env.cancelledHandles.push(handle);
            if (handle && typeof handle.cancel === "function") handle.cancel();
        },
    };
}

async function flush(rounds = 20) {
    for (let i = 0; i < rounds; i++) {
        await Promise.resolve();
        if (i % 4 === 3) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    }
}

function defaultServers() {
    return [
        { key: "cloud", name: "cloud", label: "SSH", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
    ];
}

function makeSession(overrides) {
    return Object.assign(
        {
            id: "session",
            serverId: "studio",
            directory: "/repo/app",
            title: "Session",
            projectId: "project-app",
            updated: 1,
            version: 1,
            busy: false,
            status: "idle",
        },
        overrides
    );
}

function loadPlugin(config = {}) {
    const env = {
        slots: {},
        events: [],
        opened: [],
        copied: [],
        commands: {},
        menuCalls: [],
        menuPicks: config.menuPicks || [],
        dialogCalls: [],
        dialogPicks: config.dialogPicks || [],
        dialogDefault: config.dialogDefault === undefined ? true : config.dialogDefault,
        toastErrors: [],
        toastInfos: [],
        toastSuccesses: [],
        requests: [],
        taskErrors: [],
        cancelledHandles: [],
        memoCache: new Map(),
        memoBuilds: 0,
        encodedUris: [],
        hotSave: null,
        hotLoad: null,
        storeValue: clone(
            config.initialState || {
                collapsedServers: {},
                collapsedProjects: {},
                groupByProject: false,
                latestFirst: true,
            }
        ),
        options: config.options || {},
    };

    let storeVersion = 0;
    const store = {
        Value() {
            return {
                Get() {
                    return clone(env.storeValue);
                },
                Set(next) {
                    env.storeValue = clone(next);
                    storeVersion += 1;
                },
                Version() {
                    return storeVersion;
                },
            };
        },
    };

    const Sessions = {
        List(options) {
            env.requests.push({ path: "Sessions.List", options });
            return config.sessions || [];
        },
        Routed() {
            return config.routed || null;
        },
    };

    const serversChanged = createSignal();
    const serverConnected = createSignal();
    const disposing = createSignal();

    const Servers = {
        List() {
            return config.servers || defaultServers();
        },
        Changed: serversChanged,
    };

    const Tabs = {
        Open(spec) {
            env.opened.push(spec);
        },
    };

    const Theme = {
        Current() {
            return config.theme || { id: "test-theme", scheme: "dark" };
        },
    };

    const Server = {
        EncodeUri(text) {
            env.encodedUris.push(text);
            return encodeURIComponent(text);
        },
        OnEvent(prefix, options) {
            return {
                Connect(callback) {
                    env.events.push({ prefix, options, callback });
                    return { Disconnect() {} };
                },
            };
        },
        RequestAsync(method, path, body, options) {
            env.requests.push({ path, method, body, options });
            if (config.requestAsync) {
                return Promise.resolve(config.requestAsync(method, path, body, options));
            }
            if (path.startsWith("/api/session")) {
                const list =
                    typeof config.unreadSessions === "function"
                        ? config.unreadSessions(options.server)
                        : (config.unreadSessions && config.unreadSessions[options.server]) || [];
                return Promise.resolve({ ok: true, status: 200, json: { data: list } });
            }
            if (path === "/api/vcs") {
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: { data: { provider: "git", branch: { current: "master" } } },
                });
            }
            if (path === "/api/project") {
                const projects = (config.projects && config.projects[options.server]) || [];
                return Promise.resolve({ ok: true, status: 200, json: projects });
            }
            return Promise.resolve({ ok: false, status: 404 });
        },
        Connected: serverConnected,
    };

    const Menu = {
        OpenAsync(spec) {
            env.menuCalls.push(spec);
            const pick = env.menuPicks.shift();
            if (pick instanceof Error) return Promise.reject(pick);
            return Promise.resolve(pick === undefined ? null : pick);
        },
    };

    const System = {
        CopyText(text) {
            env.copied.push(text);
        },
        Now() {
            return typeof config.now === "number" ? config.now : Date.now();
        },
    };

    const Dialog = {
        ConfirmAsync(spec) {
            env.dialogCalls.push(spec);
            const pick =
                env.dialogPicks.length > 0 ? env.dialogPicks.shift() : env.dialogDefault;
            if (pick instanceof Error) return Promise.reject(pick);
            return Promise.resolve(pick);
        },
    };

    const Toast = {
        Error(title, detail) {
            env.toastErrors.push({ title, detail });
        },
        Info(title, detail) {
            env.toastInfos.push({ title, detail });
        },
        Success(title, detail) {
            env.toastSuccesses.push({ title, detail });
        },
    };

    const services = {
        Sessions,
        Servers,
        Tabs,
        Store: store,
        Theme,
        Server,
        Menu,
        System,
    };
    if (!config.noDialog) services.Dialog = Dialog;
    if (!config.noToast) services.Toast = Toast;

    const ctx = {
        id: "session-groups",
        options: env.options,
        CreateSignal() {
            return createSignal();
        },
        GetService(name) {
            return services[name];
        },
        AddSlot(spec) {
            env.slots[spec.at] = spec;
        },
        Disposing: disposing,
        BindHotState(save, load) {
            env.hotSave = save;
            env.hotLoad = load;
            if (config.hotState !== undefined) {
                load(clone(config.hotState));
            }
        },
        AddCommand(spec) {
            env.commands[spec.id] = spec;
            return {
                Withdraw() {
                    delete env.commands[spec.id];
                },
                Refresh() {},
            };
        },
    };

    const originalLoad = Module._load;
    const originalCache = require.cache[PLUGIN_PATH];
    const ui = createUi();
    const originalTask = global.task;
    const task = createTask(env);
    global.task = task;

    Module._load = function (request, parent, isMain) {
        if (request === "@opencode/plugin") {
            return {
                defineWindow(setup) {
                    setup(ctx);
                    return { setup };
                },
            };
        }
        if (request === "@opencode/ui") return ui;
        return originalLoad.call(this, request, parent, isMain);
    };

    try {
        delete require.cache[PLUGIN_PATH];
        require(PLUGIN_PATH);
    } finally {
        Module._load = originalLoad;
        global.task = originalTask;
        delete require.cache[PLUGIN_PATH];
        if (originalCache) require.cache[PLUGIN_PATH] = originalCache;
    }

    env.task = task;
    env.serverConnectedSignal = serverConnected;
    env.serversChangedSignal = serversChanged;
    env.disposingSignal = disposing;
    env.fireServersChanged = () => serversChanged.Fire();
    env.fireServerConnected = (up = true) => serverConnected.Fire(up);
    env.dispose = (reason = "reload") => disposing.Fire(reason);
    env.runCommand = (id) => {
        const command = env.commands[id];
        assert.ok(command, `command ${id} should be registered`);
        return command.run();
    };
    env.renderSidebar = (props = {}) => {
        const slot = env.slots["sidebar.section"];
        assert.ok(slot, "sidebar.section slot should be registered");
        return slot.render(createView(env), props);
    };
    env.renderLayoutProbe = async (height = 1294) => {
        const slot = env.slots["window.right"];
        assert.ok(slot, "window.right layout probe should be registered");
        slot.render(createView(env), { height });
        await flush(4);
    };
    return env;
}

function findAll(node, predicate, results = []) {
    if (!node) return results;
    if (predicate(node)) results.push(node);
    if (node.children) {
        for (const child of node.children) findAll(child, predicate, results);
    }
    return results;
}

function findFirst(node, predicate) {
    return findAll(node, predicate)[0];
}

function findVirtualList(tree) {
    return findFirst(tree, (node) => node.type === "virtual-list");
}

function rowsOf(tree) {
    const list = findVirtualList(tree);
    if (!list) return [];
    return Array.from({ length: list.props.count }, (_, index) => list.props.renderRow(index));
}

function rowLabel(row) {
    if (row.props && row.props.label) return row.props.label;
    const nested = findFirst(
        row,
        (node) =>
            node.props &&
            (node.props.role === "group" || node.props.role === "button") &&
            typeof node.props.label === "string"
    );
    return nested ? nested.props.label : "";
}

function rowLabels(tree) {
    return rowsOf(tree)
        .filter((row) => row.type !== "divider")
        .map((row) => rowLabel(row));
}

function isSessionButton(node) {
    return Boolean(
        node &&
        node.props &&
        node.props.role === "button" &&
        typeof node.props.key === "string" &&
        node.props.key.startsWith("session:")
    );
}

function sessionRows(tree) {
    return rowsOf(tree)
        .map((row) => findFirst(row, isSessionButton))
        .filter(Boolean);
}

function groupRows(tree) {
    return rowsOf(tree)
        .map((row) =>
            findFirst(
                row,
                (node) =>
                    node.props &&
                    node.props.role === "group" &&
                    /, \d+ sessions?$/.test(node.props.label || "")
            )
        )
        .filter(Boolean);
}

function moreButtonFor(tree) {
    return rowsOf(tree)
        .map((row) =>
            findFirst(
                row,
                (node) =>
                    node.type === "box" &&
                    node.props &&
                    node.props.role === "button" &&
                    typeof node.props.key === "string" &&
                    node.props.key.endsWith(":more")
            )
        )
        .find(Boolean);
}

function groupToggle(row) {
    return findFirst(
        row,
        (node) =>
            node.props &&
            node.props.role === "button" &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":toggle")
    );
}

function serverBadge(row) {
    return findFirst(
        row,
        (node) => node.props && typeof node.props.key === "string" && node.props.key.endsWith(":server")
    );
}

function sessionRowRoot(tree, title) {
    return rowsOf(tree).find((row) => {
        const button = findFirst(
            row,
            (node) => isSessionButton(node) && (node.props.label || "").startsWith(title)
        );
        return Boolean(button);
    });
}

function frameOfRow(row) {
    if (!row) return undefined;
    if (row.type === "frame") return row;
    return findFirst(row, (node) => node.type === "frame");
}

function rowContainerFor(tree, title) {
    const root = sessionRowRoot(tree, title);
    const container = findFirst(
        root,
        (node) =>
            node.type === "col" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":row")
    );
    assert.ok(container, `session row container should exist for ${title}`);
    return container;
}

function hoverSession(env, tree, title, entered = true) {
    rowContainerFor(tree, title).props.onHover({ entered });
    return env.renderSidebar();
}

function groupZoneByLabel(tree, label) {
    return rowsOf(tree).find((row) => {
        if (row.type !== "drop-zone") return false;
        const group = findFirst(row, (node) => node.props && node.props.role === "group");
        return Boolean(group && group.props.label === label);
    });
}

function groupOuterRow(zone) {
    return zone && findFirst(zone, (node) => node.props && node.props.role === "group");
}

function sessionRequestCount(env, server) {
    return env.requests.filter((request) => {
        if (!request.path.startsWith("/api/session")) return false;
        if (!server) return true;
        return request.options && request.options.server === server;
    }).length;
}

function sessionHasServerBadge(tree, title) {
    const row = sessionRows(tree).find((button) =>
        typeof button.props.label === "string" && button.props.label.startsWith(title)
    );
    return Boolean(row && serverBadge(row));
}

function vcsRequestCount(env, options) {
    return env.requests.filter((request) => {
        if (request.path !== "/api/vcs") return false;
        if (!options) return true;
        return request.options && request.options.directory === options.directory;
    }).length;
}

test("manifest and icon assets match the plugin contract", () => {
    const manifest = fs.readFileSync(MANIFEST_PATH, "utf8");
    assert.match(manifest, /^id = "session-groups"$/m);
    assert.match(manifest, /^contract = "1\.21"$/m);
    assert.match(manifest, /^capabilities = \["server-write"\]$/m);
    for (const icon of [
        "branch",
        "chevron-down",
        "chevron-right",
        "error",
        "filter",
        "folder",
        "menu",
        "permission",
        "pin",
        "plus",
        "question",
        "server",
        "sessions",
        "trash",
        "worktree",
    ]) {
        const svg = fs.readFileSync(path.join(ICONS_PATH, `${icon}.svg`), "utf8");
        assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 16 16" fill="none"/);
        assert.match(svg, /currentColor/);
    }
});

test("groups sessions by server, sorts latest first, and excludes subagents", async () => {
    const sessions = [
        makeSession({ id: "cloud-old", serverId: "cloud", directory: "/repo/alpha", title: "Older cloud", updated: 100 }),
        makeSession({ id: "cloud-mid", serverId: "cloud", directory: "/repo/alpha", title: "Middle cloud", updated: 150 }),
        makeSession({
            id: "cloud-new",
            serverId: "cloud",
            directory: "/repo/alpha",
            title: "Newer cloud",
            updated: 300,
            busy: true,
            status: "busy",
        }),
        makeSession({ id: "studio-one", serverId: "studio", directory: "/repo/beta", title: "Studio one", updated: 200 }),
        makeSession({ id: "sub", serverId: "studio", parentId: "studio-one", title: "Subagent", updated: 999 }),
    ];
    const env = loadPlugin({
        sessions,
        routed: { id: "cloud-new", serverId: "cloud" },
    });
    await env.renderLayoutProbe(1294);
    let tree = env.renderSidebar();

    const title = findFirst(tree, (node) => node.type === "text" && node.props.content === "Sessions");
    assert.ok(title);
    const headerIcon = findFirst(tree, (node) => node.type === "icon" && node.props.name === "session-groups:sessions");
    assert.ok(headerIcon);
    const menuButton = findFirst(
        tree,
        (node) => node.type === "icon-button" && node.props.key === "session-groups-menu"
    );
    assert.equal(menuButton.props.label, "Session options");
    const modeButton = findFirst(
        tree,
        (node) => node.type === "icon-button" && node.props.key === "session-groups-group-mode"
    );
    assert.equal(modeButton.props.label, "Grouped by server");
    assert.equal(modeButton.props.icon, "session-groups:server");
    assert.equal(modeButton.props.pressed, undefined);
    assert.equal(modeButton.props.color, "icon-weak");
    assert.equal(findVirtualList(tree).props.h, 1057);

    let labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 5), [
        "Newer cloud — alpha — running — cloud",
        "cloud, 2 sessions",
        "Middle cloud — alpha — cloud",
        "Older cloud — alpha — cloud",
        "studio, 1 session",
    ]);
    assert.ok(labels.includes("Studio one — beta — studio"));
    assert.ok(!labels.some((label) => label.includes("Subagent")));
    assert.equal(rowsOf(tree)[1].type, "divider");

    await flush();
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 5), [
        "Newer cloud — alpha · master — running — cloud",
        "cloud, 2 sessions",
        "Middle cloud — alpha · master — cloud",
        "Older cloud — alpha · master — cloud",
        "studio, 1 session",
    ]);

    const cloudNewRoot = sessionRowRoot(tree, "Newer cloud");
    const cloudNewRow = findFirst(
        cloudNewRoot,
        (node) => node.type === "col" && node.props && typeof node.props.key === "string" && node.props.key.endsWith(":row")
    );
    const cloudNew = findFirst(cloudNewRoot, isSessionButton);
    assert.ok(cloudNewRow.props.selected);
    assert.equal(cloudNewRow.props.fill, undefined);
    assert.equal(cloudNew.props.selected, undefined);
    assert.ok(serverBadge(cloudNew));
    const loader = findFirst(cloudNewRoot, (node) => node.type === "loader");
    assert.ok(loader, "running session should render a loader");
    assert.equal(findFirst(cloudNew, (node) => node.type === "loader"), undefined);
    assert.ok(!findFirst(sessionRowRoot(tree, "Older cloud"), (node) => node.type === "loader"));

    cloudNew.props.onPress();
    assert.deepEqual(env.opened, [{ server: "cloud", sessionId: "cloud-new", focus: true }]);
    assert.deepEqual(env.taskErrors, []);
});

test("shows running sessions ungrouped above server and project groups until idle", async () => {
    const api = {
        cloud: [
            { id: "cloud-running-unread", time: { idle: 400, viewed: 100 } },
            { id: "cloud-idle", time: { idle: 50, viewed: 100 } },
        ],
        studio: [
            { id: "studio-running-read", time: { idle: 300, viewed: 400 } },
            { id: "studio-idle", time: { idle: 20, viewed: 30 } },
        ],
    };
    const sessions = [
        makeSession({
            id: "cloud-running-unread",
            serverId: "cloud",
            directory: "/repo/cloud",
            projectId: "p-cloud",
            title: "Cloud running unread",
            updated: 400,
            busy: true,
            status: "busy",
        }),
        makeSession({
            id: "studio-running-read",
            serverId: "studio",
            directory: "/repo/studio",
            projectId: "p-studio",
            title: "Studio running read",
            updated: 300,
            busy: true,
            status: "busy",
        }),
        makeSession({
            id: "cloud-idle",
            serverId: "cloud",
            directory: "/repo/cloud",
            projectId: "p-cloud",
            title: "Cloud idle",
            updated: 50,
        }),
        makeSession({
            id: "studio-idle",
            serverId: "studio",
            directory: "/repo/studio",
            projectId: "p-studio",
            title: "Studio idle",
            updated: 20,
        }),
    ];
    const env = loadPlugin({
        sessions,
        routed: { id: "studio-running-read", serverId: "studio" },
        unreadSessions: (server) => api[server] || [],
        projects: {
            cloud: [{ id: "p-cloud", name: "Cloud Project", canonical: "/repo/cloud" }],
            studio: [{ id: "p-studio", name: "Studio Project", canonical: "/repo/studio" }],
        },
        initialState: { groupByProject: false, latestFirst: true },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 5), [
        "Cloud running unread — cloud · master — running — cloud",
        "Studio running read — studio · master — running — studio",
        "cloud, 1 session",
        "Cloud idle — cloud · master — cloud",
        "studio, 1 session",
    ]);
    assert.equal(rowsOf(tree)[2].type, "divider");
    let runningRows = rowsOf(tree).slice(0, 2);
    for (const row of runningRows) {
        assert.ok(serverBadge(row));
        assert.ok(findFirst(row, (node) => node.type === "loader"));
        assert.equal(findFirst(row, (node) => node.type === "box" && node.props.label === "Unread"), undefined);
    }
    const routedRow = findFirst(
        sessionRowRoot(tree, "Studio running read"),
        (node) => node.type === "col" && node.props && typeof node.props.key === "string" && node.props.key.endsWith(":row")
    );
    assert.ok(routedRow.props.selected);

    env.menuPicks.push("group-by-project");
    await findFirst(
        tree,
        (node) => node.type === "icon-button" && node.props.key === "session-groups-menu"
    ).props.onPress();
    await flush();
    tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.deepEqual(labels, [
        "Cloud running unread — cloud · master — running — cloud",
        "Studio running read — studio · master — running — studio",
        "Cloud Project, 1 session",
        "Cloud idle — cloud · master — cloud",
        "Studio Project, 1 session",
        "Studio idle — studio · master — studio",
    ]);
    assert.equal(rowsOf(tree)[2].type, "divider");
    runningRows = rowsOf(tree).slice(0, 2);
    for (const row of runningRows) {
        assert.ok(serverBadge(row));
        assert.ok(findFirst(row, (node) => node.type === "loader"));
    }
    assert.ok(!labels.some((label) => label.startsWith("Cloud Project, 2")));
    assert.ok(!labels.some((label) => label.startsWith("Studio Project, 2")));

    sessions[0].busy = false;
    sessions[0].status = "idle";
    sessions[1].busy = false;
    sessions[1].status = "idle";
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "Cloud running unread — cloud · master — cloud");
    assert.equal(labels[1], "Cloud Project, 1 session");
    assert.equal(labels[2], "Cloud idle — cloud · master — cloud");
    assert.equal(labels[3], "Studio Project, 2 sessions");
    assert.ok(labels.includes("Studio running read — studio · master — studio"));
    assert.ok(labels.includes("Studio idle — studio · master — studio"));
    const unreadRow = rowsOf(tree)[0];
    assert.ok(findFirst(unreadRow, (node) => node.type === "box" && node.props.label === "Unread"));
    assert.ok(!findFirst(rowsOf(tree)[0], (node) => node.type === "loader"));
    assert.ok(!findFirst(sessionRowRoot(tree, "Studio running read"), (node) => node.type === "loader"));
    assert.equal(rowsOf(tree)[1].type, "divider");
    assert.deepEqual(env.taskErrors, []);
});

test("expands and collapses groups and remembers the state", async () => {
    const sessions = [
        makeSession({ id: "a", serverId: "cloud", directory: "/repo/alpha", title: "Cloud A", updated: 20 }),
        makeSession({ id: "b", serverId: "studio", directory: "/repo/beta", title: "Studio B", updated: 10 }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.equal(labels[0], "cloud, 1 session");
    assert.equal(findFirst(groupRows(tree)[0], (node) => node.type === "icon").props.name, "session-groups:chevron-down");
    assert.ok(labels.includes("Cloud A — alpha — cloud"));

    groupToggle(groupRows(tree)[0]).props.onPress();
    assert.equal(env.storeValue.collapsedServers.cloud, true);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "cloud, 1 session");
    assert.equal(findFirst(groupRows(tree)[0], (node) => node.type === "icon").props.name, "session-groups:chevron-right");
    assert.ok(!labels.some((label) => label.includes("Cloud A")));
    assert.ok(labels.includes("Studio B — beta — studio"));

    groupToggle(groupRows(tree)[0]).props.onPress();
    assert.equal(env.storeValue.collapsedServers.cloud, false);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Cloud A — alpha — cloud"));
});

test("menu toggles latest-first sorting and project grouping", async () => {
    const sessions = [
        makeSession({ id: "studio-old", serverId: "studio", directory: "/repo/web-mcp-demo", title: "Studio old", updated: 100, projectId: "p-web" }),
        makeSession({ id: "studio-new", serverId: "studio", directory: "/repo/web-mcp-demo", title: "Studio new", updated: 300, projectId: "p-web" }),
        makeSession({ id: "cloud-web", serverId: "cloud", directory: "/repo/cloud-web", title: "Cloud web", updated: 400, projectId: "p-web" }),
        makeSession({ id: "cloud-other", serverId: "cloud", directory: "/repo/other", title: "Cloud other", updated: 200, projectId: "p-other" }),
    ];
    const projects = {
        studio: [{ id: "p-web", canonical: "/repo/web-mcp-demo" }],
        cloud: [
            { id: "p-web", canonical: "/repo/web-mcp-demo" },
            { id: "p-other", canonical: "/repo/other" },
        ],
    };
    const env = loadPlugin({ sessions, projects });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    const menuButtonOf = (currentTree) =>
        findFirst(
            currentTree,
            (node) => node.type === "icon-button" && node.props.key === "session-groups-menu"
        );
    const menuButton = menuButtonOf(tree);
    assert.equal(menuButton.props.key, "session-groups-menu");

    env.menuPicks.push("latest-first");
    await menuButton.props.onPress();
    await flush();
    assert.deepEqual(
        env.menuCalls[0].items.map((item) =>
            item.kind === "separator"
                ? { kind: item.kind }
                : {
                      id: item.id,
                      title: item.title,
                      detail: item.detail,
                      checked: item.checked,
                  }
        ),
        [
            { id: "group-by-server", title: "Group by server", detail: "On", checked: true },
            { id: "group-by-project", title: "Group by project", detail: "Off", checked: false },
            { kind: "separator" },
            { id: "latest-first", title: "Latest first", detail: "On", checked: true },
            {
                id: "group-sort",
                title: "Sort groups by recent activity",
                detail: "Off",
                checked: false,
            },
            {
                id: "active-only",
                title: "Active & unread only",
                detail: "Off",
                checked: false,
            },
            { kind: "separator" },
            { id: "collapse-all", title: "Collapse all groups", detail: undefined, checked: undefined },
            { id: "expand-all", title: "Expand all groups", detail: undefined, checked: undefined },
        ]
    );
    assert.equal(env.storeValue.latestFirst, false);
    tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 4), [
        "cloud, 2 sessions",
        "Cloud other — other · master — cloud",
        "Cloud web — cloud-web · master — cloud",
        "studio, 2 sessions",
    ]);

    env.menuPicks.push("group-by-project");
    await menuButtonOf(tree).props.onPress();
    await flush();
    tree = env.renderSidebar();
    await flush();
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 3), [
        "other, 1 session",
        "Cloud other — master — cloud",
        "web-mcp-demo, 3 sessions",
    ]);
    assert.ok(labels.indexOf("web-mcp-demo, 3 sessions") < labels.indexOf("Cloud web — cloud-web · master — cloud"));
    assert.ok(labels.includes("Studio old — master — studio"));
    assert.ok(labels.includes("Studio new — master — studio"));
    assert.ok(!labels.some((label) => label.startsWith("Studio old — web-mcp-demo")));

    const webGroup = groupRows(tree).find((row) => row.props.label === "web-mcp-demo, 3 sessions");
    groupToggle(webGroup).props.onPress();
    assert.equal(env.storeValue.collapsedProjects["p-web"], true);
    assert.equal(env.storeValue.collapsedServers.cloud, undefined);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "other, 1 session");
    assert.equal(labels[1], "Cloud other — master — cloud");
    assert.equal(labels[2], "web-mcp-demo, 3 sessions");
    assert.ok(!labels.some((label) => label.startsWith("Cloud web")));
    assert.ok(serverBadge(sessionRows(tree).find((row) => row.props.label.includes("Cloud other"))));

    env.menuPicks.push(Error("menu closed"));
    await menuButtonOf(tree).props.onPress();
    assert.equal(env.storeValue.groupByProject, true);
    assert.equal(env.storeValue.latestFirst, false);
    assert.deepEqual(env.taskErrors, []);
});

test("loads branches with retries, handles detached and non-git repos, and follows branch events", async () => {
    const calls = {};
    const requestAsync = (method, requestPath, body, options) => {
        assert.equal(method, "GET");
        if (requestPath.startsWith("/api/session")) {
            return { ok: true, status: 200, json: { data: [] } };
        }
        assert.equal(requestPath, "/api/vcs");
        const key = `${options.server}:${options.directory}`;
        calls[key] = (calls[key] || 0) + 1;
        if (options.directory === "/repo/slow") {
            if (calls[key] === 1) return { ok: true, status: 200, json: { data: { branch: {} } } };
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "feature/x" } } } };
        }
        if (options.directory === "/repo/detached") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: {} } } };
        }
        if (options.directory === "/repo/nongit") {
            return { ok: true, status: 200, json: { data: { branch: {} } } };
        }
        if (options.directory === "/repo/gone") {
            return { ok: false, status: 404, json: undefined };
        }
        if (options.directory === "/repo/shared") {
            return {
                ok: true,
                status: 200,
                json: {
                    data: {
                        provider: "git",
                        branch: { current: options.server === "cloud" ? "cloud-branch" : "studio-branch" },
                    },
                },
            };
        }
        return { ok: false, status: 500 };
    };
    const sessions = [
        makeSession({ id: "slow", serverId: "studio", directory: "/repo/slow", title: "Slow", updated: 60 }),
        makeSession({ id: "detached", serverId: "studio", directory: "/repo/detached", title: "Detached", updated: 50 }),
        makeSession({ id: "nongit", serverId: "studio", directory: "/repo/nongit", title: "No git", updated: 40 }),
        makeSession({ id: "gone", serverId: "studio", directory: "/repo/gone", title: "Gone", updated: 30 }),
        makeSession({ id: "shared-cloud", serverId: "cloud", directory: "/repo/shared", title: "Shared cloud", updated: 20 }),
        makeSession({ id: "shared-studio", serverId: "studio", directory: "/repo/shared", title: "Shared studio", updated: 10 }),
    ];
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    assert.ok(rowLabels(tree).every((label) => !label.includes(" · ")));

    await flush(40);
    tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.ok(labels.includes("Slow — slow · feature/x — studio"));
    assert.ok(labels.includes("Detached — detached · detached — studio"));
    assert.ok(labels.includes("No git — nongit — studio"));
    assert.ok(labels.includes("Gone — gone — studio"));
    assert.ok(labels.includes("Shared cloud — shared · cloud-branch — cloud"));
    assert.ok(labels.includes("Shared studio — shared · studio-branch — studio"));
    assert.equal(calls["studio:/repo/slow"], 2);
    assert.equal(calls["studio:/repo/detached"], 1);
    assert.equal(calls["studio:/repo/gone"], 1);
    assert.equal(calls["studio:/repo/nongit"], 2);
    assert.equal(calls["cloud:/repo/shared"], 1);
    assert.equal(calls["studio:/repo/shared"], 1);

    const branchEvent = env.events.find((event) => event.prefix === "vcs.branch.updated");
    assert.ok(branchEvent);
    assert.deepEqual(branchEvent.options, { server: "*" });
    branchEvent.callback({
        serverId: "studio",
        directory: "/repo/nongit",
        data: { branch: "release" },
    });
    await flush();
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("No git — nongit · release — studio"));
    assert.deepEqual(env.taskErrors, []);
});

test("shows six sessions per group and reveals more in pages", async () => {
    const sessions = [];
    for (let i = 0; i < 8; i++) {
        sessions.push(
            makeSession({
                id: `cloud-${i}`,
                serverId: "cloud",
                directory: "/repo/cloud",
                title: `Cloud ${i}`,
                updated: 100 + i,
            })
        );
    }
    for (let i = 0; i < 7; i++) {
        sessions.push(
            makeSession({
                id: `studio-${i}`,
                serverId: "studio",
                directory: "/repo/studio",
                title: `Studio ${i}`,
                updated: 50 + i,
            })
        );
    }
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    let cloudTitles = labels.filter((label) => label.startsWith("Cloud ")).map((label) => label.split(" — ")[0]);
    let studioTitles = labels.filter((label) => label.startsWith("Studio ")).map((label) => label.split(" — ")[0]);
    assert.deepEqual(cloudTitles, ["Cloud 7", "Cloud 6", "Cloud 5", "Cloud 4", "Cloud 3", "Cloud 2"]);
    assert.deepEqual(studioTitles, ["Studio 6", "Studio 5", "Studio 4", "Studio 3", "Studio 2", "Studio 1"]);
    const moreButtons = (currentTree) =>
        rowsOf(currentTree).flatMap((row) =>
            findAll(
                row,
                (node) =>
                    node.type === "box" &&
                    node.props &&
                    node.props.role === "button" &&
                    typeof node.props.key === "string" &&
                    node.props.key.endsWith(":more")
            )
        );
    let moreRows = moreButtons(tree);
    assert.deepEqual(
        moreRows.map((row) => row.props.label),
        ["Show more, 2 remaining", "Show more, 1 remaining"]
    );
    assert.deepEqual(
        moreRows.map((row) => findFirst(row, (node) => node.type === "text").props.content),
        ["Show 2 more", "Show 1 more"]
    );
    for (const moreRow of moreRows) {
        const text = findFirst(moreRow, (node) => node.type === "text");
        assert.equal(text.props.textAlign, "center");
        assert.equal(moreRow.props.role, "button");
        assert.equal(moreRow.props.focusable, true);
        assert.equal(moreRow.props.disabled, undefined);
        assert.ok(!findFirst(moreRow, (node) => node.type === "icon"));
    }

    moreRows[0].props.onPress();
    assert.equal(env.storeValue.visibleServers.cloud, 12);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    cloudTitles = labels.filter((label) => label.startsWith("Cloud ")).map((label) => label.split(" — ")[0]);
    studioTitles = labels.filter((label) => label.startsWith("Studio ")).map((label) => label.split(" — ")[0]);
    assert.deepEqual(cloudTitles, ["Cloud 7", "Cloud 6", "Cloud 5", "Cloud 4", "Cloud 3", "Cloud 2", "Cloud 1", "Cloud 0"]);
    assert.deepEqual(studioTitles, ["Studio 6", "Studio 5", "Studio 4", "Studio 3", "Studio 2", "Studio 1"]);
    moreRows = moreButtons(tree);
    assert.deepEqual(moreRows.map((row) => row.props.label), ["Show more, 1 remaining"]);
    let fewerRows = rowsOf(tree).filter((row) => row.type === "row" && row.props.key === "fewer:s:cloud");
    assert.equal(fewerRows.length, 1);
    assert.equal(fewerRows[0].props.role, "button");
    assert.equal(findFirst(fewerRows[0], (node) => node.type === "text").props.content, "Show fewer");

    moreRows[0].props.onPress();
    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Show more")));
    assert.equal(rowLabels(tree).filter((label) => label.startsWith("Studio ")).length, 7);
    assert.equal(env.storeValue.visibleServers.studio, 12);
    assert.ok(rowsOf(tree).some((row) => row.type === "row" && row.props.key === "fewer:s:studio"));
    fewerRows = rowsOf(tree).filter((row) => row.type === "row" && row.props.key === "fewer:s:cloud");
    fewerRows[0].props.onPress();
    assert.equal(env.storeValue.visibleServers.cloud, undefined);
    tree = env.renderSidebar();
    assert.equal(rowLabels(tree).filter((label) => label.startsWith("Cloud ")).length, 6);
    assert.deepEqual(env.taskErrors, []);
});

test("reorders server groups by drag and persists the order", async () => {
    const sessions = [
        makeSession({ id: "cloud-one", serverId: "cloud", directory: "/repo/cloud", title: "Cloud one", updated: 10 }),
        makeSession({ id: "studio-one", serverId: "studio", directory: "/repo/studio", title: "Studio one", updated: 20 }),
        makeSession({ id: "work-one", serverId: "work1", directory: "/repo/work", title: "Work one", updated: 30 }),
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
        { key: "work1", name: "work1", state: "ready" },
    ];
    const env = loadPlugin({ sessions, servers });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let zones = rowsOf(tree).filter((row) => row.type === "drop-zone");
    let drags = rowsOf(tree).flatMap((row) => findAll(row, (node) => node.type === "drag-item"));
    assert.equal(zones.length, 3);
    assert.deepEqual(
        zones.map((zone) => zone.props.group),
        ["session-groups-server", "session-groups-server", "session-groups-server"]
    );
    assert.deepEqual(
        drags.map((drag) => drag.props.data),
        ["cloud", "studio", "work1"]
    );
    assert.deepEqual(
        drags.map((drag) => drag.props.label),
        ["cloud", "studio", "work1"]
    );
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["cloud, 1 session", "studio, 1 session", "work1, 1 session"]
    );

    zones[1].props.onDrop({ data: "cloud", group: "session-groups-server", placement: "after" });
    assert.deepEqual(env.storeValue.serverOrder, ["studio", "cloud", "work1"]);
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["studio, 1 session", "cloud, 1 session", "work1, 1 session"]
    );

    zones = rowsOf(tree).filter((row) => row.type === "drop-zone");
    zones[0].props.onDrop({ data: "work1", group: "session-groups-server", placement: "before" });
    assert.deepEqual(env.storeValue.serverOrder, ["work1", "studio", "cloud"]);
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["work1, 1 session", "studio, 1 session", "cloud, 1 session"]
    );

    zones = rowsOf(tree).filter((row) => row.type === "drop-zone");
    zones[0].props.onDrop({ data: "studio", group: "session-groups-server", placement: "inside" });
    zones[0].props.onDrop({ data: "work1", group: "session-groups-server", placement: "before" });
    assert.deepEqual(env.storeValue.serverOrder, ["studio", "work1", "cloud"]);
    assert.deepEqual(env.taskErrors, []);
});

test("renders unread sessions ungrouped under Sessions and refreshes on events", async () => {
    const api = {
        cloud: [
            { id: "cloud-unread", time: { idle: 500, viewed: 100 } },
            { id: "cloud-read", time: { idle: 200, viewed: 300 } },
        ],
        studio: [
            { id: "studio-unread", time: { idle: 400 } },
            { id: "studio-read", time: { idle: 300, viewed: 300 } },
            { id: "studio-routed", time: { idle: 350, viewed: 100 } },
        ],
    };
    const sessions = [
        makeSession({ id: "cloud-unread", serverId: "cloud", directory: "/repo/cloud", title: "Cloud inbox", updated: 500 }),
        makeSession({ id: "cloud-read", serverId: "cloud", directory: "/repo/cloud", title: "Cloud grouped", updated: 200 }),
        makeSession({ id: "studio-unread", serverId: "studio", directory: "/repo/studio", title: "Studio inbox", updated: 400 }),
        makeSession({ id: "studio-read", serverId: "studio", directory: "/repo/studio", title: "Studio grouped", updated: 300 }),
        makeSession({ id: "studio-routed", serverId: "studio", directory: "/repo/studio", title: "Studio routed", updated: 350 }),
    ];
    const env = loadPlugin({
        sessions,
        routed: { id: "studio-routed", serverId: "studio" },
        unreadSessions: (server) => api[server] || [],
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.deepEqual(labels, [
        "Cloud inbox — cloud · master — cloud",
        "Studio inbox — studio · master — studio",
        "cloud, 1 session",
        "Cloud grouped — cloud · master — cloud",
        "studio, 2 sessions",
        "Studio routed — studio · master — studio",
        "Studio grouped — studio · master — studio",
    ]);
    assert.ok(!labels.some((label) => label.startsWith("cloud, 2 sessions")));
    assert.ok(!labels.some((label) => label.startsWith("studio, 3 sessions")));
    const unreadRow = rowsOf(tree)[0];
    assert.ok(serverBadge(unreadRow));
    assert.equal(serverBadge(sessionRows(tree).find((row) => row.props.label.includes("Cloud grouped"))), undefined);

    const sessionEvents = (prefix) => env.events.find((event) => event.prefix === prefix);
    const viewedEvent = sessionEvents("session.viewed");
    const idleEvent = sessionEvents("session.idle");
    assert.ok(viewedEvent);
    assert.ok(idleEvent);
    assert.deepEqual(viewedEvent.options, { server: "*" });
    assert.deepEqual(idleEvent.options, { server: "*" });

    api.studio[0].time.viewed = 400;
    viewedEvent.callback({ serverId: "studio", data: { sessionID: "studio-unread", idle: 400 } });
    await flush(30);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "Cloud inbox — cloud · master — cloud");
    assert.equal(labels[1], "cloud, 1 session");
    assert.equal(labels[3], "studio, 3 sessions");
    assert.ok(labels.includes("Studio inbox — studio · master — studio"));
    assert.ok(labels.indexOf("Studio inbox — studio · master — studio") > labels.indexOf("studio, 3 sessions"));

    api.cloud[1].time.idle = 600;
    sessions[1].updated = 600;
    idleEvent.callback({ serverId: "cloud", data: { sessionID: "cloud-read" } });
    await flush(30);
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.deepEqual(labels.slice(0, 4), [
        "Cloud grouped — cloud · master — cloud",
        "Cloud inbox — cloud · master — cloud",
        "cloud, 0 sessions",
        "studio, 3 sessions",
    ]);
    const emptyCloud = groupRows(tree).find((row) => row.props.label === "cloud, 0 sessions");
    assert.ok(emptyCloud);
    assert.ok(
        findFirst(emptyCloud, (node) => node.type === "box" && (node.props.key || "").endsWith(":new-session"))
    );
    assert.deepEqual(env.taskErrors, []);
});

test("applies window height and option overrides, and renders the empty state", async () => {
    let env = loadPlugin({
        sessions: [],
        options: { offset: 300 },
    });
    await env.renderLayoutProbe(900);
    let tree = env.renderSidebar();
    assert.ok(findFirst(tree, (node) => node.type === "text" && node.props.content === "No sessions yet"));
    const emptyNew = findFirst(tree, (node) => node.type === "button");
    assert.equal(emptyNew.props.text, "New session");
    assert.equal(emptyNew.props.size, "small");
    emptyNew.props.onPress();
    assert.deepEqual(env.opened, [{ server: "cloud", focus: true }]);
    assert.equal(findFirst(tree, (node) => node.type === "col" && node.props.key === "session-groups-empty").props.h, 600);

    env = loadPlugin({
        sessions: [makeSession({ id: "one", serverId: "studio", title: "One" })],
        options: { listHeight: 222, offset: 50 },
    });
    await env.renderLayoutProbe(900);
    tree = env.renderSidebar();
    assert.equal(findVirtualList(tree).props.h, 222);

    env = loadPlugin({ sessions: [] });
    await env.renderLayoutProbe(50);
    tree = env.renderSidebar();
    assert.equal(findFirst(tree, (node) => node.type === "col" && node.props.key === "session-groups-empty").props.h, 120);
});

test("pages unread sessions with encoded cursors and stops on cursor cycles", async () => {
    const pageOne = [];
    for (let i = 0; i < 200; i++) {
        pageOne.push({ id: `filler-${i}`, time: { idle: 1, viewed: 2 } });
    }
    pageOne.push({ id: "unread-one", time: { idle: 300, viewed: 100 } });
    pageOne.splice(0, 1);
    const sessions = [
        makeSession({ id: "unread-one", serverId: "studio", title: "Unread one", updated: 300 }),
        makeSession({ id: "unread-two", serverId: "studio", title: "Unread two", updated: 400 }),
        makeSession({ id: "grouped", serverId: "studio", title: "Grouped", updated: 200 }),
    ];
    let sessionCalls = 0;
    const requestAsync = (method, requestPath, body, options) => {
        if (requestPath.startsWith("/api/session")) {
            sessionCalls += 1;
            if (requestPath.includes("cursor=")) {
                assert.ok(requestPath.includes("cursor=next%2Fpage"));
                return {
                    ok: true,
                    status: 200,
                    json: {
                        data: [{ id: "unread-two", time: { idle: 400, viewed: 10 } }],
                    },
                };
            }
            return {
                ok: true,
                status: 200,
                json: { data: pageOne, cursor: { next: "next/page" } },
            };
        }
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(40);
    const tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.equal(labels[0], "Unread two — app · main — studio");
    assert.equal(labels[1], "Unread one — app · main — studio");
    assert.equal(sessionCalls, 2);
    assert.ok(env.encodedUris.includes("next/page"));

    // Cycle guard: a repeated cursor stops after the second page.
    let cycleCalls = 0;
    const cycleEntries = [];
    for (let i = 0; i < 200; i++) cycleEntries.push({ id: `cycle-${i}`, time: { idle: 1, viewed: 2 } });
    const cycleEnv = loadPlugin({
        sessions: [makeSession({ id: "cycle", serverId: "studio", title: "Cycle" })],
        requestAsync: (method, requestPath) => {
            if (requestPath.startsWith("/api/session")) {
                cycleCalls += 1;
                return {
                    ok: true,
                    status: 200,
                    json: { data: cycleEntries, cursor: { next: "loop" } },
                };
            }
            if (requestPath === "/api/vcs") {
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
            }
            return { ok: true, status: 200, json: [] };
        },
    });
    await cycleEnv.renderLayoutProbe();
    cycleEnv.renderSidebar();
    await flush(40);
    assert.equal(cycleCalls, 2);
    assert.deepEqual(cycleEnv.taskErrors, []);
});

test("preserves unread state on failures and retries failed loads", async () => {
    const sessions = [
        makeSession({ id: "s1", serverId: "studio", title: "One", updated: 10 }),
    ];
    let mode = "fail";
    let rejectPageTwo = false;
    const requestAsync = (method, requestPath) => {
        if (requestPath.startsWith("/api/session")) {
            if (mode === "fail") return { ok: false, status: 500 };
            if (rejectPageTwo) {
                if (requestPath.includes("cursor=")) return { ok: false, status: 503 };
                const list = [];
                for (let i = 0; i < 200; i++) list.push({ id: `f-${i}`, time: { idle: 1, viewed: 2 } });
                list.push({ id: "s1", time: { idle: 20, viewed: 10 } });
                list.splice(0, 1);
                return { ok: true, status: 200, json: { data: list, cursor: { next: "p2" } } };
            }
            if (mode === "unread") {
                return {
                    ok: true,
                    status: 200,
                    json: { data: [{ id: "s1", time: { idle: 20, viewed: 10 } }] },
                };
            }
            return {
                ok: true,
                status: 200,
                json: { data: [{ id: "s1", time: { idle: 5, viewed: 50 } }] },
            };
        }
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "One"));
    assert.equal(sessionRequestCount(env, "studio"), 1);

    mode = "unread";
    env.fireServersChanged();
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "One"));
    assert.equal(sessionRequestCount(env, "studio"), 2);

    // A failed refresh preserves the existing unread map.
    mode = "fail";
    const event = env.events.find((entry) => entry.prefix === "session.idle");
    event.callback({ serverId: "studio", data: {} });
    await flush(40);
    tree = env.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "One"));

    // A partial pagination failure does not commit the first page either.
    rejectPageTwo = true;
    event.callback({ serverId: "studio", data: {} });
    await flush(40);
    tree = env.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "One"));

    // Reconnect/failed retry eventually clears the unread state.
    rejectPageTwo = false;
    mode = "read";
    env.fireServersChanged();
    await flush(40);
    tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "One"));
    assert.deepEqual(env.taskErrors, []);
});

test("serializes unread events against in-flight fetches and queues refreshes", async () => {
    const sessions = [
        makeSession({ id: "a", serverId: "studio", title: "Session A", updated: 10 }),
        makeSession({ id: "b", serverId: "studio", title: "Session B", updated: 20 }),
    ];
    const pending = [];
    let unreadCalls = 0;
    const requestAsync = (method, requestPath) => {
        if (requestPath.startsWith("/api/session")) {
            unreadCalls += 1;
            return new Promise((resolve) => pending.push(resolve));
        }
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(4);
    assert.equal(pending.length, 1);

    const viewed = env.events.find((entry) => entry.prefix === "session.viewed");
    viewed.callback({ serverId: "studio", data: { sessionID: "a" } });
    await flush(2);
    // Resolve the stale fetch claiming "a" is unread; it must not overwrite the event.
    pending.shift()({ ok: true, status: 200, json: { data: [{ id: "a", time: { idle: 100, viewed: 1 } }] } });
    await flush(4);
    let tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("studio, 2 sessions"));
    assert.ok(!sessionHasServerBadge(tree, "Session A"));
    assert.equal(unreadCalls, 2);
    assert.equal(pending.length, 1);

    pending.shift()({
        ok: true,
        status: 200,
        json: {
            data: [
                { id: "a", time: { idle: 100, viewed: 200 } },
                { id: "b", time: { idle: 20, viewed: 30 } },
            ],
        },
    });
    await flush(20);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("studio, 2 sessions"));
    assert.ok(!sessionHasServerBadge(tree, "Session A"));
    assert.ok(!sessionHasServerBadge(tree, "Session B"));
    assert.equal(unreadCalls, 2);
    assert.deepEqual(env.taskErrors, []);
});

test("queues an unread refresh requested while a fetch is active", async () => {
    const pending = [];
    let unreadCalls = 0;
    const sessions = [makeSession({ id: "s", serverId: "studio", title: "Session" })];
    const requestAsync = (method, requestPath) => {
        if (requestPath.startsWith("/api/session")) {
            unreadCalls += 1;
            return new Promise((resolve) => pending.push(resolve));
        }
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(2);
    assert.equal(unreadCalls, 1);
    const idle = env.events.find((entry) => entry.prefix === "session.idle");
    idle.callback({ serverId: "studio", data: {} });
    await flush(10);
    pending.shift()({ ok: true, status: 200, json: { data: [] } });
    await flush(10);
    assert.equal(unreadCalls, 2);
    pending.shift()({
        ok: true,
        status: 200,
        json: { data: [{ id: "s", time: { idle: 30, viewed: 10 } }] },
    });
    await flush(20);
    const tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Session —")));
    assert.deepEqual(env.taskErrors, []);
});

test("does not crawl unread state for events that include a session id", async () => {
    const sessions = [makeSession({ id: "s", serverId: "studio", title: "Quiet" })];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    const before = sessionRequestCount(env);
    const idle = env.events.find((entry) => entry.prefix === "session.idle");
    const viewed = env.events.find((entry) => entry.prefix === "session.viewed");
    idle.callback({ serverId: "studio", data: { sessionID: "s" } });
    await flush(4);
    let tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Quiet —")));
    viewed.callback({ serverId: "studio", data: { sessionID: "s" } });
    await flush(10);
    tree = env.renderSidebar();
    assert.equal(sessionRequestCount(env), before);
    assert.deepEqual(env.taskErrors, []);
});

test("resolves projects with project.name, retries failures, and scopes global projects", async () => {
    let projectCalls = 0;
    let failProjects = true;
    const sessions = [
        makeSession({
            id: "one",
            serverId: "studio",
            directory: "/repo/worktree",
            projectId: "p1",
            title: "Project session",
        }),
    ];
    const requestAsync = (method, requestPath, body, options) => {
        if (requestPath === "/api/project") {
            projectCalls += 1;
            if (failProjects) return { ok: false, status: 500 };
            return {
                ok: true,
                status: 200,
                json: [{ id: "p1", name: "Pretty Repo", canonical: "/repo/worktree" }],
            };
        }
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions,
        requestAsync,
        initialState: { groupByProject: true, latestFirst: true },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();
    assert.equal(rowLabels(tree)[0], "worktree, 1 session");
    assert.equal(projectCalls, 1);

    failProjects = false;
    env.fireServersChanged();
    await flush(30);
    tree = env.renderSidebar();
    assert.equal(rowLabels(tree)[0], "Pretty Repo, 1 session");
    assert.ok(projectCalls >= 2);

    // Global project ids group by directory and server instead of colliding.
    const globalEnv = loadPlugin({
        sessions: [
            makeSession({ id: "g1", serverId: "cloud", directory: "/repo/alpha", projectId: "global", title: "Global cloud" }),
            makeSession({ id: "g2", serverId: "studio", directory: "/repo/beta", projectId: "global", title: "Global studio" }),
        ],
        initialState: { groupByProject: true, latestFirst: true },
    });
    await globalEnv.renderLayoutProbe();
    await flush(20);
    const globalTree = globalEnv.renderSidebar();
    const globalLabels = rowLabels(globalTree);
    assert.ok(globalLabels.includes("alpha, 1 session"));
    assert.ok(globalLabels.includes("beta, 1 session"));
    assert.ok(!globalLabels.some((label) => label.startsWith("global,")));
    assert.deepEqual(globalEnv.taskErrors, []);
});

test("prefers resolved project labels over directory fallbacks", async () => {
    const sessions = [
        makeSession({ id: "c1", serverId: "cloud", directory: "/repo/aaa", projectId: "p-shared", title: "Cloud one" }),
        makeSession({ id: "s1", serverId: "studio", directory: "/repo/zzz", projectId: "p-shared", title: "Studio one" }),
    ];
    const requestAsync = (method, requestPath, body, options) => {
        if (requestPath === "/api/project") {
            if (options.server === "cloud") return { ok: false, status: 500 };
            return {
                ok: true,
                status: 200,
                json: [{ id: "p-shared", name: "Zeta Project", canonical: "/repo/zzz" }],
            };
        }
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions,
        requestAsync,
        initialState: { groupByProject: true, latestFirst: true },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(40);
    const tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.equal(labels[0], "Zeta Project, 2 sessions");
    assert.ok(!labels.some((label) => label.startsWith("aaa,")));
    assert.ok(labels.includes("Cloud one — aaa · main — cloud"));
    assert.ok(labels.includes("Studio one — zzz · main — studio"));
    assert.deepEqual(env.taskErrors, []);
});

test("refetches projects once for unseen ids and only fires when names change", async () => {
    let projectCalls = 0;
    let projectList = [{ id: "p1", name: "One", canonical: "/repo/one" }];
    const sessions = [
        makeSession({ id: "s1", serverId: "studio", directory: "/repo/one", projectId: "p1", title: "One" }),
    ];
    const requestAsync = (method, requestPath) => {
        if (requestPath === "/api/project") {
            projectCalls += 1;
            return { ok: true, status: 200, json: projectList };
        }
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions,
        requestAsync,
        initialState: { groupByProject: true, latestFirst: true },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.equal(rowLabels(tree)[0], "One, 1 session");
    assert.equal(projectCalls, 1);

    sessions.push(
        makeSession({ id: "s2", serverId: "studio", directory: "/repo/two", projectId: "p2", title: "Two" })
    );
    tree = env.renderSidebar();
    const buildsAfterUnseenRender = env.memoBuilds;
    await flush(30);
    // The refetch returned the same names, so it did not fire a redraw.
    assert.equal(env.memoBuilds, buildsAfterUnseenRender);
    tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.ok(labels.includes("One, 1 session"));
    assert.ok(labels.includes("two, 1 session"));
    assert.equal(projectCalls, 2);

    // A permanently unknown id does not loop on later renders.
    sessions[1].version += 1;
    env.renderSidebar();
    await flush(20);
    assert.equal(projectCalls, 2);

    // A different unseen id triggers one more fetch, which can resolve the earlier one too.
    projectList = [
        { id: "p1", name: "One", canonical: "/repo/one" },
        { id: "p2", name: "Two", canonical: "/repo/two" },
        { id: "p3", name: "Three", canonical: "/repo/three" },
    ];
    sessions.push(
        makeSession({ id: "s3", serverId: "studio", directory: "/repo/three", projectId: "p3", title: "Three" })
    );
    env.renderSidebar();
    await flush(40);
    tree = env.renderSidebar();
    const finalLabels = rowLabels(tree);
    assert.ok(finalLabels.includes("One, 1 session"));
    assert.ok(finalLabels.includes("Two, 1 session"));
    assert.ok(finalLabels.includes("Three, 1 session"));
    assert.equal(projectCalls, 3);
    assert.deepEqual(env.taskErrors, []);
});

test("retries branches on lifecycle signals and applies detached and uncached events", async () => {
    const calls = {};
    let goneRestored = false;
    let gone2Restored = false;
    const requestAsync = (method, requestPath, body, options) => {
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/project") return { ok: true, status: 200, json: [] };
        if (requestPath === "/api/vcs") {
            const key = `${options.server}:${options.directory}`;
            calls[key] = (calls[key] || 0) + 1;
            if (options.directory === "/repo/local") {
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "local-branch" } } } };
            }
            if (options.directory === "/repo/gone") {
                if (!goneRestored) return { ok: false, status: 404 };
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "restored" } } } };
            }
            if (options.directory === "/repo/gone2") {
                if (!gone2Restored) return { ok: false, status: 404 };
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "changed" } } } };
            }
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "other" } } } };
        }
        return { ok: true, status: 404 };
    };
    const sessions = [
        makeSession({ id: "local", serverId: undefined, directory: "/repo/local", title: "Local" }),
        makeSession({ id: "gone", serverId: "studio", directory: "/repo/gone", title: "Gone" }),
        makeSession({ id: "gone2", serverId: "studio", directory: "/repo/gone2", title: "Gone two" }),
    ];
    const env = loadPlugin({ sessions, requestAsync });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Local — local · local-branch — local"));
    assert.equal(calls["studio:/repo/gone"], 1);
    assert.equal(calls["studio:/repo/gone2"], 1);
    assert.ok(!rowLabels(tree).some((label) => label.includes("gone ·")));

    goneRestored = true;
    env.fireServerConnected(true);
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Gone — gone · restored — studio"));
    assert.equal(calls["studio:/repo/gone"], 2);

    gone2Restored = true;
    env.fireServersChanged();
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Gone two — gone2 · changed — studio"));
    // The earlier reconnect also retried gone2 before this Servers.Changed retry.
    assert.equal(calls["studio:/repo/gone2"], 3);

    const branchEvent = env.events.find((entry) => entry.prefix === "vcs.branch.updated");
    branchEvent.callback({ serverId: "studio", directory: "/repo/gone2", data: { branch: null } });
    await flush(10);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Gone two — gone2 · detached — studio"));

    branchEvent.callback({ serverId: "studio", directory: "/repo/gone2", data: { branch: "" } });
    await flush(10);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Gone two — gone2 · detached — studio"));

    branchEvent.callback({ serverId: "local", directory: "/repo/local", data: { branch: "event-branch" } });
    await flush(10);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Local — local · event-branch — local"));

    branchEvent.callback({ serverId: "studio", directory: "/repo/uncached", data: { branch: "from-event" } });
    sessions.push(
        makeSession({ id: "uncached", serverId: "studio", directory: "/repo/uncached", title: "Uncached" })
    );
    await flush(10);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("Uncached — uncached · from-event — studio"));
    assert.equal(calls["studio:/repo/uncached"], undefined);
    assert.deepEqual(env.taskErrors, []);
});

test("preserves hidden groups when reordering and handles inside placement symmetrically", async () => {
    const sessions = [
        makeSession({ id: "c", serverId: "cloud", title: "Cloud one", updated: 10 }),
        makeSession({ id: "s", serverId: "studio", title: "Studio one", updated: 20 }),
    ];
    const env = loadPlugin({
        sessions,
        initialState: { serverOrder: ["offline", "cloud", "studio"], latestFirst: true },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let zones = rowsOf(tree).filter((row) => row.type === "drop-zone");
    assert.deepEqual(
        zones.map((zone) => findFirst(zone, (node) => node.props && node.props.role === "group").props.label),
        ["cloud, 1 session", "studio, 1 session"]
    );
    zones[0].props.onDrop({ data: "studio", group: "session-groups-server", placement: "before" });
    assert.deepEqual(env.storeValue.serverOrder, ["studio", "offline", "cloud"]);
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["studio, 1 session", "cloud, 1 session"]
    );

    const insideEnv = loadPlugin({
        sessions: [
            makeSession({ id: "c", serverId: "cloud", title: "Cloud one", updated: 10 }),
            makeSession({ id: "s", serverId: "studio", title: "Studio one", updated: 20 }),
            makeSession({ id: "w", serverId: "work1", title: "Work one", updated: 30 }),
        ],
        servers: [
            { key: "cloud", name: "cloud", state: "ready" },
            { key: "studio", name: "studio", state: "ready" },
            { key: "work1", name: "work1", state: "ready" },
        ],
    });
    await insideEnv.renderLayoutProbe();
    let insideTree = insideEnv.renderSidebar();
    zones = rowsOf(insideTree).filter((row) => row.type === "drop-zone");
    // Dragging downward onto a target places after it.
    zones[2].props.onDrop({ data: "cloud", group: "session-groups-server", placement: "inside" });
    assert.deepEqual(insideEnv.storeValue.serverOrder, ["studio", "work1", "cloud"]);
    insideTree = insideEnv.renderSidebar();
    zones = rowsOf(insideTree).filter((row) => row.type === "drop-zone");
    // Dragging upward onto a target places before it.
    zones[0].props.onDrop({ data: "cloud", group: "session-groups-server", placement: "inside" });
    assert.deepEqual(insideEnv.storeValue.serverOrder, ["cloud", "studio", "work1"]);
    assert.deepEqual(insideEnv.taskErrors, []);
});

test("reorders and pages project groups and resets paging when collapsed", async () => {
    const sessions = [
        makeSession({ id: "a", serverId: "studio", directory: "/repo/alpha", projectId: "p1", title: "Alpha", updated: 10 }),
        makeSession({ id: "b", serverId: "studio", directory: "/repo/beta", projectId: "p2", title: "Beta", updated: 20 }),
    ];
    const projects = {
        studio: [
            { id: "p1", name: "Alpha Project", canonical: "/repo/alpha" },
            { id: "p2", name: "Beta Project", canonical: "/repo/beta" },
        ],
    };
    const env = loadPlugin({
        sessions,
        projects,
        initialState: {
            groupByProject: true,
            latestFirst: true,
            projectOrder: ["p-hidden", "p1", "p2"],
        },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let zones = rowsOf(tree).filter((row) => row.type === "drop-zone");
    assert.deepEqual(
        zones.map((zone) => zone.props.group),
        ["session-groups-project", "session-groups-project"]
    );
    assert.deepEqual(
        zones.map((zone) => findFirst(zone, (node) => node.type === "drag-item").props.data),
        ["p1", "p2"]
    );
    zones[0].props.onDrop({ data: "p2", group: "session-groups-project", placement: "before" });
    assert.deepEqual(env.storeValue.projectOrder, ["p2", "p-hidden", "p1"]);
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["Beta Project, 1 session", "Alpha Project, 1 session"]
    );

    const pagedSessions = [];
    for (let i = 0; i < 8; i++) {
        pagedSessions.push(
            makeSession({
                id: `p-${i}`,
                serverId: "studio",
                directory: "/repo/alpha",
                projectId: "p1",
                title: `Project ${i}`,
                updated: 100 + i,
            })
        );
    }
    const pagedEnv = loadPlugin({
        sessions: pagedSessions,
        projects,
        initialState: { groupByProject: true, latestFirst: true },
    });
    await pagedEnv.renderLayoutProbe();
    pagedEnv.renderSidebar();
    await flush(30);
    const moreButtonOf = (tree) => moreButtonFor(tree);
    let pagedTree = pagedEnv.renderSidebar();
    assert.equal(groupRows(pagedTree).length, 1);
    assert.ok(rowLabels(pagedTree).includes("Alpha Project, 8 sessions"));
    let more = moreButtonOf(pagedTree);
    assert.equal(more.props.label, "Show more, 2 remaining");
    assert.equal(findFirst(more, (node) => node.type === "text").props.content, "Show 2 more");
    more.props.onPress();
    assert.equal(pagedEnv.storeValue.visibleProjects.current, undefined);
    assert.equal(pagedEnv.storeValue.visibleProjects.p1, 12);
    pagedTree = pagedEnv.renderSidebar();
    assert.equal(rowLabels(pagedTree).filter((label) => label.startsWith("Project ")).length, 8);
    assert.ok(rowsOf(pagedTree).some((row) => row.type === "row" && row.props.key === "fewer:p:p1"));

    groupToggle(groupRows(pagedTree)[0]).props.onPress();
    assert.equal(pagedEnv.storeValue.collapsedProjects.p1, true);
    assert.equal(pagedEnv.storeValue.visibleProjects.p1, undefined);
    pagedTree = pagedEnv.renderSidebar();
    assert.ok(!rowLabels(pagedTree).some((label) => label.startsWith("Project ")));
    groupToggle(groupRows(pagedTree)[0]).props.onPress();
    pagedTree = pagedEnv.renderSidebar();
    assert.equal(rowLabels(pagedTree).filter((label) => label.startsWith("Project ")).length, 6);
    more = moreButtonOf(pagedTree);
    assert.equal(more.props.label, "Show more, 2 remaining");
    assert.deepEqual(pagedEnv.taskErrors, []);
});

test("parses window height options defensively and sorts duplicate labels deterministically", async () => {
    const sessions = [makeSession({ id: "one", serverId: "studio", title: "One" })];
    let env = loadPlugin({ sessions, options: { offset: 0 } });
    await env.renderLayoutProbe(900);
    let tree = env.renderSidebar();
    assert.equal(findVirtualList(tree).props.h, 900);

    for (const options of [
        { offset: NaN, listHeight: Infinity },
        { offset: "", listHeight: undefined },
        { offset: null, listHeight: null },
        { offset: -100, listHeight: NaN },
        { offset: Number.NEGATIVE_INFINITY, listHeight: -1 },
    ]) {
        env = loadPlugin({ sessions, options });
        await env.renderLayoutProbe(900);
        tree = env.renderSidebar();
        assert.equal(findVirtualList(tree).props.h, 663);
    }

    env = loadPlugin({ sessions, options: { listHeight: "300" } });
    await env.renderLayoutProbe(900);
    tree = env.renderSidebar();
    assert.equal(findVirtualList(tree).props.h, 300);

    const duplicateEnv = loadPlugin({
        sessions: [
            makeSession({ id: "b", serverId: "studio", directory: "/repo/shared", projectId: "p-b", title: "B session" }),
            makeSession({ id: "a", serverId: "studio", directory: "/repo/shared", projectId: "p-a", title: "A session" }),
        ],
        projects: {
            studio: [
                { id: "p-b", name: "same", canonical: "/repo/shared" },
                { id: "p-a", name: "Same", canonical: "/repo/shared" },
            ],
        },
        initialState: { groupByProject: true, latestFirst: true },
    });
    await duplicateEnv.renderLayoutProbe();
    duplicateEnv.renderSidebar();
    await flush(30);
    tree = duplicateEnv.renderSidebar();
    const labels = rowLabels(tree);
    assert.equal(labels[0], "Same, 1 session");
    assert.ok(labels[1].startsWith("A session —"));
    assert.equal(labels[2], "same, 1 session");
    assert.ok(labels[3].startsWith("B session —"));
    assert.deepEqual(duplicateEnv.taskErrors, []);
});

test("renders accessible indicators for every session status", async () => {
    const sessions = [
        makeSession({ id: "perm", serverId: "studio", title: "Needs permission", status: "waiting-permission", updated: 40 }),
        makeSession({ id: "question", serverId: "studio", title: "Needs answer", status: "waiting-question", updated: 30 }),
        makeSession({ id: "err", serverId: "studio", title: "Failed run", status: "error", updated: 20 }),
        makeSession({ id: "run", serverId: "studio", title: "Working", busy: true, status: "busy", updated: 10 }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    await flush(20);
    const tree = env.renderSidebar();
    const rows = sessionRows(tree);

    const permissionRow = rows.find((row) => row.props.label.startsWith("Needs permission"));
    assert.ok(permissionRow);
    assert.match(permissionRow.props.label, /waiting for permission/);
    const permissionStatus = findFirst(permissionRow, (node) => node.props && node.props.role === "status");
    assert.ok(permissionStatus);
    assert.equal(permissionStatus.type, "icon");
    assert.equal(permissionStatus.props.name, "session-groups:permission");
    assert.equal(permissionStatus.props.size, 12);
    assert.equal(permissionStatus.props.color, "status-warning");
    assert.equal(permissionStatus.props.label, "waiting for permission");
    assert.equal(permissionStatus.props.help, "waiting for permission");

    const questionRow = rows.find((row) => row.props.label.startsWith("Needs answer"));
    assert.ok(questionRow);
    assert.match(questionRow.props.label, /waiting for question/);
    const questionStatus = findFirst(questionRow, (node) => node.props && node.props.role === "status");
    assert.equal(questionStatus.type, "icon");
    assert.equal(questionStatus.props.name, "session-groups:question");
    assert.equal(questionStatus.props.color, "status-info");

    const errorRow = rows.find((row) => row.props.label.startsWith("Failed run"));
    assert.ok(errorRow);
    assert.match(errorRow.props.label, /error/);
    const errorStatus = findFirst(errorRow, (node) => node.props && node.props.role === "status");
    assert.equal(errorStatus.type, "icon");
    assert.equal(errorStatus.props.name, "session-groups:error");
    assert.equal(errorStatus.props.color, "status-danger");

    const sectionRows = rowsOf(tree).filter(
        (row) =>
            row.type === "row" &&
            typeof row.props.key === "string" &&
            row.props.key.startsWith("section:")
    );
    assert.deepEqual(
        sectionRows.map((row) => row.children.map((node) => node.props.content)),
        [["Needs input", "2"], ["Running", "1"]]
    );
    sectionRows.forEach((sectionRow, index) => {
        assert.equal(sectionRow.props.h, index === 0 ? 18 : 22);
        assert.equal(sectionRow.props.pt, index === 0 ? 0 : 4);
        assert.equal(sectionRow.props.px, 6);
        assert.equal(sectionRow.children[0].props.size, 10);
        assert.equal(sectionRow.children[0].props.weight, "medium");
        assert.equal(sectionRow.children[0].props.color, "text-faint");
        assert.equal(sectionRow.children[1].props.tabular, true);
    });

    const busyRoot = sessionRowRoot(tree, "Working");
    const busyRow = rows.find((row) => row.props.label.startsWith("Working"));
    assert.ok(findFirst(busyRoot, (node) => node.type === "loader"));
    assert.match(busyRow.props.label, /running/);
    assert.equal(findFirst(busyRow, (node) => node.props && node.props.role === "status"), undefined);
    assert.deepEqual(env.taskErrors, []);
});

test("shows an unread accent dot and a divider between the inbox and groups", async () => {
    const sessions = [
        makeSession({ id: "unread", serverId: "studio", title: "Inbox item", updated: 50 }),
        makeSession({ id: "grouped", serverId: "studio", title: "Grouped item", updated: 10 }),
    ];
    const env = loadPlugin({
        sessions,
        unreadSessions: { studio: [{ id: "unread", time: { idle: 60, viewed: 10 } }] },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    const tree = env.renderSidebar();
    const rows = rowsOf(tree);
    assert.equal(rows[0].type, "frame");
    const dot = findFirst(
        rows[0],
        (node) => node.type === "box" && typeof node.props.key === "string" && node.props.key.endsWith(":unread")
    );
    assert.ok(dot);
    assert.equal(dot.props.fill, "accent");
    assert.equal(dot.props.label, "Unread");
    assert.equal(dot.props.shrink, undefined);
    assert.equal(rows[1].type, "divider");
    assert.ok(rows[1].props.key === "session-groups-top-divider");
    assert.equal(rows[2].type, "drop-zone");
    const groupedRoot = sessionRowRoot(tree, "Grouped item");
    assert.equal(
        findFirst(
            groupedRoot,
            (node) => node.type === "box" && typeof node.props.key === "string" && node.props.key.endsWith(":unread")
        ),
        undefined
    );
    assert.deepEqual(env.taskErrors, []);
});

test("supports focus, menu triggers, and clean group header feedback", async () => {
    const sessions = [
        makeSession({ id: "one", serverId: "studio", title: "One", directory: "/repo/app" }),
        ...Array.from({ length: 7 }, (_, index) =>
            makeSession({ id: `extra-${index}`, serverId: "studio", title: `Extra ${index}`, updated: 5 - index })
        ),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    const menuButton = findFirst(
        tree,
        (node) => node.type === "icon-button" && node.props.key === "session-groups-menu"
    );
    assert.equal(menuButton.props.menuTrigger, true);
    const sessionRow = sessionRows(tree).find((row) => row.props.label.startsWith("One"));
    assert.ok(sessionRow);
    assert.equal(sessionRow.props.focusable, true);
    assert.equal(sessionRow.props.onMiddlePress, undefined);
    sessionRow.props.onPress();
    assert.deepEqual(env.opened, [{ server: "studio", sessionId: "one", focus: true }]);
    const moreRow = moreButtonFor(tree);
    assert.equal(moreRow.props.focusable, true);
    assert.equal(findFirst(moreRow, (node) => node.type === "text").props.content, "Show 2 more");

    const studioDropZone = rowsOf(tree).find(
        (node) => node.type === "drop-zone" && node.props.key === "group:s:studio"
    );
    assert.ok(studioDropZone);
    const studioFrame = findFirst(
        studioDropZone,
        (node) => node.type === "frame" && node.props.key === "group:s:studio:frame"
    );
    assert.equal(studioFrame.props.pt, 6);
    const studioGroup = groupRows(tree).find((row) => row.props.label === "studio, 8 sessions");
    assert.ok(studioGroup);
    const outerGroupRow = findFirst(
        studioGroup,
        (node) => node.type === "row" && node.props.key.endsWith(":row")
    );
    assert.equal(outerGroupRow.props.hoverGroup, true);
    assert.equal(outerGroupRow.props.hover, "surface-hover");
    assert.equal(outerGroupRow.props.h, 28);
    assert.equal(outerGroupRow.props.pt, undefined);
    const cloudDropZone = rowsOf(tree).find(
        (node) => node.type === "drop-zone" && node.props.key === "group:s:cloud"
    );
    const cloudFrame = findFirst(
        cloudDropZone,
        (node) => node.type === "frame" && node.props.key === "group:s:cloud:frame"
    );
    assert.equal(cloudFrame.props.pt, 0);
    const cloudGroup = groupRows(tree).find((row) => row.props.label === "cloud, 0 sessions");
    const cloudOuter = findFirst(
        cloudGroup,
        (node) => node.type === "row" && node.props.key.endsWith(":row")
    );
    assert.equal(cloudOuter.props.h, 28);
    const toggle = groupToggle(outerGroupRow);
    assert.equal(toggle.props.hover, undefined);
    assert.equal(toggle.props.press, "surface-press");
    assert.equal(toggle.props.focusable, true);
    assert.equal(toggle.props.role, "button");
    const chevronBox = findFirst(toggle, (node) => node.type === "box");
    assert.equal(chevronBox.props.w, 16);
    assert.equal(chevronBox.props.h, 16);
    const groupLabel = findFirst(
        outerGroupRow,
        (node) => node.type === "text" && node.props.grow === 1
    );
    assert.ok(groupLabel);
    assert.equal(groupLabel.props.shrink, true);
    assert.equal(groupLabel.props.minW, 0);
    assert.equal(groupLabel.props.size, 12);
    assert.equal(groupLabel.props.weight, "medium");
    assert.equal(groupLabel.props.color, "text-weak");
    const countRow = findFirst(
        outerGroupRow,
        (node) => node.props && node.props.key && node.props.key.endsWith(":count")
    );
    assert.equal(countRow.props.help, "8 sessions");
    assert.deepEqual(env.taskErrors, []);
});

test("opens group context menus for ordering, paging, collapse, and reset actions", async () => {
    const sessions = [
        ...Array.from({ length: 8 }, (_, index) =>
            makeSession({
                id: `cloud-${index}`,
                serverId: "cloud",
                directory: "/repo/cloud",
                title: `Cloud ${index}`,
                updated: 100 + index,
            })
        ),
        makeSession({ id: "studio", serverId: "studio", directory: "/repo/studio", title: "Studio", updated: 10 }),
        makeSession({ id: "work", serverId: "work1", directory: "/repo/work", title: "Work", updated: 20 }),
    ];
    const env = loadPlugin({
        sessions,
        servers: [
            { key: "cloud", name: "cloud", state: "ready" },
            { key: "studio", name: "studio", state: "ready" },
            { key: "work1", name: "work1", state: "ready" },
        ],
        initialState: {
            latestFirst: true,
            visibleServers: { cloud: 12 },
            serverOrder: ["studio", "cloud", "work1"],
        },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    let cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("show-fewer");
    await cloudFrame.props.onContextMenu({ x: 12, y: 34 });
    assert.equal(env.menuCalls[0].x, 12);
    assert.equal(env.menuCalls[0].y, 34);
    assert.equal(env.menuCalls[0].label, "Group actions");
    const firstIds = env.menuCalls[0].items.map((item) => item.id);
    assert.deepEqual(
        firstIds,
        [
            "toggle",
            "move-up",
            "move-down",
            "show-fewer",
            "collapse-all",
            "expand-all",
            "reset-order",
        ]
    );
    assert.equal(env.storeValue.visibleServers.cloud, undefined);
    tree = env.renderSidebar();
    const moreButtons = rowsOf(tree).flatMap((row) =>
        findAll(
            row,
            (node) =>
                node.type === "box" &&
                node.props &&
                node.props.role === "button" &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":more")
        )
    );
    assert.equal(moreButtons.length, 1);
    assert.equal(moreButtons[0].props.label, "Show more, 2 remaining");
    assert.equal(findFirst(moreButtons[0], (node) => node.type === "text").props.content, "Show 2 more");

    cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("move-down");
    await cloudFrame.props.onContextMenu({ x: 1, y: 2 });
    assert.deepEqual(env.storeValue.serverOrder, ["studio", "work1", "cloud"]);
    tree = env.renderSidebar();

    cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("move-up");
    await cloudFrame.props.onContextMenu({ x: 1, y: 2 });
    assert.deepEqual(env.storeValue.serverOrder, ["studio", "cloud", "work1"]);
    tree = env.renderSidebar();

    cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("reset-order");
    await cloudFrame.props.onContextMenu({ x: 1, y: 2 });
    assert.deepEqual(env.storeValue.serverOrder, []);
    tree = env.renderSidebar();

    cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("toggle");
    await cloudFrame.props.onContextMenu({ x: 1, y: 2 });
    assert.equal(env.storeValue.collapsedServers.cloud, true);
    tree = env.renderSidebar();

    cloudZone = groupZoneByLabel(tree, "cloud, 8 sessions");
    cloudFrame = frameOfRow(cloudZone);
    env.menuPicks.push("expand-all");
    await cloudFrame.props.onContextMenu({ x: 1, y: 2 });
    assert.deepEqual(env.storeValue.collapsedServers, {});
    tree = env.renderSidebar();

    const studioZone = groupZoneByLabel(tree, "studio, 1 session");
    env.menuPicks.push("collapse-all");
    await frameOfRow(studioZone).props.onContextMenu({ x: 0, y: 0 });
    assert.equal(env.storeValue.collapsedServers.cloud, true);
    assert.equal(env.storeValue.collapsedServers.studio, true);
    assert.equal(env.storeValue.collapsedServers.work1, true);
    assert.deepEqual(env.taskErrors, []);
});

test("opens session context menus with pin, directory, and id actions", async () => {
    const sessions = [
        makeSession({ id: "one", serverId: "studio", directory: "/repo/app", title: "One" }),
        makeSession({ id: "nodir", serverId: "studio", directory: "", title: "No directory" }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    const tree = env.renderSidebar();
    const oneRoot = sessionRowRoot(tree, "One");
    const oneFrame = frameOfRow(oneRoot);
    const menuItemIds = (menu) =>
        menu.items.map((item) => (item.kind === "separator" ? "separator" : item.id));

    env.menuPicks.push(null);
    await oneFrame.props.onContextMenu({ x: 5, y: 6 });
    assert.equal(env.menuCalls[0].x, 5);
    assert.equal(env.menuCalls[0].y, 6);
    assert.equal(env.menuCalls[0].label, "Session actions");
    assert.deepEqual(menuItemIds(env.menuCalls[0]), [
        "new-session",
        "toggle-pin",
        "separator",
        "copy-directory",
        "copy-branch",
        "copy-session-id",
        "separator",
        "archive-session",
        "delete-session",
    ]);
    assert.equal(env.menuCalls[0].items[0].title, "New session in this folder");
    assert.deepEqual(env.opened, []);

    env.menuPicks.push("new-session");
    await oneFrame.props.onContextMenu({ x: 5, y: 6 });
    assert.deepEqual(env.opened, [{ server: "studio", directory: "/repo/app", focus: true }]);

    env.menuPicks.push("copy-directory");
    await oneFrame.props.onContextMenu({ x: 5, y: 6 });
    assert.deepEqual(env.copied, ["/repo/app"]);
    assert.deepEqual(env.toastInfos, [{ title: "Directory copied", detail: undefined }]);

    env.menuPicks.push("copy-branch");
    await oneFrame.props.onContextMenu({ x: 5, y: 6 });
    assert.deepEqual(env.copied, ["/repo/app", "master"]);
    assert.deepEqual(env.toastInfos[1], { title: "Branch copied", detail: undefined });

    env.menuPicks.push("copy-session-id");
    await oneFrame.props.onContextMenu({ x: 5, y: 6 });
    assert.deepEqual(env.copied, ["/repo/app", "master", "one"]);
    assert.deepEqual(env.toastInfos[2], { title: "Session ID copied", detail: undefined });

    const nodirRoot = sessionRowRoot(tree, "No directory");
    env.menuPicks.push(null);
    await frameOfRow(nodirRoot).props.onContextMenu({ x: 1, y: 1 });
    const lastMenu = env.menuCalls[env.menuCalls.length - 1];
    assert.deepEqual(menuItemIds(lastMenu), [
        "new-session",
        "toggle-pin",
        "separator",
        "copy-session-id",
        "separator",
        "archive-session",
        "delete-session",
    ]);
    assert.equal(lastMenu.items[0].title, "New session on studio");
    assert.deepEqual(env.taskErrors, []);
});

test("registers commands for grouping, sorting, collapsing, and expanding", async () => {
    const sessions = [
        makeSession({ id: "one", serverId: "cloud", title: "Cloud new", updated: 20 }),
        makeSession({ id: "old", serverId: "cloud", title: "Cloud old", updated: 5 }),
        makeSession({ id: "two", serverId: "studio", title: "Studio one", updated: 10 }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    assert.ok(env.commands["toggle-group-by-project"]);
    assert.ok(env.commands["toggle-latest-first"]);
    assert.equal(
        env.commands["toggle-group-sort"].title,
        "Session groups: Toggle group sort order"
    );
    assert.equal(
        env.commands["toggle-active-only"].title,
        "Session groups: Toggle active and unread filter"
    );
    assert.equal(
        env.commands["reveal-active-session"].title,
        "Session groups: Reveal active session"
    );
    assert.ok(env.commands["collapse-all-groups"]);
    assert.ok(env.commands["expand-all-groups"]);

    env.runCommand("toggle-latest-first");
    assert.equal(env.storeValue.latestFirst, false);
    tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.ok(labels[1].startsWith("Cloud old —"));
    assert.ok(labels[2].startsWith("Cloud new —"));
    env.runCommand("toggle-latest-first");
    assert.equal(env.storeValue.latestFirst, true);

    tree = env.renderSidebar();
    env.runCommand("collapse-all-groups");
    assert.equal(env.storeValue.collapsedServers.cloud, true);
    assert.equal(env.storeValue.collapsedServers.studio, true);
    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Cloud new")));
    env.runCommand("expand-all-groups");
    assert.deepEqual(env.storeValue.collapsedServers, {});
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Cloud new")));

    env.runCommand("toggle-group-by-project");
    assert.equal(env.storeValue.groupByProject, true);
    tree = env.renderSidebar();
    assert.ok(tree);
    env.runCommand("toggle-group-by-project");
    assert.equal(env.storeValue.groupByProject, false);
    assert.deepEqual(env.taskErrors, []);

    const preRender = loadPlugin({
        sessions: [makeSession({ id: "pre", serverId: "studio", title: "Pre" })],
    });
    preRender.runCommand("collapse-all-groups");
    assert.equal(preRender.storeValue.collapsedServers.studio, true);
});

test("renders a new session button on server groups with the most recent directory", async () => {
    const sessions = [
        makeSession({
            id: "studio-old",
            serverId: "studio",
            directory: "/repo/old",
            title: "Studio old",
            updated: 10,
        }),
        makeSession({
            id: "studio-new",
            serverId: "studio",
            directory: "/repo/new",
            title: "Studio new",
            updated: 30,
        }),
        makeSession({
            id: "studio-newer-nodir",
            serverId: "studio",
            directory: "",
            title: "Studio no dir",
            updated: 90,
        }),
        makeSession({
            id: "cloud-nodir",
            serverId: "cloud",
            directory: "",
            title: "Cloud no dir",
            updated: 20,
        }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    await flush(20);
    const tree = env.renderSidebar();
    const groups = groupRows(tree);
    const studioGroup = groups.find((row) => row.props.label === "studio, 3 sessions");
    const cloudGroup = groups.find((row) => row.props.label === "cloud, 1 session");
    assert.ok(studioGroup);
    assert.ok(cloudGroup);

    const headerButton = (group, label, count) => {
        const children = group.children;
        const actionsIndex = children.findIndex(
            (node) =>
                node.type === "row" &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":actions")
        );
        assert.ok(actionsIndex > 0, `group actions should render for ${label}`);
        assert.equal(children.length - 1, actionsIndex, "group actions should be the last header child");
        const actionsRow = children[actionsIndex];
        assert.equal(actionsRow.props.gap, 2);
        assert.equal(actionsRow.props.align, "center");
        assert.equal(actionsRow.props.shrink, false);
        assert.equal(actionsRow.children.length, 2);
        const button = actionsRow.children[0];
        assert.equal(button.type, "box");
        assert.equal(button.props.key.endsWith(":new-session"), true);
        assert.equal(button.props.role, "button");
        assert.equal(button.props.label, `New session on ${label}`);
        assert.equal(button.props.help, `New session on ${label}`);
        assert.equal(button.props.w, 18);
        assert.equal(button.props.h, 18);
        assert.equal(button.props.center, true);
        assert.equal(button.props.pb, 1);
        assert.equal(button.props.radius, 4);
        assert.equal(button.props.focusable, true);
        assert.equal(button.props.hover, "surface-hover");
        assert.equal(button.props.press, "surface-press");
        assert.equal(button.props.shrink, undefined);
        assert.equal(button.children.length, 1);
        const icon = button.children[0];
        assert.equal(icon.type, "icon");
        assert.equal(icon.props.name, "session-groups:plus");
        assert.equal(icon.props.key.endsWith(":new-session-icon"), true);
        assert.equal(icon.props.size, 12);
        assert.equal(icon.props.color, "icon-weak");
        assert.equal(icon.props.shrink, undefined);
        const countRow = actionsRow.children[1];
        assert.equal(countRow.type, "row");
        assert.equal(countRow.props.key.endsWith(":count"), true);
        assert.equal(countRow.props.minW, 18);
        assert.equal(countRow.props.h, 18);
        assert.equal(countRow.props.pt, 2);
        assert.equal(countRow.props.pr, 2);
        assert.equal(countRow.props.justify, "end");
        assert.equal(countRow.props.align, "center");
        assert.equal(countRow.props.shrink, false);
        assert.equal(countRow.children.length, 1);
        const countText = countRow.children[0];
        assert.equal(countText.type, "text");
        assert.equal(countText.props.content, String(count));
        assert.equal(countText.props.size, 11);
        assert.equal(countText.props.color, "text-faint");
        assert.equal(countText.props.noWrap, true);
        assert.equal(countText.props.tabular, true);
        assert.equal(countText.props.textAlign, "end");
        return button;
    };

    const studioButton = headerButton(studioGroup, "studio", 3);
    const cloudButton = headerButton(cloudGroup, "cloud", 1);

    studioButton.props.onPress();
    cloudButton.props.onPress();
    assert.deepEqual(env.opened, [
        { server: "studio", directory: "/repo/new", focus: true },
        { server: "cloud", focus: true },
    ]);
    assert.equal("directory" in env.opened[1], false);

    const projectEnv = loadPlugin({
        sessions: [
            makeSession({
                id: "project-one",
                serverId: "studio",
                directory: "/repo/app",
                title: "Project one",
                updated: 10,
            }),
        ],
        projects: {
            studio: [{ id: "project-app", name: "App", canonical: "/repo/app" }],
        },
        initialState: { groupByProject: true, latestFirst: true },
    });
    await projectEnv.renderLayoutProbe();
    projectEnv.renderSidebar();
    await flush(30);
    const projectTree = projectEnv.renderSidebar();
    const projectGroups = groupRows(projectTree);
    assert.equal(projectGroups.length, 1);
    const projectActions = projectGroups[0].children[projectGroups[0].children.length - 1];
    assert.equal(projectActions.type, "row");
    assert.equal(projectActions.props.key.endsWith(":actions"), true);
    assert.equal(projectActions.props.gap, 2);
    assert.equal(projectActions.props.align, "center");
    assert.equal(projectActions.props.shrink, false);
    assert.equal(projectActions.children.length, 2);
    const projectNew = projectActions.children[0];
    assert.equal(projectNew.type, "box");
    assert.equal(projectNew.props.key.endsWith(":new-session"), true);
    assert.equal(projectNew.props.role, "button");
    assert.equal(projectNew.props.label, "New session in App");
    assert.equal(projectNew.props.help, "New session in App");
    assert.equal(projectNew.props.disabled, false);
    assert.equal(projectNew.props.w, 18);
    assert.equal(projectNew.props.h, 18);
    assert.equal(projectNew.props.center, true);
    assert.equal(projectNew.props.focusable, true);
    assert.equal(projectNew.children[0].type, "icon");
    assert.equal(projectNew.children[0].props.name, "session-groups:plus");
    projectNew.props.onPress();
    assert.deepEqual(projectEnv.opened, [
        { server: "studio", directory: "/repo/app", focus: true },
    ]);
    const projectCount = projectActions.children[1];
    assert.equal(projectCount.type, "row");
    assert.equal(projectCount.props.key.endsWith(":count"), true);
    assert.equal(projectCount.props.minW, 18);
    assert.equal(projectCount.props.h, 18);
    assert.equal(projectCount.props.pr, 2);
    assert.equal(projectCount.props.justify, "end");
    assert.equal(projectCount.props.align, "center");
    assert.equal(projectCount.props.shrink, false);
    assert.equal(projectCount.props.help, "1 session");
    assert.equal(projectCount.children.length, 1);
    assert.equal(projectCount.children[0].type, "text");
    assert.equal(projectCount.children[0].props.content, "1");
    assert.equal(projectCount.children[0].props.tabular, true);
    assert.equal(projectCount.children[0].props.textAlign, "end");
    assert.deepEqual(env.taskErrors, []);
    assert.deepEqual(projectEnv.taskErrors, []);
});

test("adds a hover new session button to each session row", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({
                id: "with-dir",
                serverId: "studio",
                directory: "/repo/work",
                title: "With directory",
                updated: 20,
            }),
            makeSession({
                id: "no-dir",
                serverId: "cloud",
                directory: "",
                title: "No directory",
                updated: 10,
            }),
        ],
    });
    await env.renderLayoutProbe();
    await flush(20);
    let tree = env.renderSidebar();

    const rows = [
        {
            title: "With directory",
            label: "New session in work",
        },
        {
            title: "No directory",
            label: "New session on cloud",
        },
    ];
    for (let i = 0; i < rows.length; i++) {
        const expected = rows[i];
        tree = hoverSession(env, tree, expected.title);
        const { root, row: actionsRow } = actionsRowFor(tree, expected.title);
        assert.equal(actionsRow.props.w, 60);
        assert.equal(actionsRow.props.h, 18);
        assert.equal(actionsRow.props.gap, 2);
        assert.equal(actionsRow.props.align, "center");
        assert.equal(actionsRow.props.shrink, false);
        assert.equal(actionsRow.props.pin, undefined);
        assert.equal(actionsRow.props.revealOnHover, undefined);
        assert.equal(actionsRow.children.length, 3);
        assert.equal(actionsRow.children[0].type, "box");
        assert.equal(actionsRow.children[0].props.key.endsWith(":new-session"), true);
        assert.equal(actionsRow.children[1].type, "box");
        assert.equal(actionsRow.children[1].props.key.endsWith(":pin"), true);
        assert.equal(actionsRow.children[2].type, "box");
        assert.equal(actionsRow.children[2].props.key.endsWith(":delete"), true);

        const newButton = actionsRow.children[0];
        assert.equal(newButton.props.role, "button");
        assert.equal(newButton.props.w, 18);
        assert.equal(newButton.props.h, 18);
        assert.equal(newButton.props.center, true);
        assert.equal(newButton.props.radius, 4);
        assert.equal(newButton.props.focusable, true);
        assert.equal(newButton.props.disabled, false);
        assert.equal(newButton.props.hover, "surface-hover");
        assert.equal(newButton.props.press, "surface-press");
        assert.equal(newButton.props.revealOnHover, undefined);
        assert.equal(newButton.props.label, expected.label);
        assert.equal(newButton.props.help, expected.label);
        assert.equal(newButton.children.length, 1);
        const icon = newButton.children[0];
        assert.equal(icon.type, "icon");
        assert.equal(icon.props.name, "session-groups:plus");
        assert.equal(icon.props.key.endsWith(":new-session-icon"), true);
        assert.equal(icon.props.size, 12);
        assert.equal(icon.props.color, "icon-weak");

        const sessionButton = findFirst(root, isSessionButton);
        assert.ok(sessionButton);
        assert.equal(serverBadge(root), undefined);
        assert.equal(
            findFirst(
                sessionButton,
                (node) =>
                    node.props &&
                    typeof node.props.key === "string" &&
                    node.props.key.endsWith(":new-session")
            ),
            undefined
        );
        assert.equal(
            findFirst(
                sessionButton,
                (node) =>
                    node.props &&
                    typeof node.props.key === "string" &&
                    node.props.key.endsWith(":new-session-icon")
            ),
            undefined
        );

        newButton.props.onPress();
        tree = hoverSession(env, tree, expected.title, false);
    }
    assert.deepEqual(env.opened, [
        { server: "studio", directory: "/repo/work", focus: true },
        { server: "cloud", focus: true },
    ]);
    assert.equal("directory" in env.opened[1], false);
    assert.deepEqual(env.taskErrors, []);
});

test("memoizes unchanged frames and invalidates on state, theme, sessions, servers, and signals", async () => {
    const sessions = [makeSession({ id: "memo", serverId: "studio", title: "Memo", updated: 10 })];
    const config = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        theme: { id: "theme-a", scheme: "dark" },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    const firstTree = env.renderSidebar();
    const list = findVirtualList(firstTree);
    assert.equal(list.props.estimatedRowHeight, 36);
    assert.ok(Array.isArray(list.props.rowVersions));
    assert.equal(list.props.rowVersions.length, list.props.count);
    const builds = env.memoBuilds;
    const sameTree = env.renderSidebar();
    assert.equal(sameTree, firstTree);
    assert.equal(env.memoBuilds, builds);

    env.runCommand("toggle-latest-first");
    const stateTree = env.renderSidebar();
    assert.notEqual(stateTree, firstTree);
    assert.equal(env.memoBuilds, builds + 1);

    config.theme = { id: "theme-b", scheme: "light" };
    env.renderSidebar();
    assert.equal(env.memoBuilds, builds + 2);

    config.sessions[0].title = "Memo changed";
    config.sessions[0].version += 1;
    env.renderSidebar();
    assert.equal(env.memoBuilds, builds + 3);

    config.servers[0].name = "Studio renamed";
    env.renderSidebar();
    assert.equal(env.memoBuilds, builds + 4);

    const idle = env.events.find((event) => event.prefix === "session.idle");
    idle.callback({ serverId: "studio", data: { sessionID: "memo" } });
    await flush(4);
    env.renderSidebar();
    assert.equal(env.memoBuilds, builds + 5);
    assert.deepEqual(env.taskErrors, []);
});

test("disposing cancels active tasks and stops branch retries", async () => {
    const pending = [];
    let vcsCalls = 0;
    const requestAsync = (method, requestPath) => {
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            vcsCalls += 1;
            return new Promise((resolve) => pending.push(resolve));
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions: [makeSession({ id: "one", serverId: "studio", directory: "/repo/app", title: "One" })],
        requestAsync,
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(4);
    assert.equal(vcsCalls, 1);
    assert.equal(pending.length, 1);
    const beforeCancel = env.cancelledHandles.length;
    env.dispose("reload");
    assert.ok(env.cancelledHandles.length > beforeCancel);
    pending[0]({ ok: true, status: 200, json: { data: { provider: "git", branch: { current: "after" } } } });
    await flush(30);
    assert.equal(vcsCalls, 1);
    assert.deepEqual(env.taskErrors, []);
});

test("carries branch, project, and unread caches across hot reloads", async () => {
    const sessions = [
        makeSession({ id: "unread-hot", serverId: "studio", directory: "/repo/app", projectId: "p1", title: "Unread hot", updated: 50 }),
        makeSession({ id: "grouped-hot", serverId: "studio", directory: "/repo/app", projectId: "p1", title: "Grouped hot", updated: 40 }),
    ];
    const config = {
        sessions,
        projects: { studio: [{ id: "p1", name: "Hot Project", canonical: "/repo/app" }] },
        unreadSessions: { studio: [{ id: "unread-hot", time: { idle: 50, viewed: 10 } }] },
        initialState: { groupByProject: true, latestFirst: true },
    };
    const first = loadPlugin(config);
    await first.renderLayoutProbe();
    first.renderSidebar();
    await flush(40);
    first.renderSidebar();
    let firstTree = first.renderSidebar();
    const expectedLabels = rowLabels(firstTree);
    assert.ok(expectedLabels.includes("Hot Project, 1 session"));
    assert.ok(expectedLabels.some((label) => label.startsWith("Grouped hot — app · master")));
    assert.ok(expectedLabels.some((label) => label.startsWith("Unread hot —")));
    const saved = first.hotSave();
    assert.ok(saved.branchCache["studio\n/repo/app"]);
    assert.equal(saved.projectNames["studio\np1"], "Hot Project");
    assert.equal(saved.unreadByServer.studio["unread-hot"], true);

    let requests = 0;
    const second = loadPlugin({
        ...config,
        hotState: saved,
        requestAsync: (method, requestPath) => {
            requests += 1;
            if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
            if (requestPath === "/api/vcs") {
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
            }
            if (requestPath === "/api/project") return { ok: true, status: 200, json: [] };
            return { ok: true, status: 200, json: [] };
        },
    });
    await second.renderLayoutProbe();
    const secondTree = second.renderSidebar();
    assert.deepEqual(rowLabels(secondTree), expectedLabels);
    await flush(20);
    assert.equal(requests, 0);
    assert.deepEqual(second.taskErrors, []);
});

test("reconnects only refresh unread state when the connection is up", async () => {
    let unreadList = [];
    const sessions = [makeSession({ id: "one", serverId: "studio", title: "One", updated: 10 })];
    const env = loadPlugin({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        unreadSessions: () => unreadList,
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "One"));
    const before = sessionRequestCount(env, "studio");

    unreadList = [{ id: "one", time: { idle: 20, viewed: 10 } }];
    env.fireServerConnected(false);
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "One"));
    assert.equal(sessionRequestCount(env, "studio"), before);

    env.fireServerConnected(true);
    await flush(30);
    tree = env.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "One"));
    assert.equal(sessionRequestCount(env, "studio"), before + 1);
    assert.deepEqual(env.taskErrors, []);
});

function deleteButtonFor(tree, title) {
    const root = sessionRowRoot(tree, title);
    return findFirst(
        root,
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":delete")
    );
}

function deleteRequests(env) {
    return env.requests.filter((request) => request.method === "DELETE");
}

test("shows a hover trash button and aborts deletion when confirmation is cancelled or rejected", async () => {
    const env = loadPlugin({
        sessions: [makeSession({ id: "one", serverId: "studio", title: "Delete me" })],
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let root = sessionRowRoot(tree, "Delete me");
    assert.equal(
        findFirst(
            root,
            (node) =>
                node.type === "row" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":actions")
        ),
        undefined
    );
    tree = hoverSession(env, tree, "Delete me");
    root = sessionRowRoot(tree, "Delete me");
    const container = findFirst(
        root,
        (node) =>
            node.type === "col" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":row")
    );
    const topRow = findFirst(
        root,
        (node) =>
            node.type === "row" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":top")
    );
    const rowButton = findFirst(root, isSessionButton);
    const actionsRow = findFirst(
        root,
        (node) =>
            node.type === "row" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":actions")
    );
    const actionSlot = findFirst(
        root,
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":action")
    );
    let button = findFirst(
        root,
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":delete")
    );
    assert.ok(container);
    assert.ok(topRow);
    assert.ok(rowButton);
    assert.ok(actionsRow);
    assert.equal(actionSlot, undefined);
    assert.equal(container.props.hoverGroup, true);
    assert.ok(button);
    // Delete button must be in the right-side action slot on line 1, not nested inside the session button.
    assert.equal(
        findFirst(rowButton, (node) => node.type === "icon" && node.props.name === "session-groups:trash"),
        undefined
    );
    assert.ok(topRow.children.includes(rowButton));
    assert.ok(topRow.children.includes(actionsRow));
    assert.equal(actionsRow.props.w, 60);
    assert.equal(actionsRow.props.h, 18);
    assert.equal(actionsRow.props.gap, 2);
    assert.equal(actionsRow.props.pin, undefined);
    assert.equal(actionsRow.props.revealOnHover, undefined);
    assert.equal(actionsRow.props.shrink, false);
    assert.equal(actionsRow.children.length, 3);
    assert.equal(actionsRow.children[0].type, "box");
    assert.equal(actionsRow.children[0].props.key.endsWith(":new-session"), true);
    assert.equal(actionsRow.children[1].type, "box");
    assert.equal(actionsRow.children[1].props.key.endsWith(":pin"), true);
    assert.equal(actionsRow.children[2], button);
    assert.equal(button.props.role, "button");
    assert.equal(button.props.w, 18);
    assert.equal(button.props.h, 18);
    assert.equal(button.props.revealOnHover, undefined);
    assert.equal(button.props.focusable, true);
    assert.equal(button.props.label, "Delete Delete me");
    assert.equal(button.props.help, "Delete session");
    assert.equal(button.props.disabled, false);
    assert.equal(button.props.ml, 2);
    assert.equal(button.props.hover, "status-danger-bg");
    const trashIcon = findFirst(button, (node) => node.type === "icon");
    assert.ok(trashIcon);
    assert.equal(trashIcon.props.name, "session-groups:trash");
    assert.equal(trashIcon.props.color, "icon-weak");
    assert.equal(trashIcon.props.shrink, undefined);

    env.dialogPicks.push(false);
    await button.props.onPress();
    assert.equal(env.dialogCalls.length, 1);
    assert.equal(env.dialogCalls[0].title, "Delete session?");
    assert.equal(
        env.dialogCalls[0].body,
        'Delete "Delete me" (studio · app · master)? This cannot be undone.'
    );
    assert.equal(env.dialogCalls[0].confirmLabel, "Delete");
    assert.equal(env.dialogCalls[0].cancelLabel, "Cancel");
    assert.equal(env.dialogCalls[0].destructive, true);
    assert.equal(deleteRequests(env).length, 0);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Delete me —")));
    button = deleteButtonFor(tree, "Delete me");
    assert.equal(button.props.disabled, false);

    env.dialogPicks.push(new Error("dismissed"));
    await button.props.onPress();
    assert.equal(env.dialogCalls.length, 2);
    assert.equal(deleteRequests(env).length, 0);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Delete me —")));
    assert.deepEqual(env.taskErrors, []);
});

test("deletes a session on its own server, hides it optimistically, and cleans unread state", async () => {
    const sessions = [
        makeSession({ id: "sess/1", serverId: "studio", title: "Delete me", updated: 50 }),
        makeSession({ id: "other", serverId: "studio", title: "Keep me", updated: 10 }),
    ];
    const config = {
        sessions,
        requestAsync: (method, requestPath, body, options) => {
            if (method === "DELETE") return { ok: true, status: 204 };
            if (requestPath.startsWith("/api/session")) {
                return {
                    ok: true,
                    status: 200,
                    json: { data: [{ id: "sess/1", time: { idle: 60, viewed: 10 } }] },
                };
            }
            if (requestPath === "/api/vcs") {
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
            }
            return { ok: true, status: 200, json: [] };
        },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "Delete me"));
    tree = hoverSession(env, tree, "Delete me");
    const button = deleteButtonFor(tree, "Delete me");
    env.dialogPicks.push(true);
    await button.props.onPress();

    assert.equal(env.dialogCalls.length, 1);
    assert.equal(env.dialogCalls[0].title, "Delete session?");
    assert.equal(env.dialogCalls[0].destructive, true);
    const deletes = deleteRequests(env);
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].method, "DELETE");
    assert.equal(deletes[0].path, "/api/session/sess%2F1");
    assert.equal(deletes[0].body, undefined);
    assert.deepEqual(deletes[0].options, { server: "studio", timeout: 10 });
    assert.ok(env.encodedUris.includes("sess/1"));

    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Delete me —")));
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Keep me —")));

    // Once Sessions.List no longer contains the deleted session, the optimistic entry cleans up.
    config.sessions = config.sessions.filter((session) => session.id !== "sess/1");
    env.renderSidebar();
    config.sessions = config.sessions.concat(
        makeSession({ id: "sess/1", serverId: "studio", title: "Restored", updated: 5 })
    );
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Restored —")));
    assert.ok(!sessionHasServerBadge(tree, "Restored"));
    assert.ok(rowLabels(tree).includes("studio, 2 sessions"));

    const eventEnv = loadPlugin({
        sessions: [
            makeSession({ id: "event", serverId: "studio", title: "Event unread", updated: 20 }),
            makeSession({ id: "stay", serverId: "studio", title: "Stay grouped", updated: 10 }),
        ],
        unreadSessions: {
            studio: [{ id: "event", time: { idle: 20, viewed: 5 } }],
        },
    });
    await eventEnv.renderLayoutProbe();
    eventEnv.renderSidebar();
    await flush(30);
    tree = eventEnv.renderSidebar();
    assert.ok(sessionHasServerBadge(tree, "Event unread"));
    const deletedEvent = eventEnv.events.find((entry) => entry.prefix === "session.deleted");
    assert.ok(deletedEvent);
    assert.deepEqual(deletedEvent.options, { server: "*" });
    deletedEvent.callback({ serverId: "studio", data: { sessionID: "event" } });
    await flush(10);
    tree = eventEnv.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "Event unread"));
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Event unread —")));
    assert.deepEqual(eventEnv.taskErrors, []);
    assert.deepEqual(env.taskErrors, []);
});

test("keeps a session visible after failed deletions, clears in-flight state, and shows a toast", async () => {
    let deleteCalls = 0;
    let resolvePending = null;
    let mode = "pending";
    const requestAsync = (method, requestPath) => {
        if (method === "DELETE") {
            deleteCalls += 1;
            if (mode === "pending") {
                return new Promise((resolve) => {
                    resolvePending = resolve;
                });
            }
            if (mode === "throw") return Promise.reject(new Error("network down"));
            return { ok: true, status: 204 };
        }
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions: [makeSession({ id: "one", serverId: "studio", title: "Fail me" })],
        requestAsync,
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = hoverSession(env, env.renderSidebar(), "Fail me");
    env.dialogPicks.push(true);
    const firstAttempt = deleteButtonFor(tree, "Fail me").props.onPress();
    await flush(4);
    assert.equal(deleteCalls, 1);
    assert.equal(env.dialogCalls.length, 1);

    tree = env.renderSidebar();
    const inFlightRoot = sessionRowRoot(tree, "Fail me");
    assert.equal(rowContainerFor(tree, "Fail me").props.opacity, 0.55);
    const deletingLoader = findFirst(inFlightRoot, (node) => node.type === "loader");
    assert.ok(deletingLoader);
    assert.equal(deletingLoader.props.help, "Deleting...");
    const inFlightSession = findFirst(inFlightRoot, isSessionButton);
    assert.equal(inFlightSession.props.disabled, true);
    inFlightSession.props.onPress();
    assert.deepEqual(env.opened, []);
    // Action overlay is omitted while deleting so the loader stays unobstructed.
    assert.equal(deleteButtonFor(tree, "Fail me"), undefined);
    assert.equal(
        findFirst(inFlightRoot, (node) => node.props && node.props.key === "session:studio:one:tip-status-text").props.content,
        "deleting"
    );
    assert.equal(deleteCalls, 1);
    assert.equal(env.dialogCalls.length, 1);

    resolvePending({ ok: false, status: 500 });
    await firstAttempt;
    assert.equal(env.toastErrors.length, 1);
    assert.equal(env.toastErrors[0].title, "Failed to delete session");
    assert.match(env.toastErrors[0].detail, /500/);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Fail me —")));
    assert.equal(deleteButtonFor(tree, "Fail me").props.disabled, false);

    mode = "throw";
    env.dialogPicks.push(true);
    await deleteButtonFor(tree, "Fail me").props.onPress();
    assert.equal(deleteCalls, 2);
    assert.equal(env.toastErrors.length, 2);
    assert.match(env.toastErrors[1].detail, /network down/);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Fail me —")));
    assert.equal(deleteButtonFor(tree, "Fail me").props.disabled, false);
    assert.deepEqual(env.taskErrors, []);
});

test("deletes a session from the session context menu", async () => {
    let deleteCalls = 0;
    const requestAsync = (method, requestPath) => {
        if (method === "DELETE") {
            deleteCalls += 1;
            return { ok: true, status: 200 };
        }
        if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
        if (requestPath === "/api/vcs") {
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({
        sessions: [makeSession({ id: "menu-del", serverId: "studio", title: "Menu delete" })],
        requestAsync,
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();
    const frame = frameOfRow(sessionRowRoot(tree, "Menu delete"));
    env.menuPicks.push("delete-session");
    env.dialogPicks.push(true);
    await frame.props.onContextMenu({ x: 2, y: 3 });
    const menu = env.menuCalls[env.menuCalls.length - 1];
    const deleteItem = menu.items.find((item) => item.id === "delete-session");
    assert.ok(deleteItem);
    assert.equal(deleteItem.title, "Delete session");
    assert.equal(deleteItem.danger, true);
    assert.equal(env.dialogCalls.length, 1);
    assert.equal(deleteCalls, 1);
    assert.equal(deleteRequests(env)[0].path, "/api/session/menu-del");
    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Menu delete —")));
    assert.deepEqual(env.taskErrors, []);
});

test("skips unnecessary unread redraws on read views, serializes deletes, and skips non-ready branch retries", async () => {
    const sessions = [
        makeSession({ id: "read-one", serverId: "studio", directory: "/repo/app", title: "Read one", updated: 20 }),
        makeSession({ id: "down-one", serverId: "offline", directory: "/repo/down", title: "Down one", updated: 10 }),
    ];
    const servers = [
        { key: "studio", name: "studio", state: "ready" },
        { key: "offline", name: "offline", state: "stopped" },
    ];
    let offlineVcsCalls = 0;
    const pendingUnread = [];
    const requestAsync = (method, requestPath, body, options) => {
        if (requestPath.startsWith("/api/session")) {
            if (options.server === "studio") {
                return new Promise((resolve) => pendingUnread.push(resolve));
            }
            return { ok: true, status: 200, json: { data: [] } };
        }
        if (requestPath === "/api/vcs") {
            if (options.server === "offline") {
                offlineVcsCalls += 1;
                return { ok: false, status: 404 };
            }
            return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
        }
        return { ok: true, status: 200, json: [] };
    };
    const env = loadPlugin({ sessions, servers, requestAsync });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(10);
    assert.equal(offlineVcsCalls, 1);
    assert.equal(pendingUnread.length, 1);

    // session.deleted during an in-flight unread fetch bumps revision so stale unread results are discarded.
    const deletedEvent = env.events.find((entry) => entry.prefix === "session.deleted");
    deletedEvent.callback({ serverId: "studio", data: { sessionID: "read-one" } });
    pendingUnread.shift()({
        ok: true,
        status: 200,
        json: { data: [{ id: "read-one", time: { idle: 50, viewed: 10 } }] },
    });
    await flush(10);
    let tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "Read one"));
    assert.equal(pendingUnread.length, 1);
    pendingUnread.shift()({ ok: true, status: 200, json: { data: [] } });
    await flush(10);

    // session.viewed for an already-read session does not trigger a redraw.
    tree = env.renderSidebar();
    const buildsBeforeViewed = env.memoBuilds;
    const viewedEvent = env.events.find((entry) => entry.prefix === "session.viewed");
    viewedEvent.callback({ serverId: "studio", data: { sessionID: "read-one" } });
    await flush(10);
    env.renderSidebar();
    assert.equal(env.memoBuilds, buildsBeforeViewed);

    // Servers.Changed does not retry failed branches for a server still in "stopped" state.
    env.fireServersChanged();
    await flush(10);
    assert.equal(offlineVcsCalls, 1);

    // Once the server transitions to "ready", Servers.Changed retries its failed branch.
    servers[1].state = "ready";
    env.fireServersChanged();
    await flush(10);
    assert.equal(offlineVcsCalls, 2);
    assert.deepEqual(env.taskErrors, []);
});

test("swaps running spinner for hover actions cleanly and delays tooltips on hover", async () => {
    const sessions = [
        makeSession({ id: "run", serverId: "studio", title: "Running job", busy: true, status: "busy", updated: 20 }),
        makeSession({ id: "idle", serverId: "studio", title: "Idle job", updated: 10 }),
    ];
    const env = loadPlugin({ sessions });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();

    const actionsOf = (root) =>
        findFirst(
            root,
            (node) =>
                node.type === "row" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":actions")
        );

    let runningRoot = sessionRowRoot(tree, "Running job");
    let actionsRow = actionsOf(runningRoot);
    assert.ok(actionsRow);
    assert.equal(actionsRow.props.w, 18);
    assert.equal(actionsRow.children.length, 1);
    const staticSlot = findFirst(
        actionsRow,
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":action")
    );
    assert.ok(staticSlot);
    const runningLoader = findFirst(staticSlot, (node) => node.type === "loader");
    assert.ok(runningLoader);
    assert.equal(runningLoader.props.help, "Running");
    assert.ok(serverBadge(runningRoot));
    assert.equal(findFirst(runningRoot, (node) => node.type === "tooltip").props.open, false);

    // Entering hover swaps right-side controls immediately, while the tooltip waits for the delay.
    const runningIndex = rowsOf(tree).findIndex((row) =>
        findFirst(
            row,
            (node) => isSessionButton(node) && (node.props.label || "").startsWith("Running job")
        )
    );
    const runningVersionBefore = findVirtualList(tree).props.rowVersions[runningIndex];
    tree = hoverSession(env, tree, "Running job");
    let hoveredRoot = sessionRowRoot(tree, "Running job");
    assert.equal(findFirst(hoveredRoot, (node) => node.type === "tooltip").props.open, false);
    assert.equal(serverBadge(hoveredRoot), undefined);
    assert.equal(findFirst(hoveredRoot, (node) => node.type === "loader"), undefined);
    let hoveredActions = actionsOf(hoveredRoot);
    assert.equal(hoveredActions.props.w, 60);
    assert.equal(hoveredActions.children.length, 3);
    assert.equal(hoveredActions.children[0].props.key.endsWith(":new-session"), true);
    assert.equal(hoveredActions.children[1].props.key.endsWith(":pin"), true);
    assert.equal(hoveredActions.children[2].props.key.endsWith(":delete"), true);

    await flush(20);
    tree = env.renderSidebar();
    assert.equal(
        findFirst(sessionRowRoot(tree, "Running job"), (node) => node.type === "tooltip").props.open,
        true
    );
    assert.notEqual(findVirtualList(tree).props.rowVersions[runningIndex], runningVersionBefore);

    tree = hoverSession(env, tree, "Running job", false);
    assert.equal(findFirst(sessionRowRoot(tree, "Running job"), (node) => node.type === "tooltip").props.open, false);
    assert.ok(findFirst(sessionRowRoot(tree, "Running job"), (node) => node.type === "loader"));
    assert.ok(serverBadge(sessionRowRoot(tree, "Running job")));
    assert.equal(findVirtualList(tree).props.rowVersions[runningIndex], runningVersionBefore);

    // Idle rows have no right-side action slot until hovered.
    const idleRoot = sessionRowRoot(tree, "Idle job");
    assert.equal(actionsOf(idleRoot), undefined);
    assert.equal(findFirst(idleRoot, (node) => node.type === "loader"), undefined);

    const idleIndex = rowsOf(tree).findIndex((row) =>
        findFirst(
            row,
            (node) => isSessionButton(node) && (node.props.label || "").startsWith("Idle job")
        )
    );
    assert.ok(idleIndex >= 0);
    const idleVersionBefore = findVirtualList(tree).props.rowVersions[idleIndex];
    tree = hoverSession(env, tree, "Idle job");
    assert.equal(actionsOf(sessionRowRoot(tree, "Idle job")).props.w, 60);
    assert.equal(findFirst(sessionRowRoot(tree, "Idle job"), (node) => node.type === "tooltip").props.open, false);
    await flush(20);
    tree = env.renderSidebar();
    const idleVersionHovered = findVirtualList(tree).props.rowVersions[idleIndex];
    assert.notEqual(idleVersionHovered, idleVersionBefore);
    assert.equal(findFirst(sessionRowRoot(tree, "Idle job"), (node) => node.type === "tooltip").props.open, true);

    const buildsBeforeIdleLeave = env.memoBuilds;
    tree = hoverSession(env, tree, "Idle job", false);
    assert.ok(env.memoBuilds > buildsBeforeIdleLeave);
    assert.equal(findVirtualList(tree).props.rowVersions[idleIndex], idleVersionBefore);
    assert.deepEqual(env.taskErrors, []);
});

test("keeps badges and actions stable across hover, pin, and running states", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({
                id: "inbox-idle",
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-app",
                title: "Inbox idle",
                updated: 100,
            }),
            makeSession({
                id: "proj-idle",
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-app",
                title: "Project idle",
                updated: 90,
            }),
            makeSession({
                id: "pinned-idle",
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-app",
                title: "Pinned idle",
                updated: 80,
            }),
            makeSession({
                id: "running-only",
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-app",
                title: "Running only",
                busy: true,
                status: "busy",
                updated: 70,
            }),
            makeSession({
                id: "pinned-running",
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-app",
                title: "Pinned running",
                busy: true,
                status: "busy",
                updated: 60,
            }),
        ],
        unreadSessions: {
            studio: [{ id: "inbox-idle", time: { idle: 100, viewed: 10 } }],
        },
        projects: {
            studio: [{ id: "p-app", name: "App", canonical: "/repo/app" }],
        },
        initialState: {
            groupByProject: true,
            latestFirst: true,
            pinnedSessions: {
                "studio\npinned-idle": true,
                "studio\npinned-running": true,
            },
        },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();

    const actionsOf = (root) =>
        findFirst(
            root,
            (node) =>
                node.type === "row" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":actions")
        );
    const staticLoaderOf = (root) =>
        findFirst(
            root,
            (node) =>
                node.type === "box" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":action")
        );
    const line1Of = (root) =>
        findFirst(
            root,
            (node) =>
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":line1")
        );
    const lastLine1Key = (root) => {
        const line1 = line1Of(root);
        assert.ok(line1);
        return line1.children[line1.children.length - 1].props.key;
    };
    const assertHoverActions = (root) => {
        const actions = actionsOf(root);
        assert.ok(actions);
        assert.equal(actions.props.w, 60);
        assert.equal(actions.props.h, 18);
        assert.equal(actions.props.gap, 2);
        assert.equal(actions.props.pin, undefined);
        assert.equal(actions.props.revealOnHover, undefined);
        assert.equal(actions.props.shrink, false);
        assert.equal(actions.children.length, 3);
        assert.equal(actions.children[0].props.key.endsWith(":new-session"), true);
        assert.equal(actions.children[1].props.key.endsWith(":pin"), true);
        assert.equal(actions.children[2].props.key.endsWith(":delete"), true);
        return actions;
    };

    // Unread inbox row keeps its server badge and has no right-side action slot when unhovered.
    let root = sessionRowRoot(tree, "Inbox idle");
    assert.equal(actionsOf(root), undefined);
    assert.ok(serverBadge(root));
    assert.equal(lastLine1Key(root), "session:studio:inbox-idle:server");
    assert.deepEqual(
        rowContainerFor(tree, "Inbox idle").children.map((node) => node.type),
        ["row", "row", "tooltip"]
    );
    assert.equal(staticLoaderOf(root), undefined);

    // Project-grouped row is indented and keeps its server badge when unhovered.
    root = sessionRowRoot(tree, "Project idle");
    assert.equal(actionsOf(root), undefined);
    assert.ok(serverBadge(root));
    assert.equal(lastLine1Key(root), "session:studio:proj-idle:server");
    assert.equal(rowContainerFor(tree, "Project idle").props.pl, 14);
    assert.equal(rowContainerFor(tree, "Inbox idle").props.pl, 6);

    // Pinned row shows the accent pin button in the right slot when unhovered.
    root = sessionRowRoot(tree, "Pinned idle");
    let actions = actionsOf(root);
    assert.ok(actions);
    assert.equal(actions.props.w, 18);
    assert.equal(actions.children.length, 1);
    assert.equal(actions.children[0].props.label, "Unpin Pinned idle");
    assert.equal(actions.children[0].props.help, "Unpin session");
    assert.equal(actions.children[0].children[0].props.name, "session-groups:pin");
    assert.equal(actions.children[0].children[0].props.color, "accent");
    assert.equal(staticLoaderOf(root), undefined);
    assert.ok(serverBadge(root));
    assert.equal(lastLine1Key(root), "session:studio:pinned-idle:server");

    // Running row shows the static loader in the right slot when unhovered.
    root = sessionRowRoot(tree, "Running only");
    actions = actionsOf(root);
    assert.ok(actions);
    assert.equal(actions.props.w, 18);
    let staticSlot = staticLoaderOf(root);
    assert.ok(staticSlot);
    assert.equal(staticSlot.props.key, "session:studio:running-only:action");
    assert.equal(staticSlot.props.w, 18);
    assert.equal(staticSlot.props.h, 18);
    assert.equal(staticSlot.children[0].type, "loader");
    assert.equal(staticSlot.children[0].props.help, "Running");
    assert.ok(serverBadge(root));
    assert.equal(lastLine1Key(root), "session:studio:running-only:server");

    // Pinned and running row shows both the accent pin and static loader cleanly without overlap.
    root = sessionRowRoot(tree, "Pinned running");
    actions = actionsOf(root);
    assert.ok(actions);
    assert.equal(actions.props.w, 38);
    assert.equal(actions.children.length, 2);
    assert.equal(actions.children[0].children[0].props.color, "accent");
    staticSlot = staticLoaderOf(root);
    assert.ok(staticSlot);
    assert.equal(staticSlot.children[0].type, "loader");
    assert.ok(serverBadge(root));
    assert.equal(lastLine1Key(root), "session:studio:pinned-running:server");

    // Hovering swaps the badge/spinner for the 3-button action bar with zero overlap, and delays tooltip.
    tree = hoverSession(env, tree, "Running only");
    root = sessionRowRoot(tree, "Running only");
    assertHoverActions(root);
    assert.equal(staticLoaderOf(root), undefined);
    assert.equal(serverBadge(root), undefined);
    assert.equal(findFirst(root, (node) => node.type === "tooltip").props.open, false);
    await flush(20);
    tree = env.renderSidebar();
    root = sessionRowRoot(tree, "Running only");
    assertHoverActions(root);
    assert.equal(serverBadge(root), undefined);
    assert.equal(findFirst(root, (node) => node.type === "tooltip").props.open, true);

    tree = hoverSession(env, tree, "Running only", false);
    root = sessionRowRoot(tree, "Running only");
    assert.ok(staticLoaderOf(root));
    assert.ok(serverBadge(root));
    assert.equal(findFirst(root, (node) => node.type === "tooltip").props.open, false);

    // Hovering an idle inbox row hides its server badge so actions never overlap it.
    tree = hoverSession(env, tree, "Inbox idle");
    await flush(20);
    tree = env.renderSidebar();
    root = sessionRowRoot(tree, "Inbox idle");
    assertHoverActions(root);
    assert.equal(serverBadge(root), undefined);
    tree = hoverSession(env, tree, "Inbox idle", false);
    assert.ok(serverBadge(sessionRowRoot(tree, "Inbox idle")));
    assert.deepEqual(env.taskErrors, []);
});

function actionsRowFor(tree, title) {
    const root = sessionRowRoot(tree, title);
    const row = findFirst(
        root,
        (node) =>
            node.type === "row" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":actions")
    );
    assert.ok(row, `actions row should exist for ${title}`);
    return { root, row };
}

function pinButtonFor(tree, title) {
    const { row } = actionsRowFor(tree, title);
    const pin = row.children.find(
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":pin")
    );
    assert.ok(pin, `pin button should exist for ${title}`);
    return pin;
}

test("pins a session from the hover button, persists it above unread and groups, and unpins it back", async () => {
    const config = {
        sessions: [
            makeSession({ id: "studio-pin", serverId: "studio", directory: "/repo/studio", title: "Studio pin", updated: 200 }),
            makeSession({ id: "cloud-group", serverId: "cloud", directory: "/repo/cloud", title: "Cloud grouped", updated: 100 }),
            makeSession({ id: "studio-group", serverId: "studio", directory: "/repo/studio", title: "Studio grouped", updated: 50 }),
            makeSession({ id: "cloud-unread", serverId: "cloud", directory: "/repo/cloud", title: "Cloud unread", updated: 500 }),
        ],
        routed: null,
        unreadSessions: {
            cloud: [{ id: "cloud-unread", time: { idle: 500, viewed: 100 } }],
        },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.ok(!sessionHasServerBadge(tree, "Studio pin"));
    assert.ok(sessionHasServerBadge(tree, "Cloud unread"));
    assert.equal(rowLabels(tree)[0], "Cloud unread — cloud · master — cloud");

    tree = hoverSession(env, tree, "Studio pin");
    const { root, row: actionsRow } = actionsRowFor(tree, "Studio pin");
    assert.equal(actionsRow.props.w, 60);
    assert.equal(actionsRow.props.gap, 2);
    assert.equal(actionsRow.props.pin, undefined);
    assert.equal(actionsRow.props.revealOnHover, undefined);
    assert.equal(actionsRow.props.shrink, false);
    assert.equal(actionsRow.children.length, 3);
    assert.equal(actionsRow.children[0].type, "box");
    assert.equal(actionsRow.children[0].props.key.endsWith(":new-session"), true);
    assert.equal(actionsRow.children[1].type, "box");
    assert.equal(actionsRow.children[1].props.key.endsWith(":pin"), true);
    assert.equal(actionsRow.children[2].type, "box");
    assert.equal(actionsRow.children[2].props.key.endsWith(":delete"), true);
    const pinButton = actionsRow.children[1];
    assert.equal(pinButton.props.role, "button");
    assert.equal(pinButton.props.w, 18);
    assert.equal(pinButton.props.h, 18);
    assert.equal(pinButton.props.focusable, true);
    assert.equal(pinButton.props.disabled, false);
    assert.equal(pinButton.props.hover, "surface-hover");
    assert.equal(pinButton.props.press, "surface-press");
    assert.equal(pinButton.props.revealOnHover, undefined);
    assert.equal(pinButton.props.label, "Pin Studio pin");
    assert.equal(pinButton.props.help, "Pin session");
    const pinIcon = findFirst(pinButton, (node) => node.type === "icon");
    assert.ok(pinIcon);
    assert.equal(pinIcon.props.name, "session-groups:pin");
    assert.equal(pinIcon.props.color, "icon-weak");
    assert.equal(pinIcon.props.size, 12);
    const deleteButton = actionsRow.children[2];
    assert.ok(deleteButton);
    assert.equal(findFirst(root, (node) => node.type === "icon" && node.props.name === "session-groups:trash"), deleteButton.children[0]);
    const sessionButton = findFirst(root, isSessionButton);
    assert.ok(sessionButton);
    assert.equal(findFirst(sessionButton, (node) => node.props && typeof node.props.key === "string" && node.props.key.endsWith(":pin")), undefined);
    assert.equal(findFirst(sessionButton, (node) => node.props && typeof node.props.key === "string" && node.props.key.endsWith(":delete")), undefined);

    pinButton.props.onPress();
    tree = hoverSession(env, tree, "Studio pin", false);
    assert.deepEqual(env.storeValue.pinnedSessions, { "studio\nstudio-pin": true });
    tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.deepEqual(labels, [
        "Pinned",
        "Studio pin — studio · master — studio — pinned",
        "Unread",
        "Cloud unread — cloud · master — cloud",
        "cloud, 1 session",
        "Cloud grouped — cloud · master — cloud",
        "studio, 1 session",
        "Studio grouped — studio · master — studio",
    ]);
    assert.ok(sessionHasServerBadge(tree, "Studio pin"));
    assert.ok(
        findFirst(
            sessionRowRoot(tree, "Studio pin"),
            (node) =>
                isSessionButton(node) &&
                node.props.label === "Studio pin — studio · master — studio — pinned"
        )
    );

    const { row: pinnedActions } = actionsRowFor(tree, "Studio pin");
    assert.equal(pinnedActions.props.w, 18);
    assert.equal(pinnedActions.children.length, 1);
    const pinnedButton = pinButtonFor(tree, "Studio pin");
    assert.equal(pinnedButton.props.revealOnHover, undefined);
    assert.equal(pinnedButton.props.label, "Unpin Studio pin");
    assert.equal(pinnedButton.props.help, "Unpin session");
    const pinnedIcon = findFirst(pinnedButton, (node) => node.type === "icon");
    assert.equal(pinnedIcon.props.name, "session-groups:pin");
    assert.equal(pinnedIcon.props.color, "accent");

    // Routed pinned sessions stay pinned at the top and are not duplicated into their group.
    config.routed = { id: "studio-pin", serverId: "studio" };
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "Pinned");
    assert.equal(labels[1], "Studio pin — studio · master — studio — pinned");
    assert.ok(labels.includes("studio, 1 session"));
    assert.equal(labels.filter((label) => label.startsWith("Studio pin")).length, 1);
    const pinnedRow = findFirst(
        sessionRowRoot(tree, "Studio pin"),
        (node) =>
            node.type === "col" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":row")
    );
    assert.equal(pinnedRow.props.selected, true);

    pinButtonFor(tree, "Studio pin").props.onPress();
    assert.deepEqual(env.storeValue.pinnedSessions, {});
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "Cloud unread — cloud · master — cloud");
    assert.ok(labels.includes("studio, 2 sessions"));
    assert.ok(labels.includes("Studio pin — studio · master — studio"));
    assert.ok(labels.indexOf("studio, 2 sessions") < labels.indexOf("Studio pin — studio · master — studio"));
    assert.ok(!labels.some((label) => label.includes("pinned")));
    assert.ok(!sessionHasServerBadge(tree, "Studio pin"));
    tree = hoverSession(env, tree, "Studio pin");
    const unpinnedButton = pinButtonFor(tree, "Studio pin");
    assert.equal(unpinnedButton.props.revealOnHover, undefined);
    assert.equal(unpinnedButton.props.label, "Pin Studio pin");
    assert.equal(unpinnedButton.props.help, "Pin session");
    assert.equal(findFirst(unpinnedButton, (node) => node.type === "icon").props.color, "icon-weak");
    assert.deepEqual(env.taskErrors, []);
});

test("keeps pinned sessions above project groups", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({ id: "proj-pin", serverId: "studio", directory: "/repo/app", projectId: "p-app", title: "Project pin", updated: 20 }),
            makeSession({ id: "proj-other", serverId: "studio", directory: "/repo/app", projectId: "p-app", title: "Project other", updated: 10 }),
        ],
        projects: { studio: [{ id: "p-app", name: "App", canonical: "/repo/app" }] },
        initialState: {
            groupByProject: true,
            latestFirst: true,
            pinnedSessions: { "studio\nproj-pin": true },
        },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.equal(labels[0], "Project pin — app · master — studio — pinned");
    assert.equal(labels[1], "App, 1 session");
    assert.equal(labels[2], "Project other — app · master — studio");
    pinButtonFor(tree, "Project pin").props.onPress();
    tree = env.renderSidebar();
    labels = rowLabels(tree);
    assert.equal(labels[0], "App, 2 sessions");
    assert.equal(labels[1], "Project pin — app · master — studio");
    assert.equal(labels[2], "Project other — app · master — studio");
    assert.deepEqual(env.storeValue.pinnedSessions, {});
    assert.deepEqual(env.taskErrors, []);
});

test("pins and unpins a session from the session context menu", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({ id: "ctx-pin", serverId: "studio", directory: "/repo/app", title: "Menu pin", updated: 20 }),
            makeSession({ id: "ctx-other", serverId: "studio", directory: "/repo/app", title: "Menu other", updated: 10 }),
        ],
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();
    let frame = frameOfRow(sessionRowRoot(tree, "Menu pin"));
    env.menuPicks.push("toggle-pin");
    await frame.props.onContextMenu({ x: 2, y: 3 });
    let menu = env.menuCalls[env.menuCalls.length - 1];
    let pinItem = menu.items.find((item) => item.id === "toggle-pin");
    assert.ok(pinItem);
    assert.equal(pinItem.title, "Pin session");
    assert.deepEqual(env.storeValue.pinnedSessions, { "studio\nctx-pin": true });
    tree = env.renderSidebar();
    assert.equal(rowLabels(tree)[0], "Menu pin — app · master — studio — pinned");
    assert.equal(rowLabels(tree).filter((label) => label.startsWith("Menu pin")).length, 1);

    frame = frameOfRow(sessionRowRoot(tree, "Menu pin"));
    env.menuPicks.push("toggle-pin");
    await frame.props.onContextMenu({ x: 2, y: 3 });
    menu = env.menuCalls[env.menuCalls.length - 1];
    pinItem = menu.items.find((item) => item.id === "toggle-pin");
    assert.ok(pinItem);
    assert.equal(pinItem.title, "Unpin session");
    assert.deepEqual(env.storeValue.pinnedSessions, {});
    tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.ok(labels.includes("studio, 2 sessions"));
    assert.ok(labels.indexOf("studio, 2 sessions") < labels.indexOf("Menu pin — app · master — studio"));
    assert.ok(!labels.some((label) => label.includes("pinned")));
    assert.deepEqual(env.taskErrors, []);
});

test("unpins deleted sessions from the delete button and session.deleted events", async () => {
    let deleteCalls = 0;
    const config = {
        sessions: [
            makeSession({ id: "btn-del", serverId: "studio", directory: "/repo/app", title: "Pinned delete", updated: 20 }),
            makeSession({ id: "evt-del", serverId: "cloud", directory: "/repo/cloud", title: "Event pinned delete", updated: 10 }),
        ],
        initialState: {
            latestFirst: true,
            pinnedSessions: {
                "studio\nbtn-del": true,
                "cloud\nevt-del": true,
            },
        },
        requestAsync: (method, requestPath) => {
            if (method === "DELETE") {
                deleteCalls += 1;
                return { ok: true, status: 204 };
            }
            if (requestPath.startsWith("/api/session")) return { ok: true, status: 200, json: { data: [] } };
            if (requestPath === "/api/vcs") {
                return { ok: true, status: 200, json: { data: { provider: "git", branch: { current: "main" } } } };
            }
            return { ok: true, status: 200, json: [] };
        },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();
    assert.deepEqual(env.storeValue.pinnedSessions, {
        "studio\nbtn-del": true,
        "cloud\nevt-del": true,
    });
    tree = hoverSession(env, tree, "Pinned delete");
    env.dialogPicks.push(true);
    await deleteButtonFor(tree, "Pinned delete").props.onPress();
    assert.equal(deleteCalls, 1);
    assert.deepEqual(env.storeValue.pinnedSessions, { "cloud\nevt-del": true });
    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Pinned delete")));

    const deletedEvent = env.events.find((entry) => entry.prefix === "session.deleted");
    assert.ok(deletedEvent);
    deletedEvent.callback({ serverId: "cloud", data: { sessionID: "evt-del" } });
    assert.deepEqual(env.storeValue.pinnedSessions, {});
    tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.ok(labels.indexOf("cloud, 1 session") >= 0, labels.join(" | "));
    assert.ok(labels.indexOf("Event pinned delete — cloud · main — cloud") > labels.indexOf("cloud, 1 session"), labels.join(" | "));
    assert.ok(!labels.some((label) => label.endsWith(" — pinned")));
    assert.ok(!sessionHasServerBadge(tree, "Event pinned delete"));
    assert.deepEqual(env.taskErrors, []);
});

test("renders rich session hover tooltips with metadata and plugin-qualified icons", async () => {
    const NOW = 1_000_000_000_000;
    const sessions = [
        makeSession({
            id: "rich",
            serverId: "studio",
            directory: "/repo/app",
            projectId: "p-app",
            title: "Rich tooltip",
            updated: NOW - 5 * 60_000,
            status: "waiting-permission",
        }),
        makeSession({
            id: "idle",
            serverId: "cloud",
            directory: "/repo/cloud-app",
            projectId: "",
            title: "Idle tooltip",
            updated: NOW - 3 * 86_400_000,
            status: "idle",
        }),
    ];
    const env = loadPlugin({
        sessions,
        servers: [
            { key: "cloud", name: "Cloud Box", label: "SSH", state: "ready" },
            { key: "studio", name: "Studio Box", state: "ready" },
        ],
        projects: {
            studio: [{ id: "p-app", name: "Pretty App", canonical: "/repo/app" }],
        },
        now: NOW,
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();

    const triggerOf = (root) => {
        const trigger = findFirst(
            root,
            (node) =>
                node.type === "col" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":row")
        );
        assert.ok(trigger, "session hover trigger col should exist");
        return trigger;
    };
    const keyed = (root, key) =>
        findFirst(root, (node) => node.props && node.props.key === key);

    const initialRoot = sessionRowRoot(tree, "Rich tooltip");
    assert.equal(initialRoot.type, "frame");
    assert.equal(initialRoot.props.key, "session:studio:rich:frame");
    assert.equal(initialRoot.props.w, "full");
    assert.equal(initialRoot.props.minW, 0);
    const initialRow = initialRoot.children[0];
    assert.equal(initialRow.type, "col");
    assert.equal(initialRow.props.key, "session:studio:rich:row");
    assert.equal(initialRow.props.w, "full");
    assert.equal(initialRow.props.minW, 0);
    assert.equal(initialRow.children.length, 3);
    const initialTop = initialRow.children[0];
    assert.equal(initialTop.type, "row");
    assert.equal(initialTop.props.key, "session:studio:rich:top");
    const initialButton = initialTop.children[0];
    assert.equal(initialButton.type, "row");
    assert.equal(initialButton.props.key, "session:studio:rich");
    assert.equal(initialButton.props.grow, 1);
    assert.equal(initialButton.props.shrink, true);
    assert.equal(initialButton.props.minW, 0);
    assert.equal(keyed(initialRoot, "session:studio:rich:actions"), undefined);
    const initialTooltip = initialRow.children[2];
    assert.equal(initialTooltip.type, "tooltip");
    assert.equal(initialTooltip.props.key, "session:studio:rich:tip");
    assert.equal(initialTooltip.props.open, false);

    // Hovering lazily resolves the canonical project name for the tooltip.
    triggerOf(sessionRowRoot(tree, "Rich tooltip")).props.onHover({ entered: true });
    tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();

    const targetRoot = sessionRowRoot(tree, "Rich tooltip");
    assert.equal(targetRoot.type, "frame");
    assert.equal(targetRoot.props.key, "session:studio:rich:frame");
    assert.equal(targetRoot.props.w, "full");
    assert.equal(targetRoot.props.minW, 0);
    const targetRow = targetRoot.children[0];
    assert.equal(targetRow.type, "col");
    assert.equal(targetRow.props.key, "session:studio:rich:row");
    assert.equal(targetRow.props.w, "full");
    assert.equal(targetRow.props.minW, 0);
    assert.equal(targetRow.children.length, 3);
    const targetTop = targetRow.children[0];
    assert.equal(targetTop.type, "row");
    assert.equal(targetTop.props.key, "session:studio:rich:top");
    assert.equal(targetTop.children.length, 2);
    const targetButton = targetTop.children[0];
    assert.equal(targetButton.type, "row");
    assert.equal(targetButton.props.grow, 1);
    assert.equal(targetButton.props.shrink, true);
    assert.equal(targetButton.props.minW, 0);
    const targetActions = targetTop.children[1];
    assert.equal(targetActions.props.w, 60);
    assert.equal(targetActions.props.h, 18);
    assert.equal(targetActions.props.pin, undefined);
    assert.equal(targetActions.props.revealOnHover, undefined);
    assert.equal(targetActions.props.shrink, false);
    assert.equal(targetActions.children.length, 3);
    assert.equal(targetActions.children[0].props.key.endsWith(":new-session"), true);
    assert.equal(targetActions.children[0].props.w, 18);
    assert.equal(targetActions.children[0].props.h, 18);
    assert.equal(targetActions.children[0].props.shrink, undefined);
    assert.equal(targetActions.children[0].props.revealOnHover, undefined);
    assert.equal(targetActions.children[0].children[0].props.shrink, undefined);
    assert.equal(targetActions.children[1].props.w, 18);
    assert.equal(targetActions.children[1].props.h, 18);
    assert.equal(targetActions.children[1].props.shrink, undefined);
    assert.equal(targetActions.children[1].props.revealOnHover, undefined);
    assert.equal(targetActions.children[1].children[0].props.shrink, undefined);
    assert.equal(targetActions.children[2].props.w, 18);
    assert.equal(targetActions.children[2].props.h, 18);
    assert.equal(targetActions.children[2].props.shrink, undefined);
    assert.equal(targetActions.children[2].props.ml, 2);
    assert.equal(targetActions.children[2].props.hover, "status-danger-bg");
    const targetRowTitle = findFirst(
        targetButton,
        (node) => node.type === "text" && node.props.key === "session:studio:rich:title"
    );
    assert.equal(targetRowTitle.props.grow, 1);
    assert.equal(targetRowTitle.props.shrink, true);
    assert.equal(targetRowTitle.props.minW, 0);
    assert.equal(targetRowTitle.props.noWrap, true);
    assert.equal(targetRowTitle.props.truncate, true);
    const targetLine1 = findFirst(
        targetButton,
        (node) => node.props && node.props.key === "session:studio:rich:line1"
    );
    assert.equal(targetLine1.props.w, "full");
    assert.equal(targetLine1.props.minW, 0);
    // Line 2 spans the full row width outside topRow so relative age never shifts on hover.
    const targetLine2 = targetRow.children[1];
    assert.equal(targetLine2.props.key, "session:studio:rich:line2");
    assert.equal(targetLine2.props.w, "full");
    assert.equal(targetLine2.props.minW, 0);
    const targetBranch = findFirst(
        targetLine2,
        (node) => node.props && node.props.key === "session:studio:rich:branch"
    );
    assert.equal(targetBranch.props.shrink, true);
    assert.equal(targetBranch.props.minW, 0);
    assert.equal(targetBranch.props.grow, 1);
    const targetWorktree = findFirst(
        targetLine2,
        (node) => node.props && node.props.key === "session:studio:rich:worktree"
    );
    assert.equal(targetWorktree.props.shrink, true);
    assert.equal(targetWorktree.props.minW, 0);
    assert.equal(targetWorktree.props.maxW, 96);
    const targetTooltip = targetRow.children[2];
    assert.equal(targetTooltip.type, "tooltip");
    assert.equal(targetTooltip.props.key, "session:studio:rich:tip");
    assert.deepEqual(targetTooltip.props.pin, { top: 0, right: 0, bottom: 0 });
    assert.equal(targetTooltip.props.w, 0);
    assert.equal(targetTooltip.props.side, "right");
    assert.equal(targetTooltip.props.align, "start");
    assert.equal(targetTooltip.props.gap, 8);
    assert.equal(targetTooltip.props.open, true);
    assert.equal(targetTooltip.children.length, 2);
    assert.equal(targetTooltip.children[0].type, "box");
    assert.equal(targetTooltip.children[0].props.key, "session:studio:rich:tip-anchor");
    assert.equal(targetTooltip.children[0].props.w, 0);
    assert.equal(targetTooltip.children[0].props.h, "full");
    const content = targetTooltip.children[1];
    assert.equal(content.type, "col");
    assert.equal(content.props.key, "session:studio:rich:tip-card");
    assert.equal(content.props.w, 260);
    assert.equal(content.props.gap, 6);
    assert.equal(content.props.pad, 6);
    assert.equal(content.props.fill, undefined);
    assert.equal(content.props.bg, undefined);
    assert.equal(content.props.border, undefined);

    const header = content.children[0];
    assert.equal(header.props.key, "session:studio:rich:tip-header");
    const title = findFirst(
        header,
        (node) => node.type === "text" && node.props.key === "session:studio:rich:tip-title"
    );
    assert.ok(title);
    assert.equal(title.props.content, "Rich tooltip");
    assert.equal(title.props.size, 13);
    assert.equal(title.props.weight, "medium");
    assert.equal(title.props.color, "text-strong");
    assert.equal(title.props.wrap, true);
    assert.equal(title.props.maxLines, 3);
    assert.equal(title.props.minW, 0);
    assert.equal(title.props.noWrap, undefined);
    assert.equal(title.props.truncate, undefined);
    assert.equal(title.props.grow, 1);
    assert.equal(title.props.shrink, true);
    const age = findFirst(
        header,
        (node) => node.type === "text" && node.props.key === "session:studio:rich:tip-age"
    );
    assert.ok(age);
    assert.equal(age.props.content, "5m");
    assert.equal(age.props.size, 11);
    assert.equal(age.props.color, "text-faint");
    assert.equal(age.props.noWrap, true);
    assert.equal(age.props.shrink, false);

    const divider = content.children[1];
    assert.equal(divider.type, "divider");
    assert.equal(divider.props.key, "session:studio:rich:tip-div");
    assert.equal(divider.props.w, "full");
    assert.equal(divider.props.color, "border-weak");

    const meta = content.children[2];
    assert.equal(meta.type, "col");
    assert.equal(meta.props.key, "session:studio:rich:tip-meta");
    assert.equal(meta.props.w, "full");
    assert.equal(meta.props.gap, 6);

    const assertIconRow = (key, iconName, iconColor, text) => {
        const row = meta.children.find((node) => node.props && node.props.key === key);
        assert.ok(row, `metadata row ${key} should exist`);
        assert.equal(row.type, "row");
        assert.equal(row.props.w, "full");
        assert.equal(row.props.gap, 8);
        assert.equal(row.props.align, "center");
        const icon = row.children[0];
        assert.equal(icon.type, "icon");
        assert.equal(icon.props.name, iconName);
        assert.equal(icon.props.size, 13);
        assert.equal(icon.props.color, iconColor);
        assert.equal(icon.props.shrink, true);
        const textNode = row.children[1];
        assert.equal(textNode.type, "text");
        assert.equal(textNode.props.content, text);
        assert.equal(textNode.props.size, 12);
        assert.equal(textNode.props.color, "text-weak");
        assert.equal(textNode.props.noWrap, true);
        assert.equal(textNode.props.truncate, true);
        assert.equal(textNode.props.grow, 1);
        assert.equal(textNode.props.shrink, true);
    };

    assertIconRow(
        "session:studio:rich:tip-project",
        "session-groups:folder",
        "icon-weak",
        "Pretty App"
    );
    assertIconRow(
        "session:studio:rich:tip-server",
        "session-groups:server",
        "status-info",
        "Studio Box"
    );
    assertIconRow("session:studio:rich:tip-worktree", "session-groups:worktree", "icon-weak", "app");
    assertIconRow("session:studio:rich:tip-branch", "session-groups:branch", "icon-weak", "master");

    const statusRow = meta.children.find(
        (node) => node.props && node.props.key === "session:studio:rich:tip-status"
    );
    assert.ok(statusRow);
    const statusIcon = findFirst(
        statusRow,
        (node) => node.type === "icon" && node.props.key === "session:studio:rich:tip-status-icon"
    );
    assert.ok(statusIcon);
    assert.equal(statusIcon.props.name, "session-groups:permission");
    assert.equal(statusIcon.props.size, 13);
    assert.equal(statusIcon.props.color, "status-warning");
    assert.equal(statusIcon.props.role, "status");
    assert.equal(statusIcon.props.label, "waiting for permission");
    assert.equal(statusIcon.props.help, "waiting for permission");
    assert.equal(statusIcon.props.shrink, true);
    assert.equal(
        findFirst(
            statusRow,
            (node) => node.type === "box" && node.props.key === "session:studio:rich:tip-status-dot"
        ),
        undefined
    );
    const statusText = findFirst(
        statusRow,
        (node) => node.type === "text" && node.props.key === "session:studio:rich:tip-status-text"
    );
    assert.ok(statusText);
    assert.equal(statusText.props.content, "waiting for permission");
    assert.equal(statusText.props.size, 12);
    assert.equal(statusText.props.color, "text-weak");
    assert.equal(statusText.props.noWrap, true);
    assert.equal(statusText.props.truncate, true);
    assert.equal(statusText.props.grow, 1);
    assert.equal(statusText.props.shrink, true);

    const icons = findAll(content, (node) => node.type === "icon");
    assert.equal(icons.length, 5);
    for (const icon of icons) {
        assert.ok(icon.props.name.startsWith("session-groups:"));
    }

    const tooltips = rowsOf(tree).flatMap((row) =>
        findAll(row, (node) => node.type === "tooltip")
    );
    assert.equal(tooltips.length, 2);
    const tooltipKeys = tooltips.map((node) => node.props.key);
    assert.equal(new Set(tooltipKeys).size, tooltipKeys.length);
    assert.ok(tooltipKeys.includes("session:studio:rich:tip"));
    assert.ok(tooltipKeys.includes("session:cloud:idle:tip"));

    const idleRoot = sessionRowRoot(tree, "Idle tooltip");
    assert.equal(idleRoot.type, "frame");
    const idleTooltip = findFirst(idleRoot, (node) => node.type === "tooltip");
    assert.equal(idleTooltip.props.open, false);
    const idleContent = idleTooltip.children[1];
    const idleMeta = idleContent.children[2];
    const idleProjectRow = idleMeta.children.find(
        (node) => node.props && node.props.key === "session:cloud:idle:tip-project"
    );
    assert.ok(idleProjectRow);
    assert.equal(
        findFirst(idleProjectRow, (node) => node.type === "text").props.content,
        "cloud-app"
    );
    assert.equal(
        keyed(idleRoot, "session:cloud:idle:tip-worktree"),
        undefined,
        "worktree row should be omitted when it matches the project label"
    );
    assert.equal(
        keyed(idleRoot, "session:cloud:idle:tip-status"),
        undefined,
        "status row should be omitted for idle sessions"
    );
    const idleServerRow = idleMeta.children.find(
        (node) => node.props && node.props.key === "session:cloud:idle:tip-server"
    );
    assert.equal(findFirst(idleServerRow, (node) => node.type === "text").props.content, "Cloud Box");
    const idleAge = keyed(idleRoot, "session:cloud:idle:tip-age");
    assert.ok(idleAge);
    assert.equal(idleAge.props.content, "3d");
    assert.deepEqual(env.taskErrors, []);
});

test("omits duplicate plain-text help on inner session buttons while keeping labels and action helps", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({
                id: "plain",
                serverId: "studio",
                title: "Plain row",
                status: "error",
                updated: 10,
            }),
        ],
        now: 20,
    });
    await env.renderLayoutProbe();
    await flush(10);
    let tree = env.renderSidebar();
    const rows = sessionRows(tree);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].props.help, undefined);
    assert.equal(typeof rows[0].props.label, "string");
    assert.match(rows[0].props.label, /^Plain row — /);
    assert.match(rows[0].props.label, /error/);

    tree = hoverSession(env, tree, "Plain row");
    const root = sessionRowRoot(tree, "Plain row");
    const pin = findFirst(
        root,
        (node) => node.props && node.props.key === "session:studio:plain:pin"
    );
    assert.equal(pin.props.help, "Pin session");
    const del = findFirst(
        root,
        (node) => node.props && node.props.key === "session:studio:plain:delete"
    );
    assert.equal(del.props.help, "Delete session");
    const status = findFirst(root, (node) => node.props && node.props.role === "status");
    assert.equal(status.props.help, "error");
    assert.deepEqual(env.taskErrors, []);
});

test("hovering a session row in server-grouped mode lazily resolves its canonical project name", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({
                id: "lazy",
                serverId: "studio",
                directory: "/repo/lazy-app",
                projectId: "p-lazy",
                title: "Lazy project",
                updated: 100,
            }),
        ],
        projects: {
            studio: [{ id: "p-lazy", name: "Canonical Repo", canonical: "/repo/lazy-app" }],
        },
        now: 200_000,
    });
    const projectCalls = () =>
        env.requests.filter((request) => request.path === "/api/project").length;
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.equal(projectCalls(), 0);

    const triggerOf = (root) => {
        const trigger = findFirst(
            root,
            (node) =>
                node.type === "col" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":row")
        );
        assert.ok(trigger);
        return trigger;
    };
    const metaOf = (root) => {
        const tip = findFirst(root, (node) => node.type === "tooltip");
        return tip.children[1].children[2];
    };

    let meta = metaOf(sessionRowRoot(tree, "Lazy project"));
    let projectRow = meta.children.find(
        (node) => node.props && node.props.key === "session:studio:lazy:tip-project"
    );
    assert.ok(projectRow);
    assert.equal(
        findFirst(projectRow, (node) => node.type === "text").props.content,
        "lazy-app"
    );
    assert.equal(
        meta.children.some(
            (node) => node.props && node.props.key === "session:studio:lazy:tip-worktree"
        ),
        false
    );

    triggerOf(sessionRowRoot(tree, "Lazy project")).props.onHover({ entered: true });
    tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();
    assert.equal(projectCalls(), 1);

    meta = metaOf(sessionRowRoot(tree, "Lazy project"));
    projectRow = meta.children.find(
        (node) => node.props && node.props.key === "session:studio:lazy:tip-project"
    );
    assert.equal(
        findFirst(projectRow, (node) => node.type === "text").props.content,
        "Canonical Repo"
    );
    const worktreeRow = meta.children.find(
        (node) => node.props && node.props.key === "session:studio:lazy:tip-worktree"
    );
    assert.ok(worktreeRow);
    assert.equal(
        findFirst(worktreeRow, (node) => node.type === "text").props.content,
        "lazy-app"
    );

    const hoveredTip = findFirst(
        sessionRowRoot(tree, "Lazy project"),
        (node) => node.type === "tooltip"
    );
    assert.equal(hoveredTip.props.open, true);

    triggerOf(sessionRowRoot(tree, "Lazy project")).props.onHover({ entered: false });
    tree = env.renderSidebar();
    assert.ok(tree);
    const unhoveredTip = findFirst(
        sessionRowRoot(tree, "Lazy project"),
        (node) => node.type === "tooltip"
    );
    assert.equal(unhoveredTip.props.open, false);
    assert.equal(projectCalls(), 1);
    assert.deepEqual(env.taskErrors, []);
});

test("header mode toggle, active filter, and contextual menu items work", async () => {
    const sessions = [
        makeSession({ id: "one", serverId: "studio", directory: "/repo/app", title: "One", updated: 10 }),
        makeSession({ id: "two", serverId: "cloud", directory: "/repo/cloud", title: "Two", updated: 20 }),
    ];
    const env = loadPlugin({
        sessions,
        initialState: { collapsedServers: { studio: true }, serverOrder: ["cloud"] },
        routed: { serverId: "studio", id: "one" },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    const buttonByKey = (currentTree, key) =>
        findFirst(
            currentTree,
            (node) => node.type === "icon-button" && node.props.key === key
        );

    let modeButton = buttonByKey(tree, "session-groups-group-mode");
    assert.equal(modeButton.props.icon, "session-groups:server");
    assert.equal(modeButton.props.label, "Grouped by server");
    assert.equal(modeButton.props.help, "Grouped by server — click to group by project");
    assert.equal(modeButton.props.pressed, undefined);
    assert.equal(modeButton.props.color, "icon-weak");
    assert.equal(buttonByKey(tree, "session-groups-filter"), undefined);

    modeButton.props.onPress();
    assert.equal(env.storeValue.groupByProject, true);
    tree = env.renderSidebar();
    modeButton = buttonByKey(tree, "session-groups-group-mode");
    assert.equal(modeButton.props.icon, "session-groups:folder");
    assert.equal(modeButton.props.label, "Grouped by project");
    assert.equal(modeButton.props.help, "Grouped by project — click to group by server");
    assert.equal(modeButton.props.pressed, undefined);
    assert.equal(modeButton.props.color, "icon-weak");
    modeButton.props.onPress();
    assert.equal(env.storeValue.groupByProject, false);
    tree = env.renderSidebar();

    env.runCommand("toggle-active-only");
    assert.equal(env.storeValue.activeOnly, true);
    tree = env.renderSidebar();
    const filterButton = buttonByKey(tree, "session-groups-filter");
    assert.ok(filterButton);
    assert.equal(filterButton.props.icon, "session-groups:filter");
    assert.equal(filterButton.props.pressed, true);
    assert.equal(filterButton.props.color, "accent");
    assert.equal(
        filterButton.props.help,
        "Showing active & unread only — click to show all"
    );
    filterButton.props.onPress();
    assert.equal(env.storeValue.activeOnly, false);
    tree = env.renderSidebar();
    assert.equal(buttonByKey(tree, "session-groups-filter"), undefined);

    env.menuPicks.push(null);
    await buttonByKey(tree, "session-groups-menu").props.onPress();
    let menu = env.menuCalls[env.menuCalls.length - 1];
    assert.deepEqual(
        menu.items.map((item) => (item.kind === "separator" ? "separator" : item.id)),
        [
            "group-by-server",
            "group-by-project",
            "separator",
            "latest-first",
            "group-sort",
            "active-only",
            "separator",
            "collapse-all",
            "expand-all",
            "reset-order",
            "reveal-active",
        ]
    );

    env.menuPicks.push("reset-order");
    await buttonByKey(tree, "session-groups-menu").props.onPress();
    assert.deepEqual(env.storeValue.serverOrder, []);
    tree = env.renderSidebar();

    env.menuPicks.push("reveal-active");
    await buttonByKey(tree, "session-groups-menu").props.onPress();
    assert.equal(env.storeValue.collapsedServers.studio, undefined);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("One —")));
    const activeIndex = rowsOf(tree).findIndex((row) =>
        findFirst(row, (node) => isSessionButton(node) && node.props.label.startsWith("One"))
    );
    assert.ok(activeIndex >= 0);
    assert.equal(findVirtualList(tree).props.scrollToIndex, activeIndex);

    env.menuPicks.push("group-by-project");
    await buttonByKey(tree, "session-groups-menu").props.onPress();
    assert.equal(env.storeValue.groupByProject, true);
    tree = env.renderSidebar();
    env.menuPicks.push("group-by-server");
    await buttonByKey(tree, "session-groups-menu").props.onPress();
    assert.equal(env.storeValue.groupByProject, false);
    assert.deepEqual(env.taskErrors, []);
});

test("promotes attention rows into sections and anchors clicked unread rows", async () => {
    const sessions = [
        makeSession({
            id: "perm",
            serverId: "studio",
            directory: "/repo/app",
            title: "Needs permission",
            status: "waiting-permission",
            updated: 40,
        }),
        makeSession({
            id: "unread",
            serverId: "studio",
            directory: "/repo/app",
            title: "Unread item",
            updated: 30,
        }),
        makeSession({
            id: "idle",
            serverId: "studio",
            directory: "/repo/app",
            title: "Idle item",
            updated: 20,
        }),
    ];
    const config = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        unreadSessions: {
            studio: [{ id: "unread", time: { idle: 30, viewed: 10 } }],
        },
        routed: null,
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let labels = rowLabels(tree);
    assert.deepEqual(labels, [
        "Needs input",
        "Needs permission — app · master — waiting for permission — studio",
        "Unread",
        "Unread item — app · master — studio",
        "studio, 1 session",
        "Idle item — app · master — studio",
    ]);
    const permissionRow = sessionRows(tree).find((row) =>
        row.props.label.startsWith("Needs permission")
    );
    assert.ok(serverBadge(permissionRow));
    const permissionIcon = findFirst(
        permissionRow,
        (node) => node.props && node.props.role === "status"
    );
    assert.equal(permissionIcon.type, "icon");
    assert.equal(permissionIcon.props.name, "session-groups:permission");
    assert.equal(permissionIcon.props.size, 12);
    assert.equal(permissionIcon.props.color, "status-warning");
    assert.ok(serverBadge(sessionRows(tree).find((row) => row.props.label.startsWith("Unread item"))));

    const unreadButton = sessionRows(tree).find((row) =>
        row.props.label.startsWith("Unread item")
    );
    unreadButton.props.onPress();
    assert.deepEqual(env.opened, [{ server: "studio", sessionId: "unread", focus: true }]);
    config.routed = { serverId: "studio", id: "unread" };
    tree = env.renderSidebar();
    const anchoredRoot = sessionRowRoot(tree, "Unread item");
    const anchoredRow = rowContainerFor(tree, "Unread item");
    assert.equal(anchoredRow.props.selected, true);
    assert.equal(
        findFirst(
            anchoredRoot,
            (node) =>
                node.type === "box" &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":unread")
        ),
        undefined
    );
    let rows = rowsOf(tree);
    const anchoredIndex = rows.findIndex((row) =>
        findFirst(row, (node) => isSessionButton(node) && node.props.label.startsWith("Unread item"))
    );
    const dividerIndex = rows.findIndex((row) => row.type === "divider");
    assert.ok(anchoredIndex >= 0 && anchoredIndex < dividerIndex);
    assert.ok(rowLabels(tree).includes("studio, 1 session"));

    // Routing to a different session clears the anchor.
    config.routed = { serverId: "studio", id: "idle" };
    tree = env.renderSidebar();
    assert.ok(
        findFirst(
            sessionRowRoot(tree, "Unread item"),
            (node) =>
                node.type === "box" &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":unread")
        )
    );
    // Routing back externally without a click now returns the session to its group.
    config.routed = { serverId: "studio", id: "unread" };
    tree = env.renderSidebar();
    rows = rowsOf(tree);
    const unreadIndex = rows.findIndex((row) =>
        findFirst(row, (node) => isSessionButton(node) && node.props.label.startsWith("Unread item"))
    );
    const groupIndex = rows.findIndex((row) => row.type === "drop-zone");
    assert.ok(groupIndex >= 0 && unreadIndex > groupIndex);
    assert.ok(rowLabels(tree).includes("studio, 2 sessions"));
    assert.deepEqual(env.taskErrors, []);
});

test("renders filtered, connecting, and empty states with recovery actions", async () => {
    const sessions = [
        makeSession({
            id: "idle",
            serverId: "studio",
            directory: "/repo/app",
            title: "Idle",
            updated: 10,
        }),
    ];
    const env = loadPlugin({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    env.runCommand("toggle-active-only");
    tree = env.renderSidebar();
    assert.ok(
        findFirst(
            tree,
            (node) => node.type === "text" && node.props.content === "No active or unread sessions"
        )
    );
    const showAll = findFirst(tree, (node) => node.type === "button");
    assert.equal(showAll.props.text, "Show all sessions");
    assert.equal(showAll.props.size, "small");
    showAll.props.onPress();
    assert.equal(env.storeValue.activeOnly, false);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Idle —")));

    const connectingEnv = loadPlugin({
        sessions: [],
        servers: [
            { key: "cloud", name: "cloud", state: "starting" },
            { key: "studio", name: "studio", state: "ready" },
        ],
    });
    await connectingEnv.renderLayoutProbe();
    tree = connectingEnv.renderSidebar();
    assert.ok(
        findFirst(
            tree,
            (node) =>
                node.type === "text" && node.props.content === "Connecting to servers..."
        )
    );
    assert.ok(findFirst(tree, (node) => node.type === "loader"));
    assert.equal(findFirst(tree, (node) => node.type === "button"), undefined);

    const readyEnv = loadPlugin({
        sessions: [],
        servers: [
            { key: "cloud", name: "cloud", state: "stopped" },
            { key: "studio", name: "studio", state: "ready" },
        ],
    });
    await readyEnv.renderLayoutProbe();
    tree = readyEnv.renderSidebar();
    assert.ok(
        findFirst(
            tree,
            (node) => node.type === "text" && node.props.content === "No sessions yet"
        )
    );
    const newButton = findFirst(tree, (node) => node.type === "button");
    assert.equal(newButton.props.text, "New session");
    newButton.props.onPress();
    assert.deepEqual(readyEnv.opened, [{ server: "studio", focus: true }]);
    assert.deepEqual(env.taskErrors, []);
    assert.deepEqual(connectingEnv.taskErrors, []);
    assert.deepEqual(readyEnv.taskErrors, []);
});

test("sorts groups by recent activity through the command and menu", async () => {
    const sessions = [
        makeSession({ id: "cloud-old", serverId: "cloud", directory: "/repo/cloud", title: "Cloud old", updated: 10 }),
        makeSession({ id: "studio-new", serverId: "studio", directory: "/repo/studio", title: "Studio new", updated: 100 }),
        makeSession({ id: "work-mid", serverId: "work1", directory: "/repo/work", title: "Work mid", updated: 50 }),
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
        { key: "work1", name: "work1", state: "ready" },
    ];
    const env = loadPlugin({ sessions, servers });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["cloud, 1 session", "studio, 1 session", "work1, 1 session"]
    );
    env.runCommand("toggle-group-sort");
    assert.equal(env.storeValue.groupSort, "activity");
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["studio, 1 session", "work1, 1 session", "cloud, 1 session"]
    );
    env.menuPicks.push("group-sort");
    await findFirst(
        tree,
        (node) => node.type === "icon-button" && node.props.key === "session-groups-menu"
    ).props.onPress();
    const item = env.menuCalls[0].items.find((entry) => entry.id === "group-sort");
    assert.equal(item.title, "Sort groups by recent activity");
    assert.equal(item.checked, true);
    assert.equal(env.storeValue.groupSort, "name");
    tree = env.renderSidebar();
    assert.deepEqual(
        groupRows(tree).map((row) => row.props.label),
        ["cloud, 1 session", "studio, 1 session", "work1, 1 session"]
    );
    assert.deepEqual(env.taskErrors, []);
});

test("reveal-active-session expands a collapsed paginated group and scrolls to the active row", async () => {
    const sessions = Array.from({ length: 8 }, (_, index) =>
        makeSession({
            id: `s-${index}`,
            serverId: "studio",
            directory: "/repo/app",
            title: `Session ${index}`,
            updated: index + 1,
        })
    );
    const env = loadPlugin({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: { serverId: "studio", id: "s-0" },
        initialState: { collapsedServers: { studio: true }, latestFirst: true },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Session ")));
    env.runCommand("reveal-active-session");
    assert.equal(env.storeValue.collapsedServers.studio, undefined);
    assert.ok(env.storeValue.visibleServers.studio >= 8);
    tree = env.renderSidebar();
    const labels = rowLabels(tree);
    assert.ok(labels.some((label) => label.startsWith("Session 0")));
    assert.ok(labels.some((label) => label.startsWith("Session 7")));
    const activeIndex = rowsOf(tree).findIndex((row) =>
        findFirst(row, (node) => isSessionButton(node) && node.props.label.startsWith("Session 0"))
    );
    assert.ok(activeIndex >= 0);
    assert.equal(findVirtualList(tree).props.scrollToIndex, activeIndex);
    assert.ok(rowsOf(tree).some((row) => row.type === "row" && row.props.key === "fewer:s:studio"));
    assert.deepEqual(env.taskErrors, []);
});

test("shows server state badges, disables unavailable server actions, and lets project + pick a server", async () => {
    const sessions = [
        makeSession({
            id: "studio-one",
            serverId: "studio",
            directory: "/repo/app",
            projectId: "p-app",
            title: "Studio one",
            updated: 20,
        }),
        makeSession({
            id: "cloud-one",
            serverId: "cloud",
            directory: "/repo/cloud-app",
            projectId: "p-app",
            title: "Cloud one",
            updated: 30,
        }),
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "starting" },
        { key: "studio", name: "studio", state: "ready" },
        { key: "offline", name: "offline", state: "stopped" },
        { key: "auth", name: "auth", state: "auth" },
        { key: "failed", name: "failed", state: "failed" },
        { key: "bad", name: "bad", state: "incompatible" },
    ];
    const projects = {
        studio: [{ id: "p-app", name: "App", canonical: "/repo/app" }],
        cloud: [{ id: "p-app", name: "App", canonical: "/repo/app" }],
    };
    const env = loadPlugin({ sessions, servers, projects });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    let serverGroups = groupRows(tree);
    assert.deepEqual(
        serverGroups.map((row) => row.props.label),
        [
            "auth, 0 sessions",
            "bad, 0 sessions",
            "cloud, 1 session",
            "failed, 0 sessions",
            "offline, 0 sessions",
            "studio, 1 session",
        ]
    );
    const groupByLabel = (label) => groupRows(tree).find((row) => row.props.label === label);
    const stateText = (group) => {
        const badge = findFirst(
            group,
            (node) =>
                node.type === "row" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":server-state")
        );
        if (!badge) return null;
        return findFirst(badge, (node) => node.type === "text").props.content;
    };
    assert.equal(stateText(groupByLabel("cloud, 1 session")), "starting");
    assert.equal(stateText(groupByLabel("offline, 0 sessions")), "offline");
    assert.equal(stateText(groupByLabel("auth, 0 sessions")), "sign in");
    assert.equal(stateText(groupByLabel("failed, 0 sessions")), "failed");
    assert.equal(stateText(groupByLabel("bad, 0 sessions")), "incompatible");
    assert.equal(stateText(groupByLabel("studio, 1 session")), null);
    const newButtonFor = (group) =>
        findFirst(
            group,
            (node) =>
                node.type === "box" &&
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":new-session")
        );
    const cloudNew = newButtonFor(groupByLabel("cloud, 1 session"));
    assert.equal(cloudNew.props.disabled, true);
    assert.equal(cloudNew.props.help, "Server is starting");
    const studioNew = newButtonFor(groupByLabel("studio, 1 session"));
    assert.equal(studioNew.props.disabled, false);
    cloudNew.props.onPress();
    assert.deepEqual(env.opened, []);
    studioNew.props.onPress();
    assert.deepEqual(env.opened, [
        { server: "studio", directory: "/repo/app", focus: true },
    ]);
    const cloudTitle = findFirst(
        groupByLabel("cloud, 1 session"),
        (node) => node.type === "text" && node.props.grow === 1 && node.props.size === 12
    );
    assert.equal(cloudTitle.props.color, "text-faint");
    const studioTitle = findFirst(
        groupByLabel("studio, 1 session"),
        (node) => node.type === "text" && node.props.grow === 1 && node.props.size === 12
    );
    assert.equal(studioTitle.props.color, "text-weak");

    env.runCommand("toggle-group-by-project");
    tree = env.renderSidebar();
    await flush(30);
    tree = env.renderSidebar();
    const projectGroup = groupRows(tree).find(
        (row) => row.props.label === "App, 2 sessions"
    );
    assert.ok(projectGroup);
    assert.equal(
        findFirst(
            projectGroup,
            (node) =>
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":server-state")
        ),
        undefined
    );
    const projectNew = newButtonFor(projectGroup);
    assert.equal(projectNew.props.label, "New session in App");
    env.menuPicks.push("studio");
    await projectNew.props.onPress();
    const picker = env.menuCalls[env.menuCalls.length - 1];
    assert.equal(picker.label, "New session server");
    assert.equal(picker.anchorKey, "group:p:p-app:new-session");
    assert.deepEqual(
        picker.items.map((item) => ({
            id: item.id,
            title: item.title,
            detail: item.detail,
            enabled: item.enabled,
        })),
        [
            { id: "cloud", title: "cloud", detail: "starting · /repo/cloud-app", enabled: false },
            { id: "studio", title: "studio", detail: "/repo/app", enabled: true },
        ]
    );
    assert.deepEqual(env.opened, [
        { server: "studio", directory: "/repo/app", focus: true },
        { server: "studio", directory: "/repo/app", focus: true },
    ]);
    // Selecting an unavailable server from the picker is a no-op.
    env.menuPicks.push("cloud");
    await projectNew.props.onPress();
    assert.equal(env.opened.length, 2);
    env.menuPicks.push(null);
    await projectNew.props.onPress();
    assert.equal(env.opened.length, 2);
    assert.deepEqual(env.taskErrors, []);
});

test("shows collapsed group counts, lifted counts, and semantic indicators", async () => {
    const sessions = [
        makeSession({ id: "studio-pin", serverId: "studio", directory: "/repo/app", title: "Studio pin", updated: 100 }),
        makeSession({ id: "studio-perm", serverId: "studio", directory: "/repo/app", title: "Studio perm", status: "waiting-permission", updated: 90 }),
        makeSession({ id: "studio-err", serverId: "studio", directory: "/repo/app", title: "Studio err", status: "error", updated: 80 }),
        makeSession({ id: "studio-active", serverId: "studio", directory: "/repo/app", title: "Studio active", updated: 70 }),
        makeSession({ id: "studio-idle", serverId: "studio", directory: "/repo/app", title: "Studio idle", updated: 60 }),
        makeSession({ id: "cloud-q", serverId: "cloud", directory: "/repo/cloud", title: "Cloud question", status: "waiting-question", updated: 85 }),
        makeSession({ id: "cloud-idle", serverId: "cloud", directory: "/repo/cloud", title: "Cloud idle", updated: 50 }),
    ];
    const env = loadPlugin({
        sessions,
        servers: [
            { key: "cloud", name: "cloud", state: "ready" },
            { key: "studio", name: "studio", state: "ready" },
        ],
        routed: { serverId: "studio", id: "studio-active" },
        initialState: {
            collapsedServers: { studio: true, cloud: true },
            pinnedSessions: { "studio\nstudio-pin": true },
        },
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(40);
    let tree = env.renderSidebar();
    const studioGroup = groupRows(tree).find(
        (row) => row.props.label === "studio, 3 sessions"
    );
    assert.ok(studioGroup);
    const studioCount = findFirst(
        studioGroup,
        (node) =>
            node.type === "row" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":count")
    );
    assert.equal(studioCount.props.help, "3 sessions · 2 in inbox");
    assert.equal(findFirst(studioCount, (node) => node.type === "text").props.content, "3");
    assert.ok(
        !rowLabels(tree).some(
            (label) =>
                label.startsWith("Studio err") ||
                label.startsWith("Studio active") ||
                label.startsWith("Studio idle")
        )
    );
    const activeDot = findFirst(
        studioGroup,
        (node) =>
            node.type === "box" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":active-dot")
    );
    assert.ok(activeDot);
    assert.equal(activeDot.props.fill, "accent");
    const errorIndicator = findFirst(
        studioGroup,
        (node) =>
            node.type === "icon" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":error-indicator")
    );
    assert.ok(errorIndicator);
    assert.equal(errorIndicator.props.name, "session-groups:error");
    assert.equal(errorIndicator.props.role, "status");
    assert.equal(
        findFirst(
            studioGroup,
            (node) =>
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":attention-indicator")
        ),
        undefined
    );

    const cloudGroup = groupRows(tree).find(
        (row) => row.props.label === "cloud, 1 session"
    );
    assert.ok(cloudGroup);
    const cloudCount = findFirst(
        cloudGroup,
        (node) =>
            node.type === "row" &&
            node.props &&
            typeof node.props.key === "string" &&
            node.props.key.endsWith(":count")
    );
    assert.equal(cloudCount.props.help, "1 session · 1 in inbox");
    // Lifted attention sessions are already visible in Needs input, not hidden inside the collapsed group.
    assert.equal(
        findFirst(
            cloudGroup,
            (node) =>
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":attention-indicator")
        ),
        undefined
    );
    assert.equal(
        findFirst(
            cloudGroup,
            (node) =>
                node.props &&
                typeof node.props.key === "string" &&
                node.props.key.endsWith(":active-dot")
        ),
        undefined
    );
    assert.deepEqual(rowLabels(tree).slice(0, 4), [
        "Pinned",
        "Studio pin — app · master — studio — pinned",
        "Needs input",
        "Studio perm — app · master — waiting for permission — studio",
    ]);
    const permissionRow = sessionRows(tree).find((row) =>
        row.props.label.startsWith("Studio perm")
    );
    const permissionIcon = findFirst(
        permissionRow,
        (node) => node.props && node.props.role === "status"
    );
    assert.equal(permissionIcon.props.name, "session-groups:permission");
    assert.equal(permissionIcon.props.color, "status-warning");
    assert.deepEqual(env.taskErrors, []);
});

test("hides redundant worktree text in project rows and shows right-aligned compact age", async () => {
    const NOW = 1_000_000_000_000;
    const sessions = [
        makeSession({
            id: "proj",
            serverId: "studio",
            directory: "/repo/app",
            projectId: "p-app",
            title: "Project row",
            updated: NOW - 5 * 60_000,
        }),
    ];
    const env = loadPlugin({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        projects: {
            studio: [{ id: "p-app", name: "app", canonical: "/repo/app" }],
        },
        initialState: { groupByProject: true, latestFirst: true },
        now: NOW,
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    const tree = env.renderSidebar();
    assert.ok(rowLabels(tree).includes("app, 1 session"));
    const root = sessionRowRoot(tree, "Project row");
    const button = findFirst(root, isSessionButton);
    assert.equal(button.props.label, "Project row — master — studio");
    assert.equal(
        findFirst(
            root,
            (node) =>
                node.props && node.props.key === "session:studio:proj:worktree"
        ),
        undefined
    );
    const line2 = findFirst(
        root,
        (node) => node.props && node.props.key === "session:studio:proj:line2"
    );
    assert.ok(line2);
    const branch = findFirst(
        line2,
        (node) => node.props && node.props.key === "session:studio:proj:branch"
    );
    assert.ok(branch);
    assert.equal(branch.props.grow, 1);
    const age = findFirst(
        line2,
        (node) => node.props && node.props.key === "session:studio:proj:age"
    );
    assert.ok(age);
    assert.equal(age.props.content, "5m");
    assert.equal(age.props.size, 10);
    assert.equal(age.props.color, "text-faint");
    assert.equal(age.props.tabular, true);
    assert.equal(age.props.textAlign, "end");
    assert.deepEqual(env.taskErrors, []);
});

test("archives sessions with pending feedback, cleans state, and reports failures", async () => {
    let mode = "pending";
    let resolvePatch = null;
    let patchCalls = 0;
    const sessions = [
        makeSession({
            id: "arch/1",
            serverId: "studio",
            directory: "/repo/app",
            title: "Archive me",
            updated: 20,
        }),
        makeSession({
            id: "stay",
            serverId: "studio",
            directory: "/repo/app",
            title: "Stay",
            updated: 10,
        }),
    ];
    const config = {
        sessions,
        unreadSessions: {
            studio: [{ id: "arch/1", time: { idle: 20, viewed: 5 } }],
        },
        initialState: {
            pinnedSessions: { "studio\narch/1": true },
            latestFirst: true,
        },
        requestAsync: (method, requestPath, body, options) => {
            if (method === "PATCH") {
                patchCalls += 1;
                if (mode === "pending") {
                    return new Promise((resolve) => {
                        resolvePatch = resolve;
                    });
                }
                if (mode === "fail") return { ok: false, status: 500 };
                if (mode === "throw") return Promise.reject(new Error("network down"));
                return { ok: true, status: 204 };
            }
            if (requestPath.startsWith("/api/session")) {
                return {
                    ok: true,
                    status: 200,
                    json: { data: [{ id: "arch/1", time: { idle: 20, viewed: 5 } }] },
                };
            }
            if (requestPath === "/api/vcs") {
                return {
                    ok: true,
                    status: 200,
                    json: { data: { provider: "git", branch: { current: "main" } } },
                };
            }
            return { ok: true, status: 200, json: [] };
        },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(30);
    let tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Archive me")));
    assert.equal(env.storeValue.pinnedSessions["studio\narch/1"], true);
    const frame = frameOfRow(sessionRowRoot(tree, "Archive me"));
    env.menuPicks.push("archive-session");
    const pending = frame.props.onContextMenu({ x: 3, y: 4 });
    await flush(4);
    assert.equal(patchCalls, 1);
    tree = env.renderSidebar();
    const archivingRoot = sessionRowRoot(tree, "Archive me");
    assert.equal(rowContainerFor(tree, "Archive me").props.opacity, 0.55);
    const archivingLoader = findFirst(archivingRoot, (node) => node.type === "loader");
    assert.ok(archivingLoader);
    assert.equal(archivingLoader.props.help, "Archiving...");
    const archivingSession = findFirst(archivingRoot, isSessionButton);
    assert.equal(archivingSession.props.disabled, true);
    archivingSession.props.onPress();
    assert.deepEqual(env.opened, []);

    resolvePatch({ ok: true, status: 204 });
    await pending;
    const patch = env.requests.find((request) => request.method === "PATCH");
    assert.equal(patch.path, "/api/session/arch%2F1");
    assert.deepEqual(patch.body, { archived: true });
    assert.deepEqual(patch.options, { server: "studio", timeout: 10 });
    assert.ok(env.encodedUris.includes("arch/1"));
    assert.deepEqual(env.toastSuccesses, [{ title: "Session archived", detail: undefined }]);
    assert.deepEqual(env.storeValue.pinnedSessions, {});
    const saved = env.hotSave();
    assert.equal(saved.unreadByServer.studio["arch/1"], undefined);
    tree = env.renderSidebar();
    assert.ok(!rowLabels(tree).some((label) => label.startsWith("Archive me")));
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Stay")));

    // Cleanup lets a later restored session appear again.
    config.sessions = config.sessions.filter((session) => session.id !== "arch/1");
    env.renderSidebar();
    config.sessions = config.sessions.concat(
        makeSession({
            id: "arch/1",
            serverId: "studio",
            directory: "/repo/app",
            title: "Restored",
            updated: 5,
        })
    );
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Restored")));

    // Failures keep the session visible and report an error toast.
    mode = "fail";
    tree = env.renderSidebar();
    env.menuPicks.push("archive-session");
    await frameOfRow(sessionRowRoot(tree, "Stay")).props.onContextMenu({ x: 1, y: 2 });
    assert.equal(env.toastErrors.length, 1);
    assert.equal(env.toastErrors[0].title, "Failed to archive session");
    assert.match(env.toastErrors[0].detail, /500/);
    tree = env.renderSidebar();
    assert.ok(rowLabels(tree).some((label) => label.startsWith("Stay")));
    assert.equal(rowContainerFor(tree, "Stay").props.opacity, 1);
    assert.equal(findFirst(sessionRowRoot(tree, "Stay"), (node) => node.type === "loader"), undefined);

    mode = "throw";
    env.menuPicks.push("archive-session");
    await frameOfRow(sessionRowRoot(tree, "Stay")).props.onContextMenu({ x: 1, y: 2 });
    assert.equal(env.toastErrors.length, 2);
    assert.match(env.toastErrors[1].detail, /network down/);
    assert.deepEqual(env.taskErrors, []);
});

test("cancels pending tooltip delays on rapid hover changes", async () => {
    const env = loadPlugin({
        sessions: [
            makeSession({ id: "a", serverId: "studio", title: "Row A", updated: 20 }),
            makeSession({ id: "b", serverId: "studio", title: "Row B", updated: 10 }),
        ],
    });
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();
    const containerA = rowContainerFor(tree, "Row A");
    containerA.props.onHover({ entered: true });
    containerA.props.onHover({ entered: false });
    await flush(20);
    tree = env.renderSidebar();
    assert.equal(
        findFirst(sessionRowRoot(tree, "Row A"), (node) => node.type === "tooltip").props.open,
        false
    );
    assert.equal(
        findFirst(sessionRowRoot(tree, "Row B"), (node) => node.type === "tooltip").props.open,
        false
    );

    const buildsBefore = env.memoBuilds;
    rowContainerFor(tree, "Row A").props.onHover({ entered: true });
    rowContainerFor(tree, "Row B").props.onHover({ entered: true });
    rowContainerFor(tree, "Row A").props.onHover({ entered: false });
    await flush(20);
    tree = env.renderSidebar();
    assert.equal(env.memoBuilds, buildsBefore + 1);
    assert.equal(
        findFirst(sessionRowRoot(tree, "Row A"), (node) => node.type === "tooltip").props.open,
        false
    );
    assert.equal(
        findFirst(sessionRowRoot(tree, "Row B"), (node) => node.type === "tooltip").props.open,
        true
    );
    assert.deepEqual(env.taskErrors, []);
});

test("shows remaining-left text and an inline show fewer action in more rows", async () => {
    const sessions = Array.from({ length: 20 }, (_, index) =>
        makeSession({
            id: `s-${index}`,
            serverId: "studio",
            directory: "/repo/app",
            title: `Session ${index}`,
            updated: index + 1,
        })
    );
    const env = loadPlugin({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        initialState: { visibleServers: { studio: 12 }, latestFirst: true },
    });
    await env.renderLayoutProbe();
    let tree = env.renderSidebar();
    let more = moreButtonFor(tree);
    assert.ok(more);
    assert.equal(findFirst(more, (node) => node.type === "text").props.content, "Show 6 more (8 left)");
    const moreRow = rowsOf(tree).find(
        (row) => row.type === "row" && row.props.key === "more:s:studio"
    );
    assert.ok(moreRow);
    const inlineFewer = findFirst(
        moreRow,
        (node) =>
            node.type === "box" &&
            node.props &&
            node.props.key === "more:s:studio:fewer"
    );
    assert.ok(inlineFewer);
    assert.equal(inlineFewer.props.role, "button");
    assert.equal(findFirst(inlineFewer, (node) => node.type === "text").props.content, "Show fewer");
    inlineFewer.props.onPress();
    assert.equal(env.storeValue.visibleServers.studio, undefined);
    tree = env.renderSidebar();
    more = moreButtonFor(tree);
    assert.equal(findFirst(more, (node) => node.type === "text").props.content, "Show 6 more (14 left)");
    const moreRowAfter = rowsOf(tree).find(
        (row) => row.type === "row" && row.props.key === "more:s:studio"
    );
    assert.equal(
        findFirst(
            moreRowAfter,
            (node) =>
                node.type === "box" &&
                node.props &&
                node.props.key === "more:s:studio:fewer"
        ),
        undefined
    );
    assert.deepEqual(env.taskErrors, []);
});

test("keeps a visible pin indicator, clears scrollToIndex after commit, closes stale tooltips on enter, and does not anchor attention rows", async () => {
    const sessions = [
        makeSession({ id: "pinned", serverId: "studio", title: "Pinned item", updated: 40 }),
        makeSession({
            id: "perm-unread",
            serverId: "studio",
            title: "Perm unread",
            status: "waiting-permission",
            updated: 30,
        }),
        makeSession({ id: "plain", serverId: "studio", title: "Plain item", updated: 20 }),
    ];
    const config = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        unreadSessions: {
            studio: [{ id: "perm-unread", time: { idle: 30, viewed: 5 } }],
        },
        routed: { serverId: "studio", id: "plain" },
        initialState: {
            pinnedSessions: { "studio\npinned": true },
            collapsedServers: { studio: true },
        },
    };
    const env = loadPlugin(config);
    await env.renderLayoutProbe();
    env.renderSidebar();
    await flush(20);
    let tree = env.renderSidebar();

    // Persistent pin button renders on pinned rows even when not hovered.
    const pinnedRoot = sessionRowRoot(tree, "Pinned item");
    const pinSlot = findFirst(
        pinnedRoot,
        (node) => node.props && node.props.key === "session:studio:pinned:pin"
    );
    assert.ok(pinSlot);
    assert.equal(pinSlot.children[0].props.name, "session-groups:pin");
    assert.equal(pinSlot.children[0].props.color, "accent");
    assert.equal(
        findFirst(
            sessionRowRoot(tree, "Perm unread"),
            (node) => node.props && node.props.key === "session:studio:perm-unread:pin"
        ),
        undefined
    );

    // Clicking an unread attention session does not anchor it in the unread bucket once answered.
    const permButton = sessionRows(tree).find((row) => row.props.label.startsWith("Perm unread"));
    permButton.props.onPress();
    config.routed = { serverId: "studio", id: "perm-unread" };
    sessions[1].status = "idle";
    tree = env.renderSidebar();
    const studioGroup = groupRows(tree).find((row) => row.props.label === "studio, 2 sessions");
    assert.ok(studioGroup);

    // Reveal active session delivers scrollToIndex once, then clears it via defer for repeatable reveals.
    env.runCommand("reveal-active-session");
    tree = env.renderSidebar();
    const targetIndex = findVirtualList(tree).props.scrollToIndex;
    assert.equal(typeof targetIndex, "number");
    await flush(10);
    tree = env.renderSidebar();
    assert.equal(findVirtualList(tree).props.scrollToIndex, undefined);
    env.runCommand("reveal-active-session");
    tree = env.renderSidebar();
    assert.equal(findVirtualList(tree).props.scrollToIndex, targetIndex);
    await flush(10);

    // Moving directly into another row closes the previous open tooltip immediately.
    tree = env.renderSidebar();
    rowContainerFor(tree, "Pinned item").props.onHover({ entered: true });
    await flush(20);
    tree = env.renderSidebar();
    assert.equal(
        findFirst(sessionRowRoot(tree, "Pinned item"), (node) => node.type === "tooltip").props.open,
        true
    );
    rowContainerFor(tree, "Plain item").props.onHover({ entered: true });
    tree = env.renderSidebar();
    assert.equal(
        findFirst(sessionRowRoot(tree, "Pinned item"), (node) => node.type === "tooltip").props.open,
        false
    );
    assert.equal(
        findFirst(sessionRowRoot(tree, "Plain item"), (node) => node.type === "tooltip").props.open,
        false
    );
    await flush(20);
    tree = env.renderSidebar();
    assert.equal(
        findFirst(sessionRowRoot(tree, "Plain item"), (node) => node.type === "tooltip").props.open,
        true
    );
    assert.deepEqual(env.taskErrors, []);
});
