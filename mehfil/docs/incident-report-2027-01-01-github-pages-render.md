# MEHFIL incident report — 2027-01-01

## Summary

MEHFIL was moved to GitHub Pages for the frontend while keeping the Node.js API and Socket.IO service on Render. The page loaded, but several features initially appeared unavailable. Investigation found separate frontend startup, cross-origin configuration, and Community Baithak storage issues.

At the end of this session:
- The GitHub Pages frontend loads.
- Song search and playback were confirmed working by the user.
- The live indicator was visible.
- Socket.IO WebSocket upgrade was confirmed by the browser with HTTP **101 Switching Protocols**; the user also reported `MehfilSocket.isConnected()` as `true`.
- The Community Baithak storage provider was switched to the Render service's local SQLite database and the Render deployment was confirmed live.
- **Baithak read/post behaviour still needs a final browser test.** Do not mark chat fully verified until messages can be loaded and a new message can be posted.

## Environment

- Frontend: `https://abhinavcse-er.github.io/antigravity-projects/`
- Backend: `https://mehfil-backend-ing6.onrender.com`
- Repository: `abhinavcse-er/antigravity-projects`
- Backend service: `mehfil-backend` (Render)
- Netlify origin retained for compatibility: `https://apnimehfill.netlify.app`

## Problems found and fixes

### 1. PWA precache contained a duplicate URL

**Symptom**

The browser console showed:

```
InvalidStateError: Cache.addAll(): duplicate requests
```

**Cause**

The service-worker app-shell list included the same request more than once.

**Fix**

Removed the duplicate `"./"` entry from `mehfil/client/sw.js`.

**Commit**

- `31d7d07a84437d1caf50e702ed61b1dec7e0118a` — Fix duplicate service worker precache URL.

**Verification**

After the change and a service-worker refresh, the duplicate `Cache.addAll()` error no longer appeared in the supplied fresh console output. The PWA logged that its service worker was ready.

### 2. GitHub Pages origin was rejected by Render CORS

**Symptom**

A direct Socket.IO polling handshake from the GitHub Pages site failed in the browser with a CORS message. The backend response advertised only:

```
https://apnimehfill.netlify.app
```

while the page origin was:

```
https://abhinavcse-er.github.io
```

**Fix**

- Updated Render's `CORS_ORIGIN` setting to allow both the existing Netlify origin and the GitHub Pages origin.
- Updated `mehfil/server/config.js` to parse a comma-separated `CORS_ORIGIN` value into an origin allow-list used by both Express CORS and Socket.IO.

**Commit**

- `e60373f0b45e6742610c0f32c215a800b874e963` — Allow GitHub Pages and Netlify origins for MEHFIL API.

**Verification**

The direct browser test:

```js
fetch("https://mehfil-backend-ing6.onrender.com/socket.io/?EIO=4&transport=polling")
  .then(response => response.text())
  .then(console.log)
  .catch(console.error);
```

returned an Engine.IO handshake payload containing a `sid`, `upgrades: ["websocket"]`, `pingInterval`, and `pingTimeout`. This confirmed that the browser could reach the Socket.IO polling endpoint after the CORS change.

### 3. Dynamically loaded frontend scripts could miss DOMContentLoaded

**Symptom**

The Socket.IO client library was present, but the app's startup path did not reliably initialize the realtime manager. The browser initially showed `window.MehfilSocket` as undefined and no Socket.IO connection request.

**Cause**

`mehfil/client/index.html` loads JavaScript files dynamically and sequentially. `app.js` originally registered only a `DOMContentLoaded` listener. If that event had already fired before the dynamically appended `app.js` executed, the initialization callback would never run.

**Fix**

Changed app startup in `mehfil/client/js/app.js`:
- If `document.readyState === "loading"`, wait once for `DOMContentLoaded`.
- Otherwise, initialize immediately.

Also exposed the API client explicitly in `mehfil/client/js/api.js`:

```js
window.MehfilAPI = MehfilAPI;
```

This lets `socket.js` access the client ID and API helpers through `window.MehfilAPI`.

**Commits**

- `481569d3117cf3f443af612ff6593ad227841b01` — Initialize MEHFIL app when dynamically loaded after DOM ready.
- `f922102ab0eccda36a75badcb4351b6d3619952d` — Expose MEHFIL API client to realtime socket manager.

