// 往期動畫資料庫：巴哈 ACG「已播映」列表（包含台灣沒代理的作品）
// 依年份存成 docs/data/acg/<年>.json，另有 index.json 記錄各季數量與抓取進度。
// 列表依首播日由新到舊，每次：重抓最前面幾頁（新播出的作品），再從上次停下的頁數往回多抓一段。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fetchAiredPage, fetchAcgDetail } from './bahamut.mjs';
import { fetchSeason, buildIndex, matchInIndex } from './anilist.mjs';
import { log, sleep } from './util.mjs';

const REFRESH_PAGES = 3;
const BACKFILL_PAGES = Number(process.env.ARCHIVE_PAGES_PER_RUN) || 50;
const DETAIL_PER_RUN = Number(process.env.ARCHIVE_DETAIL_PER_RUN) || 100;
const ANILIST_SEASONS_PER_RUN = Number(process.env.ARCHIVE_ANILIST_PER_RUN) || 8;
const SEASON_ORDER = { WINTER: 0, SPRING: 1, SUMMER: 2, FALL: 3 };

const monthToSeason = (m) => (m <= 3 ? 'WINTER' : m <= 6 ? 'SPRING' : m <= 9 ? 'SUMMER' : 'FALL');

async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * @param {string} dir docs/data/acg
 * @param {{ knownDetails: Map<string, {agency?:string, studio?:string}> }} opts
 *   knownDetails：其他地方已經抓過詳細頁的作品（本季、動畫瘋目錄），不用重抓
 */
