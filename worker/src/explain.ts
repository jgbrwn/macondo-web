// The AI explainer's relay. The page's Go side asks a language model to
// explain a position (OpenAI's chat completions, with tool calls); its CSP
// lets it talk only to this origin, so the calls come here:
//
//   GET  /explain/models                      the models the site offers, and whether it can
//   POST /explain/v1/chat/completions         the site's own: Neuralwatt, with the site's key,
//                                             for the allowed models, within the daily budget
//   POST /explain/byok/<provider>/<path>      the visitor's own key to an allowlisted provider
//                                             (the Authorization header is passed on, never kept)
//
// Prompts and keys are never logged or stored. The site's relay is limited
// per minute and per day by address (and in all, per day) so that a free
// service can't be drained: see Limits.

import type { Env } from "./index";

export interface Limits {
  maxBody: number;
  maxTokens: number;
  ipDailyRequests: number;
  ipDailyTokens: number;
  dailyRequests: number;
  dailyTokens: number;
}

// An explanation is a handful of requests (one a tool call, the prompt
// sent again each time) and about 17,000 tokens: a person's day is some
// 15 of them, the site's some 350 (under a cent each, at the cheap models).
export const DEFAULTS: Limits = {
  maxBody: 256 * 1024,
  maxTokens: 6000,
  ipDailyRequests: 60,
  ipDailyTokens: 400_000,
  dailyRequests: 3000,
  dailyTokens: 6_000_000,
};

// What the counter (a Durable Object) is asked: whether another request is
// within the day's limits (counting it if so), and, after it, its tokens.
export interface Counter {
  reserve(day: string, ip: string, lim: Limits): Promise<Refusal | null>;
  settle(day: string, ip: string, tokens: number): Promise<void>;
}
export interface Refusal {
  scope: "ip" | "site";
}

// Providers a visitor may use their own key with: an OpenAI-compatible
// base, and the calls allowed (method and path under the base).
export interface Byok {
  base: string;
  allow: string[];
  // Extra headers from the key (Anthropic wants it as x-api-key too).
  keyHeader?: string;
  headers?: Record<string, string>;
}
export const BYOK: Record<string, Byok> = {
  openai: { base: "https://api.openai.com/v1", allow: ["POST chat/completions"] },
  openrouter: { base: "https://openrouter.ai/api/v1", allow: ["POST chat/completions", "GET models"] },
  deepseek: { base: "https://api.deepseek.com/v1", allow: ["POST chat/completions"] },
  gemini: { base: "https://generativelanguage.googleapis.com/v1beta/openai", allow: ["POST chat/completions"] },
  anthropic: {
    base: "https://api.anthropic.com/v1",
    allow: ["POST chat/completions"],
    keyHeader: "x-api-key",
    headers: { "anthropic-version": "2023-06-01" },
  },
};

// The fields of a request that are passed on to the site's model; the rest
// (n, logprobs, user, anything new) is dropped.
const FIELDS = [
  "model", "messages", "tools", "tool_choice", "parallel_tool_calls", "temperature", "top_p",
  "max_tokens", "max_completion_tokens", "stop", "seed", "stream", "stream_options",
  "reasoning_effort", "frequency_penalty", "presence_penalty", "response_format",
];

export function limits(env: Env): Limits {
  const n = (v: string | undefined, d: number) => {
    const x = Number(v);
    return v && Number.isFinite(x) && x > 0 ? Math.floor(x) : d;
  };
  return {
    maxBody: n(env.EXPLAIN_MAX_BODY, DEFAULTS.maxBody),
    maxTokens: n(env.EXPLAIN_MAX_TOKENS, DEFAULTS.maxTokens),
    ipDailyRequests: n(env.EXPLAIN_IP_DAILY_REQUESTS, DEFAULTS.ipDailyRequests),
    ipDailyTokens: n(env.EXPLAIN_IP_DAILY_TOKENS, DEFAULTS.ipDailyTokens),
    dailyRequests: n(env.EXPLAIN_DAILY_REQUESTS, DEFAULTS.dailyRequests),
    dailyTokens: n(env.EXPLAIN_DAILY_TOKENS, DEFAULTS.dailyTokens),
  };
}

