'use strict';

/* =========================================================
   決まりごと
   ========================================================= */
const KEY = 'tasks.state';  // トレーニングアプリと同じサイトなので、名前が重ならないようにする
const MAX = 3;              // 1日にやる数
const NAME_MAX = 40;
const TAP_GUARD_MS = 700;   // 画面が変わった直後の押し間違いを防ぐ
const STREAK_GOALS = [3, 7, 14, 30, 50, 100, 300, 1000];
const TOTAL_GOALS = [10, 50, 100, 300, 500, 1000, 3000, 5000, 10000];
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];
const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

/* =========================================================
   小さな道具
   ========================================================= */
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localISO = (d) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mondayOf = (d) => addDays(d, -((d.getDay() + 6) % 7));
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dayLabel = (d) => `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`;
const num = (n) => n.toLocaleString('ja-JP');
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const cleanName = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
// 自分で入れた文字をそのまま画面に出せるようにする（< や & で画面が崩れないように）
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* =========================================================
   保存するもの
   daily     … 毎日やること [{id, name}]（3つまで）
   box       … あとでやる箱 [{id, name}]
   leftovers … 前の日に残った「今日だけ」「おまけ」。どうするか選ぶまでここに置く
   days      … { "2026-12-31": { items: [{id, name, kind, done, doneAt, moved}], cel: [] } }
               kind は daily（毎日）/ once（今日だけ）/ bonus（おまけ）
               cel はその日に出したお祝い（取り消して押し直しても、二重に出さないため）
   totalSeen … お祝いした合計数の節目
   ========================================================= */
function cleanItem(x) {
  if (!x || typeof x !== 'object') return null;
  const name = cleanName(x.name);
  if (!name) return null;
  return { id: /^[\w-]{1,40}$/.test(x.id) ? x.id : newId(), name };
}
const cleanItems = (list) => (Array.isArray(list) ? list.map(cleanItem).filter(Boolean) : []);

