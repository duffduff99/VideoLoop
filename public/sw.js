// Minimal service worker: makes the app installable and shows a friendly page
// when the server can't be reached. It deliberately caches nothing. Pages,
// page data and API responses depend on who is signed in and on whether
// private feeds are revealed, so a saved copy would show an outdated view;
// Next.js' own static files are already cached by the browser.
const OFFLINE = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>VideoLoop</title>
<body style="margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.25rem;background:#000;color:#fff;font-family:system-ui,sans-serif;text-align:center">
<p style="margin:0">Can't reach VideoLoop.<br>Check your connection to the server.</p>
<button onclick="location.reload()" style="padding:.7rem 1.4rem;border:0;border-radius:999px;background:#fff;color:#000;font:600 1rem system-ui">Try again</button>
</body></html>`;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  // Remove caches left behind by earlier versions.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(
      () => new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })
    )
  );
});
