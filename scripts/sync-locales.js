"use strict";

// Regenerates the host-readable catalogs from the bundled source catalogs.
const fs = require("fs");
const path = require("path");
const catalogs = require("../i18n");

const dir = path.join(__dirname, "..", "locales");
fs.mkdirSync(dir, { recursive: true });
for (const id of ["en", "ru"]) {
    const file = path.join(dir, `${id}.json`);
    fs.writeFileSync(file, `${JSON.stringify(catalogs[id], null, 2)}\n`);
}