export interface SiteModel {
  id: string;
  label: string;
}

// EXPLAIN_MODELS: "id[=Label],..."; the first is the default.
export function models(env: Env): SiteModel[] {
  const out: SiteModel[] = [];
  for (const part of (env.EXPLAIN_MODELS || "").split(",")) {
    const [id, ...rest] = part.trim().split("=");
    if (id && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(id) && !out.some((m) => m.id === id)) {
      out.push({ id, label: rest.join("=").trim() || id });
    }
  }
  return out;
}

function err(status: number, message: string, code: string, extra: Record<string, string> = {}): Response {
  // OpenAI's error shape, which the Go side reads.
  return new Response(JSON.stringify({ error: { message, type: code, code } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });
}

function secondsToMidnight(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

async function hashIP(ip: string, day: string): Promise<string> {
  // Not the address itself, and not the same one across days.
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(day + "|" + ip));
  return [...new Uint8Array(d).slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Our own pages only (a browser's fetch sends its Origin on POST).
function crossSite(req: Request): boolean {
  const origin = req.headers.get("Origin");
  if (origin && origin !== new URL(req.url).origin) return true;
  return req.headers.get("Sec-Fetch-Site") === "cross-site";
}

// Reads the body, within the cap; null if it is over.
async function readBody(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get("Content-Length") || "0") > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const dec = new TextDecoder();
  let n = 0;
  let s = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      void reader.cancel();
      return null;
    }
    s += dec.decode(value, { stream: true });
  }
  return s + dec.decode();
}

export async function explainRoute(req: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
  if (path === "/explain/models") {
    if (req.method !== "GET") return err(405, "GET only", "method_not_allowed", { Allow: "GET" });
    const ms = models(env);
    const lim = limits(env);
    return new Response(
      JSON.stringify({
        site: !!env.NEURALWATT_API_KEY && !!env.EXPLAIN_COUNTER && ms.length > 0,
        default: ms[0]?.id ?? "",
        models: ms,
        // The daily limits, for the page to say.
        perDay: { requests: lim.ipDailyRequests },
      }),
      { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } },
    );
  }
  if (path === "/explain/v1/chat/completions") return site(req, env, ctx);
  const m = /^\/explain\/byok\/([a-z]+)\/(.+)$/.exec(path);
  if (m) return byok(req, env, m[1], m[2]);
  return err(404, "not relayed", "not_found");
}

// Checks every call of the relay: our pages only, and not too often.
async function gate(req: Request, env: Env, what: string, lim: Limits): Promise<Response | null> {
  if (crossSite(req)) return err(403, "cross-site requests aren't relayed", "forbidden");
  const ct = (req.headers.get("Content-Type") || "").split(";")[0].trim();
  if (ct !== "application/json") return err(415, "JSON only", "unsupported_media_type");
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (env.EXPLAIN_LIMITER && !(await env.EXPLAIN_LIMITER.limit({ key: what + ":" + ip })).success) {
    return err(429, "too many explanation requests at once; try again in a minute", "rate_limited", { "Retry-After": "60" });
  }
  return null;
}

