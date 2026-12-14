import { afterEach, describe, expect, it, vi } from "vitest";
import { BYOK, DEFAULTS, explainRoute, models, usageOf, usageOfStream, type Counter, type Limits } from "../src/explain";

// A counter like the Durable Object's, in memory.
function fakeCounter(): Counter & { rows: Map<string, { r: number; t: number }> } {
  const rows = new Map<string, { r: number; t: number }>();
  const get = (k: string) => rows.get(k) ?? (rows.set(k, { r: 0, t: 0 }), rows.get(k)!);
  return {
    rows,
    async reserve(day: string, ip: string, lim: Limits) {
      const all = get(day + "*"), mine = get(day + ip);
      if (all.r >= lim.dailyRequests || all.t >= lim.dailyTokens) return { scope: "site" as const };
      if (mine.r >= lim.ipDailyRequests || mine.t >= lim.ipDailyTokens) return { scope: "ip" as const };
      all.r++, mine.r++;
      return null;
    },
    async settle(day: string, ip: string, tokens: number) {
      get(day + "*").t += tokens, get(day + ip).t += tokens;
    },
  };
}

const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) } as unknown as ExecutionContext;
function env(extra: Record<string, unknown> = {}, counter = fakeCounter()) {
  return {
    NEURALWATT_API_KEY: "sk-site-secret-key",
    EXPLAIN_MODELS: "alpha=Alpha,beta",
    EXPLAIN_COUNTER: { idFromName: (n: string) => n, get: () => counter },
    ...extra,
  } as never;
}
function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://x.test" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "1.2.3.4", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const chat = { messages: [{ role: "user", content: "hi" }] };
const SITE = "/explain/v1/chat/completions";

afterEach(() => vi.unstubAllGlobals());

