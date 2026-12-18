"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../model");

test("parses listHeight and offset options defensively", () => {
    assert.deepEqual(model.parseOptions(undefined), { listHeight: null, offset: null });
    assert.deepEqual(model.parseOptions({ listHeight: 300, offset: 0 }), {
        listHeight: 300,
        offset: 0,
    });
    assert.deepEqual(model.parseOptions({ listHeight: "222", offset: " 12 " }), {
        listHeight: 222,
        offset: 12,
    });
    for (const bad of [undefined, null, "", "   ", NaN, Infinity, -Infinity, -1, true]) {
        assert.equal(model.parseOption(bad), null);
    }
    assert.equal(model.resolveListHeight(model.parseOptions({ offset: 0 }), 900), 900);
    assert.equal(model.resolveListHeight(model.parseOptions({ offset: 100 }), 900), 800);
    assert.equal(model.resolveListHeight(model.parseOptions({ offset: -1 }), 900), 663);
    assert.equal(model.resolveListHeight(model.parseOptions({ listHeight: 0 }), 900), 663);
    assert.equal(model.resolveListHeight(model.parseOptions({ listHeight: 250 }), 900), 250);
    assert.equal(model.resolveListHeight(model.parseOptions({}), 50), 120);
});

test("reorders visible groups while preserving hidden saved groups", () => {
    assert.deepEqual(
        model.reorderOrder(
            ["offline", "cloud", "studio"],
            ["cloud", "studio"],
            "studio",
            "cloud",
            "before"
        ),
        ["studio", "offline", "cloud"]
    );
    assert.deepEqual(
        model.reorderOrder(
            ["cloud", "studio", "work1", "hidden"],
            ["cloud", "studio", "work1"],
            "cloud",
            "work1",
            "before"
        ),
        ["studio", "cloud", "work1", "hidden"]
    );
    assert.equal(model.reorderOrder([], ["cloud"], "cloud", "cloud", "before"), null);
    assert.equal(model.reorderOrder([], ["cloud"], "cloud", "missing", "before"), null);
});

test("treats inside placement symmetrically based on drag direction", () => {
    assert.deepEqual(
        model.reorderOrder([], ["a", "b", "c"], "a", "c", "inside"),
        ["b", "c", "a"]
    );
    assert.deepEqual(
        model.reorderOrder([], ["a", "b", "c"], "c", "a", "inside"),
        ["c", "a", "b"]
    );
});

test("prefers resolved labels and compares equal-priority labels case-insensitively", () => {
    const resolved = { label: "Zeta", resolved: true };
    const fallback = { label: "aaa", resolved: false };
    assert.equal(model.pickGroupLabel(fallback, resolved), resolved);
    assert.equal(model.pickGroupLabel(resolved, fallback), resolved);

    const alpha = { label: "Alpha", resolved: true };
    const lower = { label: "alpha", resolved: true };
    assert.deepEqual(model.pickGroupLabel(alpha, lower), alpha);
    assert.deepEqual(model.pickGroupLabel(lower, alpha), alpha);
});

test("scopes global and missing project ids by server and directory", () => {
    const names = { "studio\np1": "Pretty Name" };
    const resolved = model.projectGroupInfo("studio", { projectId: "p1", directory: "/repo/app" }, names);
    assert.deepEqual(resolved, {
        key: "p1",
        label: "Pretty Name",
        resolved: true,
        projectId: "p1",
    });
    const fallback = model.projectGroupInfo("studio", { projectId: "p2", directory: "/repo/app" }, names);
    assert.equal(fallback.key, "p2");
    assert.equal(fallback.label, "app");
    assert.equal(fallback.resolved, false);
    const missing = model.projectGroupInfo("cloud", { directory: "/repo/other" }, names);
    assert.equal(missing.key, "dir:cloud:/repo/other");
    assert.equal(missing.label, "other");
    const global = model.projectGroupInfo("cloud", { projectId: "global", directory: "/repo/other" }, names);
    assert.equal(global.key, "dir:cloud:/repo/other");
    assert.equal(global.label, "other");
});