function normalizeState(o) {
  const s = { daily: [], box: [], leftovers: [], days: {}, totalSeen: 0, updatedAt: '', settings: { sound: true, vibrate: true } };
  if (!o || typeof o !== 'object') return s;
  s.daily = cleanItems(o.daily).slice(0, MAX);
  s.box = cleanItems(o.box);
  s.leftovers = cleanItems(o.leftovers);
  s.totalSeen = Math.max(0, Number(o.totalSeen) || 0);
  s.updatedAt = typeof o.updatedAt === 'string' ? o.updatedAt : '';
  for (const k of ['sound', 'vibrate']) if (o.settings && typeof o.settings[k] === 'boolean') s.settings[k] = o.settings[k];
  for (const [key, day] of Object.entries(o.days && typeof o.days === 'object' ? o.days : {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !day || !Array.isArray(day.items)) continue;
    const items = [];
    for (const x of day.items) {
      const base = cleanItem(x);
      if (!base) continue;
      const it = { ...base, kind: ['daily', 'once', 'bonus'].includes(x.kind) ? x.kind : 'once', done: !!x.done };
      if (it.done) it.doneAt = String(x.doneAt || '');
      if (x.moved) it.moved = true;
      items.push(it);
    }
    s.days[key] = { items, cel: Array.isArray(day.cel) ? day.cel.map(String) : [] };
  }
  return s;
}
function loadState() {
  try { return normalizeState(JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { return normalizeState(null); }
}
// touch: false … 開いただけなど、本人が変えたのではないとき（新しい内容とみなさない）
function save({ touch = true } = {}) {
  if (touch) state.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    toast('保存できませんでした。スマホの空き容量を確かめてください');
    return;
  }
  if (touch) syncSoon(); // 自動保存（sync.js）
}
let state = loadState();

/* =========================================================
   今日の分
   ========================================================= */
let shownDay = ''; // 画面に出している日付。日をまたいだことに気づくため

const mainItems = (day) => day.items.filter((x) => x.kind !== 'bonus');
const bonusItems = (day) => day.items.filter((x) => x.kind === 'bonus');
const doneCount = (day) => (day ? day.items.filter((x) => x.done).length : 0);
function isFull(day) {
  const m = day ? mainItems(day) : [];
  return m.length > 0 && m.every((x) => x.done);
}
const dayState = (day) => (isFull(day) ? 'full' : doneCount(day) > 0 ? 'some' : '');

// 今日の分がまだなければ作る：毎日やることを並べ、前の日の残りを「どうしますか」に移す
function today() {
  const key = ymd(new Date());
  if (!state.days[key]) {
    for (const k of Object.keys(state.days).sort()) {
      if (k >= key) continue;
      for (const it of state.days[k].items) {
        if (it.kind === 'daily' || it.done || it.moved) continue;
        it.moved = true;
        state.leftovers.push({ id: newId(), name: it.name });
      }
    }
    state.days[key] = { items: state.daily.map((d) => ({ ...d, kind: 'daily', done: false })), cel: [] };
    save({ touch: false });
  }
  return state.days[key];
}
const hasRoom = () => mainItems(today()).length < MAX;
// いま新しく足すと何になるか。空きがあれば「今日だけ」、全部終えていれば「おまけ」、それ以外は足せない
const addKind = () => (hasRoom() ? 'once' : isFull(today()) ? 'bonus' : null);

function addToday(name, kind) {
  today().items.push({ id: newId(), name, kind, done: false });
}
// 毎日やることを足す。今日に空きがなければ明日から並ぶ
function addDaily(name) {
  if (state.daily.length >= MAX) return false;
  const d = { id: newId(), name };
  const room = hasRoom();
  state.daily.push(d);
  if (room) today().items.push({ ...d, kind: 'daily', done: false });
  return room ? 'today' : 'tomorrow';
}

/* =========================================================
   数える
   ========================================================= */
// 連続日数：1つでも終えた日を数える。今日がまだなら昨日から数える
function streakInfo(now = new Date()) {
  const h = { current: 0, best: 0, reached: {} };
  const keys = Object.keys(state.days).filter((k) => doneCount(state.days[k]) > 0).sort();
  if (!keys.length) return h;
  const todayKey = ymd(now);
  let n = 0;
  for (let d = parseYmd(keys[0]); ymd(d) <= todayKey; d = addDays(d, 1)) {
    const k = ymd(d);
    if (doneCount(state.days[k]) > 0) {
      n++;
      if (!h.reached[n]) h.reached[n] = k;
      h.best = Math.max(h.best, n);
    } else if (k !== todayKey) n = 0;
  }
  h.current = n;
  return h;
}
const totalDone = () => Object.values(state.days).reduce((n, d) => n + doneCount(d), 0);

/* =========================================================
   画面
   ========================================================= */
let lastChange = 0;
const guarded = () => performance.now() - lastChange < TAP_GUARD_MS;

function show(id) {
  document.querySelectorAll('.screen').forEach((el) => el.classList.toggle('active', el.id === id));
  document.querySelectorAll('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === id));
  window.scrollTo(0, 0);
  render();
}
function render() {
  const active = document.querySelector('.screen.active');
  if (!active) return;
  if (active.id === 'screen-home') renderHome();
  if (active.id === 'screen-box') renderBox();
  if (active.id === 'screen-records') renderRecords();
  if (active.id === 'screen-settings') renderSettings();
}

/* ----- 今日 ----- */
function taskHTML(it, justId) {
  const cls = `task${it.done ? ' done' : ''}${it.id === justId ? ' just' : ''}`;
  const inner = `<span class="check">${CHECK_SVG}</span><span class="task-name">${esc(it.name)}</span>`;
  if (it.done) {
    return `<div class="${cls}"><div class="task-main" aria-label="${esc(it.name)} 完了">${inner}</div>` +
      `<button class="task-side" data-undo="${it.id}" aria-label="${esc(it.name)}の完了を取り消す">取り消す</button></div>`;
  }
  const later = it.kind === 'daily' ? ''
    : `<button class="task-side" data-later="${it.id}" aria-label="${esc(it.name)}をあとでやる箱に移す">あとで</button>`;
  return `<div class="${cls}"><button class="task-main" data-done="${it.id}" aria-label="${esc(it.name)}を完了にする">${inner}</button>${later}</div>`;
}
function boxPickHTML() {
  if (!state.box.length) return '';
  return '<p class="box-pick-title">「あとでやる」から選ぶ</p><div class="chips">' +
    state.box.map((x) => `<button type="button" class="chip" data-pick="${x.id}">${esc(x.name)}</button>`).join('') + '</div>';
}
function setHTML(el, html) {
  el.innerHTML = html;
  el.hidden = !html;
}

function renderHome(justId) {
  const now = new Date();
  shownDay = ymd(now);
  const day = today();
  const main = mainItems(day);
  const full = isFull(day);
  const extra = bonusItems(day);

  $('home-date').textContent = dayLabel(now);
  $('intro').hidden = main.length > 0;
  $('today-head').hidden = main.length === 0;
  $('today-title').textContent = `今日の${main.length}つ`;
  $('today-count').innerHTML = `<b>${main.filter((x) => x.done).length}</b> / ${main.length}`;
  $('task-list').innerHTML = main.map((x) => taskHTML(x, justId)).join('');

  // 足す欄：空きがあるときだけ。全部終えたあとは「おまけ」の欄だけにする
  const room = main.length < MAX;
  $('add-form').hidden = !room || full;
  $('add-title').textContent = main.length ? `あと${MAX - main.length}つ足せます` : 'やることを1つ書いてください';
  $('add-daily').hidden = state.daily.length >= MAX;
  setHTML($('add-box'), boxPickHTML());

  $('bonus').hidden = !full && extra.length === 0;
  document.querySelector('.bonus-title').textContent = full ? '今日は完了！' : 'おまけ';
  document.querySelector('.bonus-note').hidden = !full;
  $('bonus-list').innerHTML = extra.map((x) => taskHTML(x, justId)).join('');
  $('bonus-form').hidden = !full;
  setHTML($('bonus-box'), full ? boxPickHTML() : '');

  renderLeftovers();

  const st = streakInfo(now);
  $('home-streak').textContent = st.current;
  const next = STREAK_GOALS.find((n) => n > st.current);
  setHTML($('home-next'), next ? `次のメダル：<b>${next}日連続</b>まで あと<b>${next - st.current}日</b>` : '');
  const mon = mondayOf(now);
  $('home-week').innerHTML = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(mon, i);
    const s = dayState(state.days[ymd(d)]);
    const isToday = ymd(d) === shownDay ? ' today' : '';
    const label = s === 'full' ? '全部完了' : s === 'some' ? '1つ以上完了' : 'なし';
    return `<div class="dot-wrap${isToday}" role="img" aria-label="${WEEK[d.getDay()]}曜日 ${label}"><span class="dot ${s}${isToday}"></span><span>${WEEK[d.getDay()]}</span></div>`;
  }).join('');
}

function renderLeftovers() {
  const kind = addKind();
  setHTML($('leftovers'), state.leftovers.length === 0 ? '' :
    '<h2>前の日に残ったこと。どうしますか？</h2>' +
    state.leftovers.map((x) =>
      `<div class="left-item"><p class="left-name">${esc(x.name)}</p><div class="left-btns">` +
      (kind ? `<button class="go" data-left="today" data-id="${x.id}">今日やる</button>` : '') +
      `<button data-left="box" data-id="${x.id}">あとで</button>` +
      `<button data-left="drop" data-id="${x.id}">やめる</button></div></div>`).join(''));
}

/* ----- あとで ----- */
function renderBox() {
  const kind = addKind();
  const can = kind !== null;
  $('box-note').hidden = can || state.box.length === 0;
  $('box-note').textContent = '今日の分を全部終えると、ここから「おまけ」として出せます。';
  $('box-list').innerHTML = state.box.length === 0
    ? '<li class="empty">いまは何も入っていません。</li>'
    : state.box.map((x) =>
      `<li><span class="box-name">${esc(x.name)}</span>` +
      (can ? `<button class="add-btn" data-pick="${x.id}">今日やる</button>` : '') +
      `<button class="icon-btn" data-drop="${x.id}" aria-label="${esc(x.name)}を消す">×</button></li>`).join('');
}

/* ----- 記録 ----- */
let calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let selectedDay = ymd(new Date());

function renderRecords() {
  today();
  const st = streakInfo();
  const total = totalDone();
  $('total-tasks').textContent = `${num(total)}個`;
  $('total-full').textContent = `${num(Object.values(state.days).filter(isFull).length)}日`;
  $('total-best').textContent = `${num(st.best)}日`;
  renderCalendar();

  $('medals-streak').innerHTML = STREAK_GOALS.map((n) => {
    const on = st.reached[n];
    return medalItem(n, '日', medalOf(n).cls, !!on, on ? `${parseYmd(on).getMonth() + 1}/${parseYmd(on).getDate()}` : `あと${num(n - st.current)}日`);
  }).join('');
  $('medals-total').innerHTML = TOTAL_GOALS.map((n) =>
    medalItem(n, '個', 'total', total >= n, total >= n ? '獲得' : `あと${num(n - total)}個`)).join('');
}
function medalItem(n, unit, cls, on, sub) {
  return `<div class="medal-item${on ? '' : ' locked'}">${badgeHTML(n, unit, `${cls} sm`)}<span>${sub}</span></div>`;
}

function renderCalendar() {
  const y = calMonth.getFullYear();
  const m = calMonth.getMonth();
  const todayKey = ymd(new Date());
  $('cal-title').textContent = `${y}年${m + 1}月`;
  let html = ['月', '火', '水', '木', '金', '土', '日'].map((w) => `<div class="cal-w">${w}</div>`).join('');
  html += '<div></div>'.repeat((calMonth.getDay() + 6) % 7);
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
    const key = ymd(new Date(y, m, d));
    html += `<button class="cal-d ${dayState(state.days[key])}${key === selectedDay ? ' selected' : ''}" data-day="${key}"${key > todayKey ? ' disabled' : ''}>${d}</button>`;
  }
  $('cal-grid').innerHTML = html;

  const done = state.days[selectedDay] ? state.days[selectedDay].items.filter((x) => x.done) : [];
  $('cal-detail').innerHTML = `<b>${dayLabel(parseYmd(selectedDay))}</b>` + (done.length
    ? ` ${done.length}個 完了<ul>${done.map((x) => `<li>${esc(x.name)}${x.kind === 'bonus' ? '（おまけ）' : ''}</li>`).join('')}</ul>`
    : ' 記録はありません');
}

