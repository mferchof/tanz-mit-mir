// Offline-Zwischenspeicher. Bei jeder Änderung an Dateien unter web/ VERSION erhöhen.
const VERSION = "tanz-mit-mir-1.0";
const DATEIEN = [
  "./",
  "index.html",
  "stil.css",
  "probe.css",
  "lieder.css",
  "manifest.webmanifest",
  "icon.svg",
  "logo.svg",
  "favicon.ico",
  "apple-touch-icon.png",
  "icon-192.png",
  "icon-512.png",
  "js/haupt.js",
  "js/modell.js",
  "js/speicher.js",
  "js/datei.js",
  "js/paket.js",
  "js/buehne.js",
  "js/zeitleiste.js",
  "js/probe.js",
  "js/pult.js",
  "js/uhr.js",
  "js/filmton.js",
  "js/lieder.js",
  "js/stuecke.js",
  "js/mix.js",
  "js/abgleich.js",
  "js/tonsuche.js",
  "schrift/barlow-condensed-600.woff2",
  "schrift/barlow-condensed-700.woff2",
  "schrift/atkinson-400.woff2",
  "schrift/atkinson-700.woff2",
];

self.addEventListener("install", (e) => {
  // cache: "reload": immer frisch vom Server, nie aus dem Zwischenspeicher des Browsers. GitHub Pages erlaubt dem Browser
  // 10 Minuten (max-age=600); sonst landete kurz nach dem Veröffentlichen die alte haupt.js unter der neuen Version
  // und blieb dort bis zur nächsten (Nutzer 22.12.2026).
  const frisch = DATEIEN.map((d) => new Request(d, { cache: "reload" }));
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(frisch)).then(() => self.skipWaiting()));
});

// Nur eigene alte Zwischenspeicher löschen (vor 1.0 hieß die App „narren-navi“ und „wostehich“): Alle Seiten unter mferchof.github.io
// teilen sich diesen Speicher, auch andere Projekte.
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((namen) => Promise.all(namen.filter((n) => n !== VERSION && /^(tanz-mit-mir|narren-navi|wostehich)-/.test(n)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

// Erst aus dem Zwischenspeicher, sonst aus dem Netz. Seitenaufrufe mit Anker/Parametern bekommen index.html.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.includes("/prototyp/")) return; // Wegwerf-Prototypen unter …/prototyp/: nie aus dem Speicher, nie die App
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((treffer) => {
      if (treffer) return treffer;
      if (e.request.mode === "navigate") return caches.match("index.html").then((s) => s || fetch(e.request));
      return fetch(e.request);
    }),
  );
});
