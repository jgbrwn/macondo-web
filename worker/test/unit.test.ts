import { describe, expect, it } from "vitest";
import worker, { shareTarget, siteJson, contentType } from "../src/index";
import { isWordMap, serveLexicon } from "../src/lexica";
import { ALLOWED } from "../src/woogles";
import { CSP } from "../src/headers";

describe("shareTarget", () => {
  it("opens a shared Woogles game", () => {
    const u = shareTarget(new URL("https://x.test/share?text=look+https://woogles.io/game/AbCdEf123&title=t"));
    expect(u.searchParams.get("game")).toBe("woog:AbCdEf123");
    expect(u.pathname).toBe("/");
  });
  it("ignores other sites", () => {
    const u = shareTarget(new URL("https://x.test/share?url=https://evil.test/game/AbCdEf123"));
    expect(u.search).toBe("");
  });
});

describe("site", () => {
  it("points the page at its version", () => {
    const s = siteJson({ DEFAULT_LEXICON: "CSW24" } as never, "v1.2.3");
    expect(s).toMatchObject({ dataUrl: "/v/v1.2.3/data", wasmUrl: "/v/v1.2.3/", lexicaUrl: "/lexica/", wooglesApi: "/api/", lexicon: "CSW24" });
  });
  it("types wasm", () => expect(contentType("a/gui.wasm")).toBe("application/wasm"));
  it("relays only reads", () => {
    for (const m of Object.keys(ALLOWED)) expect(m).not.toMatch(/Claim|Submit|Heartbeat|Fail|SocketToken|Login|Delete|Update|Create|Replace|Import/);
  });
  it("keeps scripts to our origin", () => {
    expect(CSP).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(CSP).not.toContain(" 'unsafe-eval'");
  });
});

describe("lexica", () => {
  it("lists word maps beside the lexica, the rest under gaddag", async () => {
    const objects: Record<string, unknown> = {
      "v/v1.0.5/data/manifest.json": { files: { "letterdistributions/english.csv": 10 } },
      "lexica/index.json": { files: { "NWL23.kwg": 1, "NWL23.klv2": 2, "NWL23.wmp.zst": 3, "NWL23.kad": 4 } },
    };
    const BUCKET = { get: async (k: string) => (k in objects ? { json: async () => objects[k] } : null) };
    const r = await worker.fetch(new Request("https://x.test/v/v1.0.5/data/manifest.json"), { BUCKET } as never, {} as never);
    const m = (await r.json()) as { files: Record<string, number> };
    expect(m.files).toEqual({
      "letterdistributions/english.csv": 10,
      "lexica/gaddag/NWL23.kwg": 1,
      "lexica/gaddag/NWL23.klv2": 2,
      "lexica/NWL23.wmp.zst": 3,
      "lexica/gaddag/NWL23.kad": 4,
    });
  });
  it("serves a WordSmog alpha DAWG from Woogles, not Woogles' page", async () => {
    const g = globalThis as unknown as { caches?: unknown; fetch: typeof fetch };
    const realFetch = g.fetch;
    g.caches = { default: { match: async () => undefined, put: async () => undefined } };
    const kept: string[] = [];
    const env = {
      BUCKET: {
        get: async (k: string) =>
          k === "lexica/index.json" ? { json: async () => ({ files: { "NWL23.kad": 4, "CSW24.kad": 4 } }) } : null,
        put: async (k: string) => void kept.push(k),
      },
    };
    const ctx = { waitUntil: (p: Promise<unknown>) => p };
    try {
      g.fetch = (async () => new Response(new Uint8Array([0xc0, 0x68, 0x42, 0x00]))) as typeof fetch;
      const ok = await serveLexicon(new Request("https://x.test/lexica/NWL23.kad"), env as never, ctx as never, "NWL23.kad");
      expect(ok.status).toBe(200);
      expect(kept).toEqual(["lexica/NWL23.kad"]);
      g.fetch = (async () => new Response("<!doctype html>")) as typeof fetch;
      const page = await serveLexicon(new Request("https://x.test/lexica/CSW24.kad"), env as never, ctx as never, "CSW24.kad");
      expect(page.status).toBe(404);
      expect(kept).toEqual(["lexica/NWL23.kad"]);
    } finally {
      g.fetch = realFetch;
      delete g.caches;
    }
  });
  it("knows a word map", () => {
    expect(isWordMap("CSW24.wmp.zst")).toBe(true);
    expect(isWordMap("CSW24.kwg")).toBe(false);
  });
  it("relays Woogles' analysis of a game", () => {
    expect(ALLOWED["analysis_service.AnalysisService/GetAnalysisResult"]).toBeGreaterThan(0);
  });
});