/* ----- 設定 ----- */
function renderSettings() {
  $('daily-list').innerHTML = state.daily.map((d) =>
    `<div class="row"><input class="text-input" type="text" maxlength="${NAME_MAX}" value="${esc(d.name)}" data-rename="${d.id}" aria-label="毎日やること" enterkeyhint="done">` +
    `<button class="icon-btn" data-stop="${d.id}" aria-label="${esc(d.name)}をやめる">×</button></div>`).join('');
  $('daily-form').hidden = state.daily.length >= MAX;
  $('set-sound').checked = state.settings.sound;
  $('set-vibrate').checked = state.settings.vibrate;
}

/* =========================================================
   完了にする・取り消す
   ========================================================= */
// 夜中に日付が変わっていたら、新しい日の画面にして true を返す
function dayTurned() {
  if (shownDay === ymd(new Date())) return false;
  render();
  toast('日付が変わりました。新しい1日です');
  return true;
}

function completeTask(id) {
  if (dayTurned()) return;
  const day = today();
  const it = day.items.find((x) => x.id === id);
  if (!it || it.done) return;
  const first = doneCount(day) === 0;
  it.done = true;
  it.doneAt = localISO(new Date());

  // この1回で達成したこと（大きいものを主役に、残りは下に並べる）
  const cels = [];
  const streak = streakInfo().current;
  if (first && STREAK_GOALS.includes(streak) && !day.cel.includes('streak')) {
    day.cel.push('streak');
    cels.push(streakCel(streak));
  }
  const total = totalDone();
  const goal = TOTAL_GOALS.filter((n) => n <= total && n > state.totalSeen).pop();
  if (goal) {
    state.totalSeen = goal;
    cels.push(totalCel(goal));
  }
  if (it.kind !== 'bonus' && isFull(day) && !day.cel.includes('full')) {
    day.cel.push('full');
    cels.push(fullCel(mainItems(day).length, streak));
  }
  save();
  lastChange = performance.now();
  renderHome(id);

  if (cels.length) {
    showCelebration(cels[0], cels.slice(1));
    return;
  }
  const left = mainItems(day).filter((x) => !x.done).length;
  signal('ok', doneCount(day));
  startConfetti('small');
  toast(it.kind === 'bonus' ? 'おまけも完了！すごい！' : left ? `できた！ あと${left}つ` : '今日の分は全部完了！');
}

