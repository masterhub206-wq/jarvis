# J.A.R.V.I.S. Download Worker

Upload the contents of this folder to the root of `masterhub206-wq/jarvis` on branch `main`.

## Files
- `.github/workflows/download-worker.yml`
- `.github/scripts/download-worker.mjs`
- `package.json`
- `package-lock.json`

## GitHub Actions repository secrets
- `RAILWAY_DELIVERY_URL`: `https://jarvis-movie-bot-production.up.railway.app/internal/download-delivery`
- `RAILWAY_DELIVERY_TOKEN`: the same private value configured as Railway `DOWNLOAD_DELIVERY_TOKEN`.

The workflow accepts the JSON `payload` input dispatched by the Railway bot. Keep the worker repository private if its source links or implementation should remain private. Never commit secrets.
