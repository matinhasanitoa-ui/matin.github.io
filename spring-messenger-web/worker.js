import { DurableObject } from "cloudflare:workers";

const ACCOUNT_STATIC = "https://raw.githubusercontent.com/matinhasanitoa-ui/matin.github.io/main/spring-messenger-web/";
const enc = new TextEncoder();
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const fail = (message, status = 400) => json({ error: message }, status);
const id = () => crypto.randomUUID();
const hash = async (value) => {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
};
const passwordHash = async (password, salt) => {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: enc.encode(salt), iterations: 120000, hash: "SHA-256" }, key, 256);
  return Array.from(new Uint8Array(bits), x => x.toString(16).padStart(2, "0")).join("");
};
const tokenFrom = (request, url) => (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || "";
async function currentUser(request, env, url) {
  const token = tokenFrom(request, url);
  if (!token) return null;
  const tokenHash = await hash(token);
  return await env.DB.prepare("SELECT u.id,u.name,u.username,u.email,u.bio,u.avatar_key,u.cover_key,u.verified FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>datetime('now')").bind(tokenHash).first();
}
async function newSession(user, env) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime('now','+30 days'))").bind(await hash(token), user.id).run();
  return { token, user };
}
async function requireUser(request, env, url) {
  const user = await currentUser(request, env, url);
  if (!user) throw new Error("برای ادامه وارد حساب شوید.");
  return user;
}
async function member(env, roomId, userId) {
  return !!(await env.DB.prepare("SELECT 1 FROM room_members WHERE room_id=? AND user_id=?").bind(roomId, userId).first());
}
async function broadcast(env, roomId, packet) {
  if (!env.ROOMS) return;
  const stub = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  await stub.fetch("https://room/broadcast", { method: "POST", body: JSON.stringify(packet), headers: { "content-type": "application/json" } });
}
async function api(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const data = method === "POST" ? await request.json().catch(() => ({})) : {};
  if (path === "/api/register" && method === "POST") {
    const name = String(data.name || "").trim();
    const username = String(data.username || "").trim();
    const email = String(data.email || "").trim().toLowerCase();
    const password = String(data.password || "");
    if (name.length < 2 || name.length > 60 || !/^[a-zA-Z0-9_]{3,24}$/.test(username) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || password.length > 100) return fail("اطلاعات ثبت‌نام معتبر نیست؛ رمز باید حداقل ۸ نویسه باشد.");
    const userId = id(), salt = id();
    const stored = salt + ":" + await passwordHash(password, salt);
    try {
      await env.DB.prepare("INSERT INTO users(id,name,username,email,password_hash) VALUES(?,?,?,?,?)").bind(userId, name, username, email, stored).run();
    } catch (e) {
      return fail("این ایمیل یا نام کاربری قبلاً ثبت شده است.");
    }
    const user = await env.DB.prepare("SELECT id,name,username,email,bio,avatar_key,cover_key,verified FROM users WHERE id=?").bind(userId).first();
    return json(await newSession(user, env), 201);
  }
  if (path === "/api/login" && method === "POST") {
    const identity = String(data.email || "").trim();
    const password = String(data.password || "");
    const userRow = await env.DB.prepare("SELECT * FROM users WHERE email=? COLLATE NOCASE OR username=? COLLATE NOCASE").bind(identity, identity).first();
    if (!userRow) return fail("ایمیل یا رمز عبور اشتباه است.", 401);
    const parts = String(userRow.password_hash).split(":");
    if (parts.length !== 2 || await passwordHash(password, parts[0]) !== parts[1]) return fail("ایمیل یا رمز عبور اشتباه است.", 401);
    const user = { id: userRow.id, name: userRow.name, username: userRow.username, email: userRow.email, bio: userRow.bio, avatar_key: userRow.avatar_key, cover_key: userRow.cover_key, verified: userRow.verified };
    return json(await newSession(user, env));
  }
  if (path === "/api/logout" && method === "POST") {
    const token = tokenFrom(request, url);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(token)).run();
    return json({ ok: true });
  }
  const user = await requireUser(request, env, url);
  if (path === "/api/me" && method === "GET") return json({ user });
  if (path === "/api/rooms" && method === "GET") {
    const rows = await env.DB.prepare("SELECT r.id,r.title,r.kind,r.description,r.owner_id,(SELECT m.body FROM messages m WHERE m.room_id=r.id ORDER BY m.created_at DESC LIMIT 1) last_message,(SELECT m.created_at FROM messages m WHERE m.room_id=r.id ORDER BY m.created_at DESC LIMIT 1) last_at FROM rooms r JOIN room_members rm ON rm.room_id=r.id WHERE rm.user_id=? ORDER BY COALESCE(last_at,r.created_at) DESC").bind(user.id).all();
    return json({ rooms: rows.results || [] });
  }
  if (path === "/api/rooms" && method === "POST") {
    const title = String(data.title || "").trim();
    const kind = data.kind === "channel" ? "channel" : "group";
    if (title.length < 2 || title.length > 80) return fail("نام گروه یا کانال باید بین ۲ تا ۸۰ نویسه باشد.");
    const roomId = id();
    await env.DB.prepare("INSERT INTO rooms(id,title,kind,owner_id,description) VALUES(?,?,?,?,?)").bind(roomId, title, kind, user.id, String(data.description || "").slice(0, 240)).run();
    await env.DB.prepare("INSERT INTO room_members(room_id,user_id,role) VALUES(?,?,?)").bind(roomId, user.id, "owner").run();
    return json({ room: { id: roomId, title, kind, owner_id: user.id } }, 201);
  }
  if (path === "/api/direct" && method === "POST") {
    const targetId = String(data.userId || "");
    if (!targetId || targetId === user.id) return fail("کاربر انتخاب‌شده معتبر نیست.");
    const other = await env.DB.prepare("SELECT id,name,username FROM users WHERE id=?").bind(targetId).first();
    if (!other) return fail("کاربر پیدا نشد.", 404);
    let room = await env.DB.prepare("SELECT r.id,r.title,r.kind FROM rooms r JOIN room_members a ON a.room_id=r.id AND a.user_id=? JOIN room_members b ON b.room_id=r.id AND b.user_id=? WHERE r.kind='direct' LIMIT 1").bind(user.id, targetId).first();
    if (!room) {
      const roomId = id();
      await env.DB.prepare("INSERT INTO rooms(id,title,kind,owner_id) VALUES(?,?,?,?)").bind(roomId, other.name, "direct", user.id).run();
      await env.DB.prepare("INSERT INTO room_members(room_id,user_id) VALUES(?,?),(?,?)").bind(roomId, user.id, roomId, targetId).run();
      room = { id: roomId, title: other.name, kind: "direct" };
    }
    return json({ room });
  }
  if (path === "/api/messages" && method === "GET") {
    const roomId = url.searchParams.get("roomId") || "";
    if (!await member(env, roomId, user.id)) return fail("به این گفتگو دسترسی ندارید.", 403);
    const rows = await env.DB.prepare("SELECT m.*,u.name,u.username,u.avatar_key FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.room_id=? ORDER BY m.created_at DESC LIMIT 100").bind(roomId).all();
    return json({ messages: (rows.results || []).reverse() });
  }
  if (path === "/api/messages" && method === "POST") {
    const roomId = String(data.roomId || "");
    const body = String(data.body || "").slice(0, 4000);
    const attachmentKey = data.attachmentKey ? String(data.attachmentKey) : null;
    const attachmentType = data.attachmentType ? String(data.attachmentType) : null;
    if (!await member(env, roomId, user.id)) return fail("به این گفتگو دسترسی ندارید.", 403);
    if (!body.trim() && !attachmentKey) return fail("پیام خالی است.");
    if (attachmentKey && !attachmentKey.startsWith(user.id + "/")) return fail("فایل نامعتبر است.", 403);
    const message = { id: id(), room_id: roomId, sender_id: user.id, body, attachment_key: attachmentKey, attachment_type: attachmentType, created_at: new Date().toISOString(), name: user.name, username: user.username, avatar_key: user.avatar_key };
    await env.DB.prepare("INSERT INTO messages(id,room_id,sender_id,body,attachment_key,attachment_type) VALUES(?,?,?,?,?,?)").bind(message.id, roomId, user.id, body, attachmentKey, attachmentType).run();
    await broadcast(env, roomId, { type: "message", message });
    return json({ message }, 201);
  }
  if (path === "/api/users" && method === "GET") {
    const query = String(url.searchParams.get("q") || "").trim().slice(0, 50);
    if (!query) return json({ users: [] });
    const rows = await env.DB.prepare("SELECT id,name,username,bio,avatar_key,verified FROM users WHERE id!=? AND (username LIKE ? OR name LIKE ?) LIMIT 25").bind(user.id, "%" + query + "%", "%" + query + "%").all();
    return json({ users: rows.results || [] });
  }
  if (path === "/api/feed" && method === "GET") {
    const rows = await env.DB.prepare("SELECT p.*,u.name,u.username,u.avatar_key,u.verified,(SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id) likes,EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) liked FROM posts p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 80").bind(user.id).all();
    return json({ posts: rows.results || [] });
  }
  if (path === "/api/posts" && method === "POST") {
    const body = String(data.body || "").trim().slice(0, 1200);
    if (!body) return fail("متن پست خالی است.");
    const post = { id: id(), user_id: user.id, body };
    await env.DB.prepare("INSERT INTO posts(id,user_id,body) VALUES(?,?,?)").bind(post.id, post.user_id, post.body).run();
    return json({ post }, 201);
  }
  if (path.startsWith("/api/posts/") && path.endsWith("/like") && method === "POST") {
    const postId = path.split("/")[3];
    const exists = await env.DB.prepare("SELECT 1 FROM post_likes WHERE post_id=? AND user_id=?").bind(postId, user.id).first();
    if (exists) await env.DB.prepare("DELETE FROM post_likes WHERE post_id=? AND user_id=?").bind(postId, user.id).run();
    else await env.DB.prepare("INSERT OR IGNORE INTO post_likes(post_id,user_id) VALUES(?,?)").bind(postId, user.id).run();
    return json({ liked: !exists });
  }
  if (path === "/api/follow" && method === "POST") {
    const targetId = String(data.userId || "");
    if (!targetId || targetId === user.id) return fail("کاربر انتخاب‌شده معتبر نیست.");
    await env.DB.prepare("INSERT OR IGNORE INTO follows(follower_id,following_id) VALUES(?,?)").bind(user.id, targetId).run();
    return json({ ok: true });
  }
  if (path === "/api/profile" && method === "POST") {
    const name = String(data.name || "").trim().slice(0, 60);
    const bio = String(data.bio || "").slice(0, 240);
    if (name.length < 2) return fail("نام نمایشی خیلی کوتاه است.");
    await env.DB.prepare("UPDATE users SET name=?,bio=?,avatar_key=COALESCE(?,avatar_key),cover_key=COALESCE(?,cover_key) WHERE id=?").bind(name, bio, data.avatarKey || null, data.coverKey || null, user.id).run();
    return json({ user: { ...user, name, bio, avatar_key: data.avatarKey || user.avatar_key, cover_key: data.coverKey || user.cover_key } });
  }
  if (path === "/api/rooms/member" && method === "POST") {
    const roomId = String(data.roomId || "");
    const room = await env.DB.prepare("SELECT owner_id FROM rooms WHERE id=?").bind(roomId).first();
    if (!room || room.owner_id !== user.id) return fail("فقط سازنده فضا می‌تواند عضو اضافه کند.", 403);
    const username = String(data.username || "").replace(/^@/, "").trim();
    const target = await env.DB.prepare("SELECT id,name,username FROM users WHERE username=? COLLATE NOCASE").bind(username).first();
    if (!target) return fail("این نام کاربری پیدا نشد.", 404);
    await env.DB.prepare("INSERT OR IGNORE INTO room_members(room_id,user_id) VALUES(?,?)").bind(roomId, target.id).run();
    return json({ user: target });
  }
  if (path === "/api/media" && method === "POST") {
    const contentType = String(data.contentType || "");
    const filename = String(data.filename || "upload").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
    const base64 = String(data.base64 || "");
    const allowed = ["image/jpeg", "image/png", "image/webp", "audio/webm", "audio/mp4"];
    if (!allowed.includes(contentType) || !base64 || base64.length > 8000000) return fail("نوع یا اندازه فایل مجاز نیست.");
    const key = user.id + "/" + id() + "-" + filename;
    await env.MEDIA.put(key, base64, { metadata: { contentType: contentType } });
    return json({ key }, 201);
  }
  return fail("مسیر پیدا نشد.", 404);
}

