import * as store from './store.js';
import { buildSites, netflixSearch, youtubePlaylistUrl, aniRefUrl } from './sites.js';
import { normTitle, findPlaylists, sameTitle } from './match.js';
import { TAGS, FORMATS, RATINGS, classify } from './classify.js';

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
  cats: { tags: new Set(), format: '', rating: '' }, // 分類篩選
  seasonKey: 'current', // current＝本季、next＝下季預告、YYYY-SEASON＝往期（來自動畫瘋目錄）
  viewById: new Map(), // 目前新番頁顯示中的作品（加入待看時用）
  pastCache: new Map(),
  catalog: null, // catalog.json：動畫瘋所有動畫 + YouTube 播放清單
  aniByAcg: new Map(),
  aniByTitle: new Map(),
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
    premiereText: a.premiereText || '',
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
    a.inQuarterly === false ? '<span class="badge">跨季</span>' : '',
    a.seasonTag && a.seasonTag !== '下季預告' ? `<span class="badge">${esc(a.seasonTag)}</span>` : '',
    a.upcoming ? '<span class="badge status">下季預告</span>' : '',
    a.twStatus === 'none' ? '<span class="badge">台灣未代理</span>' : a.twStatus === 'unknown' ? '<span class="badge">代理未知</span>' : '',
    listed ? `<span class="badge ${listed.status === 'watched' ? 'watched' : 'status'}">${listed.status === 'watched' ? '已看過' : '待看中'}</span>` : '',
  ].join('');
  const dateLine =
    a.premiereJP && a.premiere && a.premiere !== a.premiereJP
      ? `${fmtDate(a.premiere)}<br><small class="sub">日本 ${esc(a.premiereJP)}</small>`
      : fmtDate(a.premiere) || esc(a.premiereText || '') || '未定';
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
      <h3 class="title">${a.acgUrl || a.aniUrl
        ? `<a href="${esc(a.acgUrl || a.aniUrl)}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a>`
        : esc(a.title)}</h3>
      ${a.titleJa ? `<p class="sub" title="${esc(a.titleJa)}">${esc(a.titleJa)}</p>` : ''}
      <dl class="facts">
        <dt>開播日期</dt><dd>${dateLine}</dd>
        <dt>製作公司</dt><dd>${esc(a.studio || '—')}</dd>
        ${a.genre ? `<dt>類型</dt><dd>${esc(a.genre)}</dd>` : ''}
      </dl>
      <div class="sites">${siteLinks([...a.sites, ...providerSites(a.title)])}</div>
      <div class="actions">${playButton(a.id, a.sites, a.title)}${action}</div>
    </div>
  </article>`;
}

/** 找第一個可站內播放的 YouTube 連結（播放清單或單支影片；搜尋連結不算） */
function ytSourceOf(sites) {
  // 官方頻道（木棉花、Ani-One…）的播放清單優先，AniList 上泛稱「YouTube」的連結最後才用
  const ordered = [...sites].sort((a, b) => (a?.name === 'YouTube') - (b?.name === 'YouTube'));
  for (const s of ordered) {
    if (!s?.url || s.kind === 'search') continue;
    let u;
    try {
      u = new URL(s.url);
    } catch {
      continue;
    }
    if (!/(^|\.)youtube\.com$/.test(u.hostname) && u.hostname !== 'youtu.be') continue;
    const list = u.searchParams.get('list');
    if (list) return { list };
    const video = u.hostname === 'youtu.be' ? u.pathname.slice(1) : u.searchParams.get('v');
    if (video) return { video };
  }
  return null;
}

function playButton(id, sites, title) {
  const src = ytSourceOf(sites);
  if (!src) return '';
  const p = store.get(id)?.ytProgress;
  const label = src.list && p?.list === src.list && p.index > 0 ? `▶ 從第 ${p.index + 1} 部繼續` : '▶ 站內播放';
  return `<button class="btn small play" data-act="play" data-id="${esc(id)}" data-list="${esc(src.list || '')}" data-video="${esc(src.video || '')}" data-title="${esc(title)}">${label}</button>`;
}

/** 使用者自訂的搜尋網站：把動畫名稱套進網址範本（{title}），程式不綁定任何特定網站 */
function providerSites(title) {
  const q = encodeURIComponent(title || '');
  return store.getProviders()
    .filter((p) => p.tpl)
    .map((p) => ({
      name: p.name || '搜尋',
      url: p.tpl.includes('{title}') ? p.tpl.replaceAll('{title}', q) : p.tpl + q,
      kind: 'search',
    }));
}

/** 合併觀看網站（同名時，直接連結優先於搜尋連結） */
function mergeSites(...lists) {
  const map = new Map();
  for (const s of lists.flat()) {
    if (!s?.url) continue;
    const cur = map.get(s.name);
    if (!cur || (cur.kind === 'search' && s.kind !== 'search')) map.set(s.name, s);
  }
  return [...map.values()];
}

/** 從舊番目錄找這部動畫的動畫瘋 / YouTube 播放清單 */
function catalogEntry(it) {
  if (!state.catalog) return null;
  const acg = it.id?.startsWith('acg-') ? it.id.slice(4) : '';
  return (acg && state.aniByAcg.get(acg)) || state.aniByTitle.get(normTitle(it.title)) || null;
}

function catalogSitesFor(it) {
  const cat = state.catalog;
  if (!cat) return [];
  const out = [];
  const a = catalogEntry(it);
  if (a) out.push({ name: '巴哈姆特動畫瘋', url: aniRefUrl(a.sn), kind: 'official' });
  for (const p of findPlaylists([it.title], cat.youtube)) {
    out.push({ name: p.ch, url: youtubePlaylistUrl(p.id), kind: 'official' });
  }
  return out;
}

function listSites(it) {
  const sites = mergeSites(it.sites || [], catalogSitesFor(it));
  // 你有 Netflix 會員：沒有直接連結時附上 Netflix 站內搜尋
  if (!sites.some((s) => s.name === 'Netflix')) sites.push(netflixSearch(it.title));
  return mergeSites(sites, providerSites(it.title));
}

function listCard(it) {
  // 加入時資料還沒補齊的，顯示時用舊番目錄補上製作公司 / 開播日
  const ce = catalogEntry(it);
  const studio = it.studio || ce?.s || '';
  const premiere = it.premiere || ce?.d || '';
  const sites = listSites(it);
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
        <dt>開播日期</dt><dd>${fmtDate(premiere) || esc(it.premiereText || '') || '未定'}</dd>
        <dt>製作公司</dt><dd>${esc(studio || '—')}</dd>
        ${when}
      </dl>
      <div class="sites">${siteLinks(sites, it.customSites)}</div>
      ${it.note ? `<p class="note">${esc(it.note)}</p>` : ''}
      <div class="actions">
        ${playButton(it.id, [...(it.customSites || []), ...sites], it.title)}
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
  const dateOf = (a) => a.premiere || a.sortDate || '9';
  const byDate = (a, b) => tier(a) - tier(b) || dateOf(a).localeCompare(dateOf(b));
  return {
    date: byDate,
    weekday: (a, b) => weekdayKey(a) - weekdayKey(b) || byDate(a, b),
    popular: (a, b) => (b.popularity || 0) - (a.popularity || 0),
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'zh-Hant'),
    added: (a, b) => (b.watchedAt || b.addedAt || 0) - (a.watchedAt || a.addedAt || 0),
  }[key] || byDate;
}

const catalogId = (a) => (a.acg ? `acg-${a.acg}` : `ani-${a.sn}`);

// ---------- 季度切換 ----------
const SEASON_ZH = { WINTER: '冬', SPRING: '春', SUMMER: '夏', FALL: '秋' };
const SEASON_MONTH = { WINTER: 1, SPRING: 4, SUMMER: 7, FALL: 10 };
const SEASON_ORDER = { WINTER: 0, SPRING: 1, SUMMER: 2, FALL: 3 };
const SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
const monthToSeason = (m) => (m <= 3 ? 'WINTER' : m <= 6 ? 'SPRING' : m <= 9 ? 'SUMMER' : 'FALL');
const seasonName = (year, season) => `${year} ${SEASON_ZH[season]}季（${SEASON_MONTH[season]} 月）`;
const dateSeasonKey = (d) => (/^\d{4}-\d{2}/.test(d || '') ? `${d.slice(0, 4)}-${monthToSeason(Number(d.slice(5, 7)))}` : '');
const SEARCH_LIMIT = 120;

/** 動畫瘋目錄的「年份：2025/07」→ 2025-SUMMER */
function catalogSeasonKey(a) {
  const m = (a.y || '').match(/^(\d{4})\/(\d{1,2})/);
  return m ? `${m[1]}-${monthToSeason(Number(m[2]))}` : '';
}
const keyMatches = (key, k) => (key.endsWith('-ALL') ? k.startsWith(key.slice(0, 5)) : k === key);

/** 把動畫瘋目錄的一筆轉成新番卡片用的格式 */
function catalogToItem(a) {
  const youtube = findPlaylists([a.t], state.catalog.youtube).map((p) => ({ name: p.ch, url: youtubePlaylistUrl(p.id) }));
  const ym = (a.y || '').match(/^(\d{4})\/(\d{1,2})/);
  return {
    id: catalogId(a),
    acgSn: a.acg,
    title: a.t,
    titleJa: a.j || '',
    cover: a.c,
    premiere: a.d || '',
    premiereText: a.y ? `${a.y}${a.n ? `（${a.n}）` : ''}` : '',
    sortDate: ym ? `${ym[1]}-${ym[2].padStart(2, '0')}-01` : '',
    studio: a.s || '',
    agency: a.ag || '',
    acgUrl: a.acg ? `https://acg.gamer.com.tw/acgDetail.php?s=${a.acg}` : '',
    aniUrl: aniRefUrl(a.sn),
    sites: buildSites({ title: a.t, aniUrl: aniRefUrl(a.sn), agency: a.ag, youtube }),
    onAniGamer: true,
    taiwan: true,
    inQuarterly: true,
    popularity: 0,
  };
}

