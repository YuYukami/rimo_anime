// AniList GraphQL：補充製作公司、播出時間、串流平台連結、高畫質封面
import { sleep, normTitle, log } from './util.mjs';

const ENDPOINT = 'https://graphql.anilist.co';

const MEDIA_FIELDS = `
  id siteUrl format status episodes genres
  title { native romaji english }
  synonyms
  startDate { year month day }
  coverImage { large extraLarge }
  studios(isMain: true) { nodes { name } }
  externalLinks { site url type }
  nextAiringEpisode { airingAt episode }
`;

let lastCall = 0;
async function gql(query, variables) {
  for (let attempt = 0; attempt < 5; attempt++) {
    // AniList 速限約每分鐘 30 次，保守間隔 2.2 秒
    const wait = lastCall + 2200 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after')) || 60;
      log(`AniList 速限，等待 ${retry} 秒`);
      await sleep(retry * 1000);
      continue;
    }
    const json = await res.json();
    if (json.errors) throw new Error('AniList: ' + JSON.stringify(json.errors).slice(0, 300));
    return json.data;
  }
  throw new Error('AniList: 重試次數用盡');
}

export function seasonOf(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const season = m <= 3 ? 'WINTER' : m <= 6 ? 'SPRING' : m <= 9 ? 'SUMMER' : 'FALL';
  return { year: y, season, month: [1, 4, 7, 10][Math.floor((m - 1) / 3)] };
}

export function nextSeason({ year, season }) {
  const order = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
  const i = order.indexOf(season);
  return i === 3 ? { year: year + 1, season: 'WINTER' } : { year, season: order[i + 1] };
}

export function prevSeason({ year, season }) {
  const order = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
  const i = order.indexOf(season);
  return i === 0 ? { year: year - 1, season: 'FALL' } : { year, season: order[i - 1] };
}

/** 抓整季動畫清單 */
export async function fetchSeason(season, year) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const data = await gql(
      `query($s: MediaSeason, $y: Int, $p: Int) {
        Page(page: $p, perPage: 50) {
          pageInfo { hasNextPage }
          media(season: $s, seasonYear: $y, type: ANIME, isAdult: false) { ${MEDIA_FIELDS} }
        }
      }`,
      { s: season, y: year, p: page }
    );
    all.push(...data.Page.media);
    if (!data.Page.pageInfo.hasNextPage) break;
  }
  log(`AniList ${year} ${season}：${all.length} 部`);
  return all;
}

/** 以標題搜尋單一作品 */
export async function searchMedia(title) {
  const data = await gql(
    `query($q: String) { Page(perPage: 8) { media(search: $q, type: ANIME, isAdult: false, sort: SEARCH_MATCH) { ${MEDIA_FIELDS} } } }`,
    { q: title }
  );
  return data.Page.media;
}

function keysOf(m) {
  return [m.title.native, m.title.romaji, m.title.english, ...(m.synonyms || [])].map(normTitle).filter(Boolean);
}

/** 建立「正規化標題 → media」索引 */
export function buildIndex(mediaList) {
  const idx = new Map();
  for (const m of mediaList) for (const k of keysOf(m)) if (!idx.has(k)) idx.set(k, m);
  return idx;
}

export function matchInIndex(idx, ...titles) {
  for (const t of titles) {
    const k = normTitle(t);
    if (k && idx.has(k)) return idx.get(k);
  }
  return null;
}

/** 從搜尋結果挑最像的一筆（完全相同或高度包含才算） */
export function pickBest(results, ...titles) {
  const wants = titles.map(normTitle).filter((k) => k.length >= 2);
  for (const m of results) {
    const keys = keysOf(m);
    if (keys.some((k) => wants.includes(k))) return m;
  }
  for (const m of results) {
    const keys = keysOf(m);
    const ok = keys.some((k) =>
      wants.some((w) => {
        const [a, b] = k.length > w.length ? [k, w] : [w, k];
        return b.length >= 4 && a.includes(b) && b.length / a.length >= 0.6;
      })
    );
    if (ok) return m;
  }
  return null;
}
