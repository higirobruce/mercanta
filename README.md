# Mercanta

On-premises, offline-first supermarket operating system for Rwanda. Start with `docs/00-concept.md`, then `docs/PROGRESS.md`.

## Run Slice 1 locally
Prerequisites: Node 22.13+, pnpm 9, PostgreSQL 16 (or `docker compose -f docker/docker-compose.yml up -d postgres redis`), Chromium for E2E.

```bash
pnpm install
cp .env.example apps/api/.env          # DATABASE_URL for the dev database
pnpm db:migrate && pnpm seed           # schema + Demo Supermarket (18 demo products so far)
pnpm --filter @mercanta/api dev        # API on :3000
pnpm --filter @mercanta/pos build      # builds the till UI into apps/pos/dist-ui
pnpm --filter @mercanta/pos agent      # till agent + UI on http://127.0.0.1:4100
pnpm --filter @mercanta/backoffice dev # back office on :3001 (admin key placeholder: dev-admin-key)
```

Demo barcodes use the GS1 restricted prefix `299` (rice 5 kg = `2990000002570`; the barcode is `299` + 9-digit product index + EAN-13 check digit, see `apps/api/src/seed.ts`). Typing a SKU such as `RICE-5KG` in the scan box also works.

## Tests
```bash
pnpm test        # domain, hardware, API integration (needs TEST_DATABASE_URL), till agent + crash safety
pnpm test:e2e    # Playwright: offline sale, restart, sync, back office (needs psql + Chromium)
```
