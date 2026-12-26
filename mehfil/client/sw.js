/* =========================================================
   MEHFIL — PWA Service Worker
   App-shell caching only. Live APIs and media stay network-only.
   ========================================================= */
"use strict";

const CACHE_NAME = "mehfil-shell-v6";
const APP_SHELL = [
    "/",
    "/index.html",
    "/manifest.webmanifest",
    "/css/style.css",
    "/css/modals.css",
    "/css/lounge.css?v=5",
    "/vendor/fontawesome/css/fontawesome.min.css",
    "/vendor/fontawesome/css/solid.min.css",
    "/vendor/fontawesome/css/regular.min.css",
    "/vendor/fontawesome/css/brands.min.css",
    "/vendor/fontawesome/webfonts/fa-solid-900.woff2",
    "/vendor/fontawesome/webfonts/fa-regular-400.woff2",
    "/vendor/fontawesome/webfonts/fa-brands-400.woff2",
    "/js/api.js",
    "/js/socket.js?v=6",
    "/js/player.js",
    "/js/visualizer.js",
    "/js/app.js?v=5",
    "/js/rooms.js?v=5",
    "/js/pwa.js",
    "/icons/icon-192.png",
    "/icons/mehfil-mark.svg",
    "/icons/icon-512.png",
    "/icons/apple-touch-icon.png"
];

self.addEventListener("install", event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(APP_SHELL))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(
                keys
                    .filter(key => key.startsWith("mehfil-shell-") && key !== CACHE_NAME)
                    .map(key => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", event => {
    const request = event.request;
    if (request.method !== "GET") return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    // Never serve API, serverless, or Socket.IO responses from the app-shell cache.
    if (
        url.pathname.startsWith("/api/") ||
        url.pathname.startsWith("/.netlify/") ||
        url.pathname.startsWith("/socket.io/")
    ) return;

    event.respondWith((async () => {
        // Cache storage can be unavailable in private/restricted browser contexts.
        // It must never prevent a normal online request from reaching the network.
        let cache = null;
        try {
            cache = await caches.open(CACHE_NAME);
        } catch (cacheError) {
            console.warn("[MEHFIL PWA] Cache storage unavailable:", cacheError);
        }

        try {
            const response = await fetch(request);
            if (cache && response && response.ok && response.type === "basic") {
                try {
                    await cache.put(request, response.clone());
                } catch (cacheError) {
                    // A cache quota issue must not prevent the online response.
                    console.warn("[MEHFIL PWA] Cache update skipped:", cacheError);
                }
            }
            return response;
        } catch (networkError) {
            if (cache) {
                try {
                    const cached = await cache.match(request);
                    if (cached) return cached;

                    if (request.mode === "navigate") {
                        const appShell = await cache.match("/index.html");
                        if (appShell) return appShell;
                    }
                } catch (cacheError) {
                    console.warn("[MEHFIL PWA] Offline cache lookup failed:", cacheError);
                }
            }
            return Response.error();
        }
    })());
});
