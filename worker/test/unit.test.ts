import { describe, expect, it } from "vitest";
import { shareTarget, siteJson, contentType } from "../src/index";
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