test("builds rows with deterministic duplicate-label ordering and status descriptors", () => {
    const sessions = [
        { id: "b", serverId: "studio", directory: "/repo/app", projectId: "p-b", title: "B", updated: 2, version: 1, status: "idle" },
        { id: "a", serverId: "studio", directory: "/repo/app", projectId: "p-a", title: "A", updated: 1, version: 1, status: "waiting-permission" },
        { id: "a-idle", serverId: "studio", directory: "/repo/app", projectId: "p-a", title: "A idle", updated: 0, version: 1, status: "idle" },
    ];
    const result = model.buildRowModel({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: {
            groupByProject: true,
            latestFirst: true,
            serverOrder: [],
            projectOrder: [],
            collapsedServers: {},
            collapsedProjects: {},
            visibleServers: {},
            visibleProjects: {},
        },
        unreadByServer: {},
        projectNames: {
            "studio\np-b": "same",
            "studio\np-a": "Same",
        },
        branchFor: () => "main",
    });
    const groups = result.rows.filter((row) => row.kind === "group");
    assert.deepEqual(groups.map((row) => row.groupKey), ["p-a", "p-b"]);
    const sessionRows = result.rows.filter((row) => row.kind === "session");
    assert.equal(sessionRows[0].title, "A");
    assert.equal(sessionRows[0].status.kind, "waiting-permission");
    assert.equal(sessionRows[0].status.fill, "status-warning");
    assert.equal(sessionRows[0].status.text, "waiting for permission");
    assert.equal(sessionRows[0].status.needsAttention, true);
    assert.equal(sessionRows[0].status.icon, "permission");
    assert.equal(sessionRows[1].status.kind, "idle");
    assert.equal(sessionRows[1].status.needsAttention, false);
    assert.deepEqual(result.missingProjects, []);

    const deletingResult = model.buildRowModel({
        sessions,
        servers: [{ key: "studio", name: "Studio Renamed", state: "ready" }],
        routed: null,
        uiState: {
            groupByProject: true,
            latestFirst: true,
            serverOrder: [],
            projectOrder: [],
            collapsedServers: {},
            collapsedProjects: {},
            visibleServers: {},
            visibleProjects: {},
        },
        unreadByServer: {},
        projectNames: {
            "studio\np-b": "same",
            "studio\np-a": "Same",
        },
        deletingSessions: { "studio\na": true },
        branchFor: () => "main",
    });
    const deletingRows = deletingResult.rows.filter((row) => row.kind === "session");
    assert.equal(deletingRows[0].deleting, true);
    assert.equal(deletingRows[1].deleting, false);
    assert.notEqual(deletingRows[0].version, sessionRows[0].version);
    assert.notEqual(deletingRows[1].version, sessionRows[1].version);
});

test("pins sessions above unread and groups, preserves flags, and versions pinned state", () => {
    const sessions = [
        { id: "pin-new", serverId: "studio", directory: "/repo/app", title: "Pinned new", updated: 400, version: 1, status: "idle" },
        { id: "pin-old", serverId: "cloud", directory: "/repo/cloud", title: "Pinned old", updated: 100, version: 1, status: "idle" },
        { id: "unread", serverId: "studio", directory: "/repo/app", title: "Unread", updated: 300, version: 1, status: "idle" },
        { id: "studio-group", serverId: "studio", directory: "/repo/app", title: "Studio group", updated: 50, version: 1, status: "idle" },
        { id: "cloud-group", serverId: "cloud", directory: "/repo/cloud", title: "Cloud group", updated: 20, version: 1, status: "idle" },
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
    ];
    const baseUi = {
        groupByProject: false,
        latestFirst: true,
        serverOrder: [],
        projectOrder: [],
        collapsedServers: {},
        collapsedProjects: {},
        visibleServers: {},
        visibleProjects: {},
        pinnedSessions: {
            "studio\npin-new": true,
            "cloud\npin-old": true,
        },
    };
    const unreadByServer = {
        studio: { unread: true },
        cloud: { "pin-old": true },
    };
    const build = (overrides) =>
        model.buildRowModel(
            Object.assign(
                {
                    sessions,
                    servers,
                    routed: null,
                    uiState: baseUi,
                    unreadByServer,
                    projectNames: {},
                    deletedSessions: {},
                    deletingSessions: {},
                    branchFor: () => "",
                },
                overrides
            )
        );

    const result = build({});
    assert.deepEqual(
        result.rows.map((row) => (row.kind === "divider" ? row.key : row.kind === "session" ? row.session.id : row.key)),
        [
            "section:pinned",
            "pin-new",
            "pin-old",
            "section:unread",
            "unread",
            "session-groups-top-divider",
            "group:s:cloud",
            "cloud-group",
            "group:s:studio",
            "studio-group",
        ]
    );
    assert.equal(result.rows[0].kind, "section");
    assert.equal(result.rows[0].label, "Pinned");
    assert.equal(result.rows[0].count, 2);
    assert.equal(result.rows[3].kind, "section");
    assert.equal(result.rows[3].label, "Unread");
    assert.equal(result.rows[3].count, 1);
    const pinnedNew = result.rows[1];
    const pinnedOld = result.rows[2];
    const unread = result.rows[4];
    assert.equal(pinnedNew.pinned, true);
    assert.equal(pinnedNew.unread, false);
    assert.equal(pinnedNew.showServer, true);
    assert.equal(pinnedOld.pinned, true);
    assert.equal(pinnedOld.unread, true);
    assert.equal(pinnedOld.showServer, true);
    assert.equal(unread.pinned, false);
    assert.equal(unread.unread, true);
    assert.equal(unread.showServer, true);
    assert.equal(result.rows.filter((row) => row.kind === "session" && row.session.id === "pin-old").length, 1);
    assert.deepEqual(result.groups.get("cloud").sessions.map((session) => session.id), ["cloud-group"]);
    assert.deepEqual(result.groups.get("studio").sessions.map((session) => session.id), ["studio-group"]);

    const routed = build({ routed: { serverId: "studio", id: "pin-new" } });
    const routedRow = routed.rows.find((row) => row.kind === "session" && row.session.id === "pin-new");
    assert.equal(routedRow.pinned, true);
    assert.equal(routedRow.active, true);
    assert.equal(routed.rows[1], routedRow);
    assert.equal(routed.rows.filter((row) => row.kind === "session" && row.session.id === "pin-new").length, 1);
    assert.deepEqual(routed.groups.get("studio").sessions.map((session) => session.id), ["studio-group"]);

    const oldestFirst = build({
        uiState: Object.assign({}, baseUi, { latestFirst: false }),
    });
    assert.equal(oldestFirst.rows[1].session.id, "pin-old");
    assert.equal(oldestFirst.rows[2].session.id, "pin-new");

    const unpinned = build({
        uiState: Object.assign({}, baseUi, { pinnedSessions: {} }),
    });
    const unpinnedNew = unpinned.rows.find((row) => row.kind === "session" && row.session.id === "pin-new");
    assert.equal(unpinnedNew.pinned, false);
    assert.notEqual(unpinnedNew.version, pinnedNew.version);
    assert.notEqual(unpinned.rows[0].session.id, "pin-new");
});

