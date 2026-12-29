/**
 * ログイン、Apps Script API の呼び出し、オフライン保存と再同期。
 * 画面(app.js)の google.script.run をここで置き換える。
 */
(function () {
  var SCOPES = ['calendar.readonly', 'calendar.events', 'spreadsheets', 'script.scriptapp', 'script.external_request', 'tasks']
    .map(function (s) { return 'https://www.googleapis.com/auth/' + s; }).join(' ');
  var $ = function (id) { return document.getElementById(id); };
  var here = location.origin + location.pathname.replace(/index\.html$/, '');

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k) || '';
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) {
      if (v !== undefined && v !== null) throw new Error('端末に保存できませんでした。');
    }
    return '';
  }
  function readJson(k, fallback) {
    try { return JSON.parse(store(k)) || fallback; } catch (e) { return fallback; }
  }
  function writeJson(k, v) { store(k, JSON.stringify(v)); }
  function copy(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }

  var cache = readJson('ordo.cache', { days: {}, tasks: [], meta: null });
  var queue = readJson('ordo.queue', []);
  queue.forEach(function (op) { delete op.sending; });
  function saveCache() {
    var dates = Object.keys(cache.days).sort();
    while (dates.length > 60) delete cache.days[dates.shift()];
    try { writeJson('ordo.cache', cache); } catch (e) {}
  }
  function saveQueue() { writeJson('ordo.queue', queue); renderBar(); }

  /* ---- ログインと通信 ---- */
  function token() {
    var t = readJson('ordo.token', null);
    return t && t[1] > Date.now() + 30000 ? t[0] : '';
  }
  function online() { return navigator.onLine !== false; }
  function loggedOn() { return !!(token() || store('ordo.refresh')); }
  function ready() { return online() && loggedOn() && !!store('ordo.deploy'); }
  function offlineError(message) { var e = new Error(message); e.offline = true; return e; }

  /* ---- 長く使うログイン（更新用の情報を端末に保存する） ---- */
  function saveToken(value, seconds) {
    writeJson('ordo.token', [value, Date.now() + Number(seconds || 3600) * 1000]);
  }
  function tokenRequest(params) {
    params.client_id = store('ordo.client');
    params.client_secret = store('ordo.secret');
    return fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams(params) })
      .then(function (res) {
        if (res.status >= 500 || res.status === 429) throw offlineError('Googleが混み合っています。後で送ります。');
        return res.json();
      }, function () { throw offlineError('通信できません。'); });
  }
  var renewing = null;
  function renew() {
    if (!renewing) {
      renewing = tokenRequest({ grant_type: 'refresh_token', refresh_token: store('ordo.refresh') }).then(function (r) {
        renewing = null;
        if (r.access_token) { saveToken(r.access_token, r.expires_in); renderBar(); return; }
        if (r.error === 'invalid_grant') {
          store('ordo.refresh', null);
          renderBar();
          throw offlineError('ログインが切れました。もう一度ログインしてください。');
        }
        throw offlineError('ログインの更新に失敗しました。設定のシークレットを確認してください。（' + r.error + '）');
      }, function (e) { renewing = null; throw e; });
    }
    return renewing;
  }
  /* 認可コードを、ログイン情報に交換する。ポップアップと画面移動で戻り先の指定が違う */
  function exchange(code, redirects) {
    say('ログイン中…');
    return tokenRequest({ grant_type: 'authorization_code', code: code, redirect_uri: redirects[0] }).then(function (r) {
      if (r.error === 'redirect_uri_mismatch' && redirects.length > 1) return exchange(code, redirects.slice(1));
      if (!r.access_token) throw new Error(r.error_description || r.error);
      if (r.refresh_token) store('ordo.refresh', r.refresh_token);
      loggedIn(r.access_token, r.expires_in);
      if (!r.refresh_token) say('長く使うログインにできませんでした。「画面移動でログイン」を押してください。');
    }).catch(function (e) { say('ログイン失敗: ' + e.message); });
  }

  function api(fn, args, retried) {
    if (!ready()) return Promise.reject(offlineError('オンラインでログインしている時だけ使えます。'));
    if (!token()) return renew().then(function () { return api(fn, args, retried); });
    return fetch('https://script.googleapis.com/v1/scripts/' + encodeURIComponent(store('ordo.deploy')) + ':run', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ function: fn, parameters: args })
    }).then(function (res) {
      if (res.status === 401) {
        store('ordo.token', null);
        if (store('ordo.refresh') && !retried) return api(fn, args, true);
        renderBar();
        throw offlineError('ログインが切れました。もう一度ログインしてください。');
      }
      if (res.status >= 500 || res.status === 429) throw offlineError('Googleが混み合っています。後で送ります。');
      return res.json().then(function (body) {
        if (body.error) {
          var d = body.error.details && body.error.details[0];
          var message = (d && d.errorMessage) || body.error.message;
          throw new Error(String(message).replace(/^Error: /, ''));
        }
        return body.response.result;
      });
    }, function () { throw offlineError('通信できません。'); });
  }

  /* ---- 未送信の変更を画面に重ねる ---- */
  function toMin(date, time) {
    var d = date.split('-').map(Number), t = (time || '00:00').split(':').map(Number);
    return Date.UTC(d[0], d[1] - 1, d[2], t[0], t[1]) / 60000;
  }
  function todayString() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
  }
  function findCached(id) {
    var found = null;
    Object.keys(cache.days).some(function (d) {
      found = cache.days[d].events.filter(function (e) { return e.id === id; })[0] || null;
      return !!found;
    });
    return found;
  }
  function viewOf(op, date) {
    var i = op.input, prev = op.prev || {};
    var start = i.allDay ? 0 : toMin(i.startDate, i.startTime) - toMin(date);
    var end = i.allDay ? 1440 : toMin(i.endDate, i.endTime) - toMin(date);
    if (date < i.startDate || date > i.endDate || (!i.allDay && end <= 0)) return null;
    return { id: op.target, title: i.title + '（未送信）', rawTitle: i.title, allDay: i.allDay,
      startDate: i.startDate, startTime: i.allDay ? '' : i.startTime,
      endDate: i.endDate, endTime: i.allDay ? '' : i.endTime, start: start, end: end,
      category: i.category, calendar: i.category || '時間割', mode: i.mode, status: prev.status || '',
      source: prev.source || 'app', edited: !!prev.edited, recurring: !!prev.recurring, version: i.version || '' };
  }
  function dayData(date) {
    var saved = cache.days[date];
    var meta = cache.meta || {};
    var data = saved ? copy(saved) : { date: date, timeZone: 'Asia/Tokyo', isSample: false, canEdit: true,
      categories: meta.categories || [], modes: meta.modes || [], events: [],
      warnings: ['この日の予定は端末に保存されていません。'] };
    queue.forEach(function (op) {
      var same = function (e) { return e.id === op.target; };
      if (op.fn === 'saveEvent') {
        data.events = data.events.filter(function (e) { return !same(e); });
        var view = viewOf(op, date);
        if (view) data.events.push(view);
      } else if (op.fn === 'deleteEvent') {
        data.events = data.events.filter(function (e) { return !same(e); });
      } else if (op.fn === 'setEventStatus') {
        data.events.filter(same).forEach(function (e) { e.status = op.input.status; });
      }
    });
    return data;
  }
  function taskList() {
    var list = copy(cache.tasks);
    queue.forEach(function (op) {
      var at = list.map(function (t) { return t.id; }).indexOf(op.target);
      if (op.fn === 'deleteTask' && at >= 0) list.splice(at, 1);
      if (op.fn === 'saveTask') {
        var i = op.input, old = at >= 0 ? list[at] : {};
        var task = Object.assign({ doDate: i.doDate || '', parent: '', slots: [], missed: false,
          todayId: '', todayDone: false }, old, { id: op.target, title: i.title, due: i.due,
          status: i.status, doneDate: i.status === '完了' ? old.doneDate || op.date : '' });
        if (at >= 0) list[at] = task; else list.push(task);
      }
    });
    return list;
  }
  /* GAS の countProgress_ と同じ数え方 */
  function progress(date) {
    var statuses = dayData(date).events.filter(function (e) { return e.category === '自習'; })
      .map(function (e) { return e.status || '未着手'; });
    function count(s) { return statuses.filter(function (x) { return x === s; }).length; }
    return { total: statuses.length, done: count('完了'), doing: count('進行中'), todo: count('未着手') };
  }

  /* ---- 未送信の列 ---- */
  var WRITES = ['saveEvent', 'deleteEvent', 'setEventStatus', 'saveTask', 'deleteTask'];
  function enqueue(fn, input) {
    input = copy(input);
    var target = fn === 'saveEvent' ? input.eventId || input.requestId
      : fn === 'saveTask' ? input.id || input.requestId : input.id;
    var same = function (f) {
      return queue.filter(function (op) { return op.fn === f && op.target === target && !op.sending; })[0];
    };
    var drop = function (fns) {
      queue = queue.filter(function (op) {
        return op.sending || op.target !== target || fns.indexOf(op.fn) < 0;
      });
    };
    var op = { n: Date.now() + '-' + Math.random().toString(36).slice(2), fn: fn, input: input,
               target: target, date: todayString() };

    if (fn === 'saveEvent') {
      var earlier = same('saveEvent');
      if (earlier) {
        input.eventId = earlier.input.eventId;
        input.requestId = earlier.input.requestId;
        input.version = earlier.input.version;
        earlier.input = input;
        delete earlier.error; delete earlier.confirm;
        op = null;
      } else {
        op.prev = findCached(target);
      }
    } else if (fn === 'deleteEvent') {
      var added = same('saveEvent');
      var isNew = added && !added.input.eventId;
      drop(['saveEvent', 'setEventStatus', 'deleteEvent']);
      if (isNew) op = null; else op.label = (findCached(target) || {}).title;
    } else if (fn === 'setEventStatus') {
      var last = same('setEventStatus');
      if (last) { last.input = input; delete last.error; op = null; }
      else {
        var event = findCached(target) || {};
        op.base = event.status || '未着手';
        op.eventDate = event.startDate;
        op.label = event.title;
      }
    } else if (fn === 'saveTask') {
      var pending = same('saveTask');
      if (pending) {
        input.id = pending.input.id;
        input.requestId = pending.input.requestId;
        pending.input = input;
        delete pending.error;
        op = null;
      } else if (input.id) {
        op.base = copy(cache.tasks.filter(function (t) { return t.id === target; })[0] || null);
      }
    } else if (fn === 'deleteTask') {
      var newTask = same('saveTask');
      var onlyLocal = newTask && !newTask.input.id;
      drop(['saveTask', 'deleteTask']);
      if (onlyLocal) op = null;
      else {
        op.base = copy(cache.tasks.filter(function (t) { return t.id === target; })[0] || null);
        op.label = op.base && op.base.title;
      }
    }
    if (op) queue.push(op);
    saveQueue();
    return { ok: true, id: target, startDate: input.startDate, endDate: input.endDate };
  }

  function taskChanged(op) {
    return api('listTasks', []).then(function (tasks) {
      var now = tasks.filter(function (t) { return t.id === op.target; })[0];
      if (!op.base) return;
      if (!now) {
        if (op.fn === 'deleteTask') return;
        throw new Error('このタスクは別の場所で削除されています。');
      }
      if (['title', 'due', 'status'].some(function (k) { return now[k] !== op.base[k]; })) {
        throw new Error('このタスクは別の場所で変更されています。');
      }
    });
  }
  function eventNow(op, date) {
    return api('getDayData', [date]).then(function (data) {
      var found = data.events.filter(function (e) { return e.id === op.target; })[0];
      if (!found) throw new Error('この予定は見つかりません（移動か削除された可能性があります）。');
      return found;
    });
  }
  function sendOp(op) {
    var check = Promise.resolve();
    if (op.fn === 'saveTask' || op.fn === 'deleteTask') check = taskChanged(op);
    if (op.fn === 'setEventStatus' && op.eventDate) {
      check = eventNow(op, op.eventDate).then(function (e) {
        var status = e.status || '未着手';
        if (status !== op.base && status !== op.input.status) {
          throw new Error('この予定の状態は別の場所で変更されています。');
        }
      });
    }
    return check.then(function () { return api(op.fn, [op.input]); });
  }

  var flushing = null;
  function flush() {
    if (flushing) return flushing;
    if (!ready() || !queue.length) return Promise.resolve();
    var blocked = {}, sent = 0;
    function next() {
      var op = queue.filter(function (o) {
        if (o.error || o.confirm) blocked[o.target] = true;
        return !blocked[o.target];
      })[0];
      if (!op) return Promise.resolve();
      op.sending = true;
      return sendOp(op).then(function (result) {
        delete op.sending;
        if (result && result.needsConfirm) op.confirm = result;
        else { queue.splice(queue.indexOf(op), 1); sent++; }
        saveQueue();
        return next();
      }, function (error) {
        delete op.sending;
        if (error.offline) { saveQueue(); return; }
        if (op.fn === 'deleteEvent' && /すでに削除/.test(error.message)) queue.splice(queue.indexOf(op), 1);
        else op.error = error.message;
        saveQueue();
        return next();
      });
    }
    flushing = next().then(function () {
      flushing = null;
      renderBar();
      return sent;
    }, function (e) { flushing = null; throw e; });
    return flushing;
  }
  function syncNow() {
    return flush().then(function (sent) {
      if (window.ordoReload) window.ordoReload();
      return sent;
    });
  }

  /* ---- google.script.run の代わり ---- */
  var prefetched = false;
  function prefetch() {
    if (prefetched || !ready()) return;
    prefetched = true;
    var base = toMin(todayString());
    var chain = api('listTasks', []).then(function (t) { cache.tasks = t; saveCache(); });
    [0, 1, 2, 3, 4, 5, 6, 7].forEach(function (n) {
      var date = new Date((base + n * 1440) * 60000).toISOString().slice(0, 10);
      chain = chain.then(function () { return api('getDayData', [date]); }).then(remember);
    });
    chain.catch(function () { prefetched = false; });
  }
  function remember(data) {
    cache.days[data.date] = data;
    cache.meta = { categories: data.categories, modes: data.modes };
    saveCache();
    return data;
  }

  function call(fn, input) {
    if (fn === 'getDayData') {
      return flush().then(function () { return api(fn, [input]); }).then(remember).then(function () {
        setTimeout(prefetch, 1500);
        return dayData(input);
      }, function (error) {
        if (!error.offline) throw error;
        var data = dayData(input);
        data.warnings = data.warnings.concat(!online() ? 'オフラインです。端末の保存内容を表示しています。'
          : !loggedOn() ? 'ログインすると最新の予定を表示します。' : error.message);
        return data;
      });
    }
    // 端末に保存した内容だけを返す（通信しない）
    if (fn === 'peekDay') return Promise.resolve(cache.days[input] ? dayData(input) : null);
    if (fn === 'localProgress') return Promise.resolve(progress(input));
    if (fn === 'getProgress') {
      return call('getDayData', input).then(function () { return progress(input); });
    }
    if (fn === 'listTasks') {
      return api(fn, []).then(function (tasks) { cache.tasks = tasks; saveCache(); }, function (error) {
        if (!error.offline) throw error;
      }).then(taskList);
    }
    if (WRITES.indexOf(fn) >= 0) {
      // 同じ対象の未送信や、送信待ちがある間は順番を守る
      var id = input.eventId || input.id || input.requestId;
      var direct = ready() && !flushing && !queue.some(function (op) {
        return op.target === id || (!op.error && !op.confirm);
      });
      if (!direct) {
        var result = enqueue(fn, input);
        setTimeout(function () { if (ready()) syncNow(); }, 500);
        return Promise.resolve(result);
      }
      return api(fn, [input]).catch(function (error) {
        if (!error.offline) throw error;
        return enqueue(fn, input);
      });
    }
    return api(fn, input === undefined || input === null ? [] : [input]);
  }

  function runner(ok, ng) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (f) { return runner(f, ng); };
        if (name === 'withFailureHandler') return function (f) { return runner(ok, f); };
        return function (input) {
          call(name, input).then(function (r) { if (ok) ok(r); }, function (e) { if (ng) ng(e); });
        };
      }
    });
  }
  window.google = window.google || {};
  window.google.script = { get run() { return runner(); } };

  /* ---- 上部の接続欄 ---- */
  function say(text) { $('netMsg').textContent = text; }
  function el(tag, parent, text) {
    var n = document.createElement(tag);
    if (tag === 'button') n.type = 'button';
    if (text) n.textContent = text;
    parent.appendChild(n);
    return n;
  }
  var NAMES = { saveEvent: '予定の保存', deleteEvent: '予定の削除', setEventStatus: '状態の変更',
                saveTask: 'タスクの保存', deleteTask: 'タスクの削除' };
  function overwrite(op) {
    var done = function () { delete op.error; saveQueue(); return syncNow(); };
    if (op.fn === 'saveTask' || op.fn === 'deleteTask') {
      op.base = null;
      return done();
    }
    if (op.fn === 'setEventStatus') { op.eventDate = ''; return done(); }
    var date = op.prev && op.prev.startDate || op.input.startDate || op.date;
    return eventNow(op, date).then(function (e) { op.input.version = e.version; return done(); })
      .catch(function (error) { say(error.message); });
  }
  function renderBar() {
    if (!$('netState')) return;
    $('netState').textContent = (!online() ? 'オフライン' : loggedOn() ? 'ログイン中' : '未ログイン') +
      (queue.length ? ' ・ 未送信 ' + queue.length + '件' : '');
    // シークレットを設定したら、長く使うログインができるまでボタンを出す
    $('login').hidden = store('ordo.secret') ? !!store('ordo.refresh') : !!token();
    $('sendNow').hidden = !(queue.length && ready());
    var list = $('conflicts');
    list.textContent = '';
    queue.filter(function (op) { return op.error || op.confirm; }).forEach(function (op) {
      var li = el('li', list);
      var name = op.input.title || op.label || '';
      el('p', li, NAMES[op.fn] + '：' + name);
      var row = el('p', li);
      if (op.confirm) {
        el('small', li, '重なる予定：' + op.confirm.overlaps.map(function (o) { return o.when + ' ' + o.title; }).join('、'));
        el('button', row, '置き換える').onclick = function () {
          op.input.overlapToken = op.confirm.token;
          delete op.confirm;
          saveQueue(); syncNow();
        };
      } else {
        el('small', li, op.error);
        el('button', row, '自分の変更で上書き').onclick = function () { overwrite(op); };
      }
      el('button', row, '自分の変更を破棄').onclick = function () {
        queue.splice(queue.indexOf(op), 1);
        saveQueue();
        if (window.ordoReload) window.ordoReload();
      };
    });
  }

  /* ---- ログイン ---- */
  function loggedIn(value, seconds) {
    saveToken(value, seconds);
    say('');
    renderBar();
    prefetched = false;
    syncNow();
  }
  function clientId() {
    var id = store('ordo.client');
    if (!id) { $('settings').open = true; say('先に設定を入力してください。'); }
    return id;
  }
  function popupLogin() {
    if (!clientId()) return;
    if (!window.google.accounts) { say('Googleの部品を読み込めていません。通信を確認して開き直してください。'); return; }
    var failed = function (e) { say('ログイン失敗: ' + e.type + '（設定内の「画面移動でログイン」も試せます）'); };
    if (store('ordo.secret')) {
      window.google.accounts.oauth2.initCodeClient({
        client_id: clientId(), scope: SCOPES, ux_mode: 'popup',
        callback: function (r) { if (r.code) exchange(r.code, [location.origin, 'postmessage']); else say('ログイン失敗: ' + r.error); },
        error_callback: failed
      }).requestCode();
      return;
    }
    window.google.accounts.oauth2.initTokenClient({
      client_id: clientId(), scope: SCOPES,
      callback: function (r) { if (r.access_token) loggedIn(r.access_token, r.expires_in); else say('ログイン失敗: ' + r.error); },
      error_callback: failed
    }).requestAccessToken();
  }
  function redirectLogin() {
    if (!clientId()) return;
    var state = Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16); }).join('');
    store('ordo.state', state);
    var params = { client_id: clientId(), redirect_uri: here, response_type: 'token', scope: SCOPES, state: state };
    if (store('ordo.secret')) {
      params.response_type = 'code';
      params.access_type = 'offline';
      params.prompt = 'consent';
    }
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams(params);
  }

  /* GIS の部品は後から読み込む（オフラインで画面が止まらないように） */
  function loadGis() {
    if (window.google.accounts || !online()) return;
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    document.head.appendChild(s);
  }

  var hash = new URLSearchParams(location.hash.slice(1));
  var returned = '';
  var search = new URLSearchParams(location.search);
  var code = '';
  if (search.has('state') && (search.has('code') || search.has('error'))) {
    history.replaceState(null, '', location.pathname);
    if (search.get('state') !== store('ordo.state')) returned = 'ログイン失敗: 確認用の値が一致しません。';
    else if (search.has('error')) returned = 'ログイン失敗: ' + search.get('error');
    else code = search.get('code');
    store('ordo.state', null);
  }
  if (hash.has('access_token') || hash.has('error')) {
    history.replaceState(null, '', location.pathname);
    if (hash.get('state') !== store('ordo.state')) returned = 'ログイン失敗: 確認用の値が一致しません。';
    else if (hash.has('error')) returned = 'ログイン失敗: ' + hash.get('error');
    else writeJson('ordo.token', [hash.get('access_token'), Date.now() + Number(hash.get('expires_in') || 3600) * 1000]);
    store('ordo.state', null);
  }

  $('client').value = store('ordo.client');
  $('deploy').value = store('ordo.deploy');
  $('secret').value = store('ordo.secret');
  $('settings').open = !store('ordo.client') || !store('ordo.deploy');
  $('saveSettings').onclick = function () {
    store('ordo.client', $('client').value.trim());
    store('ordo.deploy', $('deploy').value.trim());
    var secret = $('secret').value.trim();
    if (secret !== store('ordo.secret')) store('ordo.refresh', null);
    store('ordo.secret', secret || null);
    say('設定を保存しました。');
    $('settings').open = false;
    renderBar();
  };
  $('login').onclick = popupLogin;
  $('login2').onclick = redirectLogin;
  $('sendNow').onclick = function () { say('送信中…'); syncNow().then(function () { say(''); }); };
  $('wipe').onclick = function () {
    var warn = queue.length ? '未送信の変更 ' + queue.length + '件も消えます。' : '';
    if (!confirm(warn + '端末の保存内容とログイン情報を消しますか？（カレンダーは消えません）')) return;
    cache = { days: {}, tasks: [], meta: null };
    queue = [];
    ['ordo.cache', 'ordo.queue', 'ordo.token', 'ordo.refresh', 'ordo.secret'].forEach(function (k) { store(k, null); });
    location.reload();
  };
  say(returned);
  renderBar();
  if (code) setTimeout(function () { exchange(code, [here]); }, 0); // 画面の準備ができてから
  loadGis();
  window.addEventListener('online', function () { loadGis(); renderBar(); syncNow(); });
  window.addEventListener('offline', renderBar);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    renderBar();
    if (queue.length && ready()) syncNow();
  });
  setInterval(renderBar, 60000);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
})();
