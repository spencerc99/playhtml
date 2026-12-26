# playhtml real-time server

Real-time sync for playhtml rooms, built on PartyKit and Yjs. Run it locally with `bun dev-server` (see the root `CLAUDE.md` for variants).

## Deploying

Run the **Sync Server Deploy** workflow from the repository's Actions tab. It only starts by hand, and only deploys `main`. It type-checks and tests the server, deploys it, and checks the live server with `smoke:partykit:deploy-check`.

- **Rolling back:** each run's summary prints the version that was live before it. Run the workflow again with that ID in `rollback_to`. It rolls back before installing or building anything, so it works even when `main` is broken. A rollback changes the code only, not saved rooms, and Cloudflare refuses one that crosses a Durable Object migration.
- **Database migrations:** the workflow does not apply Supabase migrations. If the server change needs one, apply it first.
- **Busy rooms:** a room with people in it can keep running the old code for up to 5 minutes after a deploy.
- **Deploying from a laptop:** `bun run deploy-server` still works. Run `bun run build-packages` first, because the server is bundled with the built `@playhtml/common`.

The workflow uses the `CLOUDFLARE_API_TOKEN` secret and `CLOUDFLARE_ACCOUNT_ID` variable that the extension Worker deploy uses. The server's own secrets stay on the Worker, and deploys keep them.

## Production logs

Production Worker logs belong to the Cloudflare Worker named `playhtml`, configured by `partykit/wrangler.jsonc`.

- `wrangler tail --config partykit/wrangler.jsonc` is live-only and can be noisy for Durable Object WebSocket traffic.
- Historical searches need Workers Observability Query Builder in the Cloudflare dashboard, or a dedicated Cloudflare API token with Workers Observability read access. The Wrangler OAuth token in `~/.wrangler/config/default.toml` can tail but cannot read the stored Workers Observability telemetry API.

Useful search terms:

- Room ids, such as `class.playhtml.fun-%2Fweek%2F1`
- `SUPABASE PERSISTENCE UNAVAILABLE`, `SUPABASE AUTOSAVE FAILED`, `Autosave skipped`
- `Hard Reset`, `Restore Snapshot`
- `Emergency compacted connected room`, `Empty-room compacted`
