/* sw.js — 离线缓存：静态资源缓存优先，天气数据走网络 */
var CACHE = "tour-weather-v1";

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll([
        "./",
        "./index.html",
        "./style.css",
        "./app.js",
        "./lib.js",
        "./echarts.min.js",
        "./china.json",
        "./data/cities.json",
        "./data/climate.json",
        "./manifest.webmanifest",
        "./icons/icon-192.png",
        "./icons/icon-512.png",
        "./icons/icon-512-maskable.png"
      ]);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var url = e.request.url;
  // 天气/POI/地理编码等外部 API：只走网络，不缓存
  if (/api\.open-meteo|qweatherapi|restapi\.amap|geocoding-api/.test(url)) {
    return;
  }
  // 静态资源：缓存优先，回退网络
  e.respondWith(
    caches.match(e.request).then(function (hit) {
      return hit || fetch(e.request).then(function (resp) {
        if (resp && resp.status === 200) {
          var copy = resp.clone();
          caches.open(CACHE).then(function (cache) { cache.put(e.request, copy); });
        }
        return resp;
      });
    })
  );
});