function undoTask(id) {
  if (dayTurned()) return;
  const it = today().items.find((x) => x.id === id);
  if (!it) return;
  it.done = false;
  delete it.doneAt;
  save();
  lastChange = performance.now();
  renderHome();
}

// あとでやる箱から今日に出す
function pickFromBox(id) {
  const kind = addKind();
  const i = state.box.findIndex((x) => x.id === id);
  if (i < 0 || !kind) return;
  const [x] = state.box.splice(i, 1);
  addToday(x.name, kind);
  save();
  show('screen-home');
}

/* =========================================================
   お祝い
   ========================================================= */
const MEDALS = [
  { min: 100, cls: 'platinum', msg: 'ここまで続く人はなかなかいません！' },
  { min: 30,  cls: 'gold',     msg: 'すっかり習慣になりました。すごい！' },
  { min: 7,   cls: 'silver',   msg: '習慣になってきました。この調子！' },
  { min: 0,   cls: 'bronze',   msg: 'いいスタートです。この調子で！' },
];
const medalOf = (n) => MEDALS.find((m) => n >= m.min);
function badgeHTML(n, unit, cls) {
  const text = n >= 10000 ? `${n / 10000}万` : String(n);
  return `<span class="medal ${cls}${text.length >= 4 ? ' wide' : ''}"><span class="ribbon"></span><span class="disc"><b>${text}</b><small>${unit}</small></span></span>`;
}

