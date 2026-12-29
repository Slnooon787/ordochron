(function () {
  var SOURCE = { app: 'アプリ作成', auto: '自動生成', habit: '生活習慣', manual: '既存・手入力', task: 'ToDo' };
  var COLORS = ['#6e1f2f', '#2f5a46', '#2f3b5c', '#8c6d2b', '#5a3a66', '#1f5c66', '#8a3b2a', '#5b5348'];
  var state = { date: '', tz: 'Asia/Tokyo', data: null, request: 0, dial: '24',
                selected: null, requestId: '', length: 60, busy: false, attempt: 0, failed: false, flash: '' };
  var $ = function (id) { return document.getElementById(id); };
  var all = function (selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); };
  var dial = $('dial');

  /* ---- 共通 ---- */
  function saved(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
  }
  function keep(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }
  function color(name) {
    var chosen = saved('ordochron.colors', {})[name];
    if (chosen) return chosen;
    var n = 0;
    for (var i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) >>> 0;
    return COLORS[n % COLORS.length];
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function clock(min) {
    var m = ((min % 1440) + 1440) % 1440;
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  }
  function rangeText(e) {
    if (e.allDay) return '終日';
    var from = (e.start < 0 ? '前日 ' : '') + clock(e.start);
    var to = e.end > 1440 ? '翌日 ' + clock(e.end) : (e.end === 1440 ? '24:00' : clock(e.end));
    return from + '〜' + to;
  }
  /* 日付と時刻を、タイムゾーンに影響されない「分」に変換する */
  function toMin(date, time) {
    var d = date.split('-').map(Number), t = (time || '00:00').split(':').map(Number);
    return Date.UTC(d[0], d[1] - 1, d[2], t[0], t[1]) / 60000;
  }
  function dateOf(min) { return new Date(min * 60000).toISOString().slice(0, 10); }
  function timeOf(min) { return new Date(min * 60000).toISOString().slice(11, 16); }
  function shiftDate(date, days) { return dateOf(toMin(date) + days * 1440); }
  function nowInZone() {
    var parts = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: state.tz, year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).forEach(function (p) { parts[p.type] = p.value; });
    return { date: parts.year + '-' + parts.month + '-' + parts.day,
             min: Number(parts.hour) * 60 + Number(parts.minute) };
  }
  function sourceText(e) {
    return (SOURCE[e.source] || e.source) + (e.edited ? '（手動で変更）' : '');
  }

  /* ---- 円形時計 ---- */
  function range() {
    if (state.dial === 'am') return { base: 0, span: 720 };
    if (state.dial === 'pm') return { base: 720, span: 720 };
    return { base: 0, span: 1440 };
  }
  function el(tag, attrs, text) {
    var node = document.createElementNS(dial.namespaceURI, tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (text !== undefined) node.textContent = text;
    dial.appendChild(node);
    return node;
  }
  function point(min, r) {
    var view = range();
    var a = (min - view.base) / view.span * 2 * Math.PI;
    return [r * Math.sin(a), -r * Math.cos(a)];
  }
  function sector(from, to, r0, r1) {
    var span = range().span;
    if (to - from >= span) {
      return sector(from, from + span / 2, r0, r1) + sector(from + span / 2, from + span - 0.1, r0, r1);
    }
    var large = to - from > span / 2 ? 1 : 0;
    var a = point(from, r1), b = point(to, r1), c = point(to, r0), d = point(from, r0);
    return 'M' + a + 'A' + r1 + ' ' + r1 + ' 0 ' + large + ' 1 ' + b +
           'L' + c + 'A' + r0 + ' ' + r0 + ' 0 ' + large + ' 0 ' + d + 'Z';
  }
  /* 重なる予定を別々の輪に分ける */
  function assignLanes(items, view) {
    var ends = [], min = view.span / 240, last = view.base + view.span;
    items.forEach(function (item) {
      var from = Math.min(Math.max(view.base, item.start), last - min);
      var to = Math.max(Math.min(last, item.end), from + min); // 短い予定も見える幅にする
      var lane = 0;
      while (ends[lane] > from) lane++;
      ends[lane] = to;
      item.lane = lane; item.from = from; item.to = to;
    });
    return Math.max(1, ends.length);
  }

  /* 切り替え時刻を過ぎた「今日」は、その時刻より前の部分に翌日の予定を表示する */
  function switchMin() { return saved('ordochron.switch', 18) * 60; }
  function showsNext() {
    var now = nowInZone();
    return state.date === now.date && now.min >= switchMin();
  }
  function dayEvents() {
    var list = state.data ? state.data.events.filter(function (e) { return !e.allDay; })
      .map(function (e) { return { event: e, start: e.start, end: e.end }; }) : [];
    if (!showsNext()) return list;
    var limit = switchMin();
    list = list.filter(function (i) { return i.end > limit; });
    list.forEach(function (i) { i.start = Math.max(i.start, limit); });
    var nextDay = state.next && state.next.date === shiftDate(state.date, 1) ? state.next.events : [];
    nextDay.forEach(function (e) {
      if (e.allDay || e.start >= limit || e.end <= 0) return;
      list.push({ event: e, start: Math.max(0, e.start), end: Math.min(limit, e.end), next: true });
    });
    return list;
  }

  function short_(text, n) { return text.length > n ? text.slice(0, n - 1) + '…' : text; }

  /* 短い予定の名前は円の外に出し、引き出し線でつなぐ。上下が重ならないようにずらす */
  function leaders(list) {
    [1, -1].forEach(function (side) {
      var group = list.filter(function (l) { return (l.from[0] >= 0 ? 1 : -1) === side; })
        .sort(function (a, b) { return a.y - b.y; });
      var last = -999;
      group.forEach(function (l) { l.y = Math.max(l.y, last + 16); last = l.y; });
      var bottom = 180;
      for (var i = group.length - 1; i >= 0; i--) { group[i].y = Math.min(group[i].y, bottom); bottom = group[i].y - 16; }
      group.forEach(function (l) {
        el('path', { d: 'M' + l.from + 'L' + [side * 137, l.y] + 'h' + side * 5, fill: 'none', stroke: 'var(--gold)' });
        var text = el('text', { x: side * 145, y: l.y, 'class': 'leader' }, short_(l.event.title, 6));
        text.style.textAnchor = side > 0 ? 'start' : 'end';
        text.addEventListener('click', function () { openDetail(l.event); });
      });
    });
  }

  function draw() {
    dial.textContent = '';
    var view = range(), twelve = view.span === 720;
    var R0 = 78, R1 = 126;
    el('circle', { r: R1 + 6, fill: 'var(--card)', stroke: 'var(--gold)', 'stroke-width': 2 });
    el('circle', { r: (R0 + R1) / 2, fill: 'none', stroke: 'var(--track)', 'stroke-width': R1 - R0 });
    el('circle', { r: R0 - 2, fill: 'none', stroke: 'var(--gold)', 'stroke-width': 0.7 });
    for (var i = 0; i < view.span / 60; i++) {
      var min = view.base + i * 60;
      var p = point(min, R1), q = point(min, R1 + (i % 3 ? 3 : 6));
      el('line', { x1: p[0], y1: p[1], x2: q[0], y2: q[1], stroke: 'var(--gold)' });
      if (twelve ? i % 3 === 0 : i % 6 === 0) {
        var t = point(min, R0 - 13);
        el('text', { x: t[0], y: t[1], 'font-size': 12 }, String(twelve ? (i || 12) : i));
      }
    }
    var timed = dayEvents().sort(function (a, b) { return a.start - b.start || b.end - a.end; });
    var items = timed.filter(function (i) { return i.end > view.base && i.start < view.base + view.span; })
      .map(function (i) { return { event: i.event, start: i.start, end: i.end, next: i.next }; });
    var lanes = assignLanes(items.map(function (i) {
      i.ref = i; return i;
    }), view);
    var width = (R1 - R0) / lanes;
    var outside = [];
    items.forEach(function (item) {
      var e = item.event;
      var inner = R1 - width * (item.lane + 1), outer = R1 - width * item.lane;
      var arc = el('path', { d: sector(item.from, item.to, inner, outer), fill: color(e.calendar),
        'class': 'arc', tabindex: 0, role: 'button',
        'aria-label': (item.next ? '翌日 ' : '') + rangeText(e) + ' ' + e.title });
      if (item.next) arc.setAttribute('fill-opacity', 0.35);
      if (e.source === 'auto') arc.setAttribute('stroke-dasharray', '4 2');
      arc.addEventListener('click', function () { openDetail(e); });
      arc.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') openDetail(e); });
      var mid = (item.from + item.to) / 2;
      if (item.to - item.from >= view.span / 12 && lanes === 1) {
        var m = point(mid, (inner + outer) / 2);
        var label = el('text', { x: m[0], y: m[1], 'class': 'arc-label' }, short_(e.title, 5));
        if (item.next) label.style.fill = 'var(--text)';
      } else {
        var from = point(mid, outer);
        outside.push({ event: e, from: from, y: point(mid, R1 + 20)[1] });
      }
    });
    leaders(outside);
    drawCenter(timed, view);
  }

  function drawCenter(timed, view) {
    var now = nowInZone();
    var p = state.date.split('-').map(Number);
    var week = '日月火水木金土'.charAt(new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay());
    var half = state.dial === 'am' ? ' 午前' : (state.dial === 'pm' ? ' 午後' : '');
    el('text', { x: 0, y: -24, 'font-size': 12 }, p[1] + '月' + p[2] + '日（' + week + '）' + half);
    if (state.date !== now.date) return;
    el('text', { x: 0, y: 2, 'font-size': 26, 'font-weight': 700, fill: 'var(--accent)' }, clock(now.min));
    if (showsNext()) el('text', { x: 0, y: 40, 'font-size': 9 }, '薄い色は翌日');
    var current = timed.filter(function (i) { return !i.next && i.start <= now.min && now.min < i.end; })
      .map(function (i) { return i.event; });
    var name = current.length ? current[0].title : '予定なし';
    if (name.length > 10) name = name.slice(0, 9) + '…';
    if (current.length > 1) name += ' 他' + (current.length - 1);
    el('text', { x: 0, y: 24, 'font-size': 11 }, short_(name, 9));
    if (now.min < view.base || now.min >= view.base + view.span) return;
    var a = point(now.min, 72), b = point(now.min, 134);
    el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], stroke: 'var(--now)',
      'stroke-width': 3, 'stroke-linecap': 'round', 'pointer-events': 'none' });
  }

  function chooseDial(value, remember) {
    state.dial = value;
    all('[data-dial]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-dial') === value));
    });
    if (remember) {
      try { localStorage.setItem('ordochron.dial', value === '24' ? '24' : '12'); } catch (e) {}
    }
    draw();
  }

  function renderList() {
    var list = $('list');
    list.textContent = '';
    var events = state.data ? state.data.events.slice().sort(function (a, b) {
      return (b.allDay - a.allDay) || a.start - b.start; }) : [];
    if (state.data && !events.length) {
      var empty = document.createElement('li');
      empty.textContent = 'この日の予定はありません。';
      list.appendChild(empty);
    }
    events.forEach(function (e) {
      var li = document.createElement('li');
      var button = document.createElement('button');
      button.type = 'button';
      button.style.borderLeftColor = color(e.calendar);
      var title = document.createElement('span');
      title.textContent = rangeText(e) + '　' + e.title;
      var sub = document.createElement('small');
      sub.textContent = [e.calendar, e.mode, sourceText(e), e.recurring ? '繰り返し' : '']
        .filter(Boolean).join(' ・ ');
      button.appendChild(title);
      button.appendChild(sub);
      button.addEventListener('click', function () { openDetail(e); });
      li.appendChild(button);
      list.appendChild(li);
    });
  }

  /* ---- 詳細・削除・入力 ---- */
  function show(view) {
    ['detail', 'confirm', 'form', 'sync', 'extra'].forEach(function (id) { $(id).hidden = id !== view; });
    $('overlay').hidden = false;
    $('sheet').scrollTop = 0;
  }
  function closeSheet() {
    $('overlay').hidden = true;
    if (state.failed || state.dirty) { state.failed = state.dirty = false; load(state.date); } // 失敗後は最新の状態を読み直す
  }
  function setBusy(busy) {
    state.busy = busy;
    all('#sheet button, #sheet input, #sheet select').forEach(function (node) { node.disabled = busy; });
  }
  function cautions(e) {
    var lines = [];
    if (e.recurring) lines.push('繰り返し予定です。この回だけが対象です。');
    if (e.source === 'auto') lines.push('自動生成された予定です。「時間割」だけが変わり、元のカレンダーは変わりません。');
    return lines.join('\n');
  }

  function openDetail(e) {
    state.selected = e;
    $('dTitle').textContent = e.title;
    var body = $('dBody');
    body.textContent = '';
    var time = rangeText(e);
    if (e.startDate && e.startDate !== e.endDate) {
      time = e.startDate + ' ' + e.startTime + ' 〜 ' + e.endDate + ' ' + e.endTime;
    }
    [['時刻', time], ['分類', e.calendar], ['実施形式', e.mode || '—'], ['作成元', sourceText(e)]]
      .forEach(function (row) {
        var dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = row[0]; dd.textContent = row[1];
        body.appendChild(dt); body.appendChild(dd);
      });
    var editable = state.data.canEdit;
    $('dActions').hidden = !editable;
    $('dNote').textContent = editable ? cautions(e)
      : state.data.stale ? '更新中のため、まだ編集できません。閉じて少し待ってください。' : '架空データの表示中は編集できません。';
    var box = $('dStatus');
    box.textContent = '';
    box.hidden = !(editable && e.category === '自習');
    if (!box.hidden) ['未着手', '進行中', '完了'].forEach(function (name) {
      var b = node('button', box, name);
      b.setAttribute('aria-pressed', String((e.status || '未着手') === name));
      b.addEventListener('click', function () {
        send('setEventStatus', { id: e.id, status: name }, $('dNote'), function () {
          state.flash = '状態を「' + name + '」にしました。';
          load(state.date);
        });
      });
    });
    show('detail');
  }

  function openConfirm() {
    var e = state.selected;
    var date = e.startDate === e.endDate ? e.startDate : e.startDate + ' 〜 ' + e.endDate;
    $('cText').textContent = [e.title, date + '　' + rangeText(e), cautions(e)].filter(Boolean).join('\n');
    $('cError').textContent = '';
    show('confirm');
  }

  function fillSelect(node, first, values, current) {
    node.textContent = '';
    var list = [''].concat(values);
    if (current && list.indexOf(current) < 0) list.push(current);
    list.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value || first;
      node.appendChild(option);
    });
    node.value = current || '';
  }
  function randomId() {
    var bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }

  function tapDial(ev) {
    if (!state.data || !state.data.canEdit || ev.target.getAttribute('class') === 'arc' ||
        ev.target.getAttribute('class') === 'leader') return;
    var m = dial.getScreenCTM();
    if (!m) return;
    var p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    var r = Math.sqrt(p.x * p.x + p.y * p.y);
    if (r < 76 || r > 134) return;
    var view = range();
    var turn = (Math.atan2(p.x, -p.y) / (2 * Math.PI) + 1) % 1;
    var min = view.base + Math.floor(turn * view.span / 30) * 30;
    var date = showsNext() && min < switchMin() ? shiftDate(state.date, 1) : state.date;
    openForm(null, { date: date, min: min });
  }

  function openForm(e, at) {
    state.selected = e;
    state.requestId = randomId();
    var now = nowInZone();
    var startTime = '09:00';
    if (state.dial === 'pm') startTime = '13:00';
    if (state.date === now.date) startTime = clock(Math.ceil((now.min + 1) / 30) * 30);
    var startDate = state.date;
    if (state.date === now.date && now.min >= 1410) startDate = shiftDate(startDate, 1);
    if (at) { startDate = at.date; startTime = clock(at.min); }
    var start = toMin(startDate, startTime);
    var value = e || { rawTitle: '', allDay: false, startDate: startDate, startTime: startTime,
                       endDate: dateOf(start + 60), endTime: timeOf(start + 60), category: '', mode: '' };
    $('fHead').textContent = e ? '予定を編集' : '予定を追加';
    $('fTitle').value = value.rawTitle;
    $('fAllDay').checked = value.allDay;
    $('fStartDate').value = value.startDate;
    $('fEndDate').value = value.endDate;
    $('fStartTime').value = value.startTime || '09:00';
    $('fEndTime').value = value.endTime || '10:00';
    fillSelect($('fCategory'), '指定なし', state.data.categories, value.category);
    fillSelect($('fMode'), 'なし', state.data.modes, value.mode);
    $('fNote').textContent = e ? cautions(e) : '';
    $('fError').textContent = '';
    state.length = formLength() > 0 ? formLength() : 60;
    updateForm();
    show('form');
    if (!e && !at) $('fTitle').focus();
  }

  function formStart() { return toMin($('fStartDate').value, $('fStartTime').value); }
  function formLength() { return toMin($('fEndDate').value, $('fEndTime').value) - formStart(); }
  function lengthText(min) {
    var h = Math.floor(min / 60), m = min % 60;
    return (h ? h + '時間' : '') + (m ? m + '分' : '');
  }
  function updateForm() {
    var allDay = $('fAllDay').checked;
    all('.time').forEach(function (node) { node.hidden = allDay; });
    var hint = '';
    if (!allDay && $('fStartDate').value && $('fEndDate').value) {
      var length = formLength();
      if (length <= 0) hint = '終了が開始より前です。';
      else {
        hint = '長さ ' + lengthText(length);
        if ($('fEndDate').value !== $('fStartDate').value) hint += '（終了日は ' + $('fEndDate').value + '）';
      }
    }
    $('fHint').textContent = hint;
  }
  function setEnd(min) {
    $('fEndDate').value = dateOf(min);
    $('fEndTime').value = timeOf(min);
  }
  /* 開始を動かすと、長さを保ったまま終了も動く */
  function startChanged() {
    if (!$('fStartDate').value || !$('fStartTime').value) return;
    if ($('fAllDay').checked) {
      if ($('fEndDate').value < $('fStartDate').value) $('fEndDate').value = $('fStartDate').value;
    } else {
      setEnd(formStart() + state.length);
    }
    updateForm();
  }
  function endChanged() {
    if (!$('fAllDay').checked && $('fStartDate').value && $('fEndDate').value && formLength() > 0) {
      state.length = formLength();
    }
    updateForm();
  }
  /* 終了時刻だけを直したときは、日付を自動で当日か翌日に合わせる */
  function endTimeChanged() {
    var startDate = $('fStartDate').value, time = $('fEndTime').value;
    if (startDate && time && $('fStartTime').value && !$('fAllDay').checked) {
      var next = shiftDate(startDate, 1);
      if ($('fEndDate').value === startDate || $('fEndDate').value === next) {
        $('fEndDate').value = time > $('fStartTime').value ? startDate : next;
      }
    }
    endChanged();
  }

  function submitForm(ev) {
    ev.preventDefault();
    if (state.busy) return;
    var e = state.selected;
    var input = {
      eventId: e ? e.id : '', version: e ? e.version : '', requestId: state.requestId,
      title: $('fTitle').value.trim(), category: $('fCategory').value, mode: $('fMode').value,
      allDay: $('fAllDay').checked,
      startDate: $('fStartDate').value, startTime: $('fStartTime').value,
      endDate: $('fEndDate').value, endTime: $('fEndTime').value
    };
    var message = '';
    if (!input.title) message = 'タイトルを入力してください。';
    else if (!input.startDate || !input.endDate) message = '日付を入力してください。';
    else if (input.allDay) { if (input.endDate < input.startDate) message = '終了日は開始日以後にしてください。'; }
    else if (!input.startTime || !input.endTime) message = '時刻を入力してください。';
    else if (formLength() <= 0) message = '終了は開始より後にしてください。';
    $('fError').textContent = message;
    if (message) return;
    saveFlow('saveEvent', input, $('fError'), function () { show('form'); }, function () { show('form'); }, function (result) {
      var visible = result.startDate <= state.date && state.date <= result.endDate;
      state.flash = '保存しました。';
      load(visible ? state.date : result.startDate);
    });
  }

  var WAIT_MS = 30000;
  function send(name, input, errorNode, done, wait) {
    var attempt = ++state.attempt;
    setBusy(true);
    errorNode.textContent = '送信中…';
    /* 応答が返らない場合に、画面が固まったままにならないようにする */
    var timer = setTimeout(function () {
      setBusy(false);
      state.failed = true;
      errorNode.textContent = '時間がたっても応答がありません。処理が完了している可能性があります。' +
        'いったん閉じて、一覧を確認してください。';
    }, wait || WAIT_MS);
    google.script.run
      .withSuccessHandler(function (result) {
        clearTimeout(timer);
        if (attempt !== state.attempt) return;
        setBusy(false);
        state.failed = false;
        if ($('overlay').hidden) load(state.date); // 閉じた後に完了した場合は読み直す
        else done(result);
      })
      .withFailureHandler(function (error) {
        clearTimeout(timer);
        if (attempt !== state.attempt) return;
        setBusy(false);
        state.failed = true;
        errorNode.textContent = '失敗しました: ' + error.message;
      })[name](input);
  }

  /* ---- 同期 ---- */
  var ACTIONS = { create: '追加', update: '更新', conflict: '競合', hold: '保留',
                  overlap: '重なり保留', remove: '入れ替えで削除', orphan: '要確認', error: '失敗', skip: '対象外', same: '変更なし' };
  var SYNC_WAIT_MS = 360000;
  function showSync(result, done) {
    var count = {};
    result.items.forEach(function (i) { count[i.action] = (count[i.action] || 0) + 1; });
    $('sMsg').textContent = [done ? '同期しました。' : 'まだ何も書き込んでいません。'].concat(result.notes).join('\n');
    $('sSum').textContent = Object.keys(ACTIONS).filter(function (k) { return count[k]; })
      .map(function (k) { return ACTIONS[k] + ' ' + count[k] + '件'; }).join(' ／ ');
    var list = $('sList');
    list.textContent = '';
    state.picks = [];
    var shown = result.items.filter(function (i) { return i.action !== 'same'; });
    var pickable = function (i) { return !done && ['create', 'update', 'remove'].indexOf(i.action) >= 0; };
    shown.filter(pickable).concat(shown.filter(function (i) { return !pickable(i); }).slice(0, 200))
      .forEach(function (i) {
      var li = document.createElement('li');
      if (pickable(i)) {
        var label = node('label', li);
        label.className = 'check';
        var box = node('input', label);
        box.type = 'checkbox';
        box.checked = true;
        node('span', label, '反映する');
        state.picks.push({ box: box, item: i });
      }
      node('span', li).textContent = '【' + ACTIONS[i.action] + '】' + i.when + ' ' + i.title + '（' + i.calendar + '）' +
        (i.reason ? '：' + i.reason : '');
      if (i.action === 'overlap') {
        var b = node('button', li, '確認して反映');
        b.addEventListener('click', function () {
          var back = function () { show('sync'); };
          saveFlow('applyHeld', { id: i.id }, $('sMsg'), back, back, function () {
            state.failed = true;
            b.remove();
            $('sMsg').textContent = '反映しました。';
            show('sync');
          });
        });
      }
      list.appendChild(li);
    });
    $('sTools').hidden = !state.picks.length;
    $('sExclude').checked = false;
    $('sRun').hidden = !state.picks.length;
  }
  function sync(name) {
    var apply = name === 'runSync';
    var input = null, habitInput = null;
    if (apply) {
      var ids = state.picks.filter(function (p) { return p.box.checked; })
        .map(function (p) { return p.item.id; });
      input = { ids: ids, exclude: !$('sExclude').checked ? [] : state.picks
        .filter(function (p) { return !p.box.checked && p.item.action === 'create'; })
        .map(function (p) { return { id: p.item.id, title: p.item.title, category: p.item.calendar }; }) };
      habitInput = { ids: ids };
      $('sTools').hidden = true;
    }
    send(name, input, $('sMsg'), function (result) {
      if (apply) state.failed = true; // 閉じるときに読み直す
      send(apply ? 'runHabits' : 'previewHabits', habitInput, $('sMsg'), function (habits) {
        showSync({ items: result.items.concat(habits.items), notes: result.notes.concat(habits.notes) }, apply);
        // 「すべて同期」では、項目別カレンダーの後にToDoの確認へ進む
        $('sTodo').hidden = !state.chain;
        if (apply) state.failed = true;
        var message = $('sMsg').textContent;
        google.script.run.withSuccessHandler(function (last) {
          if (last && $('sMsg').textContent === message) $('sMsg').textContent = message + '\n前回の自動同期: ' + last;
        }).getAutoSyncStatus();
      }, SYNC_WAIT_MS);
    }, SYNC_WAIT_MS);
  }
  $('syncOpen').addEventListener('click', function () {
    $('sSum').textContent = ''; $('sList').textContent = ''; $('sRun').hidden = true; $('sTools').hidden = true;
    state.chain = false;
    $('sTodo').hidden = true;
    show('sync');
    sync('previewSync');
  });
  $('sClose').addEventListener('click', closeSheet);
  $('sRun').addEventListener('click', function () {
    if (state.busy) return;
    $('sRun').hidden = true;
    sync('runSync');
  });

  /* ---- 重なり確認・履歴・タスク ---- */
  function node(tag, parent, text) {
    var n = document.createElement(tag);
    if (tag === 'button') n.type = 'button';
    if (text !== undefined) n.textContent = text;
    parent.appendChild(n);
    return n;
  }
  function panel(title) {
    $('xTitle').textContent = title;
    $('xMsg').textContent = '';
    $('xBody').textContent = '';
    show('extra');
    return $('xBody');
  }
  function ask(title, lines, yesText, no, yes) {
    var body = panel(title);
    lines.forEach(function (line) { node('p', body, line); });
    var row = node('div', body);
    row.className = 'row';
    node('button', row, 'やめる').addEventListener('click', no);
    var ok = node('button', row, yesText);
    ok.className = 'primary';
    ok.addEventListener('click', yes);
  }
  /* 重なりがある場合は確認してから、同じ内容を送り直す。back は送信中に表示する画面に戻す */
  function saveFlow(name, input, errorNode, back, cancel, done) {
    send(name, input, errorNode, function (result) {
      if (!result.needsConfirm) { done(result); return; }
      errorNode.textContent = '';
      var lines = ['次の予定の重なる部分が、新しい予定に置き換わります。元の内容は「履歴」に30日残ります。']
        .concat(result.overlaps.map(function (o) { return '・' + o.when + ' ' + o.title; }));
      ask('予定が重なります', lines, '置き換える', cancel, function () {
        input.overlapToken = result.token;
        back();
        saveFlow(name, input, errorNode, back, cancel, done);
      });
    });
  }

  function openHistory() {
    panel('削除の履歴（30日）');
    send('listHistory', null, $('xMsg'), function (rows) {
      $('xMsg').textContent = rows.length ? '' : '履歴はありません。';
      var list = node('ul', $('xBody'));
      rows.slice(0, 100).forEach(function (h) {
        var li = node('li', list);
        node('span', li, h.title || '（タイトルなし）');
        node('small', li, h.start + ' 〜 ' + h.end + ' ・ ' + h.reason);
        if (h.reason === '復元済み') return;
        node('button', li, '戻す').addEventListener('click', function () {
          ask('この予定を戻しますか？', [h.title, h.start + ' 〜 ' + h.end], '戻す', openHistory, function () {
            var back = function () { panel('復元中'); };
            back();
            saveFlow('restoreEvent', { key: h.key }, $('xMsg'), back, openHistory, function () {
              state.flash = '復元しました。';
              load(state.date);
            });
          });
        });
      });
    });
  }

  function openSeries(e) {
    var body = panel('削除する範囲');
    node('p', body, e.title + '（' + e.calendar + '）');
    var one = node('button', body, 'この予定のみ');
    one.addEventListener('click', openConfirm);
    [['after', 'これ以降すべて'], ['all', 'すべて（過去を含む）']].forEach(function (s) {
      var b = node('button', body, s[1]);
      b.className = 'danger';
      b.addEventListener('click', function () { previewSeries(e, s[0], s[1]); });
    });
  }
  function previewSeries(e, scope, label) {
    var input = { id: e.id, version: e.version, scope: scope };
    panel('確認中');
    send('deleteSeries', input, $('xMsg'), function (r) {
      var lines = [e.title + '：' + label + ' ' + r.count + '件', '今後の自動追加も止まります。削除した予定は「履歴」に30日残ります。']
        .concat(r.dates);
      if (r.count > r.dates.length) lines.push('ほか ' + (r.count - r.dates.length) + '件');
      ask('まとめて削除しますか？', lines, '削除する', closeSheet, function () {
        panel('削除中');
        input.token = r.token;
        send('deleteSeries', input, $('xMsg'), function (done) {
          if (!done.ok) { $('xMsg').textContent = '内容が変わりました。閉じてやり直してください。'; return; }
          state.flash = done.count + '件を削除しました。';
          load(state.date);
        }, SYNC_WAIT_MS);
      });
    }, SYNC_WAIT_MS);
  }

  function run(name, input, done) {
    $('taskMsg').textContent = '送信中…';
    google.script.run
      .withSuccessHandler(function (result) { $('taskMsg').textContent = ''; done(result); })
      .withFailureHandler(function (error) { $('taskMsg').textContent = '失敗しました: ' + error.message; })[name](input);
  }
  function taskChange(name, input) {
    run(name, input, function () {
      openTasks();
      if (state.data) loadProgress(state.request);
    });
  }
  function openTasks() {
    run('listTasks', null, function (tasks) {
      var body = $('taskBody'), editing = '';
      body.textContent = '';
      $('taskMsg').textContent = tasks.length ? '' : 'タスクはありません。';
      var form = node('details', body);
      node('summary', form, '＋ タスクを追加');
      function field(label, type) {
        var input = node('input', node('label', form, label));
        input.type = type;
        return input;
      }
      var title = field('タスク名', 'text');
      title.maxLength = 300;
      var due = field('期限日', 'date'), doDate = field('実施日（空欄なら自動）', 'date');
      var start = field('開始時刻（任意）', 'time'), end = field('終了時刻（任意）', 'time');
      var requestId = randomId(), status = '未着手';
      var save = node('button', form, '追加');
      save.className = 'primary';
      save.addEventListener('click', function () {
        var message = !title.value.trim() ? 'タスク名を入力してください。'
          : !start.value !== !end.value ? '開始と終了の両方を入力してください。'
          : start.value && !doDate.value ? '時刻を指定する時は実施日も入力してください。'
          : start.value && end.value <= start.value ? '終了は開始より後にしてください。' : '';
        if (message) { $('taskMsg').textContent = message; return; }
        save.disabled = true;
        taskChange('saveTask', { id: editing, requestId: requestId, title: title.value, due: due.value,
          doDate: doDate.value, start: start.value, end: end.value, status: status });
      });

      /* 親の下にサブタスクを並べる */
      tasks.sort(function (a, b) {
        return (a.status === '完了') - (b.status === '完了') || (a.due || '9999').localeCompare(b.due || '9999');
      });
      var ids = tasks.map(function (t) { return t.id; });
      var ordered = [];
      tasks.filter(function (t) { return ids.indexOf(t.parent) < 0; }).forEach(function (p) {
        ordered.push(p);
        tasks.forEach(function (c) { if (c.parent === p.id) ordered.push(c); });
      });
      var parents = tasks.map(function (t) { return t.parent; });
      var list = node('ul', body);
      ordered.forEach(function (t) {
        var li = node('li', list);
        if (ids.indexOf(t.parent) >= 0) li.className = 'sub';
        var done = t.status === '完了';
        node('span', li, (done ? '✓ ' : '') + t.title);
        node('small', li, [t.due ? '期限 ' + t.due : '期限なし',
          t.doDate ? '実施日 ' + t.doDate : ''].filter(Boolean).join(' ・ '));
        (t.slots || []).forEach(function (line) { node('small', li, '予定 ' + line); });
        if (t.missed) node('small', li, '予定の時間を過ぎて未完了です。').className = 'error';
        var row = node('div', li);
        row.className = 'row';
        function action(text, run_) {
          var b = node('button', row, text);
          b.addEventListener('click', function () { b.disabled = true; run_(b); });
          return b;
        }
        function put(value) {
          taskChange('saveTask', { id: t.id, title: t.title, due: t.due, status: value });
        }
        if (!done && t.todayId && !t.todayDone) action('今日の分 完了', function () {
          taskChange('setEventStatus', { id: t.todayId, status: '完了' });
        });
        if (t.todayDone && !done) node('small', li, '今日の分は完了しました。');
        if (!done && t.missed) action('別の日へ', function () { taskChange('rescheduleTask', { id: t.id }); });
        action(done ? '未完了に戻す' : 'タスク完了', function () { put(done ? '未着手' : '完了'); });
        var tools = node('div', li);
        tools.className = 'row';
        node('button', tools, '編集').addEventListener('click', function () {
          editing = t.id; status = t.status;
          title.value = t.title; due.value = t.due; doDate.value = t.doDate || '';
          start.value = end.value = '';
          save.textContent = '変更を保存';
          form.open = true;
          title.focus();
        });
        var del = node('button', tools, '削除');
        del.className = 'danger';
        del.addEventListener('click', function () {
          var lines = [t.title, 'Google ToDoからも削除します。'];
          if (parents.indexOf(t.id) >= 0) lines.push('サブタスクも削除されます。');
          lines.push('時間割の予定は、次のToDo同期で確認してから消します。');
          ask('このタスクを削除しますか？', lines, '削除する', closeSheet, function () {
            closeSheet();
            taskChange('deleteTask', { id: t.id });
          });
        });
      });
    });
  }

  /* ---- ToDoとの同期 ---- */
  var TODO_ACTIONS = { create: '時間割に追加', auto: '空き時間に追加', move: '時刻を変更', line: '詳細欄に反映',
    conflict: '両方で変更', unline: '詳細欄の行を削除', delete: '時間割から削除', hold: '保留',
    rename: '名前をToDoへ', retitle: '名前を時間割へ', newtask: 'ToDoに追加', error: '失敗' };
  function showTodo(result, done) {
    var body = panel('ToDoとの同期');
    var picks = [];
    $('xMsg').textContent = !result.items.length ? (done ? '反映する内容はありませんでした。' : '変更はありません。')
      : done ? '次の内容を反映しました。' : 'まだ何も書き込んでいません。チェックした内容を反映します。';
    var list = node('ul', body);
    result.items.forEach(function (i) {
      var li = node('li', list);
      var text = '【' + TODO_ACTIONS[i.action] + '】' + i.when + ' ' + i.title + (i.reason ? '：' + i.reason : '');
      if (done || i.action === 'hold') { node('span', li, text); return; }
      var label = node('label', li);
      label.className = 'check';
      var box = node('input', label);
      box.type = 'checkbox';
      box.checked = !i.confirm && !i.skipped;
      node('span', label, text);
      var choice = null;
      if (i.action === 'conflict') {
        choice = node('select', li);
        node('option', choice, 'ToDoの時刻にする').value = 'todo';
        node('option', choice, '時間割の時刻にする').value = 'cal';
      }
      picks.push({ item: i, box: box, choice: choice });
    });
    if (done) return;
    var go = node('button', body, 'この内容で反映する');
    go.className = 'primary';
    go.addEventListener('click', function () {
      var input = { approve: {}, skip: [] };
      picks.forEach(function (p) {
        if (p.item.confirm) { if (p.box.checked) input.approve[p.item.id] = p.choice ? p.choice.value : true; }
        else if (!p.box.checked) input.skip.push(p.item.id);
      });
      panel('ToDoとの同期');
      send('runTaskSync', input, $('xMsg'), function (r) {
        state.dirty = true;
        showTodo(r, true);
      }, SYNC_WAIT_MS);
    });
  }
  function openTodoSync() {
    panel('ToDoとの同期');
    send('previewTaskSync', null, $('xMsg'), function (r) { showTodo(r, false); }, SYNC_WAIT_MS);
  }

  function progressText(p) {
    return p.total ? '自習の進捗：完了 ' + p.done + '／' + p.total + '件（進行中 ' + p.doing + '）'
      : 'この日の自習の予定はありません。';
  }
  /* local を指定すると、読み込んだばかりの内容から数える（通信しない） */
  function loadProgress(request, local) {
    google.script.run
      .withSuccessHandler(function (p) {
        if (request !== state.request) return;
        $('progress').textContent = progressText(p);
      })
      .withFailureHandler(function (error) {
        if (request === state.request) $('progress').textContent = '進捗を読めません: ' + error.message;
      })
      [local ? 'localProgress' : 'getProgress'](state.date);
  }

  /* ---- タブと追加の画面部品 ---- */
  function openTab(name) {
    all('[data-tab]').forEach(function (b) {
      b.setAttribute('aria-current', String(b.getAttribute('data-tab') === name));
    });
    all('[data-page]').forEach(function (p) { p.hidden = p.getAttribute('data-page') !== name; });
    window.scrollTo(0, 0);
    if (name === 'tasks') openTasks();
    if (name === 'settings') colorSettings();
  }
  function colorSettings() {
    var box = $('colors');
    box.textContent = '';
    var names = state.data ? state.data.categories.slice() : [];
    (state.data ? state.data.events : []).forEach(function (e) {
      if (names.indexOf(e.calendar) < 0) names.push(e.calendar);
    });
    if (!names.length) node('p', box, 'ホームで予定を読み込むと選べます。').className = 'note';
    names.forEach(function (name) {
      var input = node('input', node('label', box, name));
      input.type = 'color';
      input.value = color(name);
      input.addEventListener('change', function () {
        var map = saved('ordochron.colors', {});
        map[name] = input.value;
        keep('ordochron.colors', map);
        draw(); renderList();
      });
    });
  }
  (function setup() {
    var extra = node('div', $('sheet'));
    extra.id = 'extra';
    extra.hidden = true;
    node('h2', extra).id = 'xTitle';
    var message = node('p', extra);
    message.id = 'xMsg'; message.className = 'note';
    node('div', extra).id = 'xBody';
    var close = node('button', extra, '閉じる');
    close.id = 'xClose';
    var tools = node('div', $('sync'));
    tools.id = 'sTools'; tools.hidden = true;
    $('sync').insertBefore(tools, $('sList'));
    var row = node('div', tools);
    row.className = 'row';
    [['すべて選ぶ', true], ['すべて外す', false]].forEach(function (s) {
      node('button', row, s[0]).addEventListener('click', function () {
        state.picks.forEach(function (p) { p.box.checked = s[1]; });
      });
    });
    var label = node('label', tools);
    label.className = 'check';
    var exclude = node('input', label);
    exclude.type = 'checkbox';
    exclude.id = 'sExclude';
    node('span', label, '外した「追加」は今後も追加しない');
    node('p', tools, 'チェックなしの場合、外した予定は次の自動同期で反映されます。').className = 'note';
    close.addEventListener('click', closeSheet);
    $('historyOpen').addEventListener('click', openHistory);
    $('syncAll').addEventListener('click', function () {
      if (!state.data || !state.data.canEdit) return;
      var send_ = $('sendNow');
      if (!send_.hidden) send_.click();
      $('syncOpen').click();
      state.chain = true;
    });
    $('todoOpen').addEventListener('click', openTodoSync);
    var next = node('button', $('sync'), '次へ：ToDoとの同期');
    next.id = 'sTodo'; next.hidden = true;
    next.addEventListener('click', openTodoSync);
    $('reload').addEventListener('click', function () { openTab('home'); load(state.date); });
    $('switchHour').value = String(saved('ordochron.switch', 18));
    $('switchHour').addEventListener('change', function () { keep('ordochron.switch', Number(this.value)); load(state.date); });
    dial.addEventListener('click', tapDial);
    all('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { openTab(b.getAttribute('data-tab')); });
    });
  })();

  /* ---- 読み込み ---- */
  function load(date) {
    var request = ++state.request;
    state.date = date || nowInZone().date;
    state.data = null;
    state.failed = false;
    $('date').value = state.date;
    $('status').textContent = '読み込み中…';
    $('overlay').hidden = true;
    $('add').hidden = true;
    $('syncOpen').hidden = true;
    $('historyOpen').hidden = true;
    $('todoOpen').hidden = true;
    $('syncAll').disabled = true;
    state.next = null;
    $('progress').textContent = '';
    draw(); renderList();
    setTimeout(function () {
      if (request === state.request && $('status').textContent === '読み込み中…') {
        $('status').textContent = '応答がありません。「今日」などを押して読み直してください。';
      }
    }, WAIT_MS);
    /* 前回の内容があれば先に表示する。最新が届くまでは編集できない。
       保存や削除の直後（flashあり）は、変更前の内容を出さない */
    if (!state.flash) {
      var peek = function (day, use) {
        google.script.run.withSuccessHandler(function (old) {
          if (old && request === state.request && (!state.data || state.data.stale)) use(old);
        }).peekDay(day);
      };
      peek(state.date, function (old) {
        old.stale = true; old.canEdit = false;
        state.data = old; state.tz = old.timeZone;
        $('status').textContent = '更新中…（前回の内容を表示しています）';
        draw(); renderList();
      });
      if (showsNext()) peek(shiftDate(state.date, 1), function (next) {
        state.next = next;
        draw();
      });
    }
    google.script.run
      .withSuccessHandler(function (data) {
        if (request !== state.request) return; // 古い応答は捨てる
        state.data = data; state.tz = data.timeZone;
        var notes = data.warnings.slice();
        if (data.isSample) notes.unshift('架空データを表示中');
        if (state.flash) { notes.unshift(state.flash); state.flash = ''; }
        $('status').textContent = notes.join('\n');
        $('add').hidden = !data.canEdit;
        $('syncOpen').hidden = !data.canEdit;
        $('syncAll').disabled = !data.canEdit;
        $('historyOpen').hidden = !data.canEdit;
        if (data.canEdit) loadProgress(request, true);
        $('todoOpen').hidden = !data.canEdit;
        draw(); renderList();
        if (showsNext()) google.script.run.withSuccessHandler(function (next) {
          if (request !== state.request) return;
          state.next = next;
          draw();
        }).withFailureHandler(function () {}).getDayData(shiftDate(state.date, 1));
      })
      .withFailureHandler(function (error) {
        if (request !== state.request) return;
        $('status').textContent = (state.flash ? state.flash + ' ' : '') +
          '読み込みに失敗しました: ' + error.message;
        state.flash = '';
      })
      .getDayData(state.date);
  }

  $('prev').addEventListener('click', function () { load(shiftDate(state.date, -1)); });
  $('next').addEventListener('click', function () { load(shiftDate(state.date, 1)); });
  $('today').addEventListener('click', function () { load(nowInZone().date); });
  $('date').addEventListener('change', function () { if (this.value) load(this.value); });
  all('[data-dial]').forEach(function (b) {
    b.addEventListener('click', function () { chooseDial(b.getAttribute('data-dial'), true); });
  });
  $('add').addEventListener('click', function () { openForm(null); });
  $('edit').addEventListener('click', function () { openForm(state.selected); });
  $('delete').addEventListener('click', function () {
    var e = state.selected;
    if (!e.allDay && (e.source === 'auto' || e.source === 'habit')) openSeries(e);
    else openConfirm();
  });
  $('close').addEventListener('click', closeSheet);
  $('cNo').addEventListener('click', closeSheet);
  $('cYes').addEventListener('click', function () {
    if (state.busy) return;
    var e = state.selected;
    send('deleteEvent', { id: e.id, version: e.version }, $('cError'), function () {
      state.flash = '削除しました。';
      load(state.date);
    });
  });
  $('form').addEventListener('submit', submitForm);
  $('form').addEventListener('input', function () { if (!state.busy) $('fError').textContent = ''; });
  $('fCancel').addEventListener('click', closeSheet);
  $('fAllDay').addEventListener('change', updateForm);
  $('fStartDate').addEventListener('change', startChanged);
  $('fStartTime').addEventListener('change', startChanged);
  $('fEndDate').addEventListener('change', endChanged);
  $('fEndTime').addEventListener('change', endTimeChanged);
  all('[data-length]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!$('fStartDate').value || !$('fStartTime').value) return;
      state.length = Number(b.getAttribute('data-length'));
      setEnd(formStart() + state.length);
      updateForm();
    });
  });
  /* 入力中の内容が消えないよう、外側タップとEscで閉じるのは詳細画面だけ */
  function dismiss() { if (!state.busy && !$('detail').hidden) closeSheet(); }
  $('overlay').addEventListener('click', function (ev) { if (ev.target === this) dismiss(); });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') dismiss(); });

  var lastToday = nowInZone().date;
  setInterval(function () {
    var today = nowInZone().date;
    if (today !== lastToday && $('overlay').hidden) {
      var follow = state.date === lastToday;
      lastToday = today;
      if (follow) { load(today); return; }
    }
    draw();
  }, 30000);

  var savedDial = null;
  try { savedDial = localStorage.getItem('ordochron.dial'); } catch (e) {}
  /* 再同期の後などに、入力中でなければ読み直す */
  window.ordoReload = function () { if ($('overlay').hidden) load(state.date); };
  state.date = nowInZone().date;
  if ($('settings').open) openTab('settings');
  chooseDial(savedDial === '12' ? (nowInZone().min < 720 ? 'am' : 'pm') : '24', false);
  load();
})();
