// macondo-web: Macondo's analysis board (the desktop app built for the
// browser) served from Cloudflare. Every search runs in the visitor's browser
// (WebAssembly); this Worker only serves files and relays a few read-only
// Woogles calls, which Woogles doesn't let other sites' pages make.
//
//   /                      the app (the current version's web.html, rebased)
//   /v/<version>/...       a version's files, from R2, immutable
//   /v/<version>/site.json the page's settings, made here
//   /v/<version>/data/manifest.json  the data's list, with the lexica
//   /lexica/<file>         word graphs, leaves, alpha DAWGs, word maps (R2, else Woogles, kept)
//   /api/<service>/<method> allowlisted Woogles API calls (POST)
//   /explain/...           the explainer's relay to language models (explain.ts)
//   /woog/<id>, /game/<id>, /anno/<id>  open a Woogles game
//   everything else        the static assets (worker/public)

import { securityHeaders, isHtml } from "./headers";
import { proxyWoogles } from "./woogles";
import { serveLexicon, lexicaIndex, isWordMap } from "./lexica";
import { explainRoute } from "./explain";

export { ExplainCounter } from "./counter";

export interface Env {
  ASSETS: Fetcher;
  BUCKET: R2Bucket;
  API_LIMITER?: RateLimit;
  FETCH_LIMITER?: RateLimit;
  STATS?: AnalyticsEngineDataset;
  CURRENT_VERSION: string;
  PIN_VERSION?: string;
  DEFAULT_LEXICON?: string;
  WOOGLES_ORIGIN?: string;
  // The explainer's relay (explain.ts): the site's key (a secret), the models
  // it offers ("id[=Label],...", the first the default), the daily limits.
  NEURALWATT_API_KEY?: string;
  EXPLAIN_MODELS?: string;
  EXPLAIN_UPSTREAM?: string;
  EXPLAIN_MAX_BODY?: string;
  EXPLAIN_MAX_TOKENS?: string;
  EXPLAIN_REASONING_EFFORT?: string;
  EXPLAIN_IP_DAILY_REQUESTS?: string;
  EXPLAIN_IP_DAILY_TOKENS?: string;
  EXPLAIN_DAILY_REQUESTS?: string;
  EXPLAIN_DAILY_TOKENS?: string;
  EXPLAIN_LIMITER?: RateLimit;
  EXPLAIN_COUNTER?: DurableObjectNamespace;
}

const VERSION_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SAFE_PATH_RE = /^[A-Za-z0-9._\-/]+$/;

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  wasm: "application/wasm",
  woff: "font/woff",
  woff2: "font/woff2",
  png: "image/png",
  svg: "image/svg+xml",
  hdr: "application/octet-stream",
  csv: "text/csv; charset=utf-8",
  txt: "text/plain; charset=utf-8",
};

