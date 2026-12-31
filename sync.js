'use strict';

/* =========================================================
   自動保存（GitHub の非公開の保管場所）
   変えるたびに、端末の内容と GitHub の内容を合わせて両方に保存する。
   Chrome のデータを消しても、合言葉（トークン）があれば GitHub から戻る。

   合言葉は2通り：
     shared … 同じスマホのトレーニングアプリの合言葉を、使うたびに読む（写しは作らない）
     token  … このアプリに直接貼り付けたもの
   ========================================================= */
const SYNC_KEY = 'tasks.sync';           // 自動保存の状態。書き出しのバックアップには入れない
const TRAINING_SYNC_KEY = 'training.sync';
const SYNC_REPO = 'oi-git-br/daily-training-notes';
const SYNC_URL = `https://api.github.com/repos/${SYNC_REPO}/contents/dev/tasks-records.json`;
const SYNC_WHO = { name: 'oi-git-br', email: '292185877+oi-git-br@users.noreply.github.com' };
const SYNC_WAIT_MS = 4000;               // 続けて押している間は待ち、落ち着いたらまとめて保存する

function readJSON(key) {
  try {
    const o = JSON.parse(localStorage.getItem(key) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch {
    return {};
  }
}
const loadSync = () => readJSON(SYNC_KEY);
const saveSync = (patch) => localStorage.setItem(SYNC_KEY, JSON.stringify({ ...loadSync(), ...patch }));
const trainingToken = () => String(readJSON(TRAINING_SYNC_KEY).token || '');
const syncOn = () => { const s = loadSync(); return !!(s.shared || s.token); };
const syncToken = () => { const s = loadSync(); return s.shared ? trainingToken() : String(s.token || ''); };

// stop … 本人が直さないと動かない失敗（今日の画面でも知らせる）
class SyncError extends Error {
  constructor(message, stop = false) { super(message); this.stop = stop; }
}
function syncFail(status) {
  if (status === 401) return new SyncError('合言葉が正しくないか、期限が切れています。', true);
  if (status === 403 || status === 404) return new SyncError('合言葉に、保管場所への読み書きが許可されていません。', true);
  return new SyncError(`GitHub から返事がありませんでした（${status}）。あとでもう一度保存します。`);
}
async function syncFetch(url, token, opts = {}) {
  try {
    return await fetch(url, {
      cache: 'no-store',
      ...opts,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...opts.headers },
    });
  } catch {
    throw new SyncError('電波がないため保存できませんでした。つながったら保存します。');
  }
}

// GitHub の内容を読む。まだファイルが無ければ state は null
async function ghRead(token) {
  const res = await syncFetch(`${SYNC_URL}?ref=main&t=${Date.now()}`, token);
  if (res.status === 404) {
    // ファイルが無いのか、保管場所に入れないのかを見分ける
    const repo = await syncFetch(`https://api.github.com/repos/${SYNC_REPO}`, token);
    if (!repo.ok) throw syncFail(repo.status);
    return { sha: null, state: null };
  }
  if (!res.ok) throw syncFail(res.status);
  const j = await res.json();
  let data = null;
  try {
    const bin = atob(String(j.content || '').replace(/\s/g, ''));
    data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch { /* 下で知らせる */ }
  // 読めないものを空とみなして上書きすると記録が消えるので、ここで止める
  if (!data || data.app !== 'daily-tasks' || !data.state) throw new SyncError('GitHub にある内容を読めませんでした。上書きせずに止めています。', true);
  return { sha: j.sha, state: normalizeState(data.state) };
}
// GitHub に書く。ほかで先に書き換えられていたら false
async function ghWrite(token, text, sha) {
  let bin = '';
  new TextEncoder().encode(text).forEach((b) => { bin += String.fromCharCode(b); });
  const body = { message: `タスクを保存（${ymd(new Date())}）`, content: btoa(bin), branch: 'main', committer: SYNC_WHO, author: SYNC_WHO };
  if (sha) body.sha = sha;
  const res = await syncFetch(SYNC_URL, token, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.status === 409 || res.status === 422) return false;
  if (!res.ok) throw syncFail(res.status);
  return true;
}

// 比べるための形：日付の順をそろえ、更新時刻は除く
function canon(s) {
  const { updatedAt, ...rest } = normalizeState(s);
  rest.days = Object.fromEntries(Object.entries(rest.days).sort(([a], [b]) => (a < b ? -1 : 1)));
  return JSON.stringify(rest);
}

// 端末と GitHub の内容を合わせる。
//   いつも       … 新しいほうを使い、片方にしか無い日は足す
//   初めての端末 … （データが消えたあとなど）GitHub を元にして、端末で新しくやった分を足す
function mergeStates(local, remote, firstTime) {
  const L = normalizeState(local);
  const R = normalizeState(remote);
  // 開いただけで何も終えていない日は、相手の内容から作り直せるように外す
  for (const [k, d] of Object.entries(L.days)) if (!R.days[k] && d.items.every((x) => x.kind === 'daily' && !x.done)) delete L.days[k];
  const out = !firstTime && L.updatedAt >= R.updatedAt ? L : R;
  const other = out === L ? R : L;
  for (const [k, d] of Object.entries(other.days)) if (!out.days[k]) out.days[k] = d;
  out.totalSeen = Math.max(L.totalSeen, R.totalSeen);
  if (!firstTime) return out;

  const has = (list, x) => list.some((y) => y.name === x.name);
  for (const d of L.daily) if (!has(out.daily, d) && !has(out.box, d)) (out.daily.length < MAX ? out.daily : out.box).push(d);
  for (const key of ['box', 'leftovers']) for (const x of L[key]) if (!has(out[key], x)) out[key].push(x);
  for (const [k, d] of Object.entries(L.days)) {
    const day = out.days[k];
    if (day === d) continue;
    for (const x of d.items) {
      const same = day.items.find((y) => y.name === x.name);
      if (same) { if (x.done && !same.done) { same.done = true; same.doneAt = x.doneAt; } }
      else if (x.done || x.kind !== 'daily') day.items.push({ ...x, kind: mainItems(day).length < MAX ? x.kind : 'bonus' });
    }
    day.cel = [...new Set([...day.cel, ...d.cel])];
  }
  out.updatedAt = L.updatedAt > R.updatedAt ? L.updatedAt : R.updatedAt;
  return out;
}

let syncTimer = null;
let syncing = null;
// 変えたあとに呼ぶ。少し待ってからまとめて保存する
function syncSoon() {
  if (!syncOn()) return;
  saveSync({ pending: true });
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, SYNC_WAIT_MS);
}
function syncNow() {
  clearTimeout(syncTimer);
  syncTimer = null;
  if (!syncOn()) return Promise.resolve(false);
  if (!syncing) syncing = doSync().finally(() => { syncing = null; renderSync(); });
  return syncing;
}
async function doSync() {
  saveSync({ pending: true });
  try {
    const token = syncToken();
    if (!token) throw new SyncError('トレーニングアプリの自動保存が止まっています。先にトレーニングの設定で合言葉を入れてください。', true);
    for (let i = 0; i < 4; i++) {
      const remote = await ghRead(token);
      if (!syncOn()) return false; // 待っている間に「やめる」が押された
      const s = loadSync();
      if (remote.state && !s.replace) { // replace … 「すべて消す」のあとは GitHub も端末に合わせる
        const before = canon(state);
        const merged = mergeStates(state, remote.state, !s.synced);
        if (canon(merged) !== before) {
          state = merged;
          save({ touch: false });
          if (!document.activeElement || !document.activeElement.dataset.rename) render();
        }
      }
      const sent = canon(state);
      if (!remote.state || canon(remote.state) !== sent) {
        const text = JSON.stringify({ app: 'daily-tasks', version: 1, savedAt: localISO(new Date()), state });
        if (!(await ghWrite(token, text, remote.sha))) { // ほかの保存と重なった：少し待って読み直す
          await new Promise((r) => setTimeout(r, 400 * (i + 1)));
          continue;
        }
      }
      if (!syncOn()) return false;
      saveSync({ synced: true });
      if (canon(state) !== sent) continue; // 書いている間に端末で変わった
      saveSync({ pending: false, replace: false, lastAt: localISO(new Date()), error: '', stop: false });
      return true;
    }
    throw new SyncError('うまく保存できませんでした。あとでもう一度保存します。');
  } catch (e) {
    const known = e instanceof SyncError;
    if (syncOn()) saveSync({ error: known ? e.message : '保存できませんでした。あとでもう一度保存します。', stop: known && e.stop });
    return false;
  }
}

/* ----- 表示と操作 ----- */
function renderSync() {
  const s = loadSync();
  const on = syncOn();
  const can = !!trainingToken();
  $('sync-off').hidden = on;
  $('sync-on').hidden = !on;
  $('sync-share').hidden = !can;
  $('sync-form').hidden = can;
  $('sync-status').textContent = s.lastAt
    ? `最後に保存：${dayLabel(parseYmd(s.lastAt.slice(0, 10)))} ${s.lastAt.slice(11, 16)}` : 'まだ保存していません';
  if (on) $('sync-msg').textContent = s.error || '';
  // 今日の画面：まだ始めていなければ1回で始められる案内、止まっていれば知らせる
  $('sync-card').hidden = on || !can || !!s.later;
  $('sync-warn').hidden = !(on && s.stop);
}
async function startSync(patch) {
  document.querySelectorAll('.sync-start').forEach((b) => { b.disabled = true; });
  $('sync-msg').textContent = '確かめています…';
  localStorage.setItem(SYNC_KEY, JSON.stringify(patch));
  const ok = await syncNow();
  const error = loadSync().error;
  if (!ok && loadSync().stop) localStorage.setItem(SYNC_KEY, JSON.stringify({ later: true })); // 合言葉がだめなら始めない
  document.querySelectorAll('.sync-start').forEach((b) => { b.disabled = false; });
  renderSync();
  $('sync-msg').textContent = error || '';
  toast(ok ? '自動保存を始めました' : loadSync().stop === false ? 'つながったら保存します' : '始められませんでした。設定を見てください');
  return ok;
}
document.querySelectorAll('.sync-share').forEach((b) => b.addEventListener('click', () => startSync({ shared: true })));
$('sync-later').addEventListener('click', () => { saveSync({ later: true }); renderSync(); toast('設定からいつでも始められます'); });
$('sync-warn').addEventListener('click', () => { show('screen-settings'); $('sync-block').scrollIntoView(); });
$('sync-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = $('sync-token').value.trim();
  if (!token) { $('sync-msg').textContent = '合言葉を貼り付けてください'; return; }
  if (await startSync({ token })) $('sync-token').value = '';
});
$('sync-now').addEventListener('click', async () => { toast((await syncNow()) ? '保存しました' : '保存できませんでした'); });
$('sync-stop').addEventListener('click', () => {
  if (!confirm('自動保存をやめますか？\nGitHub に保存した内容は残ります。')) return;
  clearTimeout(syncTimer);
  localStorage.setItem(SYNC_KEY, JSON.stringify({ later: true }));
  $('sync-msg').textContent = '';
  renderSync();
});

// 開いたとき・戻ってきたとき・電波が戻ったときに合わせる。閉じるときは待たずに保存する
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' ? loadSync().pending : syncTimer) syncNow();
});
window.addEventListener('online', () => { if (loadSync().pending) syncNow(); });
renderSync();
syncNow();
