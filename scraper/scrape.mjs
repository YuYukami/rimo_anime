// 主程式：抓取台灣本季新番與下一季預告 → 寫入 docs/data/season.json
// 來源：巴哈 ACG「本季新作」「未播映」+ 動畫瘋「本季新番」（台灣播出資訊），AniList（製作公司 / 播出時間 / 串流連結補充）
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchQuarterly,
  fetchUpcoming,
  fetchAcgDetail,
  fetchAniGamerNew,
  resolveAcgSnFromVideo,
  fetchAniCatalog,
  aniRefUrl,
} from './bahamut.mjs';
import {
  fetchSeason,
  searchMedia,
  buildIndex,
  matchInIndex,
  pickBest,
  seasonOf,
  prevSeason,
  nextSeason,
} from './anilist.mjs';
import { fetchPlaylists, playlistUrl } from './youtube.mjs';
import { updateArchive } from './archive.mjs';
import { buildSites } from '../docs/js/sites.js';
import { findPlaylists } from '../docs/js/match.js';
import { mapLimit, log, sleep } from './util.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/data/season.json');
const CATALOG = resolve(ROOT, 'docs/data/catalog.json');
const ARCHIVE_DIR = resolve(ROOT, 'docs/data/acg');
const DAY = 24 * 3600 * 1000;
const DETAIL_TTL = 7 * DAY; // 本季作品頁快取
const UPCOMING_TTL = 3 * DAY; // 下一季資訊變動快（代理商、首播日陸續公布），快取短一點
const CATALOG_TTL = 7 * DAY;
const CATALOG_DETAIL_PER_RUN = Number(process.env.CATALOG_DETAIL_PER_RUN) || 150;
const ANILIST_SEARCH_BUDGET = 80;
const SEASON_ZH = { WINTER: '冬', SPRING: '春', SUMMER: '夏', FALL: '秋' };
const SEASON_MONTH = { WINTER: 1, SPRING: 4, SUMMER: 7, FALL: 10 };

const seasonLabel = ({ year, season }) => `${year} 年 ${SEASON_MONTH[season]} 月（${SEASON_ZH[season]}季）新番`;

/** 季度的日期範圍（開始日往前抓 7 天，涵蓋提早首播的作品） */
function seasonRange({ year, season }) {
  const m = SEASON_MONTH[season];
  const start = new Date(Date.UTC(year, m - 1, 1) - 7 * DAY).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(year, m + 2, 0)).toISOString().slice(0, 10); // 季末最後一天
  return { start, end };
}

async function loadPrevious() {
  try {
    const prev = JSON.parse(await readFile(OUT, 'utf8'));
    const all = [...(prev.items || []), ...(prev.next?.items || [])];
    return new Map(all.map((it) => [it.acgSn, it]));
  } catch {
    return new Map();
  }
}

/** 依開播日規則挑顯示用日期 */
function pickPremiere(tw, jp) {
  return tw && (!jp || tw >= jp) ? tw : jp || tw || '';
}

function median(arr) {
  const s = [...arr].sort();
  return s[Math.floor(s.length / 2)];
}

/**
 * 抓 ACG 作品詳細頁（巴哈有限流：一次一筆；快取期限內的沿用舊資料）
 * @returns {Map<string, object>} sn → detail（含 __cachedAt；失敗且無舊資料時為 { __error }）
 */
async function getDetails(sns, previous, ttl, label) {
  const fresh = (sn) => {
    const p = previous.get(sn);
    // 舊版快取沒有分級欄位 → 重抓一次
    return p?.detail && 'ageRating' in p.detail && Date.now() - Date.parse(p.detailFetchedAt || 0) < ttl;
  };
  const toFetch = sns.filter((sn) => !fresh(sn));
  log(`ACG 詳細頁（${label}）：需抓 ${toFetch.length} 筆，沿用快取 ${sns.length - toFetch.length} 筆`);
  const fetched = await mapLimit(toFetch, 1, (sn) => fetchAcgDetail(sn), { gapMs: 1500 });
  const fetchedMap = new Map(toFetch.map((sn, i) => [sn, fetched[i]]));
  const out = new Map();
  for (const sn of sns) {
    const prev = previous.get(sn);
    const cached = prev?.detail ? { ...prev.detail, __cachedAt: prev.detailFetchedAt } : null;
    if (!fetchedMap.has(sn)) {
      out.set(sn, cached);
      continue;
    }
    const d = fetchedMap.get(sn);
    if (d.__error && cached) {
      log(`ACG ${sn} 失敗，沿用舊資料：${d.__error.message}`);
      out.set(sn, cached);
    } else {
      out.set(sn, d);
    }
  }
  return out;
}

