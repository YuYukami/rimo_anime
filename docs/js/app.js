import * as store from './store.js';
import { buildSites } from './sites.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

const state = {
  tab: 'season',
  q: '',
  sort: { season: 'date', towatch: 'added', watched: 'added' },
  season: null, // season.json
  seasonById: new Map(),
};

// ---------- 小工具 ----------
function toast(msg) {
  const el = $('#tpl-toast').content.firstElementChild.cloneNode(true);
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 2700);
}

function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T00:00:00+08:00');
  if (Number.isNaN(dt.getTime())) return d;
  return `${d.replaceAll('-', '/')}（${WEEK[dt.getDay()]}）`;
}

function nextAiringText(n) {
  if (!n?.airingAt) return '';
  const t = new Date(n.airingAt * 1000);
  const md = `${t.getMonth() + 1}/${t.getDate()}（${WEEK[t.getDay()]}）`;
  const hm = t.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `下一集 第${n.episode}集：${md} ${hm}（日本播出）`;
}

/** 播出星期（週一=0 … 週日=6），用於排序 */
function weekdayKey(a) {
  let d;
  if (a.nextAiring?.airingAt) d = new Date(a.nextAiring.airingAt * 1000);
  else if (a.premiere) d = new Date(a.premiere + 'T00:00:00+08:00');
  if (!d || Number.isNaN(d.getTime())) return 99;
  return ((d.getDay() + 6) % 7) * 10000 + d.getHours() * 100 + d.getMinutes();
}

// ---------- 從新番資料建立清單項目 ----------
function snapshotFromSeason(a) {
  return {
    title: a.title,
    titleJa: a.titleJa,
    cover: a.cover || a.coverHQ,
    premiere: a.premiere || a.premiereTW || a.premiereJP,
    studio: a.studio,
    agency: a.agency,
    sites: a.sites,
    acgUrl: a.acgUrl,
    anilistUrl: a.anilistUrl,
    nextAiring: a.nextAiring,
    latestEpisode: a.latestEpisode,
  };
}

function snapshotFromAniList(m) {
  const sd = m.startDate || {};
  const premiere = sd.year && sd.month && sd.day
    ? `${sd.year}-${String(sd.month).padStart(2, '0')}-${String(sd.day).padStart(2, '0')}`
    : '';
  const title = m.title.native || m.title.romaji || m.title.english;
  return {
    title,
    titleJa: [m.title.romaji, m.title.english].filter((t) => t && t !== title).join(' / '),
    cover: m.coverImage?.large || '',
    premiere,
    studio: (m.studios?.nodes || []).map((n) => n.name).join(' / '),
    agency: '',
    sites: buildSites({ title, anilistLinks: m.externalLinks || [] }),
    anilistUrl: m.siteUrl,
    nextAiring: m.nextAiringEpisode || null,
  };
}

// ---------- 卡片 ----------
function siteLinks(sites = [], custom = []) {
  const all = [...custom.map((s) => ({ ...s, kind: 'custom' })), ...sites];
  if (!all.length) return '<span class="sub">尚無資料，可按「編輯」自行新增</span>';
  return all
    .map((s) => {
      const label = s.kind === 'search' ? `🔍 ${s.name}` : s.name;
      const title = s.kind === 'search' ? '以搜尋連結開啟（代理商頻道）' : s.url;
      return `<a class="site ${esc(s.kind)}" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(title)}">${esc(label)}</a>`;
    })
    .join('');
}