function streakCel(n) {
  const next = STREAK_GOALS.find((x) => x > n);
  return {
    cls: medalOf(n).cls, kicker: 'おめでとう！', medal: badgeHTML(n, '日', medalOf(n).cls),
    heading: `<b>${n}</b>日連続 達成！`, msg: medalOf(n).msg,
    next: next ? `次のメダル：${next}日連続` : 'すべてのメダルを集めました！',
    sound: n >= 30 ? 'grand' : 'big', short: `${n}日連続`,
  };
}
function totalCel(n) {
  const next = TOTAL_GOALS.find((x) => x > n);
  return {
    cls: 'total', kicker: '積み重ねました！', medal: badgeHTML(n, '個', 'total'),
    heading: `合計 <b>${num(n)}</b>個 達成！`, msg: '連続が途切れても減らない、あなたの記録です。',
    next: next ? `次のメダル：合計${num(next)}個` : 'すべてのメダルを集めました！',
    sound: n >= 1000 ? 'grand' : 'big', short: `合計${num(n)}個`,
  };
}
const FULL_MSGS = ['決めたことを、全部やり切りました。', '気持ちよく1日を終えられますね。', 'この積み重ねが力になります。', '今日の自分に拍手！'];
function fullCel(n, streak) {
  return {
    cls: 'day', kicker: 'おつかれさま！',
    medal: `<span class="medal day"><span class="ribbon"></span><span class="disc">${CHECK_SVG}</span></span>`,
    heading: '今日は完了！', msg: FULL_MSGS[new Date().getDate() % FULL_MSGS.length],
    next: `${n}つ全部完了・${streak}日連続`,
    sound: 'big', short: `今日の${n}つ 全部完了`,
  };
}
function showCelebration(c, extras) {
  $('cel-card').className = `cel-card ${c.cls}`;
  $('cel-kicker').textContent = c.kicker;
  $('cel-medal').innerHTML = c.medal;
  $('cel-heading').innerHTML = c.heading;
  $('cel-msg').textContent = c.msg;
  setHTML($('cel-extra'), extras.map((x) => `<li>${x.short}</li>`).join(''));
  $('cel-next').textContent = c.next;
  $('celebrate').hidden = false;
  $('celebrate').scrollTop = 0;
  $('cel-close').focus({ preventScroll: true });
  signal(c.sound);
  startConfetti(c.sound);
}

const CONFETTI = {
  small: { count: 45, ms: 2200 },
  big:   { count: 200, ms: 5500 },
  grand: { count: 320, ms: 8000 },
};
const CONFETTI_COLORS = ['#38d9a9', '#ffd43b', '#ffffff', '#74c0fc', '#ffa94d', '#f783ac'];
let confettiId = null;
function startConfetti(kind) {
  stopConfetti();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvas = $('confetti');
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { count, ms } = CONFETTI[kind];
  const pieces = Array.from({ length: count }, () => ({
    x: Math.random() * w,
    y: -20 - Math.random() * h * (kind === 'small' ? 0.2 : 0.6),
    vx: (Math.random() - 0.5) * 2.4,
    vy: (kind === 'small' ? 4 : 2) + Math.random() * 3,
    size: 6 + Math.random() * 6,
    rot: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.3,
    color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
  }));
  const start = performance.now();
  let prev = start;
  const frame = (t) => {
    const elapsed = t - start;
    const step = Math.min(3, Math.max(0, (t - prev) / 16.7)); // 画面の速さ（60/120Hz）が違っても同じ速さで落とす
    prev = t;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = Math.min(1, Math.max(0, (ms - elapsed) / 800));
    for (const p of pieces) {
      p.x += (p.vx + Math.sin(elapsed / 300 + p.rot) * 0.6) * step;
      p.y += p.vy * step;
      p.rot += p.spin * step;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    }
    if (elapsed < ms) confettiId = requestAnimationFrame(frame);
    else stopConfetti();
  };
  confettiId = requestAnimationFrame(frame);
}
function stopConfetti() {
  if (confettiId) cancelAnimationFrame(confettiId);
  confettiId = null;
  const canvas = $('confetti');
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

let toastTimer = null;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2400);
}