/** 由 ACG 詳細頁 + 列表資訊組出一部動畫的基本資料 */
function makeItem(sn, d, { listInfo, ani, previous, now, extra }) {
  const { __cachedAt, ...detail } = d;
  return {
    detail,
    detailFetchedAt: __cachedAt || now,
    aniAnimeSn: ani?.animeSn || previous.get(sn)?.aniAnimeSn || '',
    id: `acg-${sn}`,
    acgSn: sn,
    acgUrl: d.acgUrl,
    title: d.title || listInfo?.title || ani?.title || '',
    titleJa: d.titleJa,
    titleEn: d.titleEn,
    cover: d.cover || listInfo?.cover || ani?.cover || '',
    genre: d.genre || listInfo?.genre || '',
    broadcast: d.broadcast,
    ageRating: d.ageRating || '',
    premiereTW: d.premiereTW,
    premiereJP: d.premiereJP || listInfo?.date || '',
    studio: d.studio,
    agency: d.agency,
    official: d.official,
    aniUrl: ani?.videoUrl || d.aniUrl,
    latestEpisode: ani?.latestEpisode || (d.aniEpisodes ? `第${d.aniEpisodes}集` : ''),
    onAniGamer: Boolean(ani || d.aniUrl),
    rating: listInfo?.rating ?? null,
    popularity: listInfo?.popularity ?? 0,
    ...extra,
  };
}

function buildItems(sns, details, ctx) {
  const items = [];
  for (const sn of sns) {
    const d = details.get(sn);
    if (!d || d.__error) {
      log(`ACG ${sn} 失敗（無舊資料，略過）：${d?.__error?.message || '無資料'}`);
      continue;
    }
    items.push(makeItem(sn, d, { ...ctx, listInfo: ctx.listBySn.get(sn), ani: ctx.aniBySn?.get(sn), extra: ctx.extraFor(sn) }));
  }
  return items;
}

/** 用 AniList、動畫瘋目錄、YouTube 播放清單補充並產生觀看網站 */
async function enrich(items, { index, catalog, aniByAcg, budget }) {
  for (const it of items) {
    if (!it.aniUrl && aniByAcg.has(it.acgSn)) {
      it.aniUrl = aniRefUrl(aniByAcg.get(it.acgSn).sn);
      it.onAniGamer = true;
    }
    let m = matchInIndex(index, it.titleJa, it.titleEn);
    if (!m && (it.titleJa || it.titleEn) && budget.left > 0) {
      budget.left--;
      try {
        m = pickBest(await searchMedia(it.titleJa || it.titleEn), it.titleJa, it.titleEn);
      } catch (err) {
        log(`AniList 搜尋失敗 ${it.title}：${err.message}`);
      }
    }
    if (m) {
      it.anilistId = m.id;
      it.anilistUrl = m.siteUrl;
      if (!it.studio) it.studio = m.studios.nodes.map((n) => n.name).join(' / ');
      if (!it.premiereJP && m.startDate?.year) {
        const { year, month, day } = m.startDate;
        it.premiereJP = [year, month, day].every(Boolean)
          ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
          : '';
      }
      it.totalEpisodes = m.episodes || null;
      it.genres = m.genres || [];
      it.format = m.format || '';
      it.nextAiring = m.nextAiringEpisode || null;
      it.coverHQ = m.coverImage?.extraLarge || m.coverImage?.large || '';
      it.anilistLinks = (m.externalLinks || []).filter((l) => l.type === 'STREAMING').map(({ site, url }) => ({ site, url }));
    }
    const youtube = findPlaylists([it.title, it.titleEn], catalog.youtube).map((p) => ({ name: p.ch, url: playlistUrl(p.id) }));
    it.sites = buildSites({ title: it.title, aniUrl: it.aniUrl, agency: it.agency, anilistLinks: it.anilistLinks, youtube });
    // 台灣有播：動畫瘋有上架、有台灣代理，或有台灣可用的串流平台
    it.taiwan = it.onAniGamer || Boolean(it.agency) || it.sites.some((s) => s.kind === 'official');
    // 顯示用開播日：台灣首播，但若早於日本首播（ACG 資料打錯年份等）就改用日本首播
    it.premiere = pickPremiere(it.premiereTW, it.premiereJP);
  }
  items.sort((a, b) => (a.premiere || '9').localeCompare(b.premiere || '9'));
}

