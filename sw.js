/* 随身记 Service Worker —— 离线外壳 + 静态资源缓存 */
const CACHE = "kejian-shell-v45";
const PRECACHE = [
  "./",
  "./index.html",
  "./app.js",
  "./cloud.js",
  "./style.css",
  "./lib/week.js",
  "./lib/my-courses.js",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  "./icons/qr.png",
];

const OFFLINE_HTML =
  "<!doctype html><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>" +
  "<title>随身记 · 离线</title>" +
  "<body style='margin:0;display:grid;place-items:center;height:100vh;background:#F5F5EF;color:#214F3C;" +
  "font:16px/1.7 -apple-system,PingFang SC,Microsoft YaHei,sans-serif;text-align:center'>" +
  "<div><div style='font-size:44px;font-weight:700;letter-spacing:6px'>随身记</div>" +
  "<p>现在是离线状态，页面没能从缓存里取回来。</p>" +
  "<p style='color:#7d8a83;font-size:13px'>连上网后刷新一下就好。已经记下的事务在联网后会自动同步。</p></div></body>";

/** 逐条预缓存：单条失败不影响其它资源 */
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: "reload" }));
        if (res && res.ok) await cache.put(url, res.clone());
      } catch {
        /* 某条取不到就跳过 */
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function save(req, res) {
  if (res && res.ok && res.type === "basic") {
    caches.open(CACHE).then((cache) => cache.put(req, res.clone())).catch(() => {});
  }
  return res;
}

/** 导航：先网络，失败就用缓存的首页兜底 */
async function handleNavigate(req) {
  try {
    // 强制绕过浏览器缓存，保证一改就生效（GitHub Pages 对 html 有 10 分钟缓存）
    const res = await fetch(new Request(req.url, { cache: "reload", credentials: "same-origin" }));
    if (res && res.ok) return save(req, res);
    throw new Error("bad status " + (res && res.status));
  } catch {
    const cache = await caches.open(CACHE);
    return (
      (await cache.match("./index.html", { ignoreSearch: true })) ||
      (await cache.match("./", { ignoreSearch: true })) ||
      new Response(OFFLINE_HTML, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })
    );
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(handleNavigate(req));
    return;
  }

  // 音频/歌词交给浏览器自己处理（支持 Range 拖动，也不占缓存）
  if (/\.(mp3|m4a|ogg|wav|lrc)$/i.test(url.pathname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);

    // 代码类文件（页面/脚本/样式/清单）优先走网络，保证一改就生效；
    // 离线时再退回缓存。图片等静态资源仍然缓存优先，快。
    const isCode = /\.(html|js|css|json)$/i.test(url.pathname);
    if (isCode) {
      try {
        // 脚本也强制绕过 HTTP 缓存，否则 GitHub Pages 的 10 分钟缓存会让人以为"改了没生效"
        const fresh = await fetch(new Request(req.url, { cache: "reload", credentials: "same-origin" }));
        if (fresh && fresh.ok) {
          save(req, fresh);
          return fresh;
        }
      } catch (e) {
        /* 断网了，走下面缓存 */
      }
      const cached = await cache.match(req, { ignoreSearch: false });
      if (cached) return cached;
      return fetch(req);
    }

    const hit = await cache.match(req, { ignoreSearch: false });
    const network = fetch(req).then((res) => save(req, res)).catch(() => hit);
    return hit || network;
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      return self.clients.openWindow("./");
    }),
  );
});