// The site's own relay: Neuralwatt, with the site's key.
async function site(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (req.method !== "POST") return err(405, "POST only", "method_not_allowed", { Allow: "POST" });
  const lim = limits(env);
  const refused = await gate(req, env, "site", lim);
  if (refused) return refused;
  const allowed = models(env);
  if (!env.NEURALWATT_API_KEY || !env.EXPLAIN_COUNTER || allowed.length === 0) {
    return err(503, "the site's explanations aren't set up; add your own key in Explanation settings", "not_configured");
  }
  const text = await readBody(req, lim.maxBody);
  if (text === null) return err(413, "the request is too big", "request_too_large");
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
  } catch {
    return err(400, "bad JSON", "invalid_request");
  }
  const model = typeof body.model === "string" && body.model ? body.model : allowed[0].id;
  if (!allowed.some((x) => x.id === model)) {
    return err(400, `the site doesn't offer the model ${JSON.stringify(model.slice(0, 80))}; pick one of: ${allowed.map((x) => x.id).join(", ")}`, "model_not_allowed");
  }
  if (!Array.isArray(body.messages) || body.messages.length === 0) return err(400, "no messages", "invalid_request");

  const out: Record<string, unknown> = {};
  for (const k of FIELDS) if (k in body) out[k] = body[k];
  out.model = model;
  // Capped, and always set: a model left to itself can think for as long as it likes.
  for (const k of ["max_tokens", "max_completion_tokens"]) {
    const v = out[k];
    if (v !== undefined && !(typeof v === "number" && v > 0)) delete out[k];
  }
  const asked = Math.min(Number(out.max_completion_tokens ?? Infinity), Number(out.max_tokens ?? Infinity));
  out.max_tokens = Math.min(Number.isFinite(asked) ? Math.floor(asked) : lim.maxTokens, lim.maxTokens);
  delete out.max_completion_tokens;
  // Models think by default, at length (at their top effort, a model can spend the whole
  // allowance thinking and say nothing): the site's say how hard, unless the page asks.
  const efforts = ["none", "minimal", "low", "medium", "high"];
  const effort = env.EXPLAIN_REASONING_EFFORT ?? "low";
  if (!efforts.includes(String(out.reasoning_effort)) && efforts.includes(effort)) out.reasoning_effort = effort;
  else if (!efforts.includes(String(out.reasoning_effort))) delete out.reasoning_effort;
  const stream = out.stream === true;
  out.stream = stream;
  if (stream) out.stream_options = { include_usage: true };
  else delete out.stream_options;

  const now = new Date();
  const day = today(now);
  const ip = await hashIP(req.headers.get("CF-Connecting-IP") || "unknown", day);
  // One object counts for the whole site.
  const ns = env.EXPLAIN_COUNTER;
  const counter = ns.get(ns.idFromName("site")) as unknown as Counter;
  const over = await counter.reserve(day, ip, lim);
  if (over) {
    const message =
      over.scope === "ip"
        ? "you've used your share of the site's free explanations for today; add your own key in Explanation settings, or try again tomorrow"
        : "the site's free explanations are used up for today; add your own key in Explanation settings, or try again tomorrow";
    return err(429, message, over.scope === "ip" ? "daily_quota_ip" : "daily_quota_site", { "Retry-After": String(secondsToMidnight(now)) });
  }

  const upstream = (env.EXPLAIN_UPSTREAM || "https://api.neuralwatt.com/v1").replace(/\/+$/, "") + "/chat/completions";
  const reqBody = JSON.stringify(out);
  // What the request is worth if the answer doesn't say: its prompt, by the usual four characters a token.
  const estimate = Math.ceil(reqBody.length / 4) + (out.max_tokens as number);
  let r: Response;
  try {
    r = await fetch(upstream, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: stream ? "text/event-stream" : "application/json",
        Authorization: "Bearer " + env.NEURALWATT_API_KEY,
        "User-Agent": "macondo-web",
      },
      body: reqBody,
      signal: AbortSignal.timeout(180_000),
    });
  } catch {
    ctx.waitUntil(counter.settle(day, ip, 0));
    return err(502, "the explanation service didn't answer; try again", "upstream_unavailable");
  }
  if (!r.ok) {
    ctx.waitUntil(counter.settle(day, ip, 0));
    // The upstream's complaint about the site's own key or account isn't the visitor's to read.
    if (r.status === 401 || r.status === 402 || r.status === 403) {
      return err(503, "the site's explanation service is unavailable; add your own key in Explanation settings", "upstream_unavailable");
    }
    const status = r.status === 429 ? 503 : r.status;
    return err(status, status >= 500 ? "the explanation service is busy; try again in a moment" : "the explanation service refused the request", "upstream_error");
  }
  const headers = { "Content-Type": r.headers.get("Content-Type") || "application/json", "Cache-Control": "no-store" };
  if (!stream) {
    const t = await r.text();
    ctx.waitUntil(counter.settle(day, ip, usageOf(t) ?? estimate));
    return new Response(t, { headers });
  }
  // Passed on as it comes, with the usage (the last chunk) read on the way.
  let tail = "";
  const tee = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      c.enqueue(chunk);
      tail = (tail + new TextDecoder().decode(chunk, { stream: true })).slice(-4096);
    },
    flush() {
      ctx.waitUntil(counter.settle(day, ip, usageOfStream(tail) ?? estimate));
    },
  });
  return new Response(r.body!.pipeThrough(tee), { headers });
}