test("shows running sessions ungrouped between pinned and unread sessions", () => {
    const make = (overrides) =>
        Object.assign(
            {
                serverId: "studio",
                directory: "/repo/app",
                projectId: "p-studio",
                title: "Session",
                updated: 0,
                version: 1,
                busy: false,
                status: "idle",
            },
            overrides
        );
    const sessions = [
        make({ id: "pin-run", title: "Pinned running", updated: 500, busy: true, status: "busy" }),
        make({ id: "pin-idle", serverId: "cloud", directory: "/repo/cloud", projectId: "p-cloud", title: "Pinned idle", updated: 250 }),
        make({ id: "run-new", title: "Running new", updated: 400, busy: true, status: "busy" }),
        make({ id: "run-old", serverId: "cloud", directory: "/repo/cloud", projectId: "p-cloud", title: "Running old", updated: 350, busy: true, status: "busy" }),
        make({ id: "unread", title: "Unread idle", updated: 300 }),
        make({ id: "studio-idle", title: "Studio idle", updated: 100 }),
        make({ id: "cloud-idle", serverId: "cloud", directory: "/repo/cloud", projectId: "p-cloud", title: "Cloud idle", updated: 50 }),
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
    ];
    const pinnedSessions = {
        "studio\npin-run": true,
        "cloud\npin-idle": true,
    };
    const unreadByServer = {
        studio: { unread: true, "pin-run": true },
        cloud: {},
    };
    const baseUi = {
        groupByProject: false,
        latestFirst: true,
        serverOrder: [],
        projectOrder: [],
        collapsedServers: {},
        collapsedProjects: {},
        visibleServers: {},
        visibleProjects: {},
        pinnedSessions,
    };
    const build = (overrides = {}, uiOverrides = {}, sessionOverrides = {}) =>
        model.buildRowModel(
            Object.assign(
                {
                    sessions: sessions.map((session) =>
                        sessionOverrides[session.id] ? Object.assign({}, session, sessionOverrides[session.id]) : session
                    ),
                    servers,
                    routed: { serverId: "studio", id: "run-new" },
                    uiState: Object.assign({}, baseUi, uiOverrides),
                    unreadByServer,
                    projectNames: {},
                    deletedSessions: {},
                    deletingSessions: {},
                    branchFor: () => "",
                },
                overrides
            )
        );

    const result = build();
    assert.deepEqual(
        result.rows.map((row) =>
            row.kind === "divider" ? row.key : row.kind === "session" ? row.session.id : row.key
        ),
        [
            "section:pinned",
            "pin-run",
            "pin-idle",
            "section:running",
            "run-new",
            "run-old",
            "section:unread",
            "unread",
            "session-groups-top-divider",
            "group:s:cloud",
            "cloud-idle",
            "group:s:studio",
            "studio-idle",
        ]
    );

    const byId = {};
    for (const row of result.rows) {
        if (row.kind !== "session") continue;
        assert.equal(byId[row.session.id], undefined, `${row.session.id} should appear once`);
        byId[row.session.id] = row;
    }
    assert.equal(byId["pin-run"].pinned, true);
    assert.equal(byId["pin-run"].unread, false);
    assert.equal(byId["pin-run"].showServer, true);
    assert.equal(byId["pin-run"].status.running, true);
    assert.equal(byId["pin-run"].active, false);
    assert.equal(byId["run-new"].pinned, false);
    assert.equal(byId["run-new"].unread, false);
    assert.equal(byId["run-new"].showServer, true);
    assert.equal(byId["run-new"].status.running, true);
    assert.equal(byId["run-new"].active, true);
    assert.equal(result.rows[4], byId["run-new"]);
    assert.equal(byId["run-old"].showServer, true);
    assert.equal(byId["run-old"].status.running, true);
    assert.equal(byId.unread.unread, true);
    assert.equal(byId.unread.pinned, false);
    assert.equal(byId.unread.showServer, true);
    assert.deepEqual(result.groups.get("cloud").sessions.map((session) => session.id), ["cloud-idle"]);
    assert.deepEqual(result.groups.get("studio").sessions.map((session) => session.id), ["studio-idle"]);

    const projectResult = build({}, { groupByProject: true });
    const projectTop = projectResult.rows
        .filter((row) => row.kind === "session")
        .slice(0, 5)
        .map((row) => row.session.id);
    assert.deepEqual(projectTop, ["pin-run", "pin-idle", "run-new", "run-old", "unread"]);
    assert.deepEqual(projectResult.groups.get("p-cloud").sessions.map((session) => session.id), ["cloud-idle"]);
    assert.deepEqual(projectResult.groups.get("p-studio").sessions.map((session) => session.id), ["studio-idle"]);
    assert.equal(projectResult.rows.filter((row) => row.kind === "session" && row.session.id === "run-new").length, 1);
    assert.equal(
        projectResult.rows.filter((row) => row.kind === "session" && row.session.id === "run-old").length,
        1
    );

    const oldestFirst = build({}, { latestFirst: false });
    const runningOrder = oldestFirst.rows
        .filter((row) => row.kind === "session" && row.status.running)
        .map((row) => row.session.id);
    assert.deepEqual(runningOrder, ["pin-run", "run-old", "run-new"]);

    const idle = build(
        { routed: null },
        {},
        {
            "run-new": { busy: false, status: "idle" },
            "run-old": { busy: false, status: "idle" },
        }
    );
    assert.deepEqual(idle.groups.get("cloud").sessions.map((session) => session.id), ["run-old", "cloud-idle"]);
    assert.deepEqual(idle.groups.get("studio").sessions.map((session) => session.id), ["run-new", "studio-idle"]);
    const idleTop = idle.rows
        .filter((row) => row.kind === "session" && !row.pinned)
        .find((row) => row.session.id === "run-new");
    assert.ok(idleTop);
    assert.equal(idleTop.showServer, false);
    assert.equal(idle.rows.indexOf(idleTop) > idle.rows.findIndex((row) => row.kind === "group"), true);
});