async function updateCatalog(knownDetails) {
  let prev = { ani: [], youtube: [] };
  try {
    prev = JSON.parse(await readFile(CATALOG, 'utf8'));
  } catch {}
  const cat = { ...prev, ani: prev.ani || [], youtube: prev.youtube || [] };

  if (!cat.aniFetchedAt || Date.now() - Date.parse(cat.aniFetchedAt) > CATALOG_TTL || !cat.ani.length) {
    try {
      const ani = await fetchAniCatalog();
      // 少於舊資料一半視為抓取異常，不覆蓋
      if (ani.length >= Math.max(1, cat.ani.length / 2)) {
        cat.ani = ani;
        cat.aniFetchedAt = new Date().toISOString();
      }
    } catch (err) {
      log('動畫瘋所有動畫抓取失敗（沿用舊資料）：', err.message);
    }
  } else {
    log(`動畫瘋所有動畫：沿用快取 ${cat.ani.length} 部（${cat.aniFetchedAt.slice(0, 10)}）`);
  }

  // 舊番的製作公司 / 首播日 / 日文名：從 ACG 作品頁慢慢補齊（每次最多 CATALOG_DETAIL_PER_RUN 筆，永久快取）
  const prevBySn = new Map((prev.ani || []).map((a) => [a.sn, a]));
  for (const a of cat.ani) {
    const p = prevBySn.get(a.sn);
    if (p?.dt) Object.assign(a, { j: p.j, s: p.s, d: p.d, ag: p.ag, dt: p.dt });
    const k = knownDetails.get(a.acg);
    if (!a.dt && k) Object.assign(a, { j: k.titleJa, s: k.studio, d: pickPremiere(k.premiereTW, k.premiereJP), ag: k.agency, dt: 1 });
  }
  const pending = cat.ani.filter((a) => !a.dt && a.acg).slice(0, CATALOG_DETAIL_PER_RUN);
  if (pending.length) {
    log(`舊番資料補齊：本次 ${pending.length} 筆（尚缺 ${cat.ani.filter((a) => !a.dt && a.acg).length} 筆）`);
    for (const a of pending) {
      try {
        const d = await fetchAcgDetail(a.acg);
        Object.assign(a, { j: d.titleJa, s: d.studio, d: pickPremiere(d.premiereTW, d.premiereJP), ag: d.agency, dt: 1 });
      } catch (err) {
        log(`ACG ${a.acg} 失敗：${err.message}`);
      }
      await sleep(1500);
    }
  }

  try {
    const yt = await fetchPlaylists();
    if (yt && yt.length) {
      cat.youtube = yt;
      cat.ytFetchedAt = new Date().toISOString();
    }
  } catch (err) {
    log('YouTube 播放清單抓取失敗（沿用舊資料）：', err.message);
  }

  await mkdir(dirname(CATALOG), { recursive: true });
  await writeFile(CATALOG, JSON.stringify(cat) + '\n', 'utf8');
  log(`舊番目錄：動畫瘋 ${cat.ani.length} 部、YouTube 播放清單 ${cat.youtube.length} 個`);
  return cat;
}

