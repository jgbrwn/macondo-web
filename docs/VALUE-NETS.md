# Value nets in the browser build: feasibility

## What has to run
`mleval` (the "Net values" button; the GUI has no ML bot) builds 85x15x15 byte planes + 72 scalars per
candidate (zigcore/src/ml/features.zig, ~19 KB each, ~1 MB for 50) and calls `Evaluator.eval(batch, out)`
(zigcore/src/ml/evaluator.zig): synchronous, thread-safe, behind a `Backend.open(ModelRef)`. Backends today:
`ort` (ONNX Runtime C API via dlopen) and `triton` (HTTP). PLAN.md already lists "onnxruntime-web through
JS imports for WASM" as the intended later backend: this is a third `Backend`, nothing in the core changes.
The nets are plain fp32 transformers (measured): `macondo-tf` and `-csw` 38.5 MB, 9.6M params (12 layers,
d=256, 225 tokens); `-selfplay`, `-spanish` 14.7 MB, 3.7M params (8 layers, d=192). ~2 and ~4.3 GFLOP/candidate.

## Measured (this VM, 2 shared vCPUs, load ~2.5, 50 candidates, one thread)
| net | native ORT | onnxruntime-web 1.31 (wasm SIMD) |
|---|---|---|
| 3.7M (14.7 MB) | 2.3 s | 6.8 s |
| 9.6M (38.5 MB) | 3.8 s | 13.8 s |
wasm is ~3x slower than native. Estimates with 4 threads (ORT-web scales ~2.5-3x): laptop 1.5-2.5 s (small) /
3-5 s (big); phone (4 threads, 2-3x slower cores) 4-6 s / 8-14 s. Scales linearly with candidates: evaluating
only the moves the list shows (the button takes the listed ones; 15-20 on a phone) cuts it proportionally.

## Options
**(a) onnxruntime-web in a dedicated net worker, engine blocks on it.** The engine thread that runs `mleval`
is a Web Worker, so it may `Atomics.wait`. New imports `ml_open(path,len,info)` and `ml_eval(h,n,planes,scalars,
outs,done)`: the host relays to a net worker (via the page, as `file` messages already are), which holds the
ORT-web sessions, reads the u8 planes from the shared memory, converts to f32, runs the model (async is fine
there), writes outputs straight into the engine's buffers in the shared memory, stores a status and
`Atomics.notify`s the engine's wait. No copies through postMessage; the sync/async problem disappears because
only the waiting side is synchronous. Model bytes never enter the engine's heap (the worker fetches
`/nets/<name>/<ver>/model.onnx`, HTTP-cached): the 768 MB phone budget is unaffected (ORT's own wasm memory
is separate, ~100-200 MB while running). Costs: ORT-web runtime download (`ort-wasm-simd-threaded.wasm`
14.8 MB, ~5 MB compressed, + 25 KB .mjs; self-hosted, so CSP `script-src 'self' 'wasm-unsafe-eval'`,
`connect-src 'self'` hold; needs cross-origin isolation, which we have) and one npm dependency (MIT).
Work: ~300 lines Zig+JS, a Go js-tagged `netFor`, un-gating the UI. Hours.
**(b) The transformer in Zig (wasm SIMD, on the engine's own pool).** No 15 MB runtime, would share the engine's
threads and memory. But: an ONNX reader or a weight converter, hand-written matmul/LayerNorm/GELU/softmax,
cross-checks against ORT for each net and each alphabet; speed at best ~ORT-web's (same SIMD128 ceiling;
~100 GFLOP per 50 candidates); every new net architecture upstream trains needs new code. Weeks, and a
maintenance burden upstream won't want. int8/f16 weights would help size/speed but change the answers.
**(c) Server (Cloudflare Container running native ORT).** ~1-2 s per 50 on 2-4 vCPUs plus 1 MB upload
(gzip ~100 KB), no net download. But a container must be warm (cold start several s; billed per
vCPU-second, ~$0.00002/vCPU-s: pennies per 1000 evaluations, plus a standing instance / Workers Paid),
the Worker needs a new authenticated, rate-limited compute endpoint (abuse surface), the page's
positions leave the browser, and it breaks the engine-in-the-browser model: upstream's web build is
"everything runs in your browser" and the desktop's `triton-http-url` already covers servers. Not upstreamable.

## Upstream's view
(a) is what PLAN.md anticipated, adds no server and a self-contained backend behind the existing interface:
acceptable as a PR (the one cost is the ORT-web dependency and its 15 MB; make it load only at the first
net use, as the engine itself does). (b) unlikely; (c) no.

## Recommendation: (a)
Download on first use: small net ~20 MB, default (big) net ~44 MB on the wire. Honest UI: say so before
loading ("Net values downloads 44 MB once"), run on the listed moves only, show progress. Later, upstream could
publish int8/fp16 exports (4x smaller, ~2x faster in wasm) as `-int8` variants: no code change here.
Dependencies on the site: `/nets/<name>/<ver>/model.onnx` from R2 (scripts/sync-nets.sh mirrors Hugging Face,
pinned to the revision `config.DefaultMLModelsURL` names), allowlisted in the Worker; ORT-web files ship in the
version bundle (`/v/<tag>/ort/`) so no third-party origin appears in the CSP.

## Phase 2 plan
Patch 200: zig `ort_web` backend + wasm imports + engine.js/engine-worker.js/net-worker.js. Patch 201: Go
(`netFor` for js, no Triton/ONNX download) + frontend un-gating + build/copy of ORT-web files. Test: Playwright on
a game, 50 candidates, compare with the native engine's `mleval` (tolerance 1e-4).