test("chooses each server group's default directory from its most recently active session with one", () => {
    const sessions = [
        { id: "old", serverId: "studio", directory: "/repo/old", title: "Old", updated: 100, version: 1, status: "idle" },
        {
            id: "new",
            serverId: "studio",
            directory: "/repo/new",
            title: "New via usageCreated",
            updated: 0,
            usageCreated: 600,
            created: 50,
            version: 1,
            status: "idle",
        },
        { id: "nodir", serverId: "studio", directory: "", title: "No dir", updated: 900, version: 1, status: "idle" },
        { id: "cloud-nodir", serverId: "cloud", directory: "", title: "Cloud no dir", updated: 500, version: 1, status: "idle" },
    ];
    const build = (uiState) =>
        model.buildRowModel({
            sessions,
            servers: [
                { key: "studio", name: "studio", state: "ready" },
                { key: "cloud", name: "cloud", state: "ready" },
            ],
            routed: null,
            uiState,
            unreadByServer: {},
            projectNames: {},
            branchFor: () => "",
        });
    const baseUi = {
        groupByProject: false,
        latestFirst: true,
        serverOrder: [],
        projectOrder: [],
        collapsedServers: {},
        collapsedProjects: {},
        visibleServers: {},
        visibleProjects: {},
    };

    for (const latestFirst of [true, false]) {
        const result = build(Object.assign({}, baseUi, { latestFirst }));
        const groups = result.rows.filter((row) => row.kind === "group");
        const studio = groups.find((row) => row.groupKey === "studio");
        const cloud = groups.find((row) => row.groupKey === "cloud");
        assert.equal(studio.defaultDirectory, "/repo/new");
        assert.equal(cloud.defaultDirectory, "");
    }

    const projectResult = build(
        Object.assign({}, baseUi, { groupByProject: true, latestFirst: true })
    );
    const projectGroups = projectResult.rows.filter((row) => row.kind === "group");
    assert.ok(projectGroups.length > 0);
    const newProject = projectGroups.find((row) => row.label === "new");
    assert.ok(newProject);
    assert.equal(newProject.defaultDirectory, "/repo/new");
    assert.equal(newProject.defaultServerKey, "studio");
    assert.deepEqual(newProject.serverTargets, [
        { serverKey: "studio", serverLabel: "studio", serverState: "ready", directory: "/repo/new" },
    ]);
    for (const row of projectGroups) {
        if (row.label === "No project") assert.equal(row.defaultDirectory, "");
    }

    const changedSessions = sessions.map((session) =>
        session.id === "old" ? Object.assign({}, session, { updated: 1000 }) : session
    );
    const changed = model.buildRowModel({
        sessions: changedSessions,
        servers: [
            { key: "studio", name: "studio", state: "ready" },
            { key: "cloud", name: "cloud", state: "ready" },
        ],
        routed: null,
        uiState: baseUi,
        unreadByServer: {},
        projectNames: {},
        branchFor: () => "",
    });
    const before = build(baseUi).rows.find((row) => row.kind === "group" && row.groupKey === "studio");
    const after = changed.rows.find((row) => row.kind === "group" && row.groupKey === "studio");
    assert.equal(after.defaultDirectory, "/repo/old");
    assert.notEqual(after.version, before.version);
});