async function main() {
  const previous = await loadPrevious();
  const now = new Date().toISOString();

  // 1) 巴哈 ACG 本季新作 + 動畫瘋本季新番
  const quarterly = await fetchQuarterly();
  if (!quarterly.length) throw new Error('ACG 本季新作抓不到資料，保留舊檔不覆寫');
  const quarterlySet = new Set(quarterly.map((q) => q.acgSn));

  let aniNew = [];
  try {
    aniNew = await fetchAniGamerNew();
  } catch (err) {
    log('動畫瘋首頁抓取失敗（略過）：', err.message);
  }

  // 動畫瘋上有、但不在 ACG 本季清單的（跨季續播等），從影片頁找 ACG 編號
  // （對應關係會記在 season.json，之後只需查新出現的）
  const knownAni = new Map([...previous.values()].filter((p) => p.aniAnimeSn).map((p) => [p.aniAnimeSn, p.acgSn]));
  const aniBySn = new Map();
  const resolved = await mapLimit(
    aniNew,
    1,
    async (a) => {
      let sn = knownAni.get(a.animeSn);
      if (!sn) {
        sn = await resolveAcgSnFromVideo(a.videoUrl);
        await sleep(800);
      }
      return sn ? { ...a, acgSn: sn } : null;
    },
    { gapMs: 0 }
  );
  for (const r of resolved) if (r && !r.__error) aniBySn.set(r.acgSn, r);
  log(`動畫瘋對應到 ACG 編號：${aniBySn.size} / ${aniNew.length}`);

  const curSns = [...new Set([...quarterlySet, ...aniBySn.keys()])];

  // 2) 本季作品詳細頁
  const curDetails = await getDetails(curSns, previous, DETAIL_TTL, '本季');
  const items = buildItems(curSns, curDetails, {
    listBySn: new Map(quarterly.map((q) => [q.acgSn, q])),
    aniBySn,
    previous,
    now,
    extraFor: (sn) => ({ inQuarterly: quarterlySet.has(sn) }),
  });

  // 以 ACG 本季新作的首播日中位數判斷季度
  const dates = items.filter((it) => it.inQuarterly).map((it) => it.premiereJP || it.premiereTW).filter(Boolean);
  const cur = seasonOf((dates.length && median(dates)) || now.slice(0, 10));
  const nxt = nextSeason(cur);

  // 3) 下一季預告：ACG「未播映」中首播日落在下一季範圍內的作品
  let nextItems = [];
  try {
    const range = seasonRange(nxt);
    const curSet = new Set(curSns);
    const upcoming = (await fetchUpcoming({ until: range.end })).filter(
      (u) => !curSet.has(u.acgSn) && u.date && u.date >= range.start && u.date <= range.end
    );
    log(`下一季（${seasonLabel(nxt)}）：${upcoming.length} 部`);
    const nextSns = upcoming.map((u) => u.acgSn);
    const nextDetails = await getDetails(nextSns, previous, UPCOMING_TTL, '下一季');
    nextItems = buildItems(nextSns, nextDetails, {
      listBySn: new Map(upcoming.map((u) => [u.acgSn, u])),
      previous,
      now,
      extraFor: () => ({ inQuarterly: true, upcoming: true }),
    });
  } catch (err) {
    log('下一季預告抓取失敗（沿用舊資料）：', err.message);
    nextItems = [...previous.values()].filter((p) => p.upcoming);
  }

  // 4) AniList 季度清單（本季、上一季、下一季）
  let index = new Map();
  try {
    const list = [];
    for (const s of [cur, prevSeason(cur), nxt]) list.push(...(await fetchSeason(s.season, s.year)));
    index = buildIndex(list);
  } catch (err) {
    log('AniList 季度清單失敗（略過）：', err.message);
  }

  // 5) 舊番目錄：動畫瘋所有動畫（每 7 天全抓一次）+ YouTube 官方頻道播放清單（每次）
  const catalog = await updateCatalog(new Map([...items, ...nextItems].map((it) => [it.acgSn, it])));
  const aniByAcg = new Map(catalog.ani.filter((a) => a.acg).map((a) => [a.acg, a]));

  // 6) 補充資料、產生觀看網站
  const budget = { left: ANILIST_SEARCH_BUDGET };
  await enrich(items, { index, catalog, aniByAcg, budget });
  await enrich(nextItems, { index, catalog, aniByAcg, budget });
  const all = [...items, ...nextItems];
  log(`AniList 對應：${all.filter((i) => i.anilistId).length} / ${all.length}（額外搜尋 ${ANILIST_SEARCH_BUDGET - budget.left} 次）`);

  const out = {
    generatedAt: now,
    season: { year: cur.year, season: cur.season, label: seasonLabel(cur) },
    sources: ['巴哈姆特 ACG 資料庫', '巴哈姆特動畫瘋', 'AniList'],
    items,
    next: { year: nxt.year, season: nxt.season, label: seasonLabel(nxt), items: nextItems },
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n', 'utf8');
  // 7) 往期資料庫（巴哈「已播映」全部作品，包含台灣沒代理的）
  try {
    const known = new Map();
    for (const a of catalog.ani) if (a.acg && a.dt) known.set(a.acg, { agency: a.ag, studio: a.s });
    for (const it of all) known.set(it.acgSn, { agency: it.agency, studio: it.studio });
    await updateArchive(ARCHIVE_DIR, { knownDetails: known });
  } catch (err) {
    log('往期資料庫更新失敗（略過）：', err.message);
  }

  log(`完成：本季 ${items.length} 部（台灣有播 ${items.filter((i) => i.taiwan).length} 部）、下一季 ${nextItems.length} 部 → ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
