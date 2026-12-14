# SPRING MESSENGER

Persian-first social messenger source snapshot.

## Source
The current messenger application source is stored in [spring-messenger/](./spring-messenger/).

Included:
- Persian landing page and messenger interface
- Private conversations, group and channel UI
- Profile, timeline, posts, likes and follows
- Voice message recording and media upload client flow
- WebRTC voice-call signaling through a Cloudflare Durable Object
- D1 SQL migrations and Cloudflare Worker server entry

## Important deployment notes
This is the messenger source extracted from its original TanStack Start workspace. It is **not yet a standalone, independently deployable repository**: the route imports TanStack Start and the server binding module, and the original workspace has additional app-shell/workspace packages and build configuration. The included package manifest alone does not reproduce those workspace packages.

The media upload flow currently expects an R2 binding named `STORAGE`. Do not remove that flow if preserving voice messages and profile images is required. A no-R2 alternative needs a replacement media-storage provider or a separately designed storage service; D1 should not be used to store large binary media.

No production credentials, API tokens, or user data are included. No claim is made that voice calls or media uploads have been production-tested.
