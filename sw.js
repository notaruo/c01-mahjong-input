/* オフライン起動用 Service Worker。アプリ本体(HTML/JS/CSS/アイコン)を端末に保存し、通信なしで起動できるようにする。
 * 対局データ(操作履歴)はここではなく localStorage に保存する(アプリ更新・キャッシュ入れ替えでは消えない)。
 * 更新手順: ファイルを変えたら CACHE の版を上げる(古いキャッシュは activate で削除。localStorage は触らない)。 */
// キャッシュ識別子。画面に表示するアプリの版(app.js の APP_VERSION)とは別物。ファイルを変えたら必ず変える(版は変えず -r2, -r3 と続ける)。
const CACHE = "c01-pwa-v6-r3";
const ASSETS = ["./", "./index.html", "./app.js", "./engine.js", "./app.css", "./manifest.webmanifest", "./icon-180.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, {cache: "reload"})))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("c01-pwa-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  // キャッシュのみで応答する(バックグラウンド更新はしない)。一部のファイルだけ新旧が混ざる状態を避けるため、
  // 更新は CACHE の版を上げたときの install で全ファイルを一括取得し、成功したときだけ切り替わる。
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req, {ignoreSearch: true}) || (req.mode === "navigate" ? await c.match("./index.html") : undefined);
    if (hit) return hit;
    return fetch(req).catch(() => new Response("オフラインで、保存済みのファイルもありません", {status: 503, headers: {"Content-Type": "text/plain; charset=utf-8"}}));
  }));
});
