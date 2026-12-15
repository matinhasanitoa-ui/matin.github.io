# FORUGH STORE API — deployment

## Created infrastructure
- Worker deployed: `forugh-store-api`
- Worker URL: `https://forugh-store-api.matinhasani-toa.workers.dev`
- Health endpoint: `https://forugh-store-api.matinhasani-toa.workers.dev/health`
- D1 schema has been applied successfully; tables and indexes are created.
- D1 database: `forugh_store_prod`
- Database ID: `01c51687-6db3-413c-86df-b9d3cad62a7c`
- Jurisdiction: EU; read replication: auto.
- Worker source: `worker.js`

## Required setup before public launch
1. Enable R2 in the Cloudflare dashboard and create a private bucket named `forugh-store-quarantine`. Do not enable public `r2.dev` access.
2. Apply `schema.sql` to the D1 database using Wrangler: `wrangler d1 execute forugh_store_prod --remote --file=schema.sql`.
3. Deploy from this directory: `wrangler deploy`.
4. Add Worker secrets using `wrangler secret put ADMIN_API_TOKEN` and `wrangler secret put DEVELOPER_SUBMIT_TOKEN`. Use separate random values generated in a password manager. Never commit secrets.
5. Set `ALLOWED_ORIGINS` to the exact production storefront origin (comma-separated only if multiple trusted origins).
6. Configure Cloudflare Access for all admin routes and require MFA. The API token is an additional gate, not a substitute for identity-based admin access.
7. Configure WAF managed rules, rate limiting, bot protections, and cache rules in the Cloudflare dashboard. Verify plan availability and test rules in log/simulate mode before blocking.
8. Keep uploads private in quarantine. Add a malware scanning pipeline and manual review before any artifact can be published. Current API intentionally does not accept or publish binary uploads.
9. Connect the storefront to the API only after the deployment and security checks pass.

## API
- `GET /health`
- `GET /api/products?q=&category=&page=` — approved products only.
- `POST /api/submit` — pending metadata submission; Bearer token required.
- `POST /api/admin/products/:uuid/approve` or `reject` — admin token required.

## Important limitations
This repository contains the Worker source and schema; it is not proof of a deployed production service. R2 was not enabled in the account at last check. No login, public binary upload, malware scanner, payment system, or user self-registration is active. The developer/admin token gates are bootstrap controls; production identity should be Cloudflare Access or a dedicated authentication provider with MFA, short-lived sessions, account recovery, and audited role management.

DDoS resistance is layered, not absolute. Enable Cloudflare's network DDoS protection, WAF, rate limiting, caching, origin isolation, monitoring, and tested recovery procedures. Never promise zero downtime.
