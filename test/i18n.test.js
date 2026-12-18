"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const i18n = require("../i18n");

const LOCALES = path.join(__dirname, "..", "locales");
const en = JSON.parse(fs.readFileSync(path.join(LOCALES, "en.json"), "utf8"));
const ru = JSON.parse(fs.readFileSync(path.join(LOCALES, "ru.json"), "utf8"));

function has(table, key) {
    return Object.prototype.hasOwnProperty.call(table, key);
}

function usedKeys() {
    const keys = new Set();
    for (const file of ["init.js", "model.js"]) {
        const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
        const pattern = /(?:\bt|i18n\.t)\(\s*"([^"]+)"/g;
        let match;
        while ((match = pattern.exec(source))) keys.add(match[1]);
    }
    return keys;
}

function hasMessage(table, key) {
    if (has(table, key)) return true;
    return has(table, `${key}.one`) || has(table, `${key}.other`);
}

test("locale catalogs match the bundled sources and cover every UI string", () => {
    assert.deepEqual(en, i18n.en);
    assert.deepEqual(ru, i18n.ru);
    for (const key of Object.keys(en)) {
        assert.ok(has(ru, key), `Russian catalog is missing ${key}`);
    }
    for (const key of usedKeys()) {
        assert.ok(hasMessage(en, key), `English catalog is missing ${key}`);
        assert.ok(hasMessage(ru, key), `Russian catalog is missing ${key}`);
    }
});

test("falls back to English for unsupported locales", () => {
    i18n.configure(null);
    i18n.setLocale("de");
    assert.equal(i18n.t("app.title"), "Sessions");
    assert.equal(i18n.t("session.count", { count: 1 }), "1 session");
    assert.equal(i18n.t("session.count", { count: 3 }), "3 sessions");
    assert.equal(i18n.t("session.delete.body", { title: "Demo" }), 'Delete "Demo"? This cannot be undone.');
});

test("uses Russian plural forms and interpolated strings", () => {
    i18n.configure(null);
    i18n.setLocale("ru");
    assert.equal(i18n.t("app.title"), "Сессии");
    assert.equal(i18n.t("session.count", { count: 1 }), "1 сессия");
    assert.equal(i18n.t("session.count", { count: 3 }), "3 сессии");
    assert.equal(i18n.t("session.count", { count: 5 }), "5 сессий");
    assert.equal(
        i18n.t("session.delete.body", { title: "Тест" }),
        "Удалить «Тест»? Это действие нельзя отменить."
    );
});
