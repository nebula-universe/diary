'use strict';
/* =========================================================
 * 照片日記 — 所有資料只存在這部手機的瀏覽器 (IndexedDB) 裡
 * ========================================================= */

const MOODS = [
  { id: 'happy', emoji: '😄', label: '開心' },
  { id: 'calm',  emoji: '😌', label: '平靜' },
  { id: 'meh',   emoji: '😐', label: '普通' },
  { id: 'sad',   emoji: '😢', label: '難過' },
  { id: 'angry', emoji: '😠', label: '生氣' },
  { id: 'tired', emoji: '😴', label: '好累' },
];
const moodOf = id => MOODS.find(m => m.id === id);

const PHOTO_MAX = 1920;   // 照片最長邊（像素），壓縮以節省空間
const PHOTO_Q = 0.85;
const THUMB_MAX = 400;
const THUMB_Q = 0.75;
const BACKUP_REMIND_DAYS = 30;
const BACKUP_PART_MAX = 40 * 1024 * 1024; // 每份備份檔的大小上限（Chrome 一次最多分享 50 MB）

const MONTH_EN = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const MON_EN = MONTH_EN.map(m => m.slice(0, 3));
const WEEK_EN = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const WK_EN = WEEK_EN.map(w => w.slice(0, 3));
const WEEK = '日一二三四五六';

const svg = d => `<svg class="i" viewBox="0 0 24 24">${d}</svg>`;
const ICON = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  next: svg('<path d="M9 5l7 7-7 7"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  edit: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>'),
  camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  shuffle: svg('<path d="M4 7h3.5c4 0 5 10 9 10H20"/><path d="M4 17h3.5c1.6 0 2.7-1.6 3.6-3.5M13 10c.9-1.7 2-3 3.5-3H20"/><path d="M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5"/>'),
};

const app = document.getElementById('app');

/* ---------------- IndexedDB ---------------- */
const DB_NAME = 'photo-diary';
const STORE = 'entries';
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('資料庫開啟逾時，請把 App 完全關閉後再打開')), 10000);
      const req = indexedDB.open(DB_NAME, 1);
      req.onblocked = () => reject(new Error('資料庫被另一個視窗占用，請關閉其他開著日記的分頁或視窗'));
      req.addEventListener('success', () => clearTimeout(timer));
      req.addEventListener('error', () => clearTimeout(timer));
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('date', 'date');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function withStore(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const dbGetAll = () => withStore('readonly', s => s.getAll());
const dbPut = e => withStore('readwrite', s => s.put(e));
const dbDelete = id => withStore('readwrite', s => s.delete(id));

let entries = null; // 記憶體快取，已排序（新到舊）

async function loadAll() {
  entries = (await dbGetAll()) || [];
  sortEntries();
}
function sortEntries() {
  entries.sort((a, b) => (b.date.localeCompare(a.date)) || (b.createdAt - a.createdAt));
}

/* ---------------- 小工具 ---------------- */
const pad = n => String(n).padStart(2, '0');
const fmtDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => fmtDate(new Date());
function parts(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d, wd: new Date(y, m - 1, d).getDay() };
}
function prettyDate(s) {
  const { y, m, d, wd } = parts(s);
  return `${y}年${m}月${d}日（${WEEK[wd]}）`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// 圖片網址管理（切換畫面時釋放記憶體）
let objUrls = [];
function blobUrl(blob) {
  const u = URL.createObjectURL(blob);
  objUrls.push(u);
  return u;
}
function freeUrls() {
  objUrls.forEach(u => URL.revokeObjectURL(u));
  objUrls = [];
}

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = true; void el.offsetWidth; el.hidden = false; // 重播動畫
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}

