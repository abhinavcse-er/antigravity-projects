# MEHFIL Studio

Studio adds a responsive personal workspace alongside the existing lounge. Browse and search the catalog by mood, save favorites, create playlists, and add or remove tracks. The Player link opens the existing lounge with the selected track ready to play.

## Run locally

Use Node.js 22.13 or newer with built-in SQLite support.

```sh
npm ci
npm start
```

Open [Studio](http://localhost:3000/studio.html) or the [original lounge](http://localhost:3000). Run `npm test` for the test suite.

## Workspace access

The first visit creates a private workspace and a session cookie. Open **Workspace access** and save the recovery key shown in that tab. Enter it on another device to recover the workspace. Anyone with the key can access it, so keep it private. Recovery keys and session tokens are stored as hashes on the server. The key is displayed in the creating or recovering tab.

## Deployment

Studio requires the Node server and writable persistent SQLite storage. Set `STUDIO_DB_PATH` to an absolute file path on a persistent disk, or set `DB_PATH` to a file on that disk to place `studio.sqlite` beside it. Back up SQLite consistently, including its WAL when applicable. Render's temporary filesystem can lose workspaces on redeploy. Static-only hosting cannot serve the Studio API. Use HTTPS in production so the session cookie is secure.

This is a single-instance workspace implementation. It does not include subscriptions, billing, email accounts, or a multi-instance database. Review security, backups, and music licensing before a public launch.