function coverHtml(src, fallback, alt) {
  if (!src && !fallback) return '';
  const fb = fallback && fallback !== src ? ` data-fallback="${esc(fallback)}"` : '';
  return `<img src="${esc(src || fallback)}"${fb} alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
}

function seasonCard(a) {
  const listed = store.get(a.id);
  const badges = [
    a.onAniGamer ? '<span class="badge ani">動畫瘋</span>' : '',
    a.agency ? `<span class="badge">${esc(a.agency)}</span>` : '',
    !a.inQuarterly ? '<span class="badge">跨季</span>' : '',
    listed ? `<span class="badge ${listed.status === 'watched' ? 'watched' : 'status'}">${listed.status === 'watched' ? '已看過' : '待看中'}</span>` : '',
  ].join('');
  const dateLine =
    a.premiereJP && a.premiere && a.premiere !== a.premiereJP
      ? `${fmtDate(a.premiere)}<br><small class="sub">日本 ${esc(a.premiereJP)}</small>`
      : fmtDate(a.premiere) || '未定';
  const action = listed
    ? `<button class="btn small" disabled>${listed.status === 'watched' ? '✓ 已看過' : '✓ 已在待看'}</button>`
    : `<button class="btn small primary" data-act="add" data-id="${esc(a.id)}">＋ 加入待看</button>`;
  return `
  <article class="card">
    <div class="cover">
      ${coverHtml(a.cover, a.coverHQ, a.title)}
      <div class="badges">${badges}</div>
      ${a.nextAiring ? `<div class="next-ep">${esc(nextAiringText(a.nextAiring))}</div>` : a.latestEpisode ? `<div class="next-ep">動畫瘋更新至 ${esc(a.latestEpisode)}</div>` : ''}
    </div>
    <div class="body">
      <h3 class="title"><a href="${esc(a.acgUrl)}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a></h3>
      ${a.titleJa ? `<p class="sub" title="${esc(a.titleJa)}">${esc(a.titleJa)}</p>` : ''}
      <dl class="facts">
        <dt>開播日期</dt><dd>${dateLine}</dd>
        <dt>製作公司</dt><dd>${esc(a.studio || '—')}</dd>
        ${a.genre ? `<dt>類型</dt><dd>${esc(a.genre)}</dd>` : ''}
      </dl>
      <div class="sites">${siteLinks(a.sites)}</div>
      <div class="actions">${action}</div>
    </div>
  </article>`;
}

function listCard(it) {
  const watched = it.status === 'watched';
  const link = it.acgUrl || it.anilistUrl;
  const titleHtml = link
    ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(it.title)}</a>`
    : esc(it.title);
  const when = watched && it.watchedAt ? `<dt>看完日期</dt><dd>${new Date(it.watchedAt).toLocaleDateString('zh-TW')}</dd>` : '';
  return `
  <article class="card">
    <div class="cover">
      ${coverHtml(it.cover, '', it.title)}
      <div class="badges">${it.agency ? `<span class="badge">${esc(it.agency)}</span>` : ''}</div>
      ${!watched && it.nextAiring ? `<div class="next-ep">${esc(nextAiringText(it.nextAiring))}</div>` : ''}
    </div>
    <div class="body">
      <h3 class="title">${titleHtml}</h3>
      ${it.titleJa ? `<p class="sub" title="${esc(it.titleJa)}">${esc(it.titleJa)}</p>` : ''}
      <dl class="facts">
        <dt>開播日期</dt><dd>${fmtDate(it.premiere) || '未定'}</dd>
        <dt>製作公司</dt><dd>${esc(it.studio || '—')}</dd>
        ${when}
      </dl>
      <div class="sites">${siteLinks(it.sites, it.customSites)}</div>
      ${it.note ? `<p class="note">${esc(it.note)}</p>` : ''}
      <div class="actions">
        ${watched
          ? `<button class="btn small" data-act="unwatch" data-id="${esc(it.id)}">↩ 移回待看</button>`
          : `<button class="btn small done" data-act="watched" data-id="${esc(it.id)}">✓ 看完了</button>`}
        <button class="btn small" data-act="edit" data-id="${esc(it.id)}">編輯</button>
        <button class="btn small ghost" data-act="remove" data-id="${esc(it.id)}">移除</button>
      </div>
    </div>
  </article>`;
}

// ---------- 篩選 / 排序 / 繪製 ----------
function matchesQuery(a, q) {
  if (!q) return true;
  const hay = [a.title, a.titleJa, a.titleEn, a.studio, a.agency, a.genre, a.note].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function sorter(key) {
  // 本季新作排前面，跨季續播排後面
  const tier = (a) => (a.inQuarterly === false ? 1 : 0);
  const byDate = (a, b) => tier(a) - tier(b) || (a.premiere || '9').localeCompare(b.premiere || '9');
  return {
    date: byDate,
    weekday: (a, b) => weekdayKey(a) - weekdayKey(b) || byDate(a, b),
    popular: (a, b) => (b.popularity || 0) - (a.popularity || 0),
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'zh-Hant'),
    added: (a, b) => (b.watchedAt || b.addedAt || 0) - (a.watchedAt || a.addedAt || 0),
  }[key] || byDate;
}