function showSaved() {
  const el = document.createElement('div');
  el.className = 'saved-mark';
  el.innerHTML = `<div>${ICON.check}</div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate(12);
  setTimeout(() => el.remove(), 800);
}

/* ---------------- 照片處理 ---------------- */
async function loadImage(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) { /* fallback */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const u = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(u); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(u); reject(new Error('無法讀取這張圖片')); };
    img.src = u;
  });
}
function resizeTo(src, max, quality) {
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) =>
    c.toBlob(b => (b ? resolve(b) : reject(new Error('照片壓縮失敗'))), 'image/jpeg', quality));
}
async function processPhoto(file) {
  const img = await loadImage(file);
  const blob = await resizeTo(img, PHOTO_MAX, PHOTO_Q);
  const thumb = await resizeTo(img, THUMB_MAX, THUMB_Q);
  if (img.close) img.close();
  return { id: uid(), blob, thumb, caption: '' };
}

/* ---------------- 路由 ---------------- */
let leaveGuard = null;      // 編輯中離開前的確認
let currentHash = location.hash;

window.addEventListener('hashchange', () => {
  if (leaveGuard && !leaveGuard()) {
    history.pushState(null, '', currentHash || '#/');
    return;
  }
  route();
});

// 發生錯誤時直接顯示在畫面上，而不是停在空白頁
function showFatal(err) {
  console.error(err);
  document.body.classList.remove('editing');
  app.className = '';
  app.innerHTML = `<div class="empty">
    <div class="big">出了點問題</div>
    <p>請把 App 完全關閉（從最近使用的 App 中滑掉）後再打開。<br>如果還是不行，請把下面這行文字截圖給我。</p>
    <p class="small" style="word-break:break-all;color:var(--danger)">${esc((err && (err.message || err.name)) || err)}</p>
    <button class="btn" onclick="location.reload()">重新載入</button>
  </div>`;
}
window.addEventListener('error', ev => { if (!app.querySelector('.story, .cal-grid, .field, .stat')) showFatal(ev.error || ev.message); });
window.addEventListener('unhandledrejection', ev => { if (!entries) showFatal(ev.reason); });

async function route() {
  try { await routeInner(); } catch (err) { showFatal(err); }
}

let lastRandomId = null;

// 回顧：1 個月前、半年前、N 年前的今天（每個時間點最多一篇，總共最多 4 篇）
// 挑選順序：1 年前 → 1 個月前 → 半年前 → 更早的年份；顯示時由近到遠
function memoriesFor(t) {
  const [ty, tm, td] = t.split('-').map(Number);
  const shift = months => {
    const total = ty * 12 + (tm - 1) - months;
    const y = Math.floor(total / 12), m = total % 12;
    if (td > new Date(y, m + 1, 0).getDate()) return null; // 那個月沒有這一天（例如 2/30）
    return `${y}-${pad(m + 1)}-${pad(td)}`;
  };
  const targets = [];
  const years = [...new Set(entries.map(e => Number(e.date.slice(0, 4))))].filter(y => y < ty).sort((a, b) => b - a);
  const yearT = years.map(y => ({ date: shift((ty - y) * 12), label: `${ty - y} 年前的今天` }));
  const lastYear = yearT.find(x => x.label.startsWith('1 年'));
  if (lastYear) targets.push(lastYear);
  targets.push({ date: shift(1), label: '1 個月前的今天' });
  targets.push({ date: shift(6), label: '半年前的今天' });
  targets.push(...yearT.filter(x => x !== lastYear));
  const out = [];
  for (const tg of targets) {
    if (out.length >= 4) break;
    const e = tg.date && entries.filter(x => x.date === tg.date).pop(); // 當天最早的一篇
    if (e) out.push({ e, label: tg.label });
  }
  return out.sort((a, b) => (a.e.date < b.e.date ? 1 : -1));
}

async function routeInner() {
  leaveGuard = null;
  currentHash = location.hash;
  freeUrls();
  closeLightbox(true);
  document.body.classList.remove('editing');
  if (!entries) await loadAll();

  const h = location.hash.slice(1) || '/';
  const [path, query] = h.split('?');
  const segs = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query || '');
  const page = segs[0] || 'list';

  document.querySelectorAll('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === page));
  window.scrollTo(0, 0);
  app.className = '';
  void app.offsetWidth;
  app.className = 'enter';

  switch (page) {
    case 'calendar': return renderCalendar(params);
    case 'new': return renderEditor(null, params.get('date'));
    case 'edit': return renderEditor(segs[1]);
    case 'entry': return renderEntry(segs[1], params);
    case 'random': {
      // 隨機翻一頁：盡量不要連續抽到同一篇
      if (!entries.length) { location.replace('#/'); return; }
      let pool = entries.filter(e => e.id !== lastRandomId);
      if (!pool.length) pool = entries;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      lastRandomId = pick.id;
      location.replace(`#/entry/${pick.id}?r=1`);
      return;
    }
    case 'settings': return renderSettings();
    default: return renderList();
  }
}

function goBack() {
  if (history.length > 1) history.back();
  else location.hash = '#/';
}

/* ---------------- 日記大卡片 ---------------- */
function storyHTML(e, i = 0, label = '') {
  const { y, m, d, wd } = parts(e.date);
  const mood = moodOf(e.mood);
  const cover = e.photos[0];
  const excerpt = e.text.trim() || e.photos.map(p => p.caption).find(Boolean) || '';
  const thisYear = new Date().getFullYear();
  return `
    <a class="story ${cover ? '' : 'textonly'} ${label ? 'memory' : ''}" style="--i:${Math.min(i, 6)}" href="#/entry/${e.id}">
      ${label ? `<div class="kicker memory-label">${label}</div>` : ''}
      ${cover ? `<div class="cover">
          <img class="loading" loading="lazy" decoding="async" src="${blobUrl(cover.blob)}" onload="this.classList.remove('loading')" alt="">
          ${e.photos.length > 1 ? `<span class="count">${e.photos.length} 張</span>` : ''}
        </div>` : ''}
      <div class="dateline">
        <span class="day">${d}</span>
        <span class="kicker">${MON_EN[m - 1]} · ${WK_EN[wd]}${y !== thisYear ? ` · ${y}` : ''}</span>
        ${mood ? `<span class="mood-tag">${mood.label}</span>` : ''}
      </div>
      ${excerpt ? `<hr class="rule"><div class="excerpt">${esc(excerpt)}</div>` : ''}
    </a>`;
}

/* ---------------- 日記列表 ---------------- */
const listState = { q: '', mood: '' };

function matches(e) {
  if (listState.mood && e.mood !== listState.mood) return false;
  const q = listState.q.trim().toLowerCase();
  if (!q) return true;
  if (e.text.toLowerCase().includes(q)) return true;
  return e.photos.some(p => (p.caption || '').toLowerCase().includes(q));
}