/* =========================================================
   音と振動
   ========================================================= */
let audioCtx = null;
// ブラウザの決まりで、音は画面を押したときに有効にする
function initAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !state.settings.sound) return;
  if (!audioCtx) audioCtx = new AC();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}
function beep(freq, dur, at = 0, hold = 0.05, vol = 0.45) {
  if (!state.settings.sound || !audioCtx) return;
  const t0 = audioCtx.currentTime + 0.03 + at;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'triangle';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.01);
  gain.gain.setValueAtTime(vol, t0 + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(audioCtx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}
// n は今日いくつ目か。終えるたびに音が少し高くなる
function signal(kind, n = 1) {
  initAudio();
  let pattern = [70, 50, 120];
  if (kind === 'ok') {
    const up = [1, 1.122, 1.26][Math.min(n, 3) - 1] || 1;
    beep(784 * up, 0.18, 0, 0.07);
    beep(1175 * up, 0.5, 0.11, 0.12);
  } else {
    [784, 1047, 1319].forEach((f, i) => beep(f, 0.2, i * 0.13, 0.1));
    if (kind === 'grand') {
      [1319, 1568].forEach((f, i) => beep(f, 0.24, 0.5 + i * 0.2, 0.12));
      [1047, 1319, 1568, 2093].forEach((f) => beep(f, 2.4, 0.95, 1.4, 0.18));
      pattern = [150, 70, 150, 70, 150, 70, 600];
    } else {
      [1047, 1319, 1568].forEach((f) => beep(f, 1.8, 0.42, 1.0, 0.24));
      pattern = [150, 80, 150, 80, 450];
    }
  }
  if (state.settings.vibrate && navigator.vibrate) navigator.vibrate(pattern);
}

/* =========================================================
   バックアップ
   ========================================================= */
function exportBackup() {
  const data = { app: 'daily-tasks', version: 1, exportedAt: localISO(new Date()), state };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `tasks-backup-${ymd(new Date())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function importBackup(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* 下でまとめて知らせる */ }
  if (!data || data.app !== 'daily-tasks' || !data.state) {
    alert('このアプリのバックアップではないようです。「tasks-backup」で始まるファイルを選んでください。');
    return;
  }
  const next = normalizeState(data.state);
  const n = Object.values(next.days).filter((d) => doneCount(d) > 0).length;
  if (!confirm(`${n}日分の記録を読み込みます。\n今このスマホにある内容は、読み込んだ内容に置きかわります。${syncOn() ? "\n（GitHub に自動保存している日は残し、合わせます）" : ""}よろしいですか？`)) return;
  state = next;
  save();
  render();
  alert('読み込みました。');
}

/* =========================================================
   押したとき
   ========================================================= */
document.querySelectorAll('#tabbar button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));

// 今日の画面のボタンをまとめて受ける
$('screen-home').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || guarded()) return;
  if (b.dataset.done) completeTask(b.dataset.done);
  else if (b.dataset.undo) undoTask(b.dataset.undo);
  else if (b.dataset.pick) pickFromBox(b.dataset.pick);
  else if (b.dataset.later) {
    const day = today();
    const i = day.items.findIndex((x) => x.id === b.dataset.later && !x.done);
    if (i < 0) return;
    const [it] = day.items.splice(i, 1);
    state.box.push({ id: newId(), name: it.name });
    save();
    renderHome();
    toast('「あとで」に入れました');
  } else if (b.dataset.left) {
    const kind = addKind();
    const i = state.leftovers.findIndex((x) => x.id === b.dataset.id);
    if (i < 0 || (b.dataset.left === 'today' && !kind)) return;
    const [x] = state.leftovers.splice(i, 1);
    if (b.dataset.left === 'today') addToday(x.name, kind);
    if (b.dataset.left === 'box') state.box.push(x);
    save();
    renderHome();
  }
});

// 入力欄から名前を取り出して空にする。何も書いていなければ欄に戻す
function takeName(input) {
  const name = cleanName(input.value);
  if (!name) { input.focus(); return ''; }
  input.value = '';
  input.blur(); // キーボードを閉じる
  return name;
}
$('add-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (dayTurned() || !hasRoom()) return;
  const name = takeName($('add-input'));
  if (!name) return;
  const kind = e.submitter ? e.submitter.dataset.kind : 'daily';
  if (kind === 'once' || !addDaily(name)) addToday(name, 'once');
  save();
  renderHome();
});
$('bonus-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (dayTurned() || !isFull(today())) return;
  const name = takeName($('bonus-input'));
  if (!name) return;
  addToday(name, 'bonus');
  save();
  renderHome();
});

$('box-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = takeName($('box-input'));
  if (!name) return;
  state.box.push({ id: newId(), name });
  save();
  renderBox();
});
$('box-list').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.pick) { pickFromBox(b.dataset.pick); return; }
  const x = state.box.find((y) => y.id === b.dataset.drop);
  if (!x || !confirm(`「${x.name}」を消しますか？`)) return;
  state.box = state.box.filter((y) => y !== x);
  save();
  renderBox();
});

$('cal-prev').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCalendar(); });
$('cal-next').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCalendar(); });
$('cal-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-day]');
  if (!b) return;
  selectedDay = b.dataset.day;
  renderCalendar();
});

$('daily-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = takeName($('daily-input'));
  if (!name) return;
  const when = addDaily(name);
  save();
  renderSettings();
  $('daily-msg').textContent = when === 'tomorrow' ? `今日はもう3つあるので、「${name}」は明日から並びます。` : `「${name}」を今日から並べます。`;
});
$('daily-list').addEventListener('change', (e) => {
  const d = state.daily.find((x) => x.id === e.target.dataset.rename);
  if (!d) return;
  const name = cleanName(e.target.value);
  if (name) {
    d.name = name;
    const it = today().items.find((x) => x.id === d.id);
    if (it) it.name = name;
    save();
    $('daily-msg').textContent = `「${name}」に書き直しました。`;
  }
  e.target.value = d.name;
});
$('daily-list').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.rename) e.target.blur(); });
$('daily-list').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stop]');
  const d = b && state.daily.find((x) => x.id === b.dataset.stop);
  if (!d || !confirm(`「${d.name}」を毎日やることから外しますか？\nこれまでの記録は残ります。`)) return;
  state.daily = state.daily.filter((x) => x !== d);
  const day = today();
  day.items = day.items.filter((x) => x.id !== d.id || x.done); // 今日もう終えていたら記録に残す
  save();
  renderSettings();
  $('daily-msg').textContent = `「${d.name}」を外しました。`;
});
$('set-sound').addEventListener('change', (e) => { state.settings.sound = e.target.checked; save(); if (e.target.checked) signal('ok'); });
$('set-vibrate').addEventListener('change', (e) => { state.settings.vibrate = e.target.checked; save(); if (e.target.checked && navigator.vibrate) navigator.vibrate(120); });
$('btn-export').addEventListener('click', exportBackup);
$('btn-import').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importBackup(file);
});
$('btn-clear').addEventListener('click', () => {
  if (!confirm(`毎日やること・あとでやる・記録をすべて消します。元に戻せません。\n${syncOn() ? 'GitHub に自動保存している内容も消えます。\n' : ''}（先に「記録を書き出す」でバックアップできます）\nよろしいですか？`)) return;
  localStorage.removeItem(KEY);
  state = normalizeState(null);
  if (syncOn()) { saveSync({ replace: true }); syncNow(); }
  show('screen-home');
});

$('cel-close').addEventListener('click', () => {
  if (guarded()) return;
  $('celebrate').hidden = true;
  stopConfetti();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

// アプリに戻ってきたとき、日付が変わっていれば新しい日にする
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && shownDay !== ymd(new Date())) render();
});

show('screen-home');

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
