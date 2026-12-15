// Woogles' API, for the page: Woogles sends no CORS headers, so the page
// calls it here, on its own origin. Only the read-only calls the analysis
// board makes are relayed; no cookies or credentials go either way.

import type { Env } from "./index";

// method -> seconds a response may be cached (0: not cached).
export const ALLOWED: Record<string, number> = {
  "game_service.GameMetadataService/GetGCG": 3600,
  "game_service.GameMetadataService/GetMetadata": 60,
  "game_service.GameMetadataService/GetRecentGames": 60,
  "omgwords_service.GameEventService/GetGamesForEditor": 30,
  "omgwords_service.GameEventService/GetRecentAnnotatedGames": 60,
  "collections_service.CollectionsService/GetCollection": 60,
  "collections_service.CollectionsService/GetUserCollections": 60,
  "crosstables_service.CrossTablesService/GetAnnotatedGame": 3600,
  "crosstables_service.CrossTablesService/ListAnnotatedGames": 300,
  "user_service.AutocompleteService/GetCompletion": 300,
  // Woogles' own analysis of a game (its volunteers' Macondos), if any.
  "analysis_service.AnalysisService/GetAnalysisResult": 300,
};

const MAX_BODY = 16 * 1024;

function err(status: number, msg: string, extra: Record<string, string> = {}): Response {
  // Connect's error shape, which the Go side reads.
  return new Response(JSON.stringify({ code: status === 429 ? "resource_exhausted" : "permission_denied", message: msg }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function proxyWoogles(req: Request, env: Env, ctx: ExecutionContext, method: string): Promise<Response> {
  if (!(method in ALLOWED)) return err(404, "not relayed");
  if (req.method !== "POST") return err(405, "POST only", { Allow: "POST" });
  // Only our own pages (a browser's fetch sends its Origin on POST).
  const origin = req.headers.get("Origin");
  if (origin && origin !== new URL(req.url).origin) return err(403, "cross-site");
  if (req.headers.get("Sec-Fetch-Site") === "cross-site") return err(403, "cross-site");
  const ct = (req.headers.get("Content-Type") || "").split(";")[0].trim();
  if (ct !== "application/json") return err(415, "JSON only");
  const len = Number(req.headers.get("Content-Length") || "0");
  if (len > MAX_BODY) return err(413, "too big");
  const body = await req.text();
  if (body.length > MAX_BODY) return err(413, "too big");
  try {
    JSON.parse(body || "{}");
  } catch {
    return err(400, "bad JSON");
  }
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (env.API_LIMITER && !(await env.API_LIMITER.limit({ key: "api:" + ip })).success) {
    return err(429, "too many requests; try again in a minute", { "Retry-After": "60" });
  }

  const ttl = ALLOWED[method];
  const cache = caches.default;
  const cacheKey = ttl ? new Request(new URL(`/__woogles/${method}/${await sha256(body)}`, req.url).toString()) : null;
  if (cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const upstream = (env.WOOGLES_ORIGIN || "https://woogles.io") + "/api/" + method;
  const r = await fetch(upstream, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "macondo-web (https://github.com/jgbrwn/macondo-web)" },
    body: body || "{}",
  });
  const headers = new Headers({
    "Content-Type": r.headers.get("Content-Type") || "application/json",
    "Cache-Control": "no-store",
  });
  const out = new Response(r.body, { status: r.status, headers });
  if (cacheKey && r.ok) {
    const forCache = out.clone();
    const h = new Headers(forCache.headers);
    h.set("Cache-Control", `public, max-age=${ttl}`);
    ctx.waitUntil(cache.put(cacheKey, new Response(forCache.body, { status: 200, headers: h })));
  }
  return out;
}