// ---------- 往期資料庫（巴哈「已播映」全部作品，依年份分檔）----------
const archive = { index: null, years: new Map(), loading: new Map() };

async function loadArchiveIndex() {
  try {
    const res = await fetch('data/acg/index.json', { cache: 'no-cache' });
    if (res.ok) archive.index = await res.json();
  } catch {}
}

/** 載入某一年的往期資料（載完會重新繪製） */
function ensureYear(y) {
  if (archive.years.has(y) || !archive.index?.years?.[y]) return Promise.resolve();
  if (!archive.loading.has(y)) {
    archive.loading.set(
      y,
      fetch(`data/acg/${y}.json`, { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : { items: [] }))
        .then((f) => archive.years.set(y, f.items || []))
        .catch(() => archive.years.set(y, []))
        .finally(() => {
          state.pastCache.clear();
          render();
        })
    );
  }
  return archive.loading.get(y);
}
const allYears = () => Object.keys(archive.index?.years || {});
const yearsReady = (ys) => ys.every((y) => archive.years.has(y) || !archive.index?.years?.[y]);

/** 往期資料庫的一筆 → 新番卡片格式（合併動畫瘋、YouTube、AniList 的資訊） */
function archiveToItem(r) {
  const cat = state.aniByAcg.get(r.s);
  const agency = r.ag || cat?.ag || '';
  const aniUrl = cat ? aniRefUrl(cat.sn) : '';
  const youtube = state.catalog
    ? findPlaylists([r.t, r.e], state.catalog.youtube).map((p) => ({ name: p.ch, url: youtubePlaylistUrl(p.id) }))
    : [];
  const sites = buildSites({ title: r.t, aniUrl, agency, youtube, anilistLinks: r.l || [] });
  const taiwan = Boolean(aniUrl || agency || sites.some((x) => x.kind === 'official'));
  const known = r.dt || cat?.dt;
  return {
    id: `acg-${r.s}`,
    acgSn: r.s,
    title: r.t,
    titleJa: r.j || '',
    titleEn: r.e || '',
    cover: (r.c || '').replace('/S/ACG/', '/B/ACG/'), // 舊資料是小縮圖，換成大圖
    genre: r.g || '',
    genres: r.gn || [],
    format: r.fm || '',
    broadcast: r.bc || '',
    ageRating: r.rt || '',
    premiere: r.d,
    studio: r.st || cat?.s || '',
    agency,
    acgUrl: `https://acg.gamer.com.tw/acgDetail.php?s=${r.s}`,
    aniUrl,
    anilistUrl: r.au || '',
    sites,
    onAniGamer: Boolean(cat),
    taiwan,
    twStatus: taiwan ? '' : known ? 'none' : 'unknown',
    inQuarterly: true,
    popularity: 0,
  };
}

