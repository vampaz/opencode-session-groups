"use strict";

const model = require("./model");

const SESSIONS_PER_PAGE = model.SESSIONS_PER_PAGE;

function defaultState() {
    return {
        collapsedServers: {},
        collapsedProjects: {},
        visibleServers: {},
        visibleProjects: {},
        pinnedSessions: {},
        serverOrder: [],
        projectOrder: [],
        groupByProject: false,
        latestFirst: true,
        groupSort: "name",
        activeOnly: false,
    };
}

function copyMap(value) {
    const copy = {};
    if (!value || typeof value !== "object") return copy;
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) copy[keys[i]] = value[keys[i]];
    return copy;
}

function normalizeState(value) {
    const source = value && typeof value === "object" ? value : {};
    return {
        collapsedServers: copyMap(source.collapsedServers),
        collapsedProjects: copyMap(source.collapsedProjects),
        visibleServers: copyMap(source.visibleServers),
        visibleProjects: copyMap(source.visibleProjects),
        pinnedSessions: copyMap(source.pinnedSessions),
        serverOrder: Array.isArray(source.serverOrder) ? source.serverOrder.slice() : [],
        projectOrder: Array.isArray(source.projectOrder) ? source.projectOrder.slice() : [],
        groupByProject: source.groupByProject === true,
        latestFirst: source.latestFirst !== false,
        groupSort: source.groupSort === "activity" ? "activity" : "name",
        activeOnly: source.activeOnly === true,
    };
}

function updateState(store, updater) {
    const current = normalizeState(store.Get());
    const rawNext = typeof updater === "function" ? updater(current) : current;
    if (rawNext === current) return current;
    const next = normalizeState(rawNext || current);
    store.Set(next);
    return next;
}

function stateValue(store) {
    return normalizeState(store.Get());
}

function sessionPinKey(serverKey, sessionId) {
    return `${serverKey || "local"}\n${sessionId}`;
}

function togglePinSession(store, serverKey, sessionId) {
    if (!sessionId) return stateValue(store);
    const key = sessionPinKey(serverKey, sessionId);
    return updateState(store, (value) => {
        const pinnedSessions = copyMap(value.pinnedSessions);
        if (pinnedSessions[key] === true) delete pinnedSessions[key];
        else pinnedSessions[key] = true;
        return Object.assign({}, value, { pinnedSessions });
    });
}

function unpinSession(store, serverKey, sessionId) {
    if (!sessionId) return stateValue(store);
    const key = sessionPinKey(serverKey, sessionId);
    return updateState(store, (value) => {
        if (!Object.prototype.hasOwnProperty.call(value.pinnedSessions, key)) return value;
        const pinnedSessions = copyMap(value.pinnedSessions);
        delete pinnedSessions[key];
        return Object.assign({}, value, { pinnedSessions });
    });
}

function toggleGroupByProject(store) {
    return updateState(store, (value) =>
        Object.assign({}, value, { groupByProject: !value.groupByProject })
    );
}

function toggleLatestFirst(store) {
    return updateState(store, (value) =>
        Object.assign({}, value, { latestFirst: !value.latestFirst })
    );
}

function setGroupSort(store, value) {
    const next = value === "activity" ? "activity" : "name";
    return updateState(store, (state) => {
        if (state.groupSort === next) return state;
        return Object.assign({}, state, { groupSort: next });
    });
}

function toggleGroupSort(store) {
    return updateState(store, (value) =>
        Object.assign({}, value, {
            groupSort: value.groupSort === "activity" ? "name" : "activity",
        })
    );
}

function toggleActiveOnly(store) {
    return updateState(store, (value) =>
        Object.assign({}, value, { activeOnly: !value.activeOnly })
    );
}

function toggleGroup(store, key, projectMode) {
    const collapsedField = projectMode ? "collapsedProjects" : "collapsedServers";
    const visibleField = projectMode ? "visibleProjects" : "visibleServers";
    return updateState(store, (value) => {
        const collapsed = copyMap(value[collapsedField]);
        const visible = copyMap(value[visibleField]);
        const nextCollapsed = !collapsed[key];
        collapsed[key] = nextCollapsed;
        if (nextCollapsed) delete visible[key];
        return Object.assign({}, value, {
            [collapsedField]: collapsed,
            [visibleField]: visible,
        });
    });
}