// The tokens a completion's response says it used (null if it doesn't say).
export function usageOf(text: string): number | null {
  try {
    const u = JSON.parse(text)?.usage;
    return tokensOf(u);
  } catch {
    return null;
  }
}

function tokensOf(u: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number } | undefined): number | null {
  if (!u) return null;
  const t = u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0);
  return Number.isFinite(t) && t > 0 ? t : null;
}

// The same from a stream's end: the last event that has a usage.
export function usageOfStream(tail: string): number | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (l.startsWith("data:") && l.includes('"usage"')) {
      try {
        const t = tokensOf(JSON.parse(l.slice(5)).usage);
        if (t) return t;
      } catch {
        // a line cut by the tail's start
      }
    }
  }
  return null;
}

// A visitor's own key, to a provider on the allowlist, for the calls allowed.
async function byok(req: Request, env: Env, provider: string, rest: string): Promise<Response> {
  const p = Object.hasOwn(BYOK, provider) ? BYOK[provider] : undefined;
  if (!p) return err(404, "no such provider", "not_found");
  if (!p.allow.includes(`${req.method} ${rest}`)) return err(404, "that call isn't relayed", "not_found");
  if (crossSite(req)) return err(403, "cross-site requests aren't relayed", "forbidden");
  const lim = limits(env);
  const post = req.method === "POST";
  let reqBody: string | undefined;
  if (post) {
    const refused = await gate(req, env, "byok", lim);
    if (refused) return refused;
    const text = await readBody(req, lim.maxBody);
    if (text === null) return err(413, "the request is too big", "request_too_large");
    reqBody = text;
  }
  const headers: Record<string, string> = { Accept: post ? "application/json, text/event-stream" : "application/json", "User-Agent": "macondo-web" };
  if (post) headers["Content-Type"] = "application/json";
  // The models list needs no key; every other call needs the visitor's.
  const auth = req.headers.get("Authorization") || "";
  if (post) {
    const key = /^Bearer\s+(\S{8,400})$/i.exec(auth)?.[1];
    if (!key) return err(401, "no API key: add one in Explanation settings", "no_key");
    headers.Authorization = "Bearer " + key;
    if (p.keyHeader) headers[p.keyHeader] = key;
    Object.assign(headers, p.headers);
  }
  let r: Response;
  try {
    r = await fetch(p.base + "/" + rest, { method: req.method, headers, body: reqBody, signal: AbortSignal.timeout(180_000) });
  } catch {
    return err(502, "the provider didn't answer; try again", "upstream_unavailable");
  }
  // Its answer as it is (an invalid key is the visitor's to hear); only the content type, and not cached.
  return new Response(r.body, {
    status: r.status,
    headers: {
      "Content-Type": r.headers.get("Content-Type") || "application/json",
      "Cache-Control": "no-store",
      ...(r.headers.get("Retry-After") ? { "Retry-After": r.headers.get("Retry-After")! } : {}),
    },
  });
}