export function contentType(path: string): string {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let resp: Response;
    try {
      resp = await route(req, env, ctx);
    } catch (e) {
      console.error("unhandled", (e as Error)?.stack ?? e);
      resp = new Response("Something went wrong.", { status: 500 });
    }
    return securityHeaders(resp, isHtml(resp));
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path.startsWith("/api/")) {
    stat(env, "api", req);
    return proxyWoogles(req, env, ctx, path.slice(5));
  }
  if (path.startsWith("/explain/")) {
    stat(env, "explain", req);
    return explainRoute(req, env, ctx, path);
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (path === "/__version/current") {
    return new Response(await currentVersion(env), { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  if (path === "/__version/next") {
    const obj = await env.BUCKET.get("next");
    return new Response(obj ? (await obj.text()).trim() : "", { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  if (path === "/next" || path === "/next/") {
    // Staging: the version R2's "next" names (a nightly build of upstream's
    // master with our patches), before it is a release.
    const obj = await env.BUCKET.get("next");
    const v = obj ? (await obj.text()).trim() : "";
    if (!VERSION_RE.test(v)) return notFound();
    return appPage(env, ctx, url, v);
  }
  if (path === "/" || path === "/index.html") {
    stat(env, "app", req);
    return appPage(env, ctx, url);
  }
  const woog = /^\/(?:woog|game|anno)\/([A-Za-z0-9]{6,40})\/?$/.exec(path);
  if (woog) {
    const to = new URL("/", url);
    to.searchParams.set("game", "woog:" + woog[1]);
    const turn = url.searchParams.get("turn");
    if (turn && /^\d{1,3}$/.test(turn)) to.searchParams.set("turn", turn);
    return Response.redirect(to.toString(), 302);
  }
  if (path === "/share") return Response.redirect(shareTarget(url).toString(), 302);
  if (path.startsWith("/lexica/")) {
    return serveLexicon(req, env, ctx, path.slice(8));
  }
  const v = /^\/v\/([^/]+)\/(.*)$/.exec(path);
  if (v) {
    const [, version, rest] = v;
    if (!VERSION_RE.test(version)) return notFound();
    if (rest === "site.json") return json(siteJson(env, version), "public, max-age=300");
    if (rest === "data/manifest.json") return dataManifest(env, ctx, version);
    if (rest === "" || rest === "web.html") return appPage(env, ctx, url, version);
    return versionFile(req, env, ctx, version, rest);
  }
  return env.ASSETS.fetch(req);
}

function stat(env: Env, what: string, req: Request) {
  try {
    const cf = (req as unknown as { cf?: { country?: string } }).cf;
    env.STATS?.writeDataPoint({ blobs: [what, cf?.country ?? ""], indexes: [what] });
  } catch {
    // Statistics never break a request.
  }
}

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

function json(body: unknown, cache: string): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", "Cache-Control": cache },
  });
}

export function siteJson(env: Env, version: string): Record<string, string> {
  return {
    dataUrl: `/v/${version}/data`,
    lexicaUrl: "/lexica/",
    wasmUrl: `/v/${version}/`,
    wooglesApi: "/api/",
    lexicon: env.DEFAULT_LEXICON || "NWL23",
  };
}

// A file of a version, from R2 through the edge cache. Versions never
// change, so they are cached for a year.
async function versionFile(req: Request, env: Env, ctx: ExecutionContext, version: string, rest: string): Promise<Response> {
  if (!SAFE_PATH_RE.test(rest) || rest.split("/").some((s) => s === "" || s === "." || s === "..")) return notFound();
  const key = `v/${version}/${rest}`;
  return cachedR2(req, env, ctx, key, "public, max-age=31536000, immutable");
}

export async function cachedR2(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  key: string,
  cacheControl: string,
  fallback?: () => Promise<Response | null>,
): Promise<Response> {
  const cache = caches.default;
  const cacheKey = new Request(new URL("/__r2/" + key, req.url).toString(), { method: "GET" });
  const hit = await cache.match(cacheKey);
  if (hit) return req.method === "HEAD" ? new Response(null, hit) : hit;
  const obj = await env.BUCKET.get(key);
  let resp: Response;
  if (obj) {
    const headers = new Headers();
    headers.set("Content-Type", contentType(key));
    headers.set("Content-Length", String(obj.size));
    headers.set("ETag", obj.httpEtag);
    headers.set("Cache-Control", cacheControl);
    resp = new Response(obj.body, { headers });
  } else if (fallback) {
    const r = await fallback();
    if (!r) return notFound();
    resp = r;
  } else {
    return notFound();
  }
  if (resp.ok) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return req.method === "HEAD" ? new Response(null, resp) : resp;
}

// The data's list: the version's own (letter distributions, strategy
// files) and the lexica this site serves, which the page reads from
// /lexica/.
async function dataManifest(env: Env, ctx: ExecutionContext, version: string): Promise<Response> {
  const obj = await env.BUCKET.get(`v/${version}/data/manifest.json`);
  if (!obj) return notFound();
  const m = (await obj.json()) as { files: Record<string, number> };
  const lex = await lexicaIndex(env, ctx);
  // Word graphs and leaves where the page looks for them; word maps
  // beside the lexica (upstream's gui/web/data.sh).
  for (const [name, size] of Object.entries(lex)) m.files[(isWordMap(name) ? "lexica/" : "lexica/gaddag/") + name] = size;
  return json(m, "public, max-age=300");
}

// The version the site serves: PIN_VERSION (a staging site's), else R2's
// "current" (written when a version passes its checks: upgrades and
// rollbacks without a deploy), else CURRENT_VERSION.
let currentMemo: { at: number; v: string } | null = null;
export async function currentVersion(env: Env): Promise<string> {
  if (env.PIN_VERSION) return env.PIN_VERSION;
  if (currentMemo && Date.now() - currentMemo.at < 30_000) return currentMemo.v;
  let v = env.CURRENT_VERSION;
  try {
    const obj = await env.BUCKET.get("current");
    const t = obj ? (await obj.text()).trim() : "";
    if (VERSION_RE.test(t)) v = t;
  } catch {
    // R2 unreachable: the deployed default.
  }
  currentMemo = { at: Date.now(), v };
  return v;
}

// The app: the version's web.html, its relative URLs pointing into the
// version's folder, with the site's manifest and our page script.
async function appPage(env: Env, ctx: ExecutionContext, url: URL, pinned?: string): Promise<Response> {
  const version = pinned ?? (await currentVersion(env));
  if (!VERSION_RE.test(version)) return notFound();
  const obj = await env.BUCKET.get(`v/${version}/web.html`);
  if (!obj) return new Response("This version isn't here.", { status: 404 });
  let html = await obj.text();
  const head =
    `<base href="/v/${version}/">` +
    `<meta name="description" content="Macondo, the crossword board game analyzer, in your browser: sims, endgames, pre-endgames and game analysis.">` +
    `<meta name="theme-color" content="#1a1b1e">` +
    `<link rel="manifest" href="/manifest.webmanifest">` +
    `<link rel="icon" href="/icons/icon-192.png">` +
    `<link rel="apple-touch-icon" href="/icons/icon-192.png">` +
    `<script src="/site.js" defer></script>`;
  html = html.replace(/<head>/i, "<head>" + head).replace(/<title>[^<]*<\/title>/i, "<title>Macondo</title>");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // no-transform: no edge rewriting (e.g. an analytics beacon, which the CSP
      // and COEP would block anyway).
      "Cache-Control": "no-cache, no-transform",
      "X-Macondo-Version": version,
    },
  });
}

// Something shared to the installed app (a Woogles game's link, say): the
// board opens it if it is a Woogles game, else the board's start.
export function shareTarget(url: URL): URL {
  const to = new URL("/", url);
  const text = [url.searchParams.get("url"), url.searchParams.get("text"), url.searchParams.get("title")].join(" ");
  const m = /https:\/\/(?:www\.)?woogles\.io\/(?:game|anno)\/([A-Za-z0-9]{6,40})/.exec(text);
  if (m) to.searchParams.set("game", "woog:" + m[1]);
  return to;
}