function collapseAllGroups(store, projectMode, keys) {
    const collapsedField = projectMode ? "collapsedProjects" : "collapsedServers";
    const visibleField = projectMode ? "visibleProjects" : "visibleServers";
    const list = Array.isArray(keys) ? keys : [];
    return updateState(store, (value) => {
        if (list.length === 0) return value;
        const collapsed = copyMap(value[collapsedField]);
        const visible = copyMap(value[visibleField]);
        for (let i = 0; i < list.length; i++) {
            const key = list[i];
            if (!key) continue;
            collapsed[key] = true;
            delete visible[key];
        }
        return Object.assign({}, value, {
            [collapsedField]: collapsed,
            [visibleField]: visible,
        });
    });
}

function expandAllGroups(store, projectMode) {
    const collapsedField = projectMode ? "collapsedProjects" : "collapsedServers";
    return updateState(store, (value) => {
        if (Object.keys(value[collapsedField]).length === 0) return value;
        return Object.assign({}, value, { [collapsedField]: {} });
    });
}

function resetGroupOrder(store, projectMode) {
    const field = projectMode ? "projectOrder" : "serverOrder";
    return updateState(store, (value) => {
        if (!value[field] || value[field].length === 0) return value;
        return Object.assign({}, value, { [field]: [] });
    });
}

function showMore(store, key, projectMode) {
    const field = projectMode ? "visibleProjects" : "visibleServers";
    return updateState(store, (value) => {
        const source = value[field];
        const current =
            typeof source[key] === "number" && source[key] > 0 ? source[key] : SESSIONS_PER_PAGE;
        const next = copyMap(source);
        next[key] = current + SESSIONS_PER_PAGE;
        return Object.assign({}, value, { [field]: next });
    });
}

function resetVisibleLimit(store, key, projectMode) {
    const field = projectMode ? "visibleProjects" : "visibleServers";
    return updateState(store, (value) => {
        const source = value[field];
        if (!Object.prototype.hasOwnProperty.call(source, key)) return value;
        const next = copyMap(source);
        delete next[key];
        return Object.assign({}, value, { [field]: next });
    });
}

function ensureGroupVisible(store, key, projectMode, minVisible) {
    const collapsedField = projectMode ? "collapsedProjects" : "collapsedServers";
    const visibleField = projectMode ? "visibleProjects" : "visibleServers";
    return updateState(store, (value) => {
        const collapsed = copyMap(value[collapsedField]);
        const visible = copyMap(value[visibleField]);
        let changed = false;
        if (collapsed[key]) {
            delete collapsed[key];
            changed = true;
        }
        const current =
            typeof visible[key] === "number" && visible[key] > 0 ? visible[key] : SESSIONS_PER_PAGE;
        if (typeof minVisible === "number" && minVisible > current) {
            visible[key] = minVisible;
            changed = true;
        }
        if (!changed) return value;
        return Object.assign({}, value, {
            [collapsedField]: collapsed,
            [visibleField]: visible,
        });
    });
}

function reorderGroups(store, projectMode, displayedOrder, draggedKey, targetKey, placement) {
    const field = projectMode ? "projectOrder" : "serverOrder";
    let changed = false;
    updateState(store, (value) => {
        const nextOrder = model.reorderOrder(
            value[field],
            displayedOrder,
            draggedKey,
            targetKey,
            placement
        );
        if (!nextOrder) return value;
        changed = true;
        return Object.assign({}, value, { [field]: nextOrder });
    });
    return changed;
}

module.exports = {
    SESSIONS_PER_PAGE,
    defaultState,
    normalizeState,
    stateValue,
    updateState,
    sessionPinKey,
    togglePinSession,
    unpinSession,
    toggleGroupByProject,
    toggleLatestFirst,
    setGroupSort,
    toggleGroupSort,
    toggleActiveOnly,
    toggleGroup,
    collapseAllGroups,
    expandAllGroups,
    resetGroupOrder,
    showMore,
    resetVisibleLimit,
    ensureGroupVisible,
    reorderGroups,
};