function render() {
  const items = store.all();
  const towatch = items.filter((i) => i.status !== 'watched');
  const watched = items.filter((i) => i.status === 'watched');
  const seasonItems = state.season?.items || [];

  $('#count-season').textContent = seasonItems.filter((a) => !$('#f-taiwan').checked || a.taiwan).length;
  $('#count-towatch').textContent = towatch.length;
  $('#count-watched').textContent = watched.length;

  $('#season-filters').hidden = state.tab !== 'season';
  $('#sort').value = state.sort[state.tab];
  $$('#sort option').forEach((o) => {
    o.hidden = state.tab === 'season' ? o.value === 'added' : o.value === 'popular';
  });

  let list;
  let html;
  if (state.tab === 'season') {
    const onlyTW = $('#f-taiwan').checked;
    const onlyAni = $('#f-ani').checked;
    const hideListed = $('#f-hide-listed').checked;
    list = seasonItems.filter(
      (a) => (!onlyTW || a.taiwan) && (!onlyAni || a.onAniGamer) && (!hideListed || !store.get(a.id)) && matchesQuery(a, state.q)
    );
    list.sort(sorter(state.sort.season));
    html = list.map(seasonCard).join('');
    const s = state.season;
    $('#meta').textContent = s
      ? `${s.season.label}・共 ${seasonItems.length} 部・資料更新於 ${new Date(s.generatedAt).toLocaleString('zh-TW')}`
      : '';
  } else {
    list = (state.tab === 'towatch' ? towatch : watched).filter((a) => matchesQuery(a, state.q));
    list.sort(sorter(state.sort[state.tab]));
    html = list.map(listCard).join('');
    $('#meta').textContent = state.tab === 'towatch' ? '看完按「✓ 看完了」就會移到已看過。' : '';
  }

  $('#grid').innerHTML = html;
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  empty.textContent = state.q
    ? '找不到符合的動畫。'
    : state.tab === 'season'
      ? state.season ? '沒有符合篩選條件的動畫。' : '新番資料載入中…'
      : state.tab === 'towatch'
        ? '待看清單是空的，到「本季新番」按「＋ 加入待看」，或用「搜尋 / 手動新增」加入。'
        : '還沒有看完的動畫。';
}

// 封面載入失敗時改用備援圖
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && img.dataset.fallback) {
    img.src = img.dataset.fallback;
    delete img.dataset.fallback;
  }
}, true);

// ---------- 動作 ----------
$('#grid').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const { act, id } = btn.dataset;
  if (act === 'add') {
    const a = state.seasonById.get(id);
    store.upsert(id, { ...snapshotFromSeason(a), status: 'towatch', note: '', customSites: [] });
    toast(`已加入待看：${a.title}`);
  } else if (act === 'watched') {
    const it = store.upsert(id, { status: 'watched', watchedAt: Date.now() });
    toast(`🎉 看完了：${it.title}`);
  } else if (act === 'unwatch') {
    store.upsert(id, { status: 'towatch', watchedAt: null });
    toast('已移回待看');
  } else if (act === 'remove') {
    const it = store.get(id);
    store.remove(id);
    toast(`已移除：${it?.title || ''}`);
  } else if (act === 'edit') {
    openEdit(id);
  }
});

$$('.tabs button').forEach((b) =>
  b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    $$('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    history.replaceState(null, '', `#${state.tab}`);
    render();
    scrollTo({ top: 0 });
  })
);

$('#search').addEventListener('input', (e) => {
  state.q = e.target.value.trim();
  render();
});
$('#sort').addEventListener('change', (e) => {
  state.sort[state.tab] = e.target.value;
  render();
});
$$('#season-filters input').forEach((i) => i.addEventListener('change', render));
store.onChange(render);

