# FORUGH STORE

Persian-first app and game marketplace frontend, kept in a dedicated subdirectory to preserve the existing repository.

## Current state
This commit adds the storefront UI only. Authentication, developer uploads, moderation, malware scanning, downloads, and GitHub Releases publishing are **not live**. Do not collect credentials or files through the static page.

## Production architecture
- Cloudflare Pages: static frontend
- Cloudflare Workers: authenticated API; validate every request server-side
- Cloudflare D1: users, developer profiles, products, versions, moderation queue, audit events
- Cloudflare R2 private bucket: quarantine objects only; never expose raw uploads publicly
- GitHub Releases: approved immutable release artifacts, uploaded by a dedicated least-privilege GitHub App/token stored as a Worker secret

## Mandatory security gates before public launch
1. Create separate production Cloudflare resources; never reuse development data.
2. Configure a verified administrator identity using an allowlisted account ID/email and require MFA. Never grant admin based on a client-supplied role.
3. Use secure, HttpOnly, SameSite cookies; rotate sessions; implement CSRF protection and login throttling.
4. Validate file size, detected MIME, magic bytes, archive contents, and allowed extensions on the server. Reject path traversal, nested archives, executable scripts, and malformed files.
5. Upload to a private R2 quarantine bucket using short-lived, single-object upload authorization. Enforce size and checksum server-side.
6. Scan every artifact with maintained malware-scanning infrastructure; fail closed if scanning is unavailable. A clean scan is not a guarantee of safety.
7. Require explicit human moderation after automated checks. Only then publish an immutable version to GitHub Releases.
8. Keep GitHub credentials and all secrets exclusively in Worker secrets. Never put tokens in HTML, JavaScript, Git history, or D1.
9. Use parameterized SQL, strict authorization on every object, output encoding, restrictive CORS, CSP, security headers, rate limits, and audit logs.
10. Add backups, retention policies, abuse reporting, incident response, dependency updates, and security testing before launch.

## Important
GitHub Pages is static hosting; it cannot safely implement authentication, private uploads, malware scanning, or privileged publishing by itself. A real production launch requires provisioning and configuring the backend resources and secrets. Never claim the service is secure or operational until those controls have been deployed and tested.