function upstream(reply: unknown = { choices: [], usage: { total_tokens: 100 } }) {
  const f = vi.fn(async (_u: string, _init?: RequestInit) => new Response(typeof reply === "string" ? reply : JSON.stringify(reply), { headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", f);
  return f;
}

describe("models", () => {
  it("lists the allowed, the first the default", () => {
    expect(models(env())).toEqual([{ id: "alpha", label: "Alpha" }, { id: "beta", label: "beta" }]);
  });
  it("drops what isn't a model name", () => {
    expect(models({ EXPLAIN_MODELS: "a, ,b b,a,../x" } as never).map((m) => m.id)).toEqual(["a"]);
  });
  it("is served, saying whether the site can explain", async () => {
    const r = await explainRoute(new Request("https://x.test/explain/models"), env(), ctx, "/explain/models");
    expect(await r.json()).toMatchObject({ site: true, default: "alpha" });
    const none = await explainRoute(new Request("https://x.test/explain/models"), env({ NEURALWATT_API_KEY: undefined }), ctx, "/explain/models");
    expect(await none.json()).toMatchObject({ site: false });
  });
});

describe("the site's relay", () => {
  it("forwards with the site's key, and the default model if none is named", async () => {
    const f = upstream();
    const r = await explainRoute(post(SITE, chat), env(), ctx, SITE);
    expect(r.status).toBe(200);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.neuralwatt.com/v1/chat/completions");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer sk-site-secret-key");
    expect(JSON.parse(init!.body as string).model).toBe("alpha");
  });
  it("never lets the key into what it sends back", async () => {
    upstream();
    const r = await explainRoute(post(SITE, chat), env(), ctx, SITE);
    expect(JSON.stringify([...r.headers]) + (await r.text())).not.toContain("sk-site-secret-key");
  });
  it("rejects a model that isn't allowed, and calls nothing", async () => {
    const f = upstream();
    const r = await explainRoute(post(SITE, { ...chat, model: "kimi-expensive" }), env(), ctx, SITE);
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.code).toBe("model_not_allowed");
    expect(f).not.toHaveBeenCalled();
  });
  it("caps max_tokens, and sets it when it isn't", async () => {
    const f = upstream();
    await explainRoute(post(SITE, { ...chat, max_tokens: 10_000_000 }), env(), ctx, SITE);
    await explainRoute(post(SITE, { ...chat, max_completion_tokens: 50 }), env(), ctx, SITE);
    await explainRoute(post(SITE, chat), env(), ctx, SITE);
    const sent = f.mock.calls.map((c) => JSON.parse(c[1]!.body as string));
    expect(sent.map((b) => b.max_tokens)).toEqual([DEFAULTS.maxTokens, 50, DEFAULTS.maxTokens]);
    expect(sent.every((b) => !("max_completion_tokens" in b))).toBe(true);
  });
  it("passes on only the fields it knows", async () => {
    const f = upstream();
    await explainRoute(post(SITE, { ...chat, n: 50, user: "u", logprobs: true, tools: [] }), env(), ctx, SITE);
    const b = JSON.parse(f.mock.calls[0][1]!.body as string);
    expect(Object.keys(b).sort()).toEqual(["max_tokens", "messages", "model", "reasoning_effort", "stream", "tools"]);
  });
  it("limits the model's thinking, unless the page asks otherwise or the site says not to", async () => {
    const f = upstream();
    await explainRoute(post(SITE, chat), env(), ctx, SITE);
    await explainRoute(post(SITE, { ...chat, reasoning_effort: "none" }), env(), ctx, SITE);
    await explainRoute(post(SITE, { ...chat, reasoning_effort: "max" }), env({ EXPLAIN_REASONING_EFFORT: "medium" }), ctx, SITE);
    await explainRoute(post(SITE, chat), env({ EXPLAIN_REASONING_EFFORT: "off" }), ctx, SITE);
    const sent = f.mock.calls.map((c) => JSON.parse(c[1]!.body as string).reasoning_effort);
    expect(sent).toEqual(["low", "none", "medium", undefined]);
  });
  it("refuses a body over the cap", async () => {
    const f = upstream();
    const big = { messages: [{ role: "user", content: "x".repeat(300 * 1024) }] };
    expect((await explainRoute(post(SITE, big), env(), ctx, SITE)).status).toBe(413);
    expect((await explainRoute(post(SITE, big), env({ EXPLAIN_MAX_BODY: "1000000" }), ctx, SITE)).status).toBe(200);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("refuses other sites, and what isn't JSON", async () => {
    upstream();
    expect((await explainRoute(post(SITE, chat, { Origin: "https://evil.test" }), env(), ctx, SITE)).status).toBe(403);
    expect((await explainRoute(post(SITE, chat, { "Sec-Fetch-Site": "cross-site" }), env(), ctx, SITE)).status).toBe(403);
    expect((await explainRoute(post(SITE, chat, { Origin: "https://x.test", "Sec-Fetch-Site": "same-origin" }), env(), ctx, SITE)).status).toBe(200);
    expect((await explainRoute(post(SITE, chat, { "Content-Type": "text/plain" }), env(), ctx, SITE)).status).toBe(415);
    expect((await explainRoute(post(SITE, "{nope"), env(), ctx, SITE)).status).toBe(400);
    expect((await explainRoute(new Request("https://x.test" + SITE), env(), ctx, SITE)).status).toBe(405);
  });
  it("is limited per minute by address", async () => {
    const f = upstream();
    const limit = vi.fn(async () => ({ success: false }));
    const r = await explainRoute(post(SITE, chat), env({ EXPLAIN_LIMITER: { limit } }), ctx, SITE);
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
    expect(f).not.toHaveBeenCalled();
  });
  it("has a daily quota by address, in requests", async () => {
    upstream();
    const e = env({ EXPLAIN_IP_DAILY_REQUESTS: "2" });
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await explainRoute(post(SITE, chat), e, ctx, SITE)).status);
    expect(codes).toEqual([200, 200, 429]);
    // another address still can
    expect((await explainRoute(post(SITE, chat, { "CF-Connecting-IP": "9.9.9.9" }), e, ctx, SITE)).status).toBe(200);
    const r = await explainRoute(post(SITE, chat), e, ctx, SITE);
    const j = (await r.json()) as any;
    expect(j.error.code).toBe("daily_quota_ip");
    expect(j.error.message).toMatch(/add your own key in Explanation settings/);
    expect(Number(r.headers.get("Retry-After"))).toBeGreaterThan(0);
  });
  it("has a daily quota by address, in tokens (as the responses report them)", async () => {
    upstream({ choices: [], usage: { prompt_tokens: 900, completion_tokens: 200 } });
    const e = env({ EXPLAIN_IP_DAILY_TOKENS: "1000" });
    expect((await explainRoute(post(SITE, chat), e, ctx, SITE)).status).toBe(200);
    await Promise.resolve();
    expect((await explainRoute(post(SITE, chat), e, ctx, SITE)).status).toBe(429);
  });
  it("has a daily budget for the site, that says so", async () => {
    upstream();
    const e = env({ EXPLAIN_DAILY_REQUESTS: "2" });
    for (const ip of ["1.1.1.1", "2.2.2.2"]) expect((await explainRoute(post(SITE, chat, { "CF-Connecting-IP": ip }), e, ctx, SITE)).status).toBe(200);
    const r = await explainRoute(post(SITE, chat, { "CF-Connecting-IP": "3.3.3.3" }), e, ctx, SITE);
    expect(r.status).toBe(429);
    const j = (await r.json()) as any;
    expect(j.error.code).toBe("daily_quota_site");
    expect(j.error.message).toBe("the site's free explanations are used up for today; add your own key in Explanation settings, or try again tomorrow");
  });
  it("doesn't expose the upstream's trouble with the site's own key", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"error":"bad key sk-site-secret-key"}', { status: 401 }));
    const r = await explainRoute(post(SITE, chat), env(), ctx, SITE);
    expect(r.status).toBe(503);
    expect(await r.text()).not.toContain("sk-site");
  });
  it("is off without a key or a counter", async () => {
    upstream();
    expect((await explainRoute(post(SITE, chat), env({ NEURALWATT_API_KEY: undefined }), ctx, SITE)).status).toBe(503);
    expect((await explainRoute(post(SITE, chat), env({ EXPLAIN_COUNTER: undefined }), ctx, SITE)).status).toBe(503);
  });
  it("streams, asking for the usage", async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[],"usage":{"total_tokens":321}}\n\ndata: [DONE]\n\n';
    const f = vi.fn(async (_u: string, _init?: RequestInit) => new Response(sse, { headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", f);
    const counter = fakeCounter();
    const r = await explainRoute(post(SITE, { ...chat, stream: true }), env({}, counter), ctx, SITE);
    expect(r.headers.get("Content-Type")).toBe("text/event-stream");
    expect(await r.text()).toBe(sse);
    expect(JSON.parse(f.mock.calls[0][1]!.body as string).stream_options).toEqual({ include_usage: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(counter.rows.get(new Date().toISOString().slice(0, 10) + "*")?.t).toBe(321);
  });
  it("reads usage", () => {
    expect(usageOf('{"usage":{"prompt_tokens":5,"completion_tokens":6}}')).toBe(11);
    expect(usageOf("nope")).toBeNull();
    expect(usageOfStream('data: {"usage":{"total_tokens":7}}\n\ndata: [DONE]\n')).toBe(7);
  });
});

describe("bring your own key", () => {
  const OPENAI = "/explain/byok/openai/chat/completions";
  const key = { Authorization: "Bearer sk-visitor-key-1234" };
  it("passes the visitor's key on to the provider", async () => {
    const f = upstream();
    const r = await explainRoute(post(OPENAI, { model: "any-model", ...chat }, key), env(), ctx, OPENAI);
    expect(r.status).toBe(200);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer sk-visitor-key-1234");
    expect(JSON.parse(init!.body as string).model).toBe("any-model");
  });
  it("never uses the site's key, and needs one", async () => {
    const f = upstream();
    expect((await explainRoute(post(OPENAI, chat), env(), ctx, OPENAI)).status).toBe(401);
    expect(f).not.toHaveBeenCalled();
    await explainRoute(post(OPENAI, chat, key), env(), ctx, OPENAI);
    expect(JSON.stringify(f.mock.calls)).not.toContain("sk-site");
  });
  it("sends Anthropic's key its own way", async () => {
    const f = upstream();
    const p = "/explain/byok/anthropic/chat/completions";
    await explainRoute(post(p, chat, key), env(), ctx, p);
    const h = f.mock.calls[0][1]!.headers as Record<string, string>;
    expect(h["x-api-key"]).toBe("sk-visitor-key-1234");
    expect(h["anthropic-version"]).toBeTruthy();
  });
  it("relays only the allowlisted providers and calls", async () => {
    const f = upstream();
    for (const p of [
      "/explain/byok/evil/chat/completions",
      "/explain/byok/__proto__/chat/completions",
      "/explain/byok/openai/files",
      "/explain/byok/openai/models",
      "/explain/byok/openai/chat/completions/../../files",
      "/explain/byok/openai/v1/chat/completions",
      "/explain/byok/openai/",
    ]) {
      expect((await explainRoute(post(p, chat, key), env(), ctx, p)).status, p).toBe(404);
    }
    expect(f).not.toHaveBeenCalled();
    for (const b of Object.values(BYOK)) expect(b.base).toMatch(/^https:\/\//);
  });
  it("lists OpenRouter's models, with no key", async () => {
    const f = upstream({ data: [] });
    const p = "/explain/byok/openrouter/models";
    const r = await explainRoute(new Request("https://x.test" + p), env(), ctx, p);
    expect(r.status).toBe(200);
    expect(f.mock.calls[0][0]).toBe("https://openrouter.ai/api/v1/models");
    expect((f.mock.calls[0][1]!.headers as Record<string, string>).Authorization).toBeUndefined();
  });
  it("refuses other sites and big bodies, and passes the provider's refusals on", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"error":{"message":"Incorrect API key"}}', { status: 401 }));
    expect((await explainRoute(post(OPENAI, chat, { ...key, Origin: "https://evil.test" }), env(), ctx, OPENAI)).status).toBe(403);
    const big = { messages: [{ role: "user", content: "x".repeat(300 * 1024) }] };
    expect((await explainRoute(post(OPENAI, big, key), env(), ctx, OPENAI)).status).toBe(413);
    const r = await explainRoute(post(OPENAI, chat, key), env(), ctx, OPENAI);
    expect(r.status).toBe(401);
    expect(await r.text()).toContain("Incorrect API key");
  });
  it("doesn't log", async () => {
    upstream();
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    await explainRoute(post(OPENAI, chat, key), env(), ctx, OPENAI);
    await explainRoute(post(SITE, chat), env(), ctx, SITE);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});