function renderList() {
  const lastBackup = Number(localStorage.getItem('lastBackup') || 0);
  const needBackup = unbackedEntries().length > 0 && (Date.now() - lastBackup) > BACKUP_REMIND_DAYS * 864e5;
  const now = new Date();
  const t = todayStr();
  const memories = memoriesFor(t);

  app.innerHTML = `
    <header class="masthead">
      <div class="kicker">${WEEK_EN[now.getDay()]}, ${MONTH_EN[now.getMonth()]} ${now.getDate()}</div>
      <h1>我的日記</h1>
      ${entries.length > 1 ? `<a class="shuffle-btn" href="#/random">${ICON.shuffle}<span>隨機翻一頁</span></a>` : ''}
    </header>
    ${needBackup ? `<div class="banner"><div class="spacer">${lastBackup ? '已經一段時間沒有備份了' : '還沒有備份過'}，記得備份，以免換手機時資料遺失。</div><a href="#/settings">去備份</a></div>` : ''}
    <div class="search-wrap">${ICON.search}<input class="search" type="search" placeholder="搜尋文字或照片註解" value="${esc(listState.q)}"></div>
    <div class="chips">
      <button class="chip ${listState.mood ? '' : 'on'}" data-mood="">全部</button>
      ${MOODS.map(m => `<button class="chip ${listState.mood === m.id ? 'on' : ''}" data-mood="${m.id}">${m.label}</button>`).join('')}
    </div>
    <div id="list"></div>`;

  const listEl = app.querySelector('#list');
  const draw = () => {
    freeUrls();
    if (!entries.length) {
      listEl.innerHTML = `<div class="empty"><div class="big">第一頁，還是空白的</div><p>按下方的 ＋，記下今天的照片與心情。</p></div>`;
      return;
    }
    const filtered = entries.filter(matches);
    const filtering = listState.q.trim() || listState.mood;
    let html = '';
    let i = 0;
    if (!filtering && memories.length) {
      html += memories.map(({ e, label }) => storyHTML(e, i++, `On this day · ${label}`)).join('');
    }
    if (!filtered.length) {
      html += `<div class="empty"><div class="big">沒有找到</div><p>換個關鍵字或心情試試看。</p></div>`;
    } else {
      let lastMonth = '';
      for (const e of filtered) {
        const ym = e.date.slice(0, 7);
        if (ym !== lastMonth) {
          const { y, m } = parts(e.date);
          html += `<div class="month-head"><span class="kicker">${MONTH_EN[m - 1]} ${y}</span></div>`;
          lastMonth = ym;
        }
        html += storyHTML(e, i++);
      }
    }
    listEl.innerHTML = html;
  };
  draw();

  app.querySelector('.search').addEventListener('input', ev => { listState.q = ev.target.value; draw(); });
  app.querySelectorAll('.chip').forEach(btn => btn.addEventListener('click', () => {
    listState.mood = btn.dataset.mood;
    app.querySelectorAll('.chip').forEach(b => b.classList.toggle('on', b === btn));
    draw();
  }));
}

/* ---------------- 月曆 ---------------- */
const calState = { y: null, m: null, sel: null };