**Verification**

The user later reported:
- `typeof MehfilSocket` → `"object"`
- `typeof window.MehfilAPI` → `"object"`
- Network → Socket showed a `socket.io/?...` WebSocket request with status **101**.
- `MehfilSocket.isConnected()` → `true`.

The user also confirmed song search, song playback, and the live indicator were working.

### 4. Community Baithak could not read its Supabase history

**Symptom**

Baithak repeatedly displayed:

```
Unable to connect to the community. Reconnecting automatically…
```

**Root cause from Render logs**

The Render application logs showed the Community API failing while trying to reach the configured Supabase project hostname:

```
getaddrinfo ENOTFOUND vhwpwefimrcusmivlqqp.supabase.co
code: ENOTFOUND
```

This is a server-side DNS resolution failure for the configured Supabase hostname. It is separate from the browser CORS issue and separate from the Socket.IO WebSocket connection.

**Interim fix**

The application already uses the local database layer for Socket.IO community message events. To make the REST history/post routes use the same store:
- Set Render environment variable `COMMUNITY_STORAGE_PROVIDER=sqlite`.
- Updated `mehfil/server/services/supabaseCommunity.js` so the community provider can be explicitly selected as `sqlite` or `supabase`. With `sqlite`, the Supabase REST adapter is disabled and the API routes use the existing SQLite database layer, matching the Socket.IO message handler.

**Commit and deployment**

- `d44ea7e2ecc8351d090c233e78c2adc1f2be7d6b` — Allow MEHFIL community storage to use SQLite fallback.
- Render deployment: `dep-dcrqqtgjo6nc73bji2cg`.
- Deployment status was checked as **live**.

**Render startup log verification**

The live deployment logged:

```
[DB] Using high-performance Node built-in SQLite engine.
[DB] Seeding curated songs and initial community baithak...
[DB] Seed completed successfully!
[COMMUNITY] Storage provider: sqlite
MEHFIL backend listening on port 10000
Your service is live
```

**Remaining verification**

After deploying this change, the user must reload the GitHub Pages site and test:
1. Open Mehfil Baithak and confirm the message history renders.
2. Post a new message and confirm it appears.
3. Open the page in a second browser/session and confirm the new message is visible there.

The fix is deployed, but these final UI checks were not yet reported as successful at the time this document was written.

## Current limitations and follow-up

- The current Community Baithak provider is SQLite on Render's temporary filesystem. This is an **interim/testing configuration**, not durable production storage.
- Render Free service storage is ephemeral. Do not promise a fixed number of days or guarantee that chat history survives a restart, redeploy, or instance replacement.
- No historic messages were migrated from the unreachable Supabase endpoint as part of this incident fix.
- The long-term task is to restore or create a valid Supabase project connection, verify its URL and server-side service key in Render, and migrate Community Baithak to durable storage. Keep the service-role key on the backend only; never commit it or expose it in frontend code.
- The existing migration plan is documented separately in `mehfil/docs/community-persistence-migration.md`.
- Do not switch back to Supabase until its project hostname is confirmed to resolve and read/post/edit/delete/like operations have been verified.
- Non-critical browser messages seen during investigation (YouTube iframe origin warnings, install-prompt banner notice, and GPU `powerPreference` warning) were not established as causes of the Baithak failure.

## Quick regression checklist

- [x] GitHub Pages page loads.
- [x] PWA duplicate precache error removed in the refreshed console.
- [x] GitHub Pages origin accepted by Render CORS.
- [x] Socket.IO polling handshake returned a session payload.
- [x] WebSocket upgrade returned HTTP 101.
- [x] User confirmed Socket.IO connected, song search works, and songs play.
- [x] Render deployed the SQLite community provider and logged it as active.
- [ ] Confirm Baithak history loads in the live UI.
- [ ] Confirm a new Baithak message can be posted.
- [ ] Confirm the message is visible from a second browser/session.
- [ ] Restore durable Supabase persistence and verify data survives a backend restart.

---
Incident date: **2027-01-01**  
Status: **Core frontend/backend connectivity restored; Baithak on interim SQLite; final chat UI test and durable storage migration pending.**