/** 往期某一季（或全年）的作品：往期資料庫 ∪ 動畫瘋目錄 */
function pastItems(key) {
  if (state.pastCache.has(key)) return state.pastCache.get(key);
  const y = key.slice(0, 4);
  const out = new Map();
  for (const r of archive.years.get(y) || []) {
    if (keyMatches(key, dateSeasonKey(r.d))) out.set(`acg-${r.s}`, archiveToItem(r));
  }
  for (const a of state.catalog?.ani || []) {
    const id = catalogId(a);
    if (!out.has(id) && keyMatches(key, catalogSeasonKey(a))) out.set(id, catalogToItem(a));
  }
  const items = [...out.values()];
  state.pastCache.set(key, items);
  return items;
}

/** 季度選單：下季預告、本季、往期（每年最上面有「全年」） */
function seasonOptions() {
  const s = state.season;
  const opts = [];
  if (s?.next?.items?.length) {
    opts.push({ key: 'next', label: `${seasonName(s.next.year, s.next.season)}・下季預告（${s.next.items.length}）` });
  }
  if (s) opts.push({ key: 'current', label: `${seasonName(s.season.year, s.season.season)}・本季（${s.items.length}）` });
  const counts = new Map();
  for (const [k, n] of Object.entries(archive.index?.seasons || {})) counts.set(k, n);
  if (state.catalog) {
    const cat = new Map();
    for (const a of state.catalog.ani) {
      const k = catalogSeasonKey(a);
      if (k) cat.set(k, (cat.get(k) || 0) + 1);
    }
    for (const [k, n] of cat) counts.set(k, Math.max(counts.get(k) || 0, n));
  }
  const skip = new Set([s && `${s.season.year}-${s.season.season}`, s?.next && `${s.next.year}-${s.next.season}`]);
  const years = [...new Set([...counts.keys()].map((k) => k.slice(0, 4)))].sort((a, b) => b - a);
  for (const y of years) {
    const total = SEASONS.reduce((t, se) => t + (counts.get(`${y}-${se}`) || 0), 0);
    opts.push({ key: `${y}-ALL`, label: `${y} 全年・${total} 部` });
    for (const se of [...SEASONS].reverse()) {
      const k = `${y}-${se}`;
      if (counts.get(k) && !skip.has(k)) {
        opts.push({ key: k, label: `${SEASON_ZH[se]}季（${SEASON_MONTH[se]} 月）・${counts.get(k)} 部` });
      }
    }
  }
  return opts;
}

