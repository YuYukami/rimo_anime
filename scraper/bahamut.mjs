// 巴哈姆特爬蟲：ACG 資料庫「本季新作」、作品詳細頁、動畫瘋首頁「本季新番」
import * as cheerio from 'cheerio';
import { fetchText, absUrl, log, sleep } from './util.mjs';

const ACG = 'https://acg.gamer.com.tw/';
const ANI = 'https://ani.gamer.com.tw/';

/** 解析 ACG 作品列表頁（「本季新作」與「未播映」版面相同） */
function parseAcgList(html) {
  const $ = cheerio.load(html);
  const items = [];
  $('.ACG-mainbox1').each((_, box) => {
    const $b = $(box);
    const link = $b.find('h1.ACG-maintitle a[href*="acgDetail.php"]').first();
    const sn = (link.attr('href') || '').match(/s=(\d+)/)?.[1];
    if (!sn) return;
    const meta = $b.find('.ACG-mainbox2 > ul').first().find('li').first().text().trim();
    const [genre, date] = meta.split('/').map((s) => s.trim());
    // 封面 alt 依序是「中文名,日文名,英文名」（英文名本身可能含逗號）
    const names = ($b.find('.ACG-mainbox2B img').attr('alt') || '').split(',');
    items.push({
      acgSn: sn,
      titleJa: (names[1] || '').trim(),
      titleEn: names.slice(2).join(',').trim(),
      title: link.text().trim(),
      genre: genre || '',
      date: /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : '',
      // 列表頁是小縮圖（/S/，127×180），換成同一張的大圖（/B/，226×320）
      cover: absUrl($b.find('.ACG-mainbox2B img').attr('src'), ACG).replace('/S/ACG/', '/B/ACG/'),
      rating: parseFloat($b.find('.ACG-mainboxpoint span').text()) || null,
      popularity: parseInt($b.find('.ACG-mainplay span').text(), 10) || 0,
    });
  });
  return { items, hasNext: Boolean($('#BH-pagebtn a.next').attr('href')) };
}

/** ACG「本季新作」列表（自動翻頁），回傳 [{ acgSn, title, genre, date, cover, rating, popularity }] */
export async function fetchQuarterly({ maxPages = 15 } = {}) {
  const out = new Map();
  for (let page = 1; page <= maxPages; page++) {
    const { items, hasNext } = parseAcgList(await fetchText(`${ACG}quarterly.php?page=${page}&d=0`));
    let added = 0;
    for (const it of items) if (!out.has(it.acgSn)) (out.set(it.acgSn, it), added++);
    log(`ACG 本季新作 第 ${page} 頁：${added} 部`);
    if (!added || !hasNext) break;
  }
  return [...out.values()];
}

/** ACG「已播映」列表的某一頁（依首播日由新到舊，包含台灣沒代理的作品），回傳 { items, lastPage } */
export async function fetchAiredPage(page) {
  const html = await fetchText(`${ACG}index.php?page=${page}&p=ANIME&t=1`);
  const { items } = parseAcgList(html);
  const nums = [...html.matchAll(/page=(\d+)&p=ANIME&t=1/gi)].map((m) => Number(m[1]));
  return { items, lastPage: nums.length ? Math.max(...nums) : page };
}

/**
 * ACG「未播映」列表（依首播日由近到遠排序），抓到首播日超過 until 為止。
 * @param {{ until: string, maxPages?: number }} opts until 為 YYYY-MM-DD
 */
export async function fetchUpcoming({ until, maxPages = 30 }) {
  const out = new Map();
  for (let page = 1; page <= maxPages; page++) {
    const { items, hasNext } = parseAcgList(await fetchText(`${ACG}index.php?page=${page}&p=ANIME&t=2`));
    for (const it of items) if (!out.has(it.acgSn)) out.set(it.acgSn, it);
    const dates = items.map((it) => it.date).filter(Boolean).sort();
    log(`ACG 未播映 第 ${page} 頁：${items.length} 部（${dates[0] || '?'} ～ ${dates.at(-1) || '?'}）`);
    if (!items.length || !hasNext || (dates.length && dates[0] > until)) break;
    await sleep(1500);
  }
  return [...out.values()];
}

function liValue($, $li) {
  const links = $li.find('a');
  if (links.length) {
    return links
      .map((_, a) => $(a).text().trim())
      .get()
      .filter(Boolean)
      .join(' / ');
  }
  return $li.text().split(/[：:]/).slice(1).join('：').trim();
}

