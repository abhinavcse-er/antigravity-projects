"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Use the browser client shipped with the same Socket.IO package as the server.
// This keeps frontend and backend protocol versions aligned without a runtime CDN request.
const socketPackageRoot = path.resolve(path.dirname(require.resolve("socket.io")), "..");
const source = path.join(socketPackageRoot, "client-dist", "socket.io.min.js");
const destination = path.join(__dirname, "..", "client", "js", "vendor", "socket.io.min.js");

if (!fs.existsSync(source)) {
    throw new Error(
        "Socket.IO browser bundle was not found at " + source +
        ". Reinstall dependencies with npm ci and run npm run build again."
    );
}

fs.mkdirSync(path.dirname(destination), { recursive: true });
fs.copyFileSync(source, destination);
console.log("Built local Socket.IO client:", path.relative(process.cwd(), destination));