function updateSeasonPicker() {
  const sel = $('#season-pick');
  const opts = seasonOptions();
  const sig = opts.map((o) => o.key + o.label).join('|');
  if (sel.dataset.sig !== sig) {
    // 下季預告、本季放最上面；往期依年份分組
    const opt = (o) => `<option value="${esc(o.key)}">${esc(o.label)}</option>`;
    const top = opts.filter((o) => o.key === 'next' || o.key === 'current');
    const byYear = new Map();
    for (const o of opts.filter((o) => !top.includes(o))) {
      const y = o.key.slice(0, 4);
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(o);
    }
    sel.innerHTML =
      top.map(opt).join('') +
      [...byYear].map(([y, list]) => `<optgroup label="${esc(y)} 年">${list.map(opt).join('')}</optgroup>`).join('');
    sel.dataset.sig = sig;
  }
  if (!opts.some((o) => o.key === state.seasonKey)) state.seasonKey = 'current';
  sel.value = state.seasonKey;
}

/** 在全部季度裡搜尋（新番頁打字時） */
function searchAll(q) {
  const s = state.season;
  const out = new Map();
  const add = (a, tag) => {
    if (!out.has(a.id) && matchesQuery(a, q)) out.set(a.id, { ...a, seasonTag: tag });
  };
  for (const a of s?.next?.items || []) add(a, '下季預告');
  for (const a of s?.items || []) add(a, '本季');
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...f) => {
    const hay = f.join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const tagOf = (k) => (k ? `${k.slice(0, 4)} ${SEASON_ZH[k.slice(5)]}` : '');
  const rows = [];
  for (const y of archive.years.keys()) {
    for (const r of archive.years.get(y)) if (hit(r.t, r.j, r.e, r.g, r.st, r.ag)) rows.push(r);
  }
  rows.sort((a, b) => b.d.localeCompare(a.d));
  for (const r of rows) {
    const it = archiveToItem(r);
    if (!out.has(it.id)) out.set(it.id, { ...it, seasonTag: tagOf(dateSeasonKey(r.d)) });
  }
  for (const a of state.catalog?.ani || []) {
    if (hit(a.t, a.j, a.s, a.ag)) {
      const it = catalogToItem(a);
      if (!out.has(it.id)) out.set(it.id, { ...it, seasonTag: tagOf(catalogSeasonKey(a)) });
    }
  }
  return [...out.values()];
}

// ---------- 分類篩選 ----------
function passesCats(a) {
  const { tags, format, rating } = state.cats;
  if (!tags.size && !format && !rating) return true;
  const c = classify(a);
  for (const t of tags) if (!c.tags.has(t)) return false;
  if (format && c.format !== format) return false;
  if (rating && c.rating !== rating) return false;
  return true;
}

