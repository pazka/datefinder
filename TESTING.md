# Testing datefinder (bootstrap stage)

`main` serves a placeholder until the app's first full release (see `DEPLOY.md`, "Stage: bootstrap").

| Layer | How | What |
|---|---|---|
| Unit | `node --test "test/*.test.js"` (also in the Dockerfile build) | the page and its security headers; `/healthz` writes to the data directory and answers 503 when it cannot; 404 for anything else, 405 for a write; request logs at debug only, with no path |
| Container smoke | `server/smoke.js` (POST_DEPLOY) | health with the volume written, page with CSP and noindex, 404s (no dotfile), 405 |
| CI | `.github/workflows/ci.yml` | tests, Node guard, Trivy CRITICAL gate, the image run hardened as on the box (uid 10001, read-only, no caps) with a restart on the same volume, visual |
| Visual | `visual/run.sh <image>` | the use cases below at 1400, 1024 and 390 px against `visual/baseline/` |

| Id | Use case | How it is reached | Also checked |
|---|---|---|---|
| B1-placeholder | the placeholder page (light and dark) | open `/` | title and "coming very soon" |
