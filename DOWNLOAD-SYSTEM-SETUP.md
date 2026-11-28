# J.A.R.V.I.S. CineSubz + Download System Setup

## Important: the worker is in a separate repository

The main WhatsApp bot is `flashstore-lk/Jarvis-movie-bot`.
The GitHub Actions worker is `masterhub206-wq/jarvis`.

The Railway bot must dispatch its workflow to the worker repository, not to the main bot repository.

## Railway variables

Keep existing variables. Set/check these values:

- `GITHUB_REPOSITORY` = `masterhub206-wq/jarvis`
- `GITHUB_BRANCH` = `main`
- `DOWNLOAD_WORKFLOW` = `download-worker.yml`
- `GITHUB_ACTIONS_TOKEN` = a GitHub token with Actions: Read and write access to `masterhub206-wq/jarvis`
- `DOWNLOAD_DELIVERY_TOKEN` = a long random secret
- `MOCHI_API_KEY` = CineSubz API key (private)
- `CINESUBZ_API_BASE_URL` = `https://mochi-apis.koyeb.app`

The token must belong to an account that has permission to dispatch Actions in `masterhub206-wq/jarvis`. Do not paste secret values into chat or commit them.

## GitHub Actions secrets

In `masterhub206-wq/jarvis` → Settings → Secrets and variables → Actions:

- `RAILWAY_DELIVERY_URL` = `https://jarvis-movie-bot-production.up.railway.app/internal/download-delivery`
- `RAILWAY_DELIVERY_TOKEN` = the same value as Railway's `DOWNLOAD_DELIVERY_TOKEN`

## Supabase

Run `supabase/migrations/202611280001_download_jobs.sql` once in the existing `whatsapp-bot` Supabase project's SQL Editor. The table is private to the server-side service-role connection.

## Deployment and test

1. Upload changed files to `flashstore-lk/Jarvis-movie-bot` with their folder paths.
2. Confirm the Railway service deploys the latest `main` commit and reaches `SUCCESS`.
3. Test `.mv Deadpool`, select a search result, then reply to the movie-details message with a displayed quality number.
4. The final number selects all available options.

A workflow dispatch only confirms that GitHub accepted the job. Final WhatsApp delivery is confirmed by the worker's callback.