export class RealtimeHub extends DurableObject {
  sockets = new Set();
  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const client = pair[0], server = pair[1];
      server.accept();
      this.sockets.add(server);
      server.addEventListener("message", event => {
        let packet;
        try { packet = JSON.parse(String(event.data)); } catch { return; }
        if (packet?.type !== "signal" || !["offer", "answer", "ice", "hangup"].includes(packet?.data?.type)) return;
        for (const socket of this.sockets) if (socket !== server && socket.readyState === 1) socket.send(JSON.stringify(packet));
      });
      const close = () => this.sockets.delete(server);
      server.addEventListener("close", close);
      server.addEventListener("error", close);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname.endsWith("/broadcast") && request.method === "POST") {
      const payload = await request.text();
      for (const socket of this.sockets) if (socket.readyState === 1) socket.send(payload);
      return new Response("ok");
    }
    return new Response("not found", { status: 404 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": url.origin, "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type,authorization" } });
    try {
      if (url.pathname.startsWith("/api/")) {
        const response = await api(request, env, url);
        response.headers.set("access-control-allow-origin", url.origin);
        return response;
      }
      if (url.pathname.startsWith("/ws/")) {
        const roomId = decodeURIComponent(url.pathname.slice(4));
        const user = await currentUser(request, env, url);
        if (!user) return new Response("Unauthorized", { status: 401 });
        if (!await member(env, roomId, user.id)) return new Response("Forbidden", { status: 403 });
        return env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(request);
      }
      if (url.pathname.startsWith("/media/")) {
        const key = decodeURIComponent(url.pathname.slice(7));
        const item = await env.MEDIA.getWithMetadata(key, "text");
        if (item.value === null) return new Response("Not found", { status: 404 });
        const contentType = item.metadata?.contentType || "application/octet-stream";
        if (contentType.startsWith("audio/")) {
          const user = await currentUser(request, env, url);
          if (!user) return new Response("Unauthorized", { status: 401 });
          const allowed = await env.DB.prepare("SELECT 1 FROM messages m JOIN room_members rm ON rm.room_id=m.room_id WHERE m.attachment_key=? AND rm.user_id=?").bind(key, user.id).first();
          if (!allowed) return new Response("Forbidden", { status: 403 });
        }
        const bytes = Uint8Array.from(atob(item.value), c => c.charCodeAt(0));
        return new Response(bytes, { headers: { "content-type": contentType, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" } });
      }
      const filename = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!["index.html", "style.css", "app.js"].includes(filename)) return new Response("Not found", { status: 404 });
      const asset = await fetch(ACCOUNT_STATIC + filename, { cf: { cacheTtl: 300, cacheEverything: true } });
      if (!asset.ok) return new Response("Static file unavailable", { status: 502 });
      const type = filename.endsWith(".html") ? "text/html; charset=utf-8" : filename.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
      return new Response(asset.body, { headers: { "content-type": type, "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
    } catch (error) {
      console.error(error);
      return fail(error?.message || "خطای داخلی سرور.", error?.message === "برای ادامه وارد حساب شوید." ? 401 : 500);
    }
  }
};
