// 觀看網站對照：爬蟲（Node）與網頁前端共用這個檔案。
// 依「動畫瘋連結」「台灣代理商」「AniList 串流連結」組出每部動畫的觀看網站清單。

const yt = (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;

/** 台灣代理商 → 官方播放管道（以搜尋連結呈現，避免連結失效） */
const AGENCY_RULES = [
  { match: /木棉花|muse/i, name: '木棉花 YouTube', url: (t) => yt(`木棉花 ${t}`) },
  { match: /羚邦|ani-?one/i, name: 'Ani-One YouTube', url: (t) => yt(`Ani-One ${t}`) },
  { match: /曼迪|mighty/i, name: '曼迪傳播 YouTube', url: (t) => yt(`曼迪 ${t}`) },
  { match: /netflix|網飛/i, name: 'Netflix', url: (t) => `https://www.netflix.com/search?q=${encodeURIComponent(t)}` },
  { match: /disney|迪士尼/i, name: 'Disney+', url: (t) => `https://www.disneyplus.com/search?q=${encodeURIComponent(t)}` },
  { match: /bilibili|嗶哩|b站/i, name: 'bilibili', url: (t) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(t)}` },
  { match: /kktv/i, name: 'KKTV', url: (t) => `https://www.kktv.me/search?q=${encodeURIComponent(t)}` },
  { match: /friday|遠傳/i, name: 'friDay影音', url: (t) => `https://video.friday.tw/search?keyword=${encodeURIComponent(t)}` },
  { match: /line ?tv/i, name: 'LINE TV', url: (t) => `https://www.linetv.tw/search?q=${encodeURIComponent(t)}` },
  { match: /catchplay/i, name: 'CATCHPLAY+', url: (t) => `https://www.catchplay.com/tw/search?keyword=${encodeURIComponent(t)}` },
  { match: /巴哈|動畫瘋/i, name: '巴哈姆特動畫瘋', url: (t) => `https://ani.gamer.com.tw/search.php?keyword=${encodeURIComponent(t)}` },
];

/** AniList 串流平台中，台灣可用的（其餘如 Crunchyroll、HIDIVE 台灣看不到，略過） */
const TW_STREAMING = [
  [/netflix/i, 'Netflix'],
  [/disney/i, 'Disney+'],
  [/bilibili/i, 'bilibili'],
  [/muse/i, '木棉花 YouTube'],
  [/ani-?one/i, 'Ani-One YouTube'],
  [/amazon|prime video/i, 'Prime Video'],
  [/iqiyi/i, '愛奇藝'],
  [/bahamut|gamer/i, '巴哈姆特動畫瘋'],
  [/kktv/i, 'KKTV'],
  [/line ?tv/i, 'LINE TV'],
  [/catchplay/i, 'CATCHPLAY+'],
  [/youtube/i, 'YouTube'],
];

/**
 * @param {{ title: string, aniUrl?: string, agency?: string, anilistLinks?: {site:string,url:string,type?:string}[], youtube?: {name:string,url:string}[] }} a
 * @returns {{ name: string, url: string, kind: 'official'|'search' }[]}
 */
export function buildSites(a) {
  const sites = [];
  const seen = new Set();
  const add = (name, url, kind) => {
    if (!url || seen.has(name)) return;
    seen.add(name);
    sites.push({ name, url, kind });
  };

  if (a.aniUrl) add('巴哈姆特動畫瘋', a.aniUrl, 'official');
  // 官方 YouTube 頻道的播放清單（直接連結，優先於代理商搜尋連結）
  for (const y of a.youtube || []) add(y.name, y.url, 'official');

  for (const l of a.anilistLinks || []) {
    if (l.type && l.type !== 'STREAMING') continue;
    const hit = TW_STREAMING.find(([re]) => re.test(l.site));
    if (hit) add(hit[1], l.url, 'official');
  }

  const agency = a.agency || '';
  for (const rule of AGENCY_RULES) {
    if (rule.match.test(agency)) add(rule.name, rule.url(a.title), 'search');
  }
  // 有代理商但沒有已知管道：給一個 YouTube 搜尋
  // （Crunchyroll 等台灣看不到的平台不給連結）
  if (agency && !/crunchyroll|hidive/i.test(agency) && !AGENCY_RULES.some((r) => r.match.test(agency))) {
    add(`${agency}（搜尋）`, yt(`${agency} ${a.title}`), 'search');
  }
  return sites;
}

/** Netflix 站內搜尋（需登入；用於沒有直接連結時） */
export const netflixSearch = (title) => ({
  name: 'Netflix',
  url: `https://www.netflix.com/search?q=${encodeURIComponent(title)}`,
  kind: 'search',
});

export const youtubePlaylistUrl = (id) => `https://www.youtube.com/playlist?list=${id}`;
export const aniRefUrl = (sn) => `https://ani.gamer.com.tw/animeRef.php?sn=${sn}`;
