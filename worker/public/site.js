// macondo-web's page script (not upstream's): the service worker, and
// files opened with the installed app (.gcg, .cgp) handed to the board.
(function () {
  "use strict";
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(function (e) {
      console.warn("service worker:", e);
    });
  }
  // A file opened with the app: kept where the service worker serves it,
  // then opened by URL (the board opens a GCG by URL on its own origin).
  if ("launchQueue" in window) {
    window.launchQueue.setConsumer(async function (params) {
      if (!params.files || !params.files.length) return;
      try {
        var file = await params.files[0].getFile();
        if (file.size > 1024 * 1024) return;
        var name = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "game.gcg";
        var cache = await caches.open("macondo-launched");
        var path = "/launched/" + Date.now() + "-" + name;
        await cache.put(path, new Response(await file.text(), { headers: { "Content-Type": "text/plain; charset=utf-8" } }));
        var u = new URL("/", location.href);
        u.searchParams.set(/\.cgp$/i.test(name) ? "game" : "gcgUrl", path);
        if (location.href !== u.href) location.replace(u.href);
      } catch (e) {
        console.warn("opening a file:", e);
      }
    });
  }
})();
