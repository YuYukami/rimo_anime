// 主程式：抓取台灣本季新番 → 寫入 docs/data/season.json
// 來源：巴哈 ACG「本季新作」+ 動畫瘋「本季新番」（台灣播出資訊），AniList（製作公司 / 播出時間 / 串流連結補充）
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchQuarterly,
  fetchAcgDetail,
  fetchAniGamerNew,
  resolveAcgSnFromVideo,
  fetchAniCatalog,
  aniRefUrl,
} from './bahamut.mjs';
import { fetchSeason, searchMedia, buildIndex, matchInIndex, pickBest, seasonOf, prevSeason } from './anilist.mjs';
import { fetchPlaylists, playlistUrl } from './youtube.mjs';
import { buildSites } from '../docs/js/sites.js';
import { findPlaylists } from '../docs/js/match.js';
import { mapLimit, log, sleep } from './util.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'docs/data/season.json');
const CATALOG = resolve(ROOT, 'docs/data/catalog.json');
const DETAIL_TTL = 7 * 24 * 3600 * 1000;
const CATALOG_TTL = 7 * 24 * 3600 * 1000;
const CATALOG_DETAIL_PER_RUN = Number(process.env.CATALOG_DETAIL_PER_RUN) || 150;
const SEASON_ZH = { WINTER: '冬', SPRING: '春', SUMMER: '夏', FALL: '秋' };

async function loadPrevious() {
  try {
    const prev = JSON.parse(await readFile(OUT, 'utf8'));
    return new Map(prev.items.map((it) => [it.acgSn, it]));
  } catch {
    return new Map();
  }
}