function renderCalendar() {
  const now = new Date();
  if (calState.y === null) { calState.y = now.getFullYear(); calState.m = now.getMonth(); }
  const { y, m } = calState;
  const today = todayStr();
  const monthPrefix = `${y}-${pad(m + 1)}`;
  if (!calState.sel || !calState.sel.startsWith(monthPrefix)) {
    calState.sel = today.startsWith(monthPrefix) ? today : null;
  }

  const byDate = {};
  for (const e of entries) {
    if (e.date.startsWith(monthPrefix)) (byDate[e.date] ||= []).push(e);
  }
  const first = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const count = Object.values(byDate).reduce((n, a) => n + a.length, 0);

  let cells = WEEK.split('').map(w => `<div class="wd">${w}</div>`).join('');
  for (let i = 0; i < first; i++) cells += `<div class="dayc blank"></div>`;
  for (let d = 1; d <= days; d++) {
    const ds = `${monthPrefix}-${pad(d)}`;
    const list = (byDate[ds] || []).slice().reverse(); // 當天最早的在前
    const photo = list.flatMap(e => e.photos)[0];
    const cls = ['dayc', photo ? 'has-photo' : '', ds === today ? 'today' : '', ds === calState.sel ? 'sel' : '', ds > today ? 'future' : ''].join(' ');
    cells += `<button class="${cls}" data-date="${ds}">
      ${photo ? `<img class="bgimg" src="${blobUrl(photo.thumb)}" alt="">` : ''}
      <span class="n">${d}</span>
      ${list.length && !photo ? `<span class="dot"></span>` : ''}
    </button>`;
  }

  app.innerHTML = `
    <div class="cal-head">
      <button class="iconbtn" data-nav="-1" aria-label="上個月">${ICON.back}</button>
      <button class="t" aria-label="選擇月份" aria-expanded="false"><span class="kicker y">${MONTH_EN[m]} ${y}</span><span class="m">${y}年${m + 1}月<span class="caret">▾</span></span></button>
      <button class="iconbtn" data-nav="1" aria-label="下個月">${ICON.next}</button>
    </div>
    <div class="mpick" hidden></div>
    ${(y !== now.getFullYear() || m !== now.getMonth()) ? `<div class="cal-today"><button class="linkbtn" data-today>回到本月</button></div>` : ''}
    <div class="cal-grid">${cells}</div>
    <p class="kicker cal-count">${count} 篇日記</p>
    <div id="day-detail"></div>`;

  const detail = app.querySelector('#day-detail');
  const showDay = () => {
    const ds = calState.sel;
    if (!ds) { detail.innerHTML = ''; return; }
    const list = byDate[ds] || [];
    detail.innerHTML = `<div class="day-detail">
      ${list.map((e, i) => storyHTML(e, i)).join('') || `<p class="muted" style="text-align:center;font-family:var(--serif)">${prettyDate(ds)}，沒有日記</p>`}
      <a class="btn ghost block" href="#/new?date=${ds}">寫這天的日記</a></div>`;
  };
  showDay();

  const go = (ny, nm) => { calState.y = ny; calState.m = nm; route(); };
  const step = dir => {
    let nm = calState.m + dir, ny = calState.y;
    if (nm < 0) { nm = 11; ny--; }
    if (nm > 11) { nm = 0; ny++; }
    go(ny, nm);
  };
  app.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => step(Number(b.dataset.nav))));
  app.querySelector('[data-today]')?.addEventListener('click', () => go(now.getFullYear(), now.getMonth()));

  // 點標題：跳出年份＋12 個月，直接選
  const picker = app.querySelector('.mpick');
  const title = app.querySelector('.cal-head .t');
  const counts = {};
  for (const e of entries) { const k = e.date.slice(0, 7); counts[k] = (counts[k] || 0) + 1; }
  let py = y;
  const drawPicker = () => {
    const nowKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
    // 有寫日記的年份＋今年，排成一排可以直接點（寫很多年也不用一直按）
    const yc = {};
    for (const k in counts) { const yy = Number(k.slice(0, 4)); yc[yy] = (yc[yy] || 0) + counts[k]; }
    const years = [...new Set([...Object.keys(yc).map(Number), now.getFullYear(), py])].sort((a, b) => b - a);
    picker.innerHTML = `
      ${years.length > 1 ? `<div class="mp-years">${years.map(yy =>
        `<button class="mp-yc ${yy === py ? 'on' : ''}" data-yy="${yy}">${yy}<small>${yc[yy] ? yc[yy] + ' 篇' : ''}</small></button>`).join('')}</div>` : ''}
      <div class="mp-year">
        <button class="iconbtn" data-py="-1" aria-label="前一年">${ICON.back}</button>
        <span class="mp-y">${py}</span>
        <button class="iconbtn" data-py="1" aria-label="後一年">${ICON.next}</button>
      </div>
      <div class="mp-grid">${Array.from({ length: 12 }, (_, i) => {
        const key = `${py}-${pad(i + 1)}`;
        const n = counts[key] || 0;
        const cls = ['mp-m', py === y && i === m ? 'on' : '', key === nowKey ? 'now' : '', n ? 'has' : ''].join(' ');
        return `<button class="${cls}" data-pm="${i}"><span>${i + 1}月</span><small>${n ? n + ' 篇' : '　'}</small></button>`;
      }).join('')}</div>`;
    picker.querySelectorAll('[data-py]').forEach(b => b.addEventListener('click', () => { py += Number(b.dataset.py); drawPicker(); }));
    picker.querySelectorAll('[data-yy]').forEach(b => b.addEventListener('click', () => { py = Number(b.dataset.yy); drawPicker(); }));
    picker.querySelector('.mp-yc.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    picker.querySelectorAll('[data-pm]').forEach(b => b.addEventListener('click', () => go(py, Number(b.dataset.pm))));
  };
  title.addEventListener('click', () => {
    const open = picker.hidden;
    if (open) { py = calState.y; drawPicker(); }
    picker.hidden = !open;
    title.setAttribute('aria-expanded', String(open));
  });

  // 在月曆上左右滑動也能換月
  const grid = app.querySelector('.cal-grid');
  let sx = null, sy = null;
  grid.addEventListener('touchstart', ev => { sx = ev.touches[0].clientX; sy = ev.touches[0].clientY; }, { passive: true });
  grid.addEventListener('touchend', ev => {
    if (sx === null) return;
    const dx = ev.changedTouches[0].clientX - sx, dy = ev.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  app.querySelectorAll('.dayc[data-date]').forEach(b => b.addEventListener('click', () => {
    calState.sel = b.dataset.date;
    app.querySelectorAll('.dayc.sel').forEach(x => x.classList.remove('sel'));
    b.classList.add('sel');
    showDay();
  }));
}

/* ---------------- 單篇檢視 ---------------- */
function ago(date) {
  const days = Math.round((new Date(todayStr()) - new Date(date)) / 864e5);
  if (days <= 0) return '今天';
  if (days < 30) return `${days} 天前`;
  if (days < 365) return `${Math.floor(days / 30)} 個月前`;
  return `${Math.floor(days / 365)} 年前`;
}

function renderEntry(id, params = new URLSearchParams()) {
  const random = params.get('r') === '1';
  const e = entries.find(x => x.id === id);
  if (!e) { app.innerHTML = `<div class="empty"><div class="big">找不到這篇日記</div><a class="btn" href="#/">回到日記</a></div>`; return; }
  app.classList.add('entry-page');
  const mood = moodOf(e.mood);
  const { y, m, d, wd } = parts(e.date);
  const urls = e.photos.map(p => blobUrl(p.blob));
  const n = e.photos.length;

  app.innerHTML = `
    <div class="entry-top">
      <button class="iconbtn" id="back" aria-label="返回">${ICON.back}</button>
      <a class="iconbtn" href="#/edit/${e.id}" aria-label="編輯">${ICON.edit}</a>
    </div>
    ${n ? `
      <div class="carousel-wrap"><div class="carousel">
        ${urls.map((u, i) => `<div class="slide" data-i="${i}"><img src="${u}" alt="${esc(e.photos[i].caption)}"></div>`).join('')}
      </div></div>
      ${n > 1 ? `<div class="carousel-meta"><div class="dots">${urls.map((_, i) => `<span class="${i ? '' : 'on'}"></span>`).join('')}</div><span class="counter">1 / ${n}</span></div>` : ''}
      <p class="caption">${esc(e.photos[0].caption)}</p>` : ''}
    <div class="entry-date">
      <div class="kicker">${MONTH_EN[m - 1]} ${y} · ${WEEK_EN[wd]}</div>
      <div class="big">${d}</div>
    </div>
    ${mood ? `<div class="kicker" style="margin-top:10px;color:var(--text-2)">${mood.emoji}　${mood.label}</div>` : ''}
    <hr class="rule">
    ${e.text.trim() ? `<div class="entry-text">${esc(e.text)}</div>` : ''}
    ${random ? `<div class="random-more">
      <div class="kicker">隨機翻到 · ${ago(e.date)}</div>
      <button class="btn block" id="again">${ICON.shuffle}　再翻一頁</button>
    </div>` : ''}
    <div class="entry-foot">最後修改　${new Date(e.updatedAt).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })}</div>`;

  app.querySelector('#back').addEventListener('click', goBack);
  // 用 replace：一直翻也不會累積上一頁，按返回直接回到列表
  app.querySelector('#again')?.addEventListener('click', () => location.replace('#/random'));

  const car = app.querySelector('.carousel');
  if (car) {
    const dots = [...app.querySelectorAll('.dots span')];
    const counter = app.querySelector('.counter');
    const cap = app.querySelector('.caption');
    let cur = 0;
    car.addEventListener('scroll', () => {
      const i = Math.round(car.scrollLeft / car.clientWidth);
      if (i === cur || i < 0 || i >= n) return;
      cur = i;
      dots.forEach((s, k) => s.classList.toggle('on', k === i));
      if (counter) counter.textContent = `${i + 1} / ${n}`;
      cap.style.opacity = 0;
      setTimeout(() => { cap.textContent = e.photos[i].caption || ''; cap.style.opacity = 1; }, 120);
    }, { passive: true });
    car.querySelectorAll('.slide').forEach(s => s.addEventListener('click', () => {
      openLightbox(urls, e.photos.map(p => p.caption), Number(s.dataset.i));
    }));
  }
}

/* ---------------- 全螢幕看照片（可左右滑） ---------------- */
const lightbox = document.getElementById('lightbox');
const lbTrack = lightbox.querySelector('.lb-track');
const lbCount = lightbox.querySelector('.lb-count');

function openLightbox(urls, captions, start) {
  lbTrack.innerHTML = urls.map((u, i) => `
    <div class="lb-slide"><img src="${u}" alt="">${captions[i] ? `<p>${esc(captions[i])}</p>` : ''}</div>`).join('');
  lightbox.hidden = false;
  document.body.style.overflow = 'hidden';
  lbTrack.scrollLeft = start * lbTrack.clientWidth;
  const update = () => { lbCount.textContent = urls.length > 1 ? `${Math.round(lbTrack.scrollLeft / lbTrack.clientWidth) + 1} / ${urls.length}` : ''; };
  lbTrack.onscroll = update;
  update();
  history.pushState({ lightbox: true }, '');   // 讓手機「返回鍵」可以關閉
}
function closeLightbox(silent) {
  if (lightbox.hidden) return;
  lightbox.hidden = true;
  document.body.style.overflow = '';
  lbTrack.innerHTML = '';
  if (!silent && history.state && history.state.lightbox) history.back();
}
window.addEventListener('popstate', () => { if (!lightbox.hidden) closeLightbox(true); });
lightbox.querySelector('.lb-close').addEventListener('click', ev => { ev.stopPropagation(); closeLightbox(); });
lbTrack.addEventListener('click', () => closeLightbox());

/* ---------------- 編輯 / 新增 ---------------- */
function renderEditor(id, presetDate) {
  const existing = id ? entries.find(x => x.id === id) : null;
  if (id && !existing) { app.innerHTML = `<div class="empty"><div class="big">找不到這篇日記</div></div>`; return; }
  document.body.classList.add('editing');

  const draft = existing
    ? { ...existing, photos: existing.photos.map(p => ({ ...p })) }
    : { id: uid(), date: presetDate || todayStr(), mood: '', text: '', photos: [], createdAt: Date.now() };
  let dirty = false;
  let busy = 0;
  const markDirty = () => { dirty = true; };
  leaveGuard = () => !dirty || confirm('還沒有儲存，確定要離開嗎？');

  app.innerHTML = `
    <div class="topbar">
      <button class="iconbtn" id="cancel" aria-label="取消">${ICON.close}</button>
      <div class="title">${existing ? '編輯日記' : '新的一頁'}</div>
      <span style="width:44px"></span>
    </div>
    <div class="field">
      <label class="lbl kicker" for="date">日期 · Date</label>
      <input class="input" type="date" id="date" value="${draft.date}">
    </div>
    <div class="field">
      <span class="lbl kicker">心情 · Mood</span>
      <div class="moods">${MOODS.map(m => `
        <button type="button" class="mood-btn ${draft.mood === m.id ? 'on' : ''}" data-mood="${m.id}">
          <span class="e">${m.emoji}</span>${m.label}</button>`).join('')}</div>
    </div>
    <div class="field">
      <label class="lbl kicker" for="text">發生了什麼事 · Notes</label>
      <textarea class="textarea" id="text" placeholder="寫下今天開心或不開心的事…">${esc(draft.text)}</textarea>
    </div>
    <div class="field">
      <span class="lbl kicker">照片 · Photos</span>
      <div id="photos"></div>
      <label class="add-photo">${ICON.camera} 加入照片（可多選）
        <input type="file" id="file" accept="image/*" multiple>
      </label>
      <p class="muted small" id="busy" hidden>正在處理照片…</p>
    </div>
    ${existing ? `<button class="btn danger block" id="delete" type="button">刪除這篇日記</button>` : ''}
    <div class="save-bar"><div class="inner">
      <button class="btn primary" id="save" type="button">儲存</button>
    </div></div>`;

  const photosEl = app.querySelector('#photos');
  const busyEl = app.querySelector('#busy');
  const saveBtn = app.querySelector('#save');

  const drawPhotos = () => {
    photosEl.innerHTML = draft.photos.map((p, i) => `
      <div class="photo-edit" data-i="${i}">
        <div class="pv"><img src="${blobUrl(p.thumb)}" alt=""></div>
        <div class="ctl">
          <textarea class="textarea" data-cap="${i}" placeholder="照片註解（可留空）" rows="2">${esc(p.caption)}</textarea>
          <div class="ops">
            <button type="button" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="往前">↑</button>
            <button type="button" data-down="${i}" ${i === draft.photos.length - 1 ? 'disabled' : ''} aria-label="往後">↓</button>
            <button type="button" class="rm" data-rm="${i}">移除</button>
          </div>
        </div>
      </div>`).join('');
    photosEl.querySelectorAll('[data-cap]').forEach(t => t.addEventListener('input', () => {
      draft.photos[Number(t.dataset.cap)].caption = t.value; markDirty();
    }));
    const move = (i, j) => { [draft.photos[i], draft.photos[j]] = [draft.photos[j], draft.photos[i]]; markDirty(); drawPhotos(); };
    photosEl.querySelectorAll('[data-up]').forEach(b => b.addEventListener('click', () => { const i = Number(b.dataset.up); move(i, i - 1); }));
    photosEl.querySelectorAll('[data-down]').forEach(b => b.addEventListener('click', () => { const i = Number(b.dataset.down); move(i, i + 1); }));
    photosEl.querySelectorAll('[data-rm]').forEach(b => b.addEventListener('click', () => {
      if (!confirm('移除這張照片？')) return;
      draft.photos.splice(Number(b.dataset.rm), 1); markDirty(); drawPhotos();
    }));
  };
  drawPhotos();

  app.querySelector('#date').addEventListener('change', ev => { draft.date = ev.target.value || draft.date; markDirty(); });
  app.querySelector('#text').addEventListener('input', ev => { draft.text = ev.target.value; markDirty(); });
  app.querySelectorAll('.mood-btn').forEach(b => b.addEventListener('click', () => {
    draft.mood = draft.mood === b.dataset.mood ? '' : b.dataset.mood;
    app.querySelectorAll('.mood-btn').forEach(x => x.classList.toggle('on', x.dataset.mood === draft.mood));
    if (navigator.vibrate) navigator.vibrate(8);
    markDirty();
  }));

  app.querySelector('#file').addEventListener('change', async ev => {
    const files = [...ev.target.files];
    ev.target.value = '';
    if (!files.length) return;
    busy++; busyEl.hidden = false; saveBtn.disabled = true;
    let failed = 0;
    for (const f of files) {
      try { draft.photos.push(await processPhoto(f)); markDirty(); drawPhotos(); }
      catch (err) { console.error(err); failed++; }
    }
    busy--; if (!busy) { busyEl.hidden = true; saveBtn.disabled = false; }
    if (failed) toast(`有 ${failed} 張照片無法讀取`);
  });

  app.querySelector('#cancel').addEventListener('click', () => {
    if (dirty && !confirm('還沒有儲存，確定要離開嗎？')) return;
    dirty = false;
    goBack();
  });

  saveBtn.addEventListener('click', async () => {
    if (busy) return;
    if (!draft.text.trim() && !draft.photos.length && !draft.mood) {
      toast('寫點文字、選個心情或加張照片吧');
      return;
    }
    saveBtn.disabled = true;
    draft.updatedAt = Date.now();
    const record = {
      id: draft.id, date: draft.date, mood: draft.mood, text: draft.text,
      photos: draft.photos.map(p => ({ id: p.id, blob: p.blob, thumb: p.thumb, caption: p.caption || '' })),
      createdAt: draft.createdAt, updatedAt: draft.updatedAt,
    };
    try {
      await dbPut(record);
    } catch (err) {
      console.error(err);
      saveBtn.disabled = false;
      alert('儲存失敗：' + (err && err.name === 'QuotaExceededError' ? '手機儲存空間不足' : (err && err.message) || err));
      return;
    }
    const idx = entries.findIndex(x => x.id === record.id);
    if (idx >= 0) entries[idx] = record; else entries.push(record);
    sortEntries();
    requestPersist();
    dirty = false;
    showSaved();
    location.replace(`#/entry/${record.id}`);
  });

  const del = app.querySelector('#delete');
  if (del) del.addEventListener('click', async () => {
    if (!confirm('確定要刪除這篇日記嗎？刪除後無法復原。')) return;
    await dbDelete(draft.id);
    entries = entries.filter(x => x.id !== draft.id);
    dirty = false;
    toast('已刪除');
    location.replace('#/');
  });
}

/* ---------------- 設定 / 備份 ---------------- */
async function requestPersist() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch (_) { /* ignore */ }
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
async function dataURLToBlob(url) {
  return (await fetch(url)).blob();
}

// 記住每篇日記「備份到哪個版本」：{ 日記編號: 當時的 updatedAt }，修改過就會重新列為未備份
function readBackedUp() {
  try { return JSON.parse(localStorage.getItem('backedUp')) || {}; } catch (_) { return {}; }
}
function markEntriesBackedUp(list) {
  const map = readBackedUp();
  for (const e of list) map[e.id] = e.updatedAt;
  const alive = new Set(entries.map(e => e.id));
  for (const id of Object.keys(map)) if (!alive.has(id)) delete map[id];
  localStorage.setItem('backedUp', JSON.stringify(map));
}
function unbackedEntries() {
  const map = readBackedUp();
  return entries.filter(e => map[e.id] !== e.updatedAt);
}

// 估計一篇日記在備份檔裡的大小（照片轉成文字約增加三分之一）
function backupSize(e) {
  const photos = e.photos.reduce((n, p) => n + (p.blob.size + p.thumb.size) * 4 / 3 + (p.caption || '').length * 3 + 200, 0);
  return photos + e.text.length * 3 + 300;
}
// 由舊到新分成幾份，每份不超過上限；單篇日記不會拆開
function planParts(list) {
  const parts = [];
  let size = Infinity;
  for (const e of list.slice().reverse()) {
    const n = backupSize(e);
    if (size + n > BACKUP_PART_MAX) { parts.push([]); size = 0; }
    parts[parts.length - 1].push(e);
    size += n;
  }
  return parts;
}

// 每一份都是完整的備份檔，可以單獨還原。
// 內容是 JSON，但一定要存成 .txt：Chrome 不允許分享 .json（canShare 卻仍回報可以），每次最多 50 MB
async function buildBackup(list, info) {
  const head = JSON.stringify({ app: 'photo-diary', version: 1, exportedAt: new Date().toISOString(), ...info });
  const out = [head.slice(0, -1) + ',"entries":['];
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const photos = [];
    for (const p of e.photos) {
      photos.push({ id: p.id, caption: p.caption, image: await blobToDataURL(p.blob), thumb: await blobToDataURL(p.thumb) });
    }
    out.push((i ? ',' : '') + JSON.stringify({ ...e, photos }));
  }
  out.push(']}');
  return new Blob(out, { type: 'text/plain' });
}

// 匯入一個備份檔。手機上已有較新的版本時不覆蓋
async function importBackupFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (err) {
    throw new Error(file.size > 500 * 1024 * 1024 ? '檔案太大，手機無法讀取' : '檔案不完整，或不是備份檔');
  }
  if (!data || data.app !== 'photo-diary' || !Array.isArray(data.entries)) throw new Error('這不是照片日記的備份檔');
  const local = new Map(entries.map(e => [e.id, e]));
  const saved = [];
  let kept = 0;
  for (const e of data.entries) {
    const id = e.id || uid();
    const updatedAt = e.updatedAt || e.createdAt || Date.now();
    const mine = local.get(id);
    if (mine && mine.updatedAt > updatedAt) { kept++; continue; }
    const photos = [];
    for (const p of e.photos || []) {
      photos.push({ id: p.id || uid(), caption: p.caption || '', blob: await dataURLToBlob(p.image), thumb: await dataURLToBlob(p.thumb || p.image) });
    }
    const record = { id, date: e.date, mood: e.mood || '', text: e.text || '', photos, createdAt: e.createdAt || updatedAt, updatedAt };
    await dbPut(record);
    saved.push(record);
  }
  await loadAll();
  markEntriesBackedUp(saved);
  return { saved: saved.map(e => e.id), kept, backupId: data.backupId, part: data.part, parts: data.parts };
}

