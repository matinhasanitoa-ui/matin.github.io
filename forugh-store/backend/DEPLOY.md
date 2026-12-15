# FORUGH STORE — deployment and operations

## Current deployed resources (verified 2026-12-15)

- Cloudflare Pages project: `forugh-store`
- Latest production deployment observed: `https://d50583f7.forugh-store.pages.dev`
- Canonical storefront hostname: `https://forugh-store.pages.dev`
- Previous confirmed deployment: `https://eda05e12.forugh-store.pages.dev`
- Cloudflare Worker: `forugh-store-api`
- Worker URL: `https://forugh-store-api.matinhasani-toa.workers.dev`
- Health endpoint: `/health`
- D1 database: `forugh_store_prod` (EU jurisdiction)
- D1 schema: applied. Direct read-only query verified the tables `audit_log`, `products`, `reviews`, and `users` (plus Cloudflare's internal `_cf_KV`).
- D1 smoke test: successful. Current approved product count at verification: 0.
- Worker architecture check: workers.dev enabled; D1 resource binding named `DB` is present.
- Pages deployment status: latest deployment stage reported `success`; canonical hostname was fetched successfully and returned the Persian storefront.
- CORS allowlist is configured for the canonical Pages hostname and the latest confirmed production deployment hostname.

## API

- `GET /health` — readiness response; executes a harmless `SELECT 1` against D1 and returns `database: ready` when the binding responds. Verified live on 2026-12-15: the endpoint returned `ok: true` and `database: ready`.
- `GET /api/products?q=&category=&page=` — approved products only; supported categories: `game`, `app`, `tool`.
- `POST /api/submit` — source code now verifies Supabase asymmetric JWTs (ES256/RS256) against the project's JWKS, checks issuer/audience/expiry, provisions a developer identity on first authenticated submission, and creates a pending product. It returns `503 auth_provider_not_configured` until `SUPABASE_URL` is configured. This new Worker source has NOT yet been deployed. Do not enable the old shared-token flow.
- `GET /api/admin/products?page=1` — returns up to 50 oldest pending submissions; requires `ADMIN_API_TOKEN` in the `Authorization: Bearer ...` header.
- `POST /api/admin/products/:uuid/approve` or `reject` — requires `ADMIN_API_TOKEN`.

## Not yet production-ready

The following capabilities are NOT active and must not be represented as working features:

1. No storefront registration/login UI, password recovery UI, MFA setup, or role-management UI. Supabase identity verification exists in the latest GitHub Worker source, but is not deployed or configured yet.
2. No developer dashboard or admin dashboard.
3. No public binary upload endpoint and no APK/EXE download pipeline.
4. No private R2 quarantine bucket or malware scanning pipeline.
5. No payment, purchase, or monetization system.
6. Developer submissions remain unavailable on the live Worker until the new source is deployed and `SUPABASE_URL` is configured. The admin moderation endpoints remain token-protected and fail closed because `ADMIN_API_TOKEN` has not been provisioned.
7. The Pages project is deployed by direct upload and is not yet connected to GitHub automatic deployments. The source of truth is the GitHub repository.

## Supabase identity integration (source prepared; deployment pending)\n\n- Additive migration `migrations/0002_supabase_identity.sql` adds nullable `auth_provider` and `auth_subject` columns and a partial unique index. This migration was applied to the production D1 database and verified with `PRAGMA table_info(users)` on 2026-12-15.\n- Latest GitHub Worker source verifies Supabase JWT signatures using the project's published JWKS. It accepts only ES256/RS256, exact issuer `<SUPABASE_URL>/auth/v1`, audience `authenticated`, and unexpired tokens with a UUID subject.\n- Configure the Worker variable `SUPABASE_URL` with the project URL (not a secret). Do not put a service-role key in the browser or expose it to users.\n- Deploy the latest Worker source while preserving the existing `DB` binding and `ALLOWED_ORIGINS` secret. Then test missing/invalid token rejection and a valid test-account submission before enabling the developer UI.\n- New accounts are assigned only the `developer` role by server-side code. Admin role assignment remains a separate private operation; never allow self-service admin registration.\n\n## Required before public launch

1. Configure identity-based authentication (Cloudflare Access or a dedicated provider) with MFA for administrators. Do not rely on a shared browser-side token.
2. Keep developer submission disabled until it uses verified per-user sessions. Provision a high-entropy `ADMIN_API_TOKEN` only for a server-side admin workflow; never expose it in frontend JavaScript or commit it.
3. Implement audited developer onboarding, account suspension, role assignment, and short-lived sessions.
4. If file hosting is needed, obtain explicit billing approval before enabling paid R2. Keep uploaded files private in quarantine; add malware scanning and manual review before publication. Do not enable public `r2.dev` access.
5. Configure and test WAF managed rules, rate limits, bot protections, alerting, backups, and recovery procedures. Verify plan availability and test rules in log/simulate mode before blocking.
6. Add end-to-end tests for CORS, authentication, rate limiting, metadata validation, moderation, and download authorization.
7. Connect GitHub to Pages or add a controlled CI deployment workflow, then verify the exact production hostname and deployed commit.

## Safety and operational notes

- `/health` now runs a D1 `SELECT 1` readiness probe. It does not validate the full schema or every API route.
- The moderation queue is an API foundation only; there is still no admin UI, and the shared admin token must never be placed in browser JavaScript.
- The storefront currently has no approved products, so an empty catalog is expected until a developer submission and admin approval flow exists.
- The pending-moderation API route is deployed, but it has not been exercised with an admin credential because no admin token is provisioned.
- `POST /api/submit` was deliberately changed to fail closed with HTTP 503; the earlier shared-token plus caller-supplied developer ID design was not safe for a public launch.
- Cloudflare deployment status `success` confirms deployment completion, not that every browser interaction or external request has passed end-to-end testing.
- DDoS resistance is layered, not absolute. Never promise zero downtime.
