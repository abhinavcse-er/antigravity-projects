"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

// Isolate the SQLite file so this smoke test never touches a developer's data.
const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mehfil-readiness-"));
process.env.DB_PATH = path.join(tempDirectory, "health-check.db");

const apiRouter = require("../server/routes/api");

test("Render readiness endpoint returns HTTP 200 when the API database is ready", async () => {
    const app = express();
    app.use("/api", apiRouter);

    const server = await new Promise((resolve, reject) => {
        const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
        instance.once("error", reject);
    });

    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/api/health/ready`,
            { signal: AbortSignal.timeout(4000) }
        );

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
            status: "ready",
            service: "mehfil-backend"
        });
    } finally {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
});