test("formats compact relative activity ages", () => {
    const now = 1_000_000_000_000;
    for (const bad of [0, null, undefined, -1, NaN, Infinity, -Infinity]) {
        assert.equal(model.formatRelativeAge(bad, now), "");
    }
    assert.equal(model.formatRelativeAge(now - 1000, NaN), "");
    assert.equal(model.formatRelativeAge(now - 1000, Infinity), "");
    assert.equal(model.formatRelativeAge(now + 5000, now), "now");
    assert.equal(model.formatRelativeAge(now - 59_999, now), "now");
    assert.equal(model.formatRelativeAge(now - 60_000, now), "1m");
    assert.equal(model.formatRelativeAge(now - 59 * 60_000, now), "59m");
    assert.equal(model.formatRelativeAge(now - 3_600_000, now), "1h");
    assert.equal(model.formatRelativeAge(now - 23 * 3_600_000, now), "23h");
    assert.equal(model.formatRelativeAge(now - 86_400_000, now), "1d");
    assert.equal(model.formatRelativeAge(now - 6 * 86_400_000, now), "6d");
    assert.equal(model.formatRelativeAge(now - 7 * 86_400_000, now), "1w");
    assert.equal(model.formatRelativeAge(now - 29 * 86_400_000, now), "4w");
    assert.equal(model.formatRelativeAge(now - 30 * 86_400_000, now), "1mo");
    assert.equal(model.formatRelativeAge(now - 364 * 86_400_000, now), "12mo");
    assert.equal(model.formatRelativeAge(now - 365 * 86_400_000, now), "1y");
    assert.equal(model.formatRelativeAge(now - 800 * 86_400_000, now), "2y");
});

test("adds projectLabel and activity to session rows and versions projectLabel changes", () => {
    const sessions = [
        {
            id: "resolved",
            serverId: "studio",
            directory: "/repo/app",
            projectId: "p1",
            title: "Resolved",
            updated: 300,
            created: 100,
            version: 1,
        },
        {
            id: "fallback",
            serverId: "studio",
            directory: "/repo/fallback",
            projectId: "p2",
            title: "Fallback",
            updated: 0,
            created: 200,
            version: 1,
        },
        {
            id: "directory",
            serverId: "studio",
            directory: "/repo/local-dir",
            title: "Directory",
            updated: 0,
            usageCreated: 150,
            version: 1,
        },
        {
            id: "nodir",
            serverId: "studio",
            directory: "",
            title: "No directory",
            updated: 50,
            version: 1,
        },
    ];
    const base = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: {
            groupByProject: false,
            latestFirst: true,
            serverOrder: [],
            projectOrder: [],
            collapsedServers: {},
            collapsedProjects: {},
            visibleServers: {},
            visibleProjects: {},
        },
        unreadByServer: {},
        branchFor: () => "",
    };

    const result = model.buildRowModel(
        Object.assign({}, base, { projectNames: { "studio\np1": "Pretty App" } })
    );
    const byId = {};
    for (const row of result.rows) {
        if (row.kind === "session") byId[row.session.id] = row;
    }
    assert.equal(byId.resolved.projectLabel, "Pretty App");
    assert.equal(byId.resolved.worktree, "app");
    assert.equal(byId.resolved.activity, 300);
    assert.equal(byId.fallback.projectLabel, "fallback");
    assert.equal(byId.fallback.activity, 200);
    assert.equal(byId.directory.projectLabel, "local-dir");
    assert.equal(byId.directory.activity, 150);
    assert.equal(byId.nodir.projectLabel, "");
    assert.equal(byId.nodir.activity, 50);

    const renamed = model.buildRowModel(
        Object.assign({}, base, { projectNames: { "studio\np1": "Renamed App" } })
    );
    const renamedRow = renamed.rows.find(
        (row) => row.kind === "session" && row.session.id === "resolved"
    );
    assert.equal(renamedRow.projectLabel, "Renamed App");
    assert.notEqual(renamedRow.version, byId.resolved.version);
});

test("promotes blocking statuses to the attention bucket and keeps them promoted while routed", () => {
    const sessions = [
        { id: "perm", serverId: "studio", title: "Perm", updated: 400, status: "waiting-permission" },
        { id: "question", serverId: "studio", title: "Question", updated: 300, status: "waiting-question" },
        { id: "err", serverId: "studio", title: "Error", updated: 200, status: "error" },
        { id: "run", serverId: "studio", title: "Run", updated: 100, busy: true, status: "busy" },
        { id: "idle", serverId: "studio", title: "Idle", updated: 50, status: "idle" },
    ];
    const base = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        branchFor: () => "",
    };
    const result = model.buildRowModel(base);
    assert.deepEqual(
        result.rows.map((row) => (row.kind === "session" ? row.session.id : row.kind === "section" ? row.label : row.kind)),
        ["Needs input", "perm", "question", "Running", "run", "divider", "group", "err", "idle"]
    );
    const perm = result.rows.find((row) => row.kind === "session" && row.session.id === "perm");
    assert.equal(perm.status.needsAttention, true);
    assert.equal(perm.status.icon, "permission");
    assert.equal(perm.status.fill, "status-warning");
    assert.equal(perm.status.text, "waiting for permission");
    assert.equal(perm.status.isError, false);
    assert.equal(perm.showServer, true);
    const question = result.rows.find((row) => row.kind === "session" && row.session.id === "question");
    assert.equal(question.status.needsAttention, true);
    assert.equal(question.status.icon, "question");
    assert.equal(question.status.fill, "status-info");
    assert.equal(question.status.text, "waiting for question");
    const err = result.rows.find((row) => row.kind === "session" && row.session.id === "err");
    assert.equal(err.status.isError, true);
    assert.equal(err.status.needsAttention, false);
    assert.equal(err.status.icon, "error");
    assert.equal(err.status.fill, "status-danger");
    assert.equal(err.status.text, "error");
    assert.equal(result.groups.get("studio").sessions.map((session) => session.id).join(","), "err,idle");
    const studioGroup = result.rows.find((row) => row.kind === "group");
    assert.equal(studioGroup.count, 2);
    assert.equal(studioGroup.liftedCount, 3);
    assert.equal(studioGroup.totalCount, 5);
    assert.equal(studioGroup.hasError, true);
    assert.equal(studioGroup.hasAttention, false);
    assert.equal(studioGroup.attentionKind, "");

    const routed = model.buildRowModel(
        Object.assign({}, base, { routed: { serverId: "studio", id: "perm" } })
    );
    const routedPerm = routed.rows.find(
        (row) => row.kind === "session" && row.session.id === "perm"
    );
    assert.equal(routedPerm.active, true);
    assert.equal(routedPerm.status.needsAttention, true);
    assert.ok(routed.rows.indexOf(routedPerm) < routed.rows.findIndex((row) => row.kind === "group"));
    assert.equal(
        routed.rows.filter((row) => row.kind === "session" && row.session.id === "perm").length,
        1
    );

    const onlyRunning = model.buildRowModel({
        sessions: [{ id: "run", serverId: "studio", title: "Run", updated: 10, busy: true, status: "busy" }],
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        branchFor: () => "",
    });
    assert.ok(!onlyRunning.rows.some((row) => row.kind === "section"));
    assert.equal(onlyRunning.rows[0].kind, "session");
});

