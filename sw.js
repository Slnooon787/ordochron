// 画面の部品だけを端末に保存する。予定データやログイン情報は保存しない
const CACHE = 'ordochron-shell-v4';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'net.js', 'app.js', 'push.js', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== 'ordo-data').map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 通信できれば最新を使い、できなければ保存分を使う
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});

/* 通知の合図には中身がない。端末内の写しから予定名を選ぶ。必ず通知を表示する */
function pickNotice(events, now) {
  const due = [];
  events.forEach(e => [10, 0].forEach(lead => {
    const at = e.start - lead * 60000;
    if (at <= now + 60000 && at > now - 6 * 60000) due.push({ at, lead, title: e.title });
  }));
  if (!due.length) return { body: '予定のお知らせです。アプリで確認してください。', late: null };
  const latest = Math.max(...due.map(d => d.at));
  return {
    body: due.filter(d => latest - d.at < 60000)
      .map(d => (d.lead ? d.lead + '分後：' : '開始：') + d.title).join('\n'),
    late: Math.round((now - latest) / 1000)
  };
}
async function showPush() {
  let notice = { body: '予定のお知らせです。', late: null };
  let cache;
  try {
    cache = await caches.open('ordo-data');
    const saved = await cache.match('upcoming.json');
    notice = pickNotice(saved ? await saved.json() : [], Date.now());
  } catch (e) {}
  await self.registration.showNotification('OrdoChron', { body: notice.body, icon: 'icon-192.png' });
  try {
    const old = await cache.match('received.json');
    const log = old ? await old.json() : [];
    log.unshift({ at: Date.now(), body: notice.body, late: notice.late });
    await cache.put('received.json', new Response(JSON.stringify(log.slice(0, 20))));
  } catch (e) {}
}
self.addEventListener('push', e => e.waitUntil(showPush()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window' })
    .then(list => list.length ? list[0].focus() : clients.openWindow('./')));
});
