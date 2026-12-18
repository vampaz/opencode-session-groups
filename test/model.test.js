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
    assert.equal(sessionRows[1].status.kind, "idle");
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
            "pin-new",
            "pin-old",
            "unread",
            "session-groups-top-divider",
            "group:s:cloud",
            "cloud-group",
            "group:s:studio",
            "studio-group",
        ]
    );
    const pinnedNew = result.rows[0];
    const pinnedOld = result.rows[1];
    const unread = result.rows[2];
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
    assert.equal(routed.rows[0], routedRow);
    assert.equal(routed.rows.filter((row) => row.kind === "session" && row.session.id === "pin-new").length, 1);
    assert.deepEqual(routed.groups.get("studio").sessions.map((session) => session.id), ["studio-group"]);

    const oldestFirst = build({
        uiState: Object.assign({}, baseUi, { latestFirst: false }),
    });
    assert.equal(oldestFirst.rows[0].session.id, "pin-old");
    assert.equal(oldestFirst.rows[1].session.id, "pin-new");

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
            "pin-run",
            "pin-idle",
            "run-new",
            "run-old",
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
    assert.equal(result.rows[2], byId["run-new"]);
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
    for (const row of projectGroups) {
        assert.equal(row.defaultDirectory, "");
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