/** 依目前的作品清單畫出各分類按鈕（含數量） */
function renderCatChips(base) {
  const count = { tags: new Map(), format: new Map(), rating: new Map() };
  for (const a of base) {
    const c = classify(a);
    for (const t of c.tags) count.tags.set(t, (count.tags.get(t) || 0) + 1);
    if (c.format) count.format.set(c.format, (count.format.get(c.format) || 0) + 1);
    if (c.rating) count.rating.set(c.rating, (count.rating.get(c.rating) || 0) + 1);
  }
  const { tags, format, rating } = state.cats;
  const chip = (kind, value, label, pressed, n) =>
    `<button type="button" class="tag-chip" data-kind="${kind}" data-value="${esc(value)}" aria-pressed="${pressed}"${
      !pressed && value && !n ? ' disabled' : ''
    }>${esc(label)}${value ? `<small>${n || 0}</small>` : ''}</button>`;
  $('#chips-tags').innerHTML =
    chip('tags', '', '全部', !tags.size) + TAGS.map((t) => chip('tags', t, t, tags.has(t), count.tags.get(t))).join('');
  $('#chips-format').innerHTML =
    chip('format', '', '全部', !format) + FORMATS.map((f) => chip('format', f, f, format === f, count.format.get(f))).join('');
  $('#chips-rating').innerHTML =
    chip('rating', '', '全部', !rating) +
    RATINGS.map((r) => chip('rating', r, r === '普遍' || r === '保護' ? `${r}級` : r, rating === r, count.rating.get(r))).join('');
  const parts = [[...tags].join('＋'), format, rating && `${rating}${rating.length <= 2 ? '級' : ''}`].filter(Boolean);
  $('#tag-summary').textContent = parts.length ? `（${parts.join('・')}）` : '';
}

$('#tag-panel').addEventListener('click', (e) => {
  const btn = e.target.closest('button.tag-chip');
  if (!btn || btn.disabled) return;
  const { kind, value } = btn.dataset;
  if (kind === 'tags') {
    if (!value) state.cats.tags.clear();
    else if (state.cats.tags.has(value)) state.cats.tags.delete(value);
    else state.cats.tags.add(value);
  } else {
    state.cats[kind] = state.cats[kind] === value ? '' : value;
  }
  render();
});

/** 目前要顯示哪些作品 */
function seasonView() {
  const s = state.season;
  if (!s) return { items: [], meta: '' };
  const updated = `資料更新於 ${new Date(s.generatedAt).toLocaleString('zh-TW')}`;

  if (state.q) {
    const ys = allYears();
    ys.forEach(ensureYear);
    const loading = !yearsReady(ys);
    return {
      items: searchAll(state.q),
      search: true,
      meta: `搜尋全部季度${loading ? '（往期資料載入中…）' : ''}・清空搜尋框就會回到原本選的季度`,
    };
  }
  if (state.seasonKey === 'next' && s.next) {
    return {
      items: s.next.items,
      meta: `${s.next.label}（預告）・共 ${s.next.items.length} 部・台灣代理已公布 ${s.next.items.filter((a) => a.agency).length} 部，會隨巴哈公布陸續更新・${updated}`,
    };
  }
  if (state.seasonKey !== 'current') {
    const key = state.seasonKey;
    const y = key.slice(0, 4);
    ensureYear(y);
    const items = pastItems(key);
    const loading = !yearsReady([y]);
    const name = key.endsWith('-ALL') ? `${y} 全年` : seasonName(y, key.slice(5));
    const hidden = items.filter((a) => !a.taiwan).length;
    return {
      items,
      meta:
        `${name}・共 ${items.length} 部（台灣有播 ${items.length - hidden} 部）` +
        (hidden && $('#f-taiwan').checked ? `・取消勾選「只看台灣有播」可看沒代理的 ${hidden} 部` : '') +
        (loading ? '・資料載入中…' : ''),
    };
  }
  return { items: s.items, meta: `${s.season.label}・共 ${s.items.length} 部・${updated}` };
}