export async function updateArchive(dir, { knownDetails }) {
  await mkdir(dir, { recursive: true });
  const indexPath = resolve(dir, 'index.json');
  const index = await readJson(indexPath, { nextPage: 1, complete: false });

  // 載入所有年份檔
  const years = new Map(); // year → Map(sn → item)
  for (const y of Object.keys(index.years || {})) {
    const f = await readJson(resolve(dir, `${y}.json`), { items: [] });
    years.set(y, new Map(f.items.map((it) => [it.s, it])));
  }
  const touched = new Set();
  const put = (it) => {
    const y = it.date.slice(0, 4);
    if (!years.has(y)) years.set(y, new Map());
    const m = years.get(y);
    const prev = m.get(it.acgSn);
    m.set(it.acgSn, {
      ...prev,
      s: it.acgSn,
      t: it.title,
      j: it.titleJa,
      e: it.titleEn,
      g: it.genre,
      d: it.date,
      c: it.cover,
    });
    touched.add(y);
  };

  // 1) 最前面幾頁：新播出的作品
  let lastPage = index.totalPages || 1;
  const pages = [];
  for (let p = 1; p <= REFRESH_PAGES; p++) pages.push(p);
  // 2) 往回補：從上次停下的頁數繼續
  if (!index.complete) {
    const start = Math.max(index.nextPage || 1, REFRESH_PAGES + 1);
    for (let p = start; p < start + BACKFILL_PAGES; p++) pages.push(p);
  }
  let fetched = 0;
  let nextPage = index.nextPage || 1;
  for (const p of pages) {
    if (p > lastPage && fetched) break;
    try {
      const { items, lastPage: lp } = await fetchAiredPage(p);
      lastPage = Math.max(lastPage, lp);
      for (const it of items) if (/^\d{4}-\d{2}-\d{2}$/.test(it.date)) put(it);
      fetched++;
      if (p > REFRESH_PAGES) nextPage = p + 1;
      if (!items.length && p > REFRESH_PAGES) {
        nextPage = lastPage + 1;
        break;
      }
    } catch (err) {
      log(`ACG 已播映 第 ${p} 頁失敗：${err.message}`);
      break; // 下次從這頁繼續
    }
    await sleep(1500);
  }
  const complete = nextPage > lastPage;
  log(`往期資料庫：本次抓 ${fetched} 頁，進度 ${Math.min(nextPage - 1, lastPage)} / ${lastPage} 頁${complete ? '（已完整）' : ''}`);

  // 3) 補代理商 / 製作公司：由新到舊，每次最多 DETAIL_PER_RUN 筆（其他地方抓過的直接沿用）
  const all = [...years.values()].flatMap((m) => [...m.values()]).sort((a, b) => b.d.localeCompare(a.d));
  for (const it of all) {
    if (it.dt) continue;
    const k = knownDetails.get(it.s);
    if (k) {
      Object.assign(it, { ag: k.agency || '', st: k.studio || '', dt: 1 });
      touched.add(it.d.slice(0, 4));
    }
  }
  // 沒有分級（rt）的也要抓作品頁：分級、播映方式只有作品頁才有
  const pending = all.filter((it) => !it.dt || it.rt === undefined).slice(0, DETAIL_PER_RUN);
  for (const it of pending) {
    try {
      const d = await fetchAcgDetail(it.s);
      Object.assign(it, {
        ag: d.agency || '',
        st: d.studio || it.st || '',
        rt: d.ageRating || '',
        bc: d.broadcast || '',
        dt: 1,
      });
      touched.add(it.d.slice(0, 4));
    } catch (err) {
      log(`ACG ${it.s} 詳細頁失敗：${err.message}`);
    }
    await sleep(1500);
  }
  const missing = all.filter((it) => !it.dt).length;
  const noRating = all.filter((it) => it.rt === undefined).length;
  log(`往期資料庫：作品頁本次補 ${pending.length} 筆，代理商尚缺 ${missing} 筆、分級尚缺 ${noRating} 筆`);

  // 3.5) AniList：逐季比對日文 / 英文名，補製作公司與串流連結（Netflix 等）
  //      已比對過的季度記在 index.anilistDone；最近兩季每次都重做（新作品會陸續加入）
  const keyOf = (it) => `${it.d.slice(0, 4)}-${monthToSeason(Number(it.d.slice(5, 7)))}`;
  const bySeason = new Map();
  for (const it of all) {
    const k = keyOf(it);
    if (!bySeason.has(k)) bySeason.set(k, []);
    bySeason.get(k).push(it);
  }
  const keys = [...bySeason.keys()].sort((a, b) => {
    const [ya, sa] = a.split('-');
    const [yb, sb] = b.split('-');
    return yb - ya || SEASON_ORDER[sb] - SEASON_ORDER[sa];
  });
  const done = new Set(index.anilistDone2 || []);
  const todo = [...keys.slice(0, 2), ...keys.slice(2).filter((k) => !done.has(k))].slice(0, ANILIST_SEASONS_PER_RUN);
  for (const k of todo) {
    const [year, season] = k.split('-');
    try {
      const idx = buildIndex(await fetchSeason(season, Number(year)));
      let hit = 0;
      for (const it of bySeason.get(k)) {
        const m = matchInIndex(idx, it.j, it.e);
        if (!m) continue;
        hit++;
        if (!it.st) it.st = m.studios.nodes.map((n) => n.name).join(' / ');
        it.au = m.siteUrl;
        if (m.genres?.length) it.gn = m.genres;
        if (m.format) it.fm = m.format;
        const links = (m.externalLinks || []).filter((l) => l.type === 'STREAMING').map(({ site, url }) => ({ site, url }));
        if (links.length) it.l = links;
        else delete it.l;
        touched.add(year);
      }
      done.add(k);
      log(`往期資料庫：AniList ${k} 對應 ${hit} / ${bySeason.get(k).length}`);
    } catch (err) {
      log(`往期資料庫：AniList ${k} 失敗：${err.message}`);
    }
  }

  // 4) 寫檔（只寫有變動的年份）＋ 索引
  for (const y of touched) {
    const items = [...years.get(y).values()].sort((a, b) => b.d.localeCompare(a.d));
    await writeFile(resolve(dir, `${y}.json`), JSON.stringify({ year: y, items }) + '\n', 'utf8');
  }
  const seasons = {};
  const yearCounts = {};
  for (const [y, m] of years) {
    yearCounts[y] = m.size;
    for (const it of m.values()) {
      const k = `${y}-${monthToSeason(Number(it.d.slice(5, 7)))}`;
      seasons[k] = (seasons[k] || 0) + 1;
    }
  }
  const out = {
    updatedAt: new Date().toISOString(),
    nextPage,
    totalPages: lastPage,
    complete,
    oldest: all.at(-1)?.d || '',
    detailMissing: missing,
    anilistDone2: [...done],
    years: yearCounts,
    seasons,
  };
  await writeFile(indexPath, JSON.stringify(out, null, 1) + '\n', 'utf8');
  log(`往期資料庫：共 ${all.length} 部，最早到 ${out.oldest}`);
}