test("anchors a clicked unread session in the unread bucket while routed", () => {
    const sessions = [
        { id: "u1", serverId: "studio", title: "Unread", updated: 300 },
        { id: "idle", serverId: "studio", title: "Idle", updated: 100 },
    ];
    const base = {
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: { serverId: "studio", id: "u1" },
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: { studio: { u1: true } },
        branchFor: () => "",
    };
    const unanchored = model.buildRowModel(base);
    assert.equal(unanchored.rows[0].kind, "group");
    assert.ok(
        unanchored.rows.some(
            (row) => row.kind === "session" && row.session.id === "u1" && row.active && !row.unread
        )
    );

    const anchored = model.buildRowModel(
        Object.assign({}, base, { anchoredUnreadKey: "studio\nu1" })
    );
    assert.equal(anchored.rows[0].kind, "session");
    assert.equal(anchored.rows[0].session.id, "u1");
    assert.equal(anchored.rows[0].unread, false);
    assert.equal(anchored.rows[0].active, true);
    assert.equal(anchored.rows[0].showServer, true);
    assert.equal(anchored.rows[1].kind, "divider");
    const anchoredGroup = anchored.rows.find((row) => row.kind === "group");
    assert.equal(anchoredGroup.count, 1);
    assert.equal(anchoredGroup.liftedCount, 1);
    assert.equal(anchoredGroup.hasActive, false);

    const byRowKey = model.buildRowModel(
        Object.assign({}, base, { anchoredUnreadKey: "session:studio:u1" })
    );
    assert.equal(byRowKey.rows[0].session.id, "u1");
    assert.equal(byRowKey.rows[0].active, true);
});

test("filters sessions to active, unread, attention, pinned, and error with activeOnly", () => {
    const sessions = [
        { id: "pin", serverId: "studio", title: "Pinned", updated: 100 },
        { id: "perm", serverId: "studio", title: "Perm", updated: 90, status: "waiting-permission" },
        { id: "run", serverId: "studio", title: "Run", updated: 80, busy: true, status: "busy" },
        { id: "unread", serverId: "studio", title: "Unread", updated: 70 },
        { id: "err", serverId: "studio", title: "Error", updated: 60, status: "error" },
        { id: "routed", serverId: "studio", title: "Routed", updated: 50 },
        { id: "idle", serverId: "studio", title: "Idle", updated: 40 },
        { id: "cloud-idle", serverId: "cloud", title: "Cloud idle", updated: 30 },
    ];
    const result = model.buildRowModel({
        sessions,
        servers: [
            { key: "cloud", name: "cloud", state: "ready" },
            { key: "studio", name: "studio", state: "ready" },
        ],
        routed: { serverId: "studio", id: "routed" },
        uiState: {
            groupByProject: false,
            latestFirst: true,
            activeOnly: true,
            pinnedSessions: { "studio\npin": true },
        },
        unreadByServer: { studio: { unread: true } },
        branchFor: () => "",
    });
    const sessionIds = result.rows
        .filter((row) => row.kind === "session")
        .map((row) => row.session.id);
    assert.deepEqual(sessionIds, [
        "pin",
        "perm",
        "run",
        "unread",
        "err",
        "routed",
    ]);
    assert.ok(!sessionIds.includes("idle"));
    assert.ok(!sessionIds.includes("cloud-idle"));
    const groups = result.rows.filter((row) => row.kind === "group");
    assert.deepEqual(groups.map((row) => row.groupKey), ["studio"]);
    assert.equal(groups[0].count, 2);
    assert.equal(groups[0].liftedCount, 4);
    assert.equal(groups[0].hasActive, true);
    assert.equal(groups[0].activeHidden, false);
    assert.equal(groups[0].hasError, true);
});