function render() {
  const items = store.all();
  const towatch = items.filter((i) => i.status !== 'watched');
  const watched = items.filter((i) => i.status === 'watched');
  updateSeasonPicker();
  const view = seasonView();
  const seasonItems = view.items;
  state.viewById = new Map(seasonItems.map((a) => [a.id, a]));

  const twFilter = $('#f-taiwan').checked && (view.search || state.seasonKey !== 'next');
  $('#count-season').textContent = seasonItems.filter((a) => !twFilter || a.taiwan).length;
  $('#count-towatch').textContent = towatch.length;
  $('#count-watched').textContent = watched.length;

  $('#season-filters').hidden = state.tab !== 'season';
  $('#tag-panel').hidden = state.tab !== 'season';
  $('#sort').value = state.sort[state.tab];
  $$('#sort option').forEach((o) => {
    o.hidden = state.tab === 'season' ? o.value === 'added' : o.value === 'popular';
  });

  let list;
  let html;
  if (state.tab === 'season') {
    const onlyTW = twFilter;
    const onlyAni = $('#f-ani').checked;
    const hideListed = $('#f-hide-listed').checked;
    list = seasonItems.filter(
      (a) => (!onlyTW || a.taiwan) && (!onlyAni || a.onAniGamer) && (!hideListed || !store.get(a.id)) && (view.search || matchesQuery(a, state.q))
    );
    renderCatChips(list);
    list = list.filter(passesCats);
    if (!view.search) list.sort(sorter(state.sort.season));
    const total = list.length;
    if (view.search && total > SEARCH_LIMIT) list = list.slice(0, SEARCH_LIMIT);
    html = list.map(seasonCard).join('');
    $('#meta').textContent = view.search
      ? `${view.meta}・找到 ${total} 部${total > SEARCH_LIMIT ? `（顯示前 ${SEARCH_LIMIT} 部，請再多打幾個字）` : ''}`
      : view.meta;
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
        ? '待看清單是空的，到「新番」按「＋ 加入待看」，或用「搜尋 / 手動新增」加入。'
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
    const a = state.viewById.get(id) || state.seasonById.get(id);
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
  } else if (act === 'play') {
    openPlayer(id, btn.dataset);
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
$('#season-pick').addEventListener('change', (e) => {
  state.seasonKey = e.target.value;
  render();
  scrollTo({ top: 0 });
});
$('#sort').addEventListener('change', (e) => {
  state.sort[state.tab] = e.target.value;
  render();
});
$$('#season-filters input').forEach((i) => i.addEventListener('change', render));
store.onChange(render);

// ---------- 站內播放（YouTube 官方嵌入）----------
const dlgPlayer = $('#dlg-player');
let ytApi = null;
let player = null;

/** 載入 YouTube IFrame Player API（只載一次） */
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  ytApi ||= new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => reject(new Error('YouTube 播放器載入失敗'));
    document.head.append(s);
    setTimeout(() => reject(new Error('YouTube 播放器載入逾時')), 10_000);
  });
  return ytApi;
}

const YT_ERRORS = {
  2: '影片參數錯誤。',
  5: '瀏覽器無法播放這部影片。',
  100: '影片不存在或已被設為私人。',
  101: '版權方不允許在其他網站播放這部影片。',
  150: '版權方不允許在其他網站播放這部影片。',
  153: '播放器設定錯誤（缺少來源資訊）。',
};

/** 播放中記下看到播放清單的第幾部（只記清單裡有的動畫） */
function saveProgress(id, list) {
  const it = store.get(id);
  const index = player?.getPlaylistIndex?.();
  if (!it || typeof index !== 'number' || index < 0) return;
  if (it.ytProgress?.list === list && it.ytProgress.index === index) return;
  store.upsert(id, { ytProgress: { list, index, at: Date.now() } });
}

