# Neon community storage

Set `NEON_DATABASE_URL` in the server environment to the pooled Neon PostgreSQL
connection string. Keep it out of the repository and browser. Use TLS with
certificate verification. Initialize the dedicated schema before starting:

```sh
npm run db:neon:init
npm run db:neon:check
npm start
```

The check writes and removes its own temporary test messages. The health
endpoint is `GET /api/health/community-storage`.

When `NEON_DATABASE_URL` is set, Neon is the default community provider.
Without it, the existing Supabase configuration is used, or SQLite when
Supabase is unconfigured. To explicitly select a provider, set
`COMMUNITY_STORAGE_PROVIDER=neon` or `supabase`. Restart the server after
changing configuration. The provider remains fixed for the process lifetime.
Switching providers does not copy existing messages. Export and review any
existing history before migrating it.

Neon also stores requests, favorites, playlists, listening history and play
counts. The bundled catalog remains in local SQLite and is rebuilt as needed.
Active room playback and membership remain in one Socket.IO process. Existing
local library data is not automatically imported into Neon.

## Production checklist

1. Claim the Neon project into your organization. Claiming rotates the
   connection string. Copy the new pooled URL from Neon into the server's
   `NEON_DATABASE_URL` secret environment variable.
2. Start the server with that secret configured. Schema initialization is
   idempotent. The standalone `npm run db:neon:init` and
   `npm run db:neon:check` commands remain available.
3. Run `node scripts/check-neon-library.js` against a dedicated test database
   to verify library CRUD. It removes its own test records. For a one-time
   deployment check, set `VERIFY_NEON_LIBRARY_ON_START=true`, then remove it.
4. Set `NODE_ENV=production` and `CORS_ORIGIN` to the comma-separated HTTPS
   origins of the deployed frontend and backend. Run one backend instance
   for room synchronization.
5. Run `npm test`. With a dedicated test Neon database configured, run
   `npm run test:production` for a production-mode two-client smoke test.
   It writes and removes its own room test message.
6. Check `/api/health/ready` after deployment. Monitor Neon usage and backups.

The browser identity used for community edits is anonymous and stored locally.
It does not provide account recovery or verified user authentication.
Avoid enabling the ephemeral-storage overrides for production data.

Neon Free has usage limits. Review [current limits](https://neon.com/docs/introduction/plans)
and monitor usage. Claimable projects expire unless transferred to an owned
Neon organization. Claim the project before using it for production data.