function fmtBytes(n) {
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(2) + ' GB';
}

async function renderSettings() {
  const photoCount = entries.reduce((n, e) => n + e.photos.length, 0);
  const lastBackup = Number(localStorage.getItem('lastBackup') || 0);
  const canShareFiles = !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] }));
  const fresh = unbackedEntries();

  app.innerHTML = `
    <header class="masthead"><div class="kicker">Settings</div><h1>設定</h1></header>
    <div>
      <div class="stat"><span>日記篇數</span><b>${entries.length}</b></div>
      <div class="stat"><span>照片張數</span><b>${photoCount}</b></div>
      <div class="stat"><span>已使用空間</span><b id="usage">…</b></div>
      <div class="stat"><span>還沒備份</span><b>${fresh.length} 篇</b></div>
      <div class="stat"><span>上次備份</span><b>${lastBackup ? new Date(lastBackup).toLocaleDateString('zh-TW') : '從未備份'}</b></div>
    </div>

    <section class="section">
      <div class="kicker">Backup</div><h2>備份</h2>
      <p>日記只存在這部手機的瀏覽器裡。建議每個月備份一次，存到 Google 雲端硬碟，換手機時就能還原。</p>
      <div class="stack" id="bk-start">
        <button class="btn primary block" id="bk-new" ${fresh.length ? '' : 'disabled'}>${fresh.length ? `備份新增的日記（${fresh.length} 篇）` : '日記都備份好了'}</button>
        <button class="btn block" id="bk-full" ${entries.length ? '' : 'disabled'}>全部重新備份</button>
        <p class="small">「備份新增的」只包含上次備份後新寫或改過的日記，所以<b>舊的備份檔要留著</b>。</p>
      </div>
      <div class="bk-panel" id="bk-panel" hidden></div>
    </section>

    <section class="section">
      <div class="kicker">Restore</div><h2>還原</h2>
      <p>選擇所有備份檔（diary-backup 開頭的 .txt 或 .json），可以<b>一次選很多個</b>：長按第一個，再點其他的。同一篇日記會保留較新的版本。</p>
      <label class="btn block"><span id="import-label">選擇備份檔</span><input type="file" id="import" multiple accept=".json,.txt,application/json,text/plain,application/octet-stream" hidden></label>
    </section>

    <section class="section">
      <div class="kicker">About</div><h2>關於</h2>
      <p>照片日記 v8　·　所有資料只存在這部手機，不會上傳到任何地方。</p>
      <p id="persist"></p>
      <button class="btn block" id="force-update">強制更新 App</button>
      <p class="small muted" style="margin-top:8px">上傳新版後沒有變化時使用。只會重新下載程式，日記和照片不受影響。</p>
    </section>`;

  app.querySelector('#force-update').addEventListener('click', async ev => {
    if (!navigator.onLine) { toast('需要連上網路才能更新'); return; }
    ev.target.disabled = true;
    ev.target.textContent = '更新中…';
    try {
      // 只清掉程式的快取（不會動到 IndexedDB 裡的日記）
      if ('caches' in window) for (const k of await caches.keys()) if (k.startsWith('photo-diary-v')) await caches.delete(k);
      if (navigator.serviceWorker) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
    } catch (err) { console.error(err); }
    location.reload();
  });

  if (navigator.storage && navigator.storage.estimate) {
    navigator.storage.estimate().then(({ usage }) => { app.querySelector('#usage').textContent = fmtBytes(usage || 0); }).catch(() => {});
  } else app.querySelector('#usage').textContent = '—';
  const persistEl = app.querySelector('#persist');
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then(p => {
      persistEl.textContent = p
        ? '已啟用「永久保存」：手機空間不足時，系統不會自動清掉日記。'
        : '尚未啟用永久保存。把網頁「安裝 / 加到主畫面」後通常會自動啟用。';
    });
  }

  /* ----- 備份：分成幾份，一份一份存 ----- */
  const panel = app.querySelector('#bk-panel');
  const startBox = app.querySelector('#bk-start');

  function startBackup(list, kind) {
    const parts = planParts(list);
    const backupId = uid();
    const now = new Date();
    const stamp = `${todayStr()}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    startBox.hidden = true;
    panel.hidden = false;
    step(0);

    async function step(i) {
      const title = parts.length > 1 ? `第 ${i + 1} 份，共 ${parts.length} 份` : '備份檔';
      panel.innerHTML = `<p><b>${title}</b><br>正在準備…</p>`;
      const name = `diary-backup-${stamp}-${kind}` + (parts.length > 1 ? `-${i + 1}of${parts.length}` : '') + '.txt';
      let blob;
      try {
        blob = await buildBackup(parts[i], { backupId, kind, part: i + 1, parts: parts.length });
      } catch (err) {
        console.error(err);
        toast('備份失敗，請再試一次');
        if (panel.isConnected) renderSettings();
        return;
      }
      if (panel.isConnected) ready();

      // 檔案準備好才出現按鈕：Chrome 規定按下後馬上就要叫出分享選單
      function ready(message = '') {
        panel.innerHTML = `
          <p><b>${title}</b>　${parts[i].length} 篇，${fmtBytes(blob.size)}</p>
          ${message ? `<p>${message}</p>` : ''}
          <div class="stack">
            ${canShareFiles ? `<button class="btn primary block" id="bk-share">存到雲端硬碟</button>` : ''}
            <button class="btn ${canShareFiles ? '' : 'primary'} block" id="bk-dl">下載到手機</button>
            <button class="btn ghost block" id="bk-stop">${i ? '先停在這裡' : '取消'}</button>
          </div>`;
        panel.querySelector('#bk-stop').addEventListener('click', () => renderSettings());
        panel.querySelector('#bk-dl').addEventListener('click', () => {
          const a = document.createElement('a');
          const u = URL.createObjectURL(blob);
          a.href = u; a.download = name;
          document.body.appendChild(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(u), 60000);
          confirmSaved('請確認手機的「下載」資料夾裡有這個檔案，之後記得上傳到雲端硬碟：', name);
        });
        const shareBtn = panel.querySelector('#bk-share');
        if (shareBtn) shareBtn.addEventListener('click', async () => {
          const file = new File([blob], name, { type: 'text/plain' });
          shareBtn.disabled = true;
          try {
            await navigator.share({ files: [file] });
            confirmSaved('請確認雲端硬碟裡有這個檔案，而且已經上傳完成：', file.name);
          } catch (err) {
            shareBtn.disabled = false;
            if (err && err.name === 'AbortError') return; // 自己按取消
            console.error(err);
            ready(`分享失敗（${esc(err && err.name || '未知錯誤')}），請改按「下載到手機」，再自己上傳到雲端硬碟。`);
          }
        });
      }

      // App 看不到雲端硬碟，所以請使用者確認後才算備份完成
      function confirmSaved(message, fileName) {
        if (!panel.isConnected) return;
        const last = i === parts.length - 1;
        panel.innerHTML = `
          <p><b>${title}</b></p>
          <p>${message}<br><span class="bk-file">${esc(fileName)}</span></p>
          <div class="stack">
            <button class="btn primary block" id="bk-ok">${last ? '存好了' : '存好了，下一份'}</button>
            <button class="btn block" id="bk-again">沒有存到，再試一次</button>
          </div>`;
        panel.querySelector('#bk-again').addEventListener('click', () => ready());
        panel.querySelector('#bk-ok').addEventListener('click', () => {
          markEntriesBackedUp(parts[i]);
          if (!last) { step(i + 1); return; }
          localStorage.setItem('lastBackup', String(Date.now()));
          renderSettings();
          toast('備份完成');
        });
      }
    }
  }
  app.querySelector('#bk-new').addEventListener('click', () => startBackup(unbackedEntries(), 'new'));
  app.querySelector('#bk-full').addEventListener('click', () => startBackup(entries, 'full'));

  /* ----- 還原：可以一次選很多個檔案 ----- */
  app.querySelector('#import').addEventListener('change', async ev => {
    const files = [...ev.target.files];
    ev.target.value = '';
    if (!files.length || !confirm(`要匯入這 ${files.length} 個備份檔嗎？`)) return;
    const input = ev.target;
    const label = app.querySelector('#import-label');
    input.disabled = true;
    const saved = new Set(), sets = new Map(), problems = [];
    let kept = 0;
    for (let i = 0; i < files.length; i++) {
      label.textContent = `匯入中…（${i + 1} / ${files.length}）請不要關閉`;
      try {
        const res = await importBackupFile(files[i]);
        res.saved.forEach(id => saved.add(id));
        kept += res.kept;
        if (res.backupId && res.parts > 1) {
          if (!sets.has(res.backupId)) sets.set(res.backupId, { parts: res.parts, got: new Set(), name: files[i].name });
          sets.get(res.backupId).got.add(res.part);
        }
      } catch (err) {
        console.error(err);
        problems.push(`${files[i].name}：${err && err.name === 'QuotaExceededError' ? '手機儲存空間不足' : (err && err.message) || err}`);
      }
    }
    await loadAll();
    for (const { parts, got, name } of sets.values()) {
      const missing = Array.from({ length: parts }, (_, k) => k + 1).filter(k => !got.has(k));
      if (missing.length) problems.push(`和「${name}」同一次的備份共 ${parts} 份，這次沒有匯入第 ${missing.join('、')} 份`);
    }
    requestPersist();
    if (label.isConnected) renderSettings();
    if (problems.length) alert(`已匯入 ${saved.size} 篇日記，但有些地方要注意：\n\n${problems.join('\n')}`);
    else toast(`已匯入 ${saved.size} 篇日記` + (kept ? `，${kept} 篇保留手機上較新的版本` : ''));
  });
}

/* ---------------- 啟動 ---------------- */
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(console.error));
  // 新版下載好時自動重新整理一次，不用再關掉打開兩次（正在寫日記時不打斷）
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    if (leaveGuard) { toast('新版已下載，下次打開就會更新'); return; }
    reloading = true;
    location.reload();
  });
}
route();