async function openPlayer(id, { list, video, title }) {
  const saved = store.get(id)?.ytProgress;
  const start = list && saved?.list === list ? saved.index || 0 : 0;
  $('#dlg-player-title').textContent = title || '播放';
  $('#player-yt-link').href = list
    ? `https://www.youtube.com/playlist?list=${encodeURIComponent(list)}`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`;
  $('#player-hint').textContent = start
    ? `從上次看到的第 ${start + 1} 部接著播放。`
    : store.get(id) ? '' : '提示：先加入待看，就會記住看到第幾集。';
  const frame = $('#player-frame');
  frame.innerHTML = '<div id="player"></div>';
  dlgPlayer.showModal();

  try {
    const YT = await loadYouTubeApi();
    if (!dlgPlayer.open) return;
    player = new YT.Player('player', {
      host: 'https://www.youtube-nocookie.com',
      width: '100%',
      height: '100%',
      ...(video ? { videoId: video } : {}),
      playerVars: {
        autoplay: 1,
        rel: 0,
        playsinline: 1,
        origin: location.origin,
        ...(list ? { listType: 'playlist', list, index: start } : {}),
      },
      events: {
        onStateChange: (e) => {
          if (e.data === YT.PlayerState.PLAYING && list) saveProgress(id, list);
        },
        onError: (e) => {
          $('#player-hint').textContent = `${YT_ERRORS[e.data] || '無法播放這部影片。'}請按「在 YouTube 開啟」觀看。`;
        },
      },
    });
  } catch (err) {
    // API 載不到時退回最基本的嵌入（不能記進度）
    ytApi = null;
    const src = list
      ? `https://www.youtube-nocookie.com/embed/videoseries?list=${encodeURIComponent(list)}`
      : `https://www.youtube-nocookie.com/embed/${encodeURIComponent(video)}`;
    frame.innerHTML = `<iframe src="${esc(src)}" title="${esc(title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    $('#player-hint').textContent = '進階播放器載入失敗，已改用基本播放器（這次不會記住進度）。';
  }
}

// 關閉時停止播放並釋放播放器
dlgPlayer.addEventListener('close', () => {
  player?.destroy?.();
  player = null;
  $('#player-frame').innerHTML = '';
});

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
const ANILIST_QUERY = `query($q:String){Page(perPage:15){media(search:$q,type:ANIME,isAdult:false,sort:SEARCH_MATCH){
  id siteUrl format episodes title{native romaji english} synonyms startDate{year month day}
  coverImage{large} studios(isMain:true){nodes{name}} externalLinks{site url type} nextAiringEpisode{airingAt episode}}}}`;

async function anilistSearch(q) {
  const res = await fetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query: ANILIST_QUERY, variables: { q } }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json();
  return json.data?.Page?.media || [];
}

/** 在舊番目錄（動畫瘋所有動畫、YouTube 播放清單）裡用中文搜尋 */
function catalogSearch(q) {
  const cat = state.catalog;
  const k = normTitle(q);
  if (!cat || !k) return { ani: [], yt: [] };
  const seasonAcg = new Set((state.season?.items || []).map((a) => a.acgSn));
  const hit = (t) => t && normTitle(t).includes(k);
  const ani = cat.ani.filter((a) => !seasonAcg.has(a.acg) && (hit(a.t) || hit(a.j))).slice(0, 40);
  const covered = new Set();
  for (const a of ani) for (const p of findPlaylists([a.t], cat.youtube)) covered.add(p.id);
  const yt = cat.youtube.filter((p) => !covered.has(p.id) && hit(p.t)).slice(0, 30);
  return { ani, yt };
}

const section = (title, rows) => (rows ? `<h4 class="res-head">${esc(title)}</h4>${rows}` : '');

$('#form-search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = e.target.elements.q.value.trim();
  const box = $('#search-results');
  const local = (state.season?.items || []).filter((a) => matchesQuery(a, q));
  const { ani, yt } = catalogSearch(q);

  let html =
    section('本季新番', local.map((a) => resultRow({
      key: `season:${a.id}`,
      cover: a.cover || a.coverHQ,
      title: a.title,
      sub: [a.studio, a.premiere].filter(Boolean).join('・'),
      listed: store.get(a.id),
    })).join('')) +
    section('巴哈姆特動畫瘋', ani.map((a) => {
      const ytHit = findPlaylists([a.t], state.catalog.youtube).map((p) => p.ch.replace(' YouTube', ''));
      return resultRow({
        key: `ani:${a.sn}`,
        cover: a.c,
        title: a.t,
        sub: [a.y, a.n, a.s, ytHit.length ? `YouTube：${ytHit.join('、')}` : ''].filter(Boolean).join('・'),
        listed: store.get(catalogId(a)),
      });
    }).join('')) +
    section('YouTube 官方播放清單', yt.map((p) => resultRow({
      key: `yt:${p.id}`,
      cover: p.img,
      title: p.t,
      sub: `${p.ch}・${p.n} 部影片`,
      listed: store.get(`yt-${p.id}`),
    })).join(''));
  box.innerHTML = html + '<p class="hint">AniList 搜尋中…</p>';

  try {
    lastResults = await anilistSearch(q);
  } catch (err) {
    lastResults = [];
  }
  html += section('AniList（用日文 / 英文名稱搜尋較準）', lastResults.map((m) => resultRow({
    key: `anilist:${m.id}`,
    cover: m.coverImage?.large,
    title: m.title.native || m.title.romaji,
    sub: [m.title.romaji, m.format, m.startDate?.year, (m.studios?.nodes || []).map((n) => n.name).join(' / ')].filter(Boolean).join('・'),
    listed: store.get(`al-${m.id}`),
  })).join(''));
  box.innerHTML = html || '<p class="hint">找不到結果，可以改用「直接手動新增」。</p>';
});

function resultRow({ key, cover, title, sub, listed }) {
  return `<div class="result">
    ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span></span>'}
    <div><h3>${esc(title)}</h3><p>${esc(sub)}</p></div>
    <button class="btn small ${listed ? '' : 'primary'}" data-add="${esc(key)}" ${listed ? 'disabled' : ''}>${listed ? '已在清單' : '＋ 待看'}</button>
  </div>`;
}

function snapshotFromCatalog(a) {
  const youtube = findPlaylists([a.t], state.catalog.youtube).map((p) => ({ name: p.ch, url: youtubePlaylistUrl(p.id) }));
  return {
    title: a.t,
    titleJa: a.j || '',
    cover: a.c,
    premiere: a.d || '',
    premiereText: a.y ? `${a.y}（${a.n || ''}）` : '',
    studio: a.s || '',
    agency: a.ag || '',
    acgUrl: a.acg ? `https://acg.gamer.com.tw/acgDetail.php?s=${a.acg}` : '',
    sites: buildSites({ title: a.t, aniUrl: aniRefUrl(a.sn), agency: a.ag, youtube }),
  };
}