test("sorts groups by latest activity with manual order taking precedence", () => {
    const sessions = [
        { id: "cloud-one", serverId: "cloud", title: "Cloud", updated: 50 },
        { id: "studio-one", serverId: "studio", title: "Studio", updated: 100 },
        { id: "work-one", serverId: "work1", title: "Work", updated: 75 },
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
        { key: "work1", name: "work1", state: "ready" },
    ];
    const build = (uiState) =>
        model.buildRowModel({
            sessions,
            servers,
            routed: null,
            uiState,
            unreadByServer: {},
            branchFor: () => "",
        });
    const base = { groupByProject: false, latestFirst: true };
    const byName = build(Object.assign({}, base, { groupSort: "name" }));
    assert.deepEqual(byName.order, ["cloud", "studio", "work1"]);
    assert.equal(byName.rows.find((row) => row.kind === "group" && row.groupKey === "studio").latestActivity, 100);
    assert.equal(byName.rows.find((row) => row.kind === "group" && row.groupKey === "cloud").firstGroup, true);
    assert.equal(byName.rows.find((row) => row.kind === "group" && row.groupKey === "studio").firstGroup, false);

    const byActivity = build(Object.assign({}, base, { groupSort: "activity" }));
    assert.deepEqual(byActivity.order, ["studio", "work1", "cloud"]);

    const manual = build(
        Object.assign({}, base, { groupSort: "activity", serverOrder: ["cloud"] })
    );
    assert.deepEqual(manual.order, ["cloud", "studio", "work1"]);
});

test("exposes activeHidden, collapsed metadata, server states, and empty listed servers", () => {
    const sessions = [
        { id: "routed", serverId: "studio", title: "Routed", updated: 30 },
        { id: "other", serverId: "studio", title: "Other", updated: 40 },
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
        { key: "work1", name: "work1", state: "stopped" },
        { key: "auth-srv", name: "Auth", state: "auth" },
    ];
    const base = {
        sessions,
        servers,
        routed: { serverId: "studio", id: "routed" },
        unreadByServer: {},
        branchFor: () => "",
    };
    const result = model.buildRowModel(
        Object.assign({}, base, {
            uiState: {
                groupByProject: false,
                latestFirst: true,
                visibleServers: { studio: 1 },
            },
        })
    );
    const groupRows = result.rows.filter((row) => row.kind === "group");
    assert.deepEqual(
        groupRows.map((row) => row.groupKey),
        ["auth-srv", "cloud", "studio", "work1"]
    );
    const cloud = groupRows.find((row) => row.groupKey === "cloud");
    assert.equal(cloud.count, 0);
    assert.equal(cloud.liftedCount, 0);
    assert.equal(cloud.totalCount, 0);
    assert.equal(cloud.serverState, "ready");
    assert.equal(cloud.defaultServerKey, "cloud");
    assert.equal(cloud.firstGroup, false);
    const studio = groupRows.find((row) => row.groupKey === "studio");
    assert.equal(studio.count, 2);
    assert.equal(studio.hasActive, true);
    assert.equal(studio.activeHidden, true);
    assert.equal(studio.serverState, "ready");
    assert.equal(studio.firstGroup, false);
    const work = groupRows.find((row) => row.groupKey === "work1");
    assert.equal(work.serverState, "stopped");
    const auth = groupRows.find((row) => row.groupKey === "auth-srv");
    assert.equal(auth.serverState, "auth");
    assert.equal(auth.firstGroup, true);

    const collapsed = model.buildRowModel(
        Object.assign({}, base, {
            uiState: {
                groupByProject: false,
                latestFirst: true,
                collapsedServers: { studio: true },
            },
        })
    );
    const collapsedStudio = collapsed.rows.find(
        (row) => row.kind === "group" && row.groupKey === "studio"
    );
    assert.equal(collapsedStudio.collapsed, true);
    assert.equal(collapsedStudio.hasActive, true);
    assert.equal(collapsedStudio.activeHidden, true);
    assert.ok(
        !collapsed.rows.some((row) => row.kind === "session" && row.session.id === "routed")
    );

    const empty = model.buildRowModel({
        sessions: [],
        servers,
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        branchFor: () => "",
    });
    assert.deepEqual(empty.rows, []);

    const onlyDeleted = model.buildRowModel({
        sessions: [sessions[0]],
        servers,
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        deletedSessions: { "studio\nrouted": true },
        branchFor: () => "",
    });
    assert.deepEqual(onlyDeleted.rows, []);

    const activeOnly = model.buildRowModel(
        Object.assign({}, base, {
            uiState: { groupByProject: false, latestFirst: true, activeOnly: true, visibleServers: { studio: 1 } },
        })
    );
    assert.ok(activeOnly.rows.every((row) => row.kind !== "group" || row.groupKey === "studio"));
    assert.ok(!activeOnly.rows.some((row) => row.kind === "group" && row.count === 0));
});

