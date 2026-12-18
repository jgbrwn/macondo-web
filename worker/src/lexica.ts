// The lexica: Woogles' word graphs (.kwg), leaves (.klv2), alpha DAWGs
// (.kad, for WordSmog games) and compressed word maps (.wmp.zst, where
// Woogles has one), mirrored in
// R2 by scripts/sync-lexica.sh (lexica/<file> and lexica/index.json, each
// file's size). A file the index names that R2 doesn't have yet is fetched
// from Woogles once, served and kept.

import type { Env } from "./index";
import { cachedR2 } from "./index";

const NAME_RE = /^[A-Z0-9]{2,16}\.(kwg|klv2|kad|wmp\.zst)$/;
// A zstd frame's first bytes: what a word map is (Woogles answers a missing
// file with its page, and a 200).
const ZSTD = [0x28, 0xb5, 0x2f, 0xfd];

export const isWordMap = (name: string) => name.endsWith(".wmp.zst");
const CACHE = "public, max-age=86400, stale-while-revalidate=604800";

let indexMemo: { at: number; files: Record<string, number> } | null = null;

export async function lexicaIndex(env: Env, _ctx?: ExecutionContext): Promise<Record<string, number>> {
  if (indexMemo && Date.now() - indexMemo.at < 300_000) return indexMemo.files;
  const obj = await env.BUCKET.get("lexica/index.json");
  const files = obj ? ((await obj.json()) as { files: Record<string, number> }).files : {};
  indexMemo = { at: Date.now(), files };
  return files;
}

export async function serveLexicon(req: Request, env: Env, ctx: ExecutionContext, name: string): Promise<Response> {
  if (!NAME_RE.test(name)) return new Response("Not found", { status: 404 });
  const index = await lexicaIndex(env, ctx);
  if (!(name in index)) return new Response("Not found", { status: 404 });
  return cachedR2(req, env, ctx, "lexica/" + name, CACHE, async () => {
    const ip = req.headers.get("CF-Connecting-IP") || "unknown";
    if (env.FETCH_LIMITER && !(await env.FETCH_LIMITER.limit({ key: "lex:" + ip })).success) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    const origin = env.WOOGLES_ORIGIN || "https://woogles.io";
    const r = await fetch(`${origin}/wasm/2026/${name}`, { headers: { "User-Agent": "macondo-web" } });
    if (!r.ok || !r.body) return null;
    const buf = await r.arrayBuffer();
    if (buf.byteLength > 64 * 1024 * 1024) return null;
    const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    if (isWordMap(name) && !ZSTD.every((b, i) => head[i] === b)) return null;
    // Nor is a page ("<") any other lexicon file.
    if (head.length === 0 || head[0] === 0x3c) return null;
    ctx.waitUntil(env.BUCKET.put("lexica/" + name, buf));
    return new Response(buf, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(buf.byteLength),
        "Cache-Control": CACHE,
      },
    });
  });
}
