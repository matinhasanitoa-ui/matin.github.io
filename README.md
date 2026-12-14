# SPRING MESSENGER

**Live website:** https://spring-messenger.matinhasani-toa.workers.dev

A Persian-first social messenger deployed on Cloudflare Workers.

## Included features
- Account registration and login
- Private conversations
- Groups and channels, including member invitations
- Text messages and recorded voice messages
- Voice calls using WebRTC and a Durable Object signaling room
- User discovery, profiles, avatar and cover images
- Timeline posts, likes and follows

## Cloudflare resources
- Worker: `spring-messenger`
- D1 database: `spring_messenger_prod`
- KV namespace: `SPRING_MESSENGER_MEDIA`
- Durable Object class: `RealtimeHub`

The deployment uses KV for media storage instead of R2, so an R2 subscription is not required. Uploads are limited by the application to approximately 8 MB per file and the KV namespace is subject to Cloudflare's plan quotas.

## Source layout
- `spring-messenger-web/`: standalone Cloudflare Worker and Persian web client
- `spring-messenger/`: extracted original TanStack Start application source and migrations

The live deployment serves the client files from the Cloudflare KV namespace and runs the API, D1 access, media handling, and realtime signaling on the Worker.

## Notes
The site has passed basic HTTP smoke checks for the home page, CSS, JavaScript, and unauthenticated API behavior. Full multi-user testing of registration, media upload, and live calls has not yet been completed. Do not treat this as a fully load-tested production service.
