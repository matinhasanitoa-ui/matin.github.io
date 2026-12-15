const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
};

function response(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
function id() { return crypto.randomUUID(); }

async function readLimitedBody(request, limit) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > limit) return { error: "payload_too_large" };
  if (!request.body) return { text: "" };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return { error: "payload_too_large" };
      }
      chunks.push(part.value);
    }
  } catch {
    return { error: "body_read_failed" };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "invalid_utf8" };
  }
}

function cleanText(value, max) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
}
function validSlug(value) { return /^[a-z0-9][a-z0-9-]{1,59}$/i.test(value); }

async function requireKey(request, env, keyName) {
  const expected = env[keyName];
  const supplied = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return !!expected && safeEqual(supplied, expected);
}
async function audit(env, action, target, detail = {}) {
  await env.DB.prepare("INSERT INTO audit_log(id,action,target_id,detail) VALUES(?,?,?,?)")
    .bind(id(), action, target || null, JSON.stringify(detail)).run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean);
    const cors = origin && allowed.includes(origin) ? {
      "access-control-allow-origin": origin,
      "vary": "Origin",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type,authorization",
      "access-control-max-age": "600"
    } : {};
    if (request.method === "OPTIONS") {
      if (origin && !allowed.includes(origin)) return response({error:"origin_not_allowed"},403);
      return new Response(null,{status:204,headers:cors});
    }
    try {
      if (url.pathname === "/health" && request.method === "GET") {
        // Readiness check: verify the D1 binding can execute a harmless query.
        await env.DB.prepare("SELECT 1 AS ready").first();
        return response({ok:true,service:"forugh-store-api",database:"ready",time:new Date().toISOString()},200,{...cors,"cache-control":"no-store"});
      }
      if (url.pathname === "/api/products" && request.method === "GET") {
        const category = cleanText(url.searchParams.get("category") || "", 12);
        const q = cleanText(url.searchParams.get("q") || "", 80);
        const page = Math.max(1, Math.min(100, Number(url.searchParams.get("page") || 1) || 1));
        const where = ["status='approved'"];
        const binds = [];
        if (["game","app","tool"].includes(category)) { where.push("category=?"); binds.push(category); }
        if (q) { where.push("(name LIKE ? OR summary LIKE ?)"); binds.push("%"+q+"%","%"+q+"%"); }
        const rows = await env.DB.prepare(
          "SELECT id,slug,name,summary,description,category,platform,version,icon_url,downloads,created_at FROM products WHERE " +
          where.join(" AND ") + " ORDER BY created_at DESC LIMIT 24 OFFSET ?"
        ).bind(...binds, (page-1)*24).all();
        return response({items:rows.results || [],page,per_page:24},200,{...cors,"cache-control":"public, max-age=30, s-maxage=60"});
      }
      if (url.pathname === "/api/submit" && request.method === "POST") {
        // Fail closed until per-user sessions replace the unsafe shared developer token.
        return response({error:"developer_auth_not_configured"},503,cors);
        if (!await requireKey(request,env,"DEVELOPER_SUBMIT_TOKEN")) return response({error:"developer_auth_required"},401,cors);
        if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return response({error:"content_type_must_be_json"},415,cors);
        const body = await readLimitedBody(request,16384);
        if (body.error === "payload_too_large") return response({error:"payload_too_large"},413,cors);
        if (body.error) return response({error:body.error},400,cors);
        let data = null;
        try { data = JSON.parse(body.text); } catch { return response({error:"invalid_json"},400,cors); }
        if (!data || typeof data !== "object" || Array.isArray(data)) return response({error:"invalid_json"},400,cors);
        const name = cleanText(data.name,80), summary = cleanText(data.summary,180);
        const category = cleanText(data.category,12), platform = cleanText(data.platform,12);
        const version = cleanText(data.version,24), slug = cleanText(data.slug,60).toLowerCase();
        if (!name || !summary || !version || !/^[a-z0-9][a-z0-9-]{1,59}$/.test(slug) ||
            !["game","app","tool"].includes(category) || !["android","windows","web","other"].includes(platform))
          return response({error:"invalid_fields"},400,cors);
        const developerId = cleanText(data.developer_id,80);
        if (!developerId) return response({error:"developer_id_required"},400,cors);
        const developer = await env.DB.prepare("SELECT id FROM users WHERE id=? AND role='developer' AND status='active'").bind(developerId).first();
        if (!developer) return response({error:"active_developer_required"},403,cors);
        const productId = id();
        try {
          await env.DB.prepare("INSERT INTO products(id,slug,name,summary,description,category,platform,version,developer_id,status) VALUES(?,?,?,?,?,?,?,?,?,'pending')")
            .bind(productId,slug,name,summary,cleanText(data.description,4000),category,platform,version,developerId).run();
        } catch { return response({error:"submission_conflict_or_invalid_developer"},409,cors); }
        await audit(env,"product.submitted",productId,{category,platform});
        return response({ok:true,id:productId,status:"pending"},201,cors);
      }
      if (url.pathname === "/api/admin/products" && request.method === "GET") {
        if (!await requireKey(request,env,"ADMIN_API_TOKEN")) return response({error:"admin_auth_required"},401,cors);
        const page = Math.max(1, Math.min(100, Number(url.searchParams.get("page") || 1) || 1));
        const rows = await env.DB.prepare(
          "SELECT id,slug,name,summary,description,category,platform,version,developer_id,created_at FROM products WHERE status='pending' ORDER BY created_at ASC LIMIT 50 OFFSET ?"
        ).bind((page-1)*50).all();
        return response({items:rows.results || [],page,per_page:50},200,{...cors,"cache-control":"no-store"});
      }
      if (url.pathname.startsWith("/api/admin/") && request.method === "POST") {
        if (!await requireKey(request,env,"ADMIN_API_TOKEN")) return response({error:"admin_auth_required"},401,cors);
        const match = url.pathname.match(/^\/api\/admin\/products\/([0-9a-f-]{36})\/(approve|reject)$/i);
        if (!match) return response({error:"not_found"},404,cors);
        const [,productId,action] = match;
        const status = action === "approve" ? "approved" : "rejected";
        const result = await env.DB.prepare("UPDATE products SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status='pending'")
          .bind(status,productId).run();
        if (!result.meta?.changes) return response({error:"not_pending_or_not_found"},404,cors);
        await audit(env,"product."+status,productId);
        return response({ok:true,id:productId,status},200,cors);
      }
      return response({error:"not_found"},404,cors);
    } catch (error) {
      // Do not leak database errors, secrets, or stack traces to clients.
      console.error("forugh-store-api-error", {path:url.pathname, message:String(error).slice(0,120)});
      return response({error:"internal_error"},500,cors);
    }
  }
};