test("computes project group server targets, hides redundant worktrees, and ages rows", () => {
    const NOW = 1_000_000_000_000;
    const sessions = [
        {
            id: "studio-s",
            serverId: "studio",
            directory: "/repo/app",
            projectId: "p1",
            title: "Studio",
            updated: NOW - 5 * 60_000,
        },
        {
            id: "cloud-c",
            serverId: "cloud",
            directory: "/repo/app-cloud",
            projectId: "p1",
            title: "Cloud",
            updated: NOW,
        },
    ];
    const servers = [
        { key: "cloud", name: "cloud", state: "ready" },
        { key: "studio", name: "studio", state: "ready" },
    ];
    const base = {
        sessions,
        servers,
        routed: null,
        uiState: { groupByProject: true, latestFirst: true },
        unreadByServer: {},
        projectNames: { "studio\np1": "app", "cloud\np1": "app" },
        nowMs: NOW,
        branchFor: () => "",
    };
    const result = model.buildRowModel(base);
    const groups = result.rows.filter((row) => row.kind === "group");
    assert.equal(groups.length, 1);
    const group = groups[0];
    assert.equal(group.label, "app");
    assert.equal(group.defaultServerKey, "cloud");
    assert.equal(group.defaultDirectory, "/repo/app-cloud");
    assert.equal(group.latestActivity, NOW);
    assert.deepEqual(group.serverTargets, [
        { serverKey: "cloud", serverLabel: "cloud", serverState: "ready", directory: "/repo/app-cloud" },
        { serverKey: "studio", serverLabel: "studio", serverState: "ready", directory: "/repo/app" },
    ]);
    const studio = result.rows.find(
        (row) => row.kind === "session" && row.session.id === "studio-s"
    );
    const cloud = result.rows.find(
        (row) => row.kind === "session" && row.session.id === "cloud-c"
    );
    assert.equal(studio.grouped, true);
    assert.equal(studio.inProjectGroup, true);
    assert.equal(studio.groupLabel, "app");
    assert.equal(studio.hideWorktree, true);
    assert.equal(studio.age, "5m");
    assert.equal(cloud.inProjectGroup, true);
    assert.equal(cloud.groupLabel, "app");
    assert.equal(cloud.hideWorktree, false);
    assert.equal(cloud.age, "now");

    const later = model.buildRowModel(
        Object.assign({}, base, { nowMs: NOW + 60_000 })
    );
    const studioLater = later.rows.find(
        (row) => row.kind === "session" && row.session.id === "studio-s"
    );
    assert.equal(studioLater.age, "6m");
    assert.notEqual(studioLater.version, studio.version);

    const serverMode = model.buildRowModel(
        Object.assign({}, base, { uiState: { groupByProject: false, latestFirst: true } })
    );
    const serverRow = serverMode.rows.find(
        (row) => row.kind === "session" && row.session.id === "studio-s"
    );
    assert.equal(serverRow.inProjectGroup, false);
    assert.equal(serverRow.hideWorktree, false);
    assert.equal(serverRow.groupLabel, "");
});

test("computes pagination nextStep, canShowFewer, and emits a fewer row when all sessions are visible", () => {
    const makeSessions = (count) =>
        Array.from({ length: count }, (_, index) => ({
            id: `s-${index}`,
            serverId: "studio",
            title: `Session ${index}`,
            updated: index,
        }));
    const servers = [{ key: "studio", name: "studio", state: "ready" }];
    const build = (sessions, uiState) =>
        model.buildRowModel({
            sessions,
            servers,
            routed: null,
            uiState: Object.assign(
                { groupByProject: false, latestFirst: true },
                uiState
            ),
            unreadByServer: {},
            branchFor: () => "",
        });

    const eight = build(makeSessions(8), {});
    let more = eight.rows.find((row) => row.kind === "more");
    assert.equal(more.remaining, 2);
    assert.equal(more.nextStep, 2);
    assert.equal(more.canShowFewer, false);
    assert.ok(!eight.rows.some((row) => row.kind === "fewer"));

    const expanded = build(makeSessions(8), { visibleServers: { studio: 12 } });
    assert.ok(!expanded.rows.some((row) => row.kind === "more"));
    const fewer = expanded.rows.find((row) => row.kind === "fewer");
    assert.ok(fewer);
    assert.equal(fewer.key, "fewer:s:studio");
    assert.equal(fewer.groupKey, "studio");
    assert.equal(fewer.groupByProject, false);

    const many = build(makeSessions(20), { visibleServers: { studio: 12 } });
    more = many.rows.find((row) => row.kind === "more");
    assert.equal(more.remaining, 8);
    assert.equal(more.nextStep, 6);
    assert.equal(more.canShowFewer, true);
});

test("skips archived sessions and versions archiving state", () => {
    const sessions = [
        { id: "keep", serverId: "studio", title: "Keep", updated: 10 },
        { id: "arch", serverId: "studio", title: "Archived", updated: 20 },
        { id: "busy", serverId: "studio", title: "Busy", updated: 30 },
    ];
    const result = model.buildRowModel({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        archivedSessions: { "studio\narch": true },
        archivingSessions: { "studio\nbusy": true },
        branchFor: () => "",
    });
    const ids = result.rows
        .filter((row) => row.kind === "session")
        .map((row) => row.session.id);
    assert.deepEqual(ids, ["busy", "keep"]);
    const busy = result.rows.find(
        (row) => row.kind === "session" && row.session.id === "busy"
    );
    assert.equal(busy.archiving, true);
    assert.equal(busy.deleting, false);
    const plain = model.buildRowModel({
        sessions,
        servers: [{ key: "studio", name: "studio", state: "ready" }],
        routed: null,
        uiState: { groupByProject: false, latestFirst: true },
        unreadByServer: {},
        branchFor: () => "",
    });
    const plainBusy = plain.rows.find(
        (row) => row.kind === "session" && row.session.id === "busy"
    );
    assert.equal(plainBusy.archiving, false);
    assert.notEqual(busy.version, plainBusy.version);
});