/** ACG 作品詳細頁：中日英名、首播日、製作廠商、台灣代理、官網、動畫瘋連結 */
export async function fetchAcgDetail(sn) {
  const url = `${ACG}acgDetail.php?s=${sn}`;
  const $ = cheerio.load(await fetchText(url));
  const info = {};
  $('.ACG-box1listA li, .ACG-box1listB li').each((_, li) => {
    const $li = $(li);
    const key = $li.text().split(/[：:]/)[0].trim();
    if (!key) return;
    if (key === '官方網站') {
      const href = $li.find('a').attr('href') || '';
      const redir = href.match(/[?&]url=([^&]+)/)?.[1];
      info[key] = redir ? decodeURIComponent(redir) : $li.find('a').text().trim();
    } else {
      info[key] = liValue($, $li);
    }
  });
  const $info = $('.ACG-info-container');
  const h2 = $info.find('h2').map((_, el) => $(el).text().trim()).get();
  const aniLinks = $('.seasonACG a[href*="animeVideo.php"]')
    .map((_, a) => absUrl($(a).attr('href'), ANI))
    .get();
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return {
    acgSn: String(sn),
    acgUrl: url,
    title: $info.find('h1').first().text().trim(),
    titleJa: h2[0] || '',
    titleEn: h2[1] || '',
    cover: absUrl($('#ACG-box1pic img').attr('src'), ACG),
    genre: info['作品類型'] || '',
    broadcast: info['播映方式'] || '',
    ageRating: info['作品分級'] || '',
    premiereJP: date(info['當地首播']),
    premiereTW: date(info['台灣首播']),
    episodes: info['播出集數'] || '',
    studio: info['製作廠商'] || '',
    agency: info['台灣代理'] || '',
    official: info['官方網站'] || '',
    aniUrl: aniLinks[0] || '',
    aniEpisodes: aniLinks.length,
  };
}

/** 動畫瘋首頁「本季新番」卡片 */
export async function fetchAniGamerNew() {
  const $ = cheerio.load(await fetchText(ANI));
  const out = new Map();
  $('.newanime-date-area').each((_, el) => {
    const $el = $(el);
    const animeSn = $el.attr('data-animesn');
    const $a = $el.find('a.anime-card-block').first();
    const href = $a.attr('href');
    if (!animeSn || !href || out.has(animeSn)) return;
    out.set(animeSn, {
      animeSn,
      videoUrl: absUrl(href, ANI),
      title: $el.find('.anime-name').first().text().trim(),
      cover: $el.find('.anime-blocker img').attr('data-src') || '',
      latestEpisode: $el.find('.anime-episode p').first().text().trim(),
      time: $el.find('.anime-hours').first().text().trim(),
    });
  });
  log(`動畫瘋本季新番：${out.size} 部`);
  return [...out.values()];
}

/**
 * 動畫瘋「所有動畫」清單（約 70 頁、2000 部），用於舊番搜尋。
 * @returns {Promise<{t:string,sn:string,acg:string,y:string,n:string,c:string}[]>}
 */
export async function fetchAniCatalog({ maxPages = 200, onlyPages } = {}) {
  const out = new Map();
  let last = onlyPages || maxPages;
  for (let page = 1; page <= last; page++) {
    const html = await fetchText(`${ANI}animeList.php?page=${page}&tags=全部&category=全部&target=全部&sort=1`);
    const $ = cheerio.load(html);
    if (page === 1 && !onlyPages) {
      const nums = $('.page_number a').map((_, a) => Number($(a).text())).get().filter(Boolean);
      last = Math.min(maxPages, Math.max(1, ...nums));
    }
    let added = 0;
    $('a.theme-list-main').each((_, a) => {
      const $a = $(a);
      const sn = ($a.attr('href') || '').match(/sn=(\d+)/)?.[1];
      if (!sn || out.has(sn)) return;
      const cover = $a.find('img.theme-img').attr('data-src') || '';
      out.set(sn, {
        t: $a.find('.theme-name').text().trim(),
        sn,
        acg: cover.match(/\/0*(\d+)\.JPG$/i)?.[1] || '',
        y: $a.find('.theme-time').text().replace(/^年份：/, '').trim(),
        n: $a.find('.theme-number').text().trim(),
        c: cover,
      });
      added++;
    });
    if (page % 10 === 0 || page === last) log(`動畫瘋所有動畫 第 ${page}/${last} 頁，累計 ${out.size} 部`);
    if (!added) break;
    await sleep(1500);
  }
  return [...out.values()];
}

export const aniRefUrl = (sn) => `${ANI}animeRef.php?sn=${sn}`;

/** 從動畫瘋影片頁找出對應的 ACG 作品編號 */
export async function resolveAcgSnFromVideo(videoUrl) {
  const html = await fetchText(videoUrl);
  return html.match(/acgDetail\.php\?s=(\d+)/)?.[1] || null;
}