/** 用日文名到 AniList 補 Netflix 等串流連結與製作公司（背景執行，找不到就算了） */
async function enrichFromAniList(id, ja) {
  if (!ja) return;
  try {
    const m = (await anilistSearch(ja)).find((x) => [x.title.native, ...(x.synonyms || [])].some((t) => sameTitle(t, ja)));
    const it = store.get(id);
    if (!m || !it) return;
    const extra = buildSites({ title: it.title, anilistLinks: m.externalLinks || [] });
    store.upsert(id, {
      sites: mergeSites(it.sites || [], extra),
      studio: it.studio || (m.studios?.nodes || []).map((n) => n.name).join(' / '),
      anilistUrl: m.siteUrl,
      nextAiring: m.nextAiringEpisode || null,
    });
  } catch {}
}

const cleanPlaylistTitle = (t) => t.replace(/【[^】]*】|\[[^\]]*\]/g, '').replace(/[《》]/g, ' ').replace(/\s+/g, ' ').trim() || t;

$('#search-results').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-add]');
  if (!btn) return;
  const [src, rawId] = btn.dataset.add.split(':');
  const base = { status: 'towatch', note: '', customSites: [] };
  if (src === 'season') {
    const a = state.seasonById.get(rawId);
    store.upsert(a.id, { ...snapshotFromSeason(a), ...base });
    toast(`已加入待看：${a.title}`);
  } else if (src === 'ani') {
    const a = state.catalog.ani.find((x) => x.sn === rawId);
    const id = catalogId(a);
    store.upsert(id, { ...snapshotFromCatalog(a), ...base });
    toast(`已加入待看：${a.t}`);
    enrichFromAniList(id, a.j);
  } else if (src === 'yt') {
    const p = state.catalog.youtube.find((x) => x.id === rawId);
    const title = cleanPlaylistTitle(p.t);
    store.upsert(`yt-${p.id}`, {
      ...base,
      title,
      cover: p.img,
      premiere: '',
      studio: '',
      sites: [{ name: p.ch, url: youtubePlaylistUrl(p.id), kind: 'official' }],
    });
    toast(`已加入待看：${title}（可按編輯補開播日期、製作公司）`);
  } else {
    const m = lastResults.find((x) => String(x.id) === rawId);
    const snap = snapshotFromAniList(m);
    store.upsert(`al-${m.id}`, { ...snap, ...base });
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
  $('#form-providers').elements.providers.value = store
    .getProviders()
    .map((p) => `${p.name} | ${p.tpl}`)
    .join('\n');
  paintSync(store.getSyncState());
  dlgSync.showModal();
});

$('#form-providers').addEventListener('submit', (e) => {
  e.preventDefault();
  const providers = e.target.elements.providers.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const i = line.search(/[|｜]/);
      return i < 0
        ? { name: '搜尋', tpl: line }
        : { name: line.slice(0, i).trim() || '搜尋', tpl: line.slice(i + 1).trim() };
    })
    .filter((p) => p.tpl);
  store.setProviders(providers);
  render();
  toast(providers.length ? `已更新自訂搜尋網站（${providers.length} 個）` : '已清空自訂搜尋網站');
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
    state.seasonById = new Map([...state.season.items, ...(state.season.next?.items || [])].map((a) => [a.id, a]));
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

async function loadCatalog() {
  try {
    const res = await fetch('data/catalog.json', { cache: 'no-cache' });
    if (!res.ok) return;
    state.catalog = await res.json();
    state.aniByAcg = new Map(state.catalog.ani.filter((a) => a.acg).map((a) => [a.acg, a]));
    state.aniByTitle = new Map(state.catalog.ani.map((a) => [normTitle(a.t), a]));
    render();
  } catch (err) {
    console.error(err);
  }
}

const initialTab = location.hash.slice(1);
if (['season', 'towatch', 'watched'].includes(initialTab)) {
  state.tab = initialTab;
  $$('.tabs button').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === initialTab)));
}
render();
Promise.all([loadSeason(), loadArchiveIndex()]).then(loadCatalog);
store.syncNow();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') store.syncNow();
});