/** 依開播日規則挑顯示用日期 */
function pickPremiere(tw, jp) {
  return tw && (!jp || tw >= jp) ? tw : jp || tw || '';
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

function median(arr) {
  const s = [...arr].sort();
  return s[Math.floor(s.length / 2)];
}

async function main() {
  const previous = await loadPrevious();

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

  const allSns = [...new Set([...quarterlySet, ...aniBySn.keys()])];

  // 2) ACG 詳細頁（巴哈有限流：一次一筆；7 天內抓過的沿用快取）
  const fresh = (sn) => {
    const p = previous.get(sn);
    return p?.detail && Date.now() - Date.parse(p.detailFetchedAt || 0) < DETAIL_TTL;
  };
  const toFetch = allSns.filter((sn) => !fresh(sn));
  log(`ACG 詳細頁：需抓 ${toFetch.length} 筆，沿用快取 ${allSns.length - toFetch.length} 筆`);
  const fetched = await mapLimit(toFetch, 1, (sn) => fetchAcgDetail(sn), { gapMs: 1500 });
  const fetchedMap = new Map(toFetch.map((sn, i) => [sn, fetched[i]]));
  const now = new Date().toISOString();
  const details = allSns.map((sn) => {
    if (!fetchedMap.has(sn)) return { ...previous.get(sn).detail, __cachedAt: previous.get(sn).detailFetchedAt };
    const d = fetchedMap.get(sn);
    // 抓取失敗時，退回舊資料
    if (d.__error && previous.get(sn)?.detail) {
      log(`ACG ${sn} 失敗，沿用舊資料：${d.__error.message}`);
      return { ...previous.get(sn).detail, __cachedAt: previous.get(sn).detailFetchedAt };
    }
    return d;
  });

  const items = [];
  allSns.forEach((sn, i) => {
    const d = details[i];
    const q = quarterly.find((x) => x.acgSn === sn);
    const ani = aniBySn.get(sn);
    if (d.__error) {
      log(`ACG ${sn} 失敗（無舊資料，略過）：${d.__error.message}`);
      return;
    }
    const { __cachedAt, ...detail } = d;
    items.push({
      detail,
      detailFetchedAt: __cachedAt || now,
      aniAnimeSn: ani?.animeSn || previous.get(sn)?.aniAnimeSn || '',
      id: `acg-${sn}`,
      acgSn: sn,
      acgUrl: d.acgUrl,
      title: d.title || q?.title || ani?.title || '',
      titleJa: d.titleJa,
      titleEn: d.titleEn,
      cover: d.cover || q?.cover || ani?.cover || '',
      genre: d.genre || q?.genre || '',
      broadcast: d.broadcast,
      premiereTW: d.premiereTW,
      premiereJP: d.premiereJP || q?.date || '',
      studio: d.studio,
      agency: d.agency,
      official: d.official,
      aniUrl: ani?.videoUrl || d.aniUrl,
      latestEpisode: ani?.latestEpisode || (d.aniEpisodes ? `第${d.aniEpisodes}集` : ''),
      onAniGamer: Boolean(ani || d.aniUrl),
      inQuarterly: quarterlySet.has(sn),
      rating: q?.rating ?? null,
      popularity: q?.popularity ?? 0,
    });
  });

  // 3) AniList 補充
  // 以 ACG 本季新作的首播日中位數判斷季度
  const dates = items.filter((it) => it.inQuarterly).map((it) => it.premiereJP || it.premiereTW).filter(Boolean);
  const cur = seasonOf((dates.length && median(dates)) || new Date().toISOString().slice(0, 10));
  let index = new Map();
  try {
    const list = [...(await fetchSeason(cur.season, cur.year))];
    const prev = prevSeason(cur);
    list.push(...(await fetchSeason(prev.season, prev.year)));
    index = buildIndex(list);
  } catch (err) {
    log('AniList 季度清單失敗（略過）：', err.message);
  }

  // 3.5) 舊番目錄：動畫瘋所有動畫（每 7 天全抓一次）+ YouTube 官方頻道播放清單（每次）
  const catalog = await updateCatalog(new Map(items.map((it) => [it.acgSn, it])));
  const aniByAcg = new Map(catalog.ani.filter((a) => a.acg).map((a) => [a.acg, a]));

  let searched = 0;
  for (const it of items) {
    if (!it.aniUrl && aniByAcg.has(it.acgSn)) {
      it.aniUrl = aniRefUrl(aniByAcg.get(it.acgSn).sn);
      it.onAniGamer = true;
    }
    let m = matchInIndex(index, it.titleJa, it.titleEn);
    if (!m && (it.titleJa || it.titleEn) && searched < 60) {
      searched++;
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
      it.nextAiring = m.nextAiringEpisode || null;
      it.coverHQ = m.coverImage?.extraLarge || m.coverImage?.large || '';
      it.anilistLinks = (m.externalLinks || []).filter((l) => l.type === 'STREAMING').map(({ site, url }) => ({ site, url }));
    }
    const youtube = findPlaylists([it.title, it.titleEn], catalog.youtube).map((p) => ({ name: p.ch, url: playlistUrl(p.id) }));
    it.sites = buildSites({ title: it.title, aniUrl: it.aniUrl, agency: it.agency, anilistLinks: it.anilistLinks, youtube });
    // 台灣有播：動畫瘋有上架、有台灣代理，或有台灣可用的串流平台
    it.taiwan = it.onAniGamer || Boolean(it.agency) || it.sites.some((s) => s.kind === 'official');
  }
  log(`AniList 對應：${items.filter((i) => i.anilistId).length} / ${items.length}（額外搜尋 ${searched} 次）`);

  for (const it of items) {
    // 顯示用開播日：台灣首播，但若早於日本首播（ACG 資料打錯年份等）就改用日本首播
    it.premiere = pickPremiere(it.premiereTW, it.premiereJP);
  }
  items.sort((a, b) => (a.premiere || '9').localeCompare(b.premiere || '9'));

  const out = {
    generatedAt: new Date().toISOString(),
    season: { year: cur.year, season: cur.season, label: `${cur.year} 年 ${cur.month} 月（${SEASON_ZH[cur.season]}季）新番` },
    sources: ['巴哈姆特 ACG 資料庫', '巴哈姆特動畫瘋', 'AniList'],
    items,
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n', 'utf8');
  log(`完成：${items.length} 部（台灣有播 ${items.filter((i) => i.taiwan).length} 部）→ ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
