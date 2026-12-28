/** 通知の登録と、通知に表示する予定名の写しの保存 */
(function () {
  function get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  /* Service Worker は localStorage を読めないので、予定名と開始時刻だけを写す */
  function mirror() {
    if (!window.caches) return;
    var days = {};
    try { days = JSON.parse(get('ordo.cache')).days || {}; } catch (e) {}
    var found = {};
    Object.keys(days).forEach(function (date) {
      days[date].events.forEach(function (e) {
        if (e.allDay || e.source === 'habit' || e.category === '生活習慣') return;
        var p = date.split('-').map(Number);
        var start = Date.UTC(p[0], p[1] - 1, p[2], -9) + e.start * 60000;
        found[e.id + start] = { title: e.title, start: start };
      });
    });
    caches.open('ordo-data').then(function (c) {
      return c.put('upcoming.json', new Response(JSON.stringify(Object.keys(found).map(function (k) { return found[k]; }))));
    });
  }
  mirror();
  setInterval(mirror, 20000);
  document.addEventListener('visibilitychange', mirror);

  var box = document.createElement('p');
  var status = document.createElement('p');
  function button(text, action) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.onclick = action;
    box.appendChild(b);
    box.appendChild(document.createTextNode(' '));
  }
  function say(text) { status.textContent = text; }
  function run(name, input, done) {
    google.script.run.withSuccessHandler(done)
      .withFailureHandler(function (e) { say('失敗: ' + e.message); })[name](input);
  }
  var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function keyBytes(key) {
    var raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4));
    return Uint8Array.from(raw, function (c) { return c.charCodeAt(0); });
  }
  function fetchKey() {
    say('準備中…');
    run('getPushKey', null, function (key) {
      set('ordo.pushKey', key);
      say('準備できました。もう一度「通知を有効にする」を押してください。');
    });
  }

  button('通知を有効にする', function () {
    if (!supported) { say('この開き方では通知を使えません。ホーム画面のアイコンから開いてください。'); return; }
    var key = get('ordo.pushKey');
    if (!key) { fetchKey(); return; }
    /* iOSは、ボタンを押した直後に登録を呼ぶ必要がある */
    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    }).then(function (sub) {
      say('登録中…');
      run('savePushSubscription', { endpoint: sub.endpoint }, function () { say('通知を登録しました。'); });
    }).catch(function (e) { say('失敗: ' + e.message); });
  });
  button('テスト通知', function () {
    say('送信中…');
    run('sendTestPush', null, function (r) { say('送信の応答: ' + r.codes.join(', ') + '（201なら成功）'); });
  });
  button('通知を止める', function () {
    if (!supported) return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); })
      .then(function (sub) {
        if (!sub) { say('この端末は登録されていません。'); return; }
        run('removePushSubscription', { endpoint: sub.endpoint }, function () {
          sub.unsubscribe();
          say('この端末の通知を止めました。');
        });
      });
  });
  button('受信の記録', function () {
    caches.open('ordo-data').then(function (c) { return c.match('received.json'); })
      .then(function (r) { return r ? r.json() : []; })
      .then(function (list) {
        say(list.length ? list.map(function (x) {
          return new Date(x.at).toLocaleString('ja-JP') + ' ' + x.body +
            (x.late === null ? '' : '（予定より' + x.late + '秒）');
        }).join('\n') : '受信の記録はありません。');
      });
  });
  status.style.whiteSpace = 'pre-line';
  var details = document.createElement('details');
  var summary = document.createElement('summary');
  summary.textContent = '通知';
  details.appendChild(summary);
  details.appendChild(box);
  details.appendChild(status);
  document.getElementById('pushBox').appendChild(details);
  details.addEventListener('toggle', function () {
    if (details.open && !get('ordo.pushKey')) fetchKey();
  });
})();