// ---------- 對話框共用 ----------
for (const dlg of $$('dialog')) {
  // closedby="any" 尚未支援的瀏覽器（Safari）：點背景關閉
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dlg.addEventListener('click', (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right;
      if (!inside) dlg.close();
    });
  }
  $$('[data-close]', dlg).forEach((b) => b.addEventListener('click', () => dlg.close()));
}

// ---------- 編輯 ----------
const dlgEdit = $('#dlg-edit');
const formEdit = $('#form-edit');

function openEdit(id) {
  const it = store.get(id);
  if (!it) return;
  formEdit.dataset.id = id;
  formEdit.elements.title.value = it.title || '';
  formEdit.elements.titleJa.value = it.titleJa || '';
  formEdit.elements.premiere.value = it.premiere || '';
  formEdit.elements.studio.value = it.studio || '';
  formEdit.elements.note.value = it.note || '';
  formEdit.elements.customSites.value = (it.customSites || []).map((s) => `${s.name} | ${s.url}`).join('\n');
  $('#edit-auto-sites').textContent = it.sites?.length
    ? `自動偵測的網站：${it.sites.map((s) => s.name).join('、')}`
    : '';
  dlgEdit.returnValue = ''; // 點背景 / Esc 關閉時不儲存
  dlgEdit.showModal();
}

function parseSites(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = line.match(/^(.*?)\s*[|｜]\s*(https?:\/\/\S+)$/) || line.match(/^()(https?:\/\/\S+)$/);
      if (!m) return null;
      let name = m[1].trim();
      if (!name) {
        try { name = new URL(m[2]).hostname.replace(/^www\./, ''); } catch { name = '連結'; }
      }
      return { name, url: m[2] };
    })
    .filter(Boolean);
}

dlgEdit.addEventListener('close', () => {
  if (dlgEdit.returnValue !== 'save') return;
  const f = formEdit;
  store.upsert(f.dataset.id, {
    title: f.elements.title.value.trim(),
    titleJa: f.elements.titleJa.value.trim(),
    premiere: f.elements.premiere.value,
    studio: f.elements.studio.value.trim(),
    note: f.elements.note.value.trim(),
    customSites: parseSites(f.elements.customSites.value),
  });
  toast('已儲存');
});

// ---------- 搜尋 AniList / 手動新增 ----------
const dlgAdd = $('#dlg-add');
$('#btn-add').addEventListener('click', () => {
  $('#search-results').innerHTML = '';
  dlgAdd.showModal();
  $('#form-search').elements.q.focus();
});

let lastResults = [];
$('#form-search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = e.target.elements.q.value.trim();
  const box = $('#search-results');
  box.innerHTML = '<p class="hint">搜尋中…</p>';
  // 先找本季新番（有中文名）
  const local = (state.season?.items || []).filter((a) => matchesQuery(a, q));
  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        query: `query($q:String){Page(perPage:15){media(search:$q,type:ANIME,isAdult:false,sort:SEARCH_MATCH){
          id siteUrl format episodes title{native romaji english} startDate{year month day}
          coverImage{large} studios(isMain:true){nodes{name}} externalLinks{site url type} nextAiringEpisode{airingAt episode}}}}`,
        variables: { q },
      }),
    });
    const json = await res.json();
    lastResults = json.data?.Page?.media || [];
  } catch (err) {
    lastResults = [];
    toast('AniList 搜尋失敗，請稍後再試');
  }
  const localHtml = local
    .map((a) => resultRow({
      key: `season:${a.id}`,
      cover: a.cover || a.coverHQ,
      title: a.title,
      sub: `本季新番・${a.studio || ''}・${a.premiere || ''}`,
      listed: store.get(a.id),
    }))
    .join('');
  const remoteHtml = lastResults
    .map((m) => resultRow({
      key: `anilist:${m.id}`,
      cover: m.coverImage?.large,
      title: m.title.native || m.title.romaji,
      sub: [m.title.romaji, m.format, m.startDate?.year, (m.studios?.nodes || []).map((n) => n.name).join(' / ')].filter(Boolean).join('・'),
      listed: store.get(`al-${m.id}`),
    }))
    .join('');
  box.innerHTML = localHtml + remoteHtml || '<p class="hint">找不到結果，可以改用「直接手動新增」。</p>';
});

