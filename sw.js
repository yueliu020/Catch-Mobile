const CACHE = "catch-mobile-sync-3.1.0-daily-reset-r1";
const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./cloud.js",
  "./model.js",
  "./storage.js",
  "./config.js",
  "./manifest.webmanifest",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/app-icon.png",
  "./assets/sprout/growing-plant-sprite.png",
  "./assets/plants/Crop_Spritesheet.png",
  "./assets/focus-portraits/0.png",
  "./assets/focus-portraits/1.png",
  "./assets/focus-portraits/2.png",
  "./assets/focus-portraits/3.png",
  "./assets/focus-portraits/4.png",
  "./LICENSE",
];
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(FILES.map((file) => new Request(new URL(file, self.location.href), { cache: "reload" }))),
  )),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k.startsWith("catch-mobile-") && k !== CACHE)
              .map((k) => caches.delete(k)),
          ),
        ),
    ]),
  ),
);
self.addEventListener("fetch", (e) => {
  if (
    e.request.method !== "GET" ||
    new URL(e.request.url).origin !== self.location.origin
  )
    return;
  e.respondWith(
    caches
      .open(CACHE)
      .then(
        async (cache) =>
          (await cache.match(e.request)) ||
          (e.request.mode === "navigate"
            ? await cache.match("./index.html")
            : null) ||
          fetch(e.request),
      ),
  );
});
