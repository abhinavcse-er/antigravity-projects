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

Only community and room chat use Neon. Catalog, favorites, playlists and
listening history retain their existing SQLite storage. Active room playback
and membership remain in one Socket.IO process.

Neon Free has usage limits. Review [current limits](https://neon.com/docs/introduction/plans)
and monitor usage. Claimable projects expire unless transferred to an owned
Neon organization. Claim the project before using it for production data.
