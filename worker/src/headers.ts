// Headers every response gets. The page must be cross-origin isolated
// (COOP + COEP) for SharedArrayBuffer, which the engine's threads share;
// everything it loads is our own origin's, so require-corp costs nothing.

export const CSP = [
  "default-src 'self'",
  // WebAssembly compilation (the engine and the app's Go side).
  "script-src 'self' 'wasm-unsafe-eval'",
  // Mantine and the board write style attributes.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

export function isHtml(resp: Response): boolean {
  return (resp.headers.get("Content-Type") || "").startsWith("text/html");
}

export function securityHeaders(resp: Response, html: boolean): Response {
  // Responses from fetch/cache can have immutable headers: copy.
  const out = new Response(resp.body, resp);
  const h = out.headers;
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "same-origin");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  h.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
  h.delete("Set-Cookie");
  if (html) {
    h.set("Content-Security-Policy", CSP);
    h.set("X-Frame-Options", "DENY");
  }
  return out;
}