function resultRow({ key, cover, title, sub, listed }) {
  return `<div class="result">
    ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span></span>'}
    <div><h3>${esc(title)}</h3><p>${esc(sub)}</p></div>
    <button class="btn small ${listed ? '' : 'primary'}" data-add="${esc(key)}" ${listed ? 'disabled' : ''}>${listed ? '已在清單' : '＋ 待看'}</button>
  </div>`;
}

$('#search-results').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-add]');
  if (!btn) return;
  const [src, rawId] = btn.dataset.add.split(':');
  if (src === 'season') {
    const a = state.seasonById.get(rawId);
    store.upsert(a.id, { ...snapshotFromSeason(a), status: 'towatch', note: '', customSites: [] });
    toast(`已加入待看：${a.title}`);
  } else {
    const m = lastResults.find((x) => String(x.id) === rawId);
    const snap = snapshotFromAniList(m);
    store.upsert(`al-${m.id}`, { ...snap, status: 'towatch', note: '', customSites: [] });
    toast(`已加入待看：${snap.title}（可按編輯改中文名）`);
  }
  btn.disabled = true;
  btn.classList.remove('primary');
  btn.textContent = '已在清單';
});

$('#btn-manual').addEventListener('click', () => {
  const q = $('#form-search').elements.q.value.trim();
  const id = `manual-${Date.now().toString(36)}`;
  store.upsert(id, { title: q || '未命名動畫', status: 'towatch', sites: [], customSites: [], note: '' });
  dlgAdd.close();
  state.tab = 'towatch';
  $$('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === 'towatch')));
  render();
  openEdit(id);
});

// ---------- 同步 / 備份 ----------
const dlgSync = $('#dlg-sync');
const formSync = $('#form-sync');
function paintSync({ state: st, message }) {
  $('#sync-dot').className = `dot ${st === 'off' ? '' : st}`;
  $('#sync-status').textContent = message;
  $('#btn-settings').title = message;
}
store.onSyncState(paintSync);

$('#btn-settings').addEventListener('click', () => {
  const cfg = store.getSync();
  formSync.elements.token.value = cfg.token || '';
  formSync.elements.gistId.value = cfg.gistId || '';
  paintSync(store.getSyncState());
  dlgSync.showModal();
});
formSync.addEventListener('submit', async (e) => {
  e.preventDefault();
  const token = formSync.elements.token.value.trim();
  if (!token) return toast('請填入 GitHub Token');
  store.setSync({ token, gistId: formSync.elements.gistId.value.trim() });
  await store.syncNow();
  formSync.elements.gistId.value = store.getSync().gistId || '';
  if (store.getSyncState().state === 'on') toast('同步完成');
});
$('#btn-sync-off').addEventListener('click', () => {
  store.setSync(null);
  formSync.elements.token.value = '';
  formSync.elements.gistId.value = '';
  store.syncNow();
  toast('已停用同步（清單仍保留在本機）');
});
$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([store.exportJSON()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rimo-anime-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#file-import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    store.importJSON(await file.text());
    toast('匯入完成');
  } catch (err) {
    toast(`匯入失敗：${err.message}`);
  }
  e.target.value = '';
});

// ---------- 啟動 ----------
async function loadSeason() {
  try {
    const res = await fetch('data/season.json', { cache: 'no-cache' });
    state.season = await res.json();
    state.seasonById = new Map(state.season.items.map((a) => [a.id, a]));
    // 讓清單裡的本季動畫自動帶入最新觀看網站 / 播出資訊
    for (const it of store.all()) {
      const a = state.seasonById.get(it.id);
      if (a) store.refreshFromSource(it.id, snapshotFromSeason(a));
    }
  } catch (err) {
    console.error(err);
    $('#meta').textContent = '新番資料載入失敗（data/season.json）。';
  }
  render();
}

const initialTab = location.hash.slice(1);
if (['season', 'towatch', 'watched'].includes(initialTab)) {
  state.tab = initialTab;
  $$('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === initialTab)));
}
render();
loadSeason();
store.syncNow();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') store.syncNow();
});
