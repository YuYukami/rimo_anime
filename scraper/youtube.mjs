// YouTube Data API v3：抓官方動畫頻道的所有播放清單
// 需要環境變數 YOUTUBE_API_KEY（GitHub Actions 用 Secret 帶入）。每次約耗 20～40 單位，免費額度每天 10,000。
import { log, sleep } from './util.mjs';

/** 要抓的頻道（handle 就是網址 youtube.com/@ 後面那段） */
export const CHANNELS = [
  { handle: '@MuseTW', name: '木棉花 YouTube' },
  { handle: '@AniOneAsia', name: 'Ani-One YouTube' },
];

const API = 'https://www.googleapis.com/youtube/v3';

async function api(path, params) {
  const qs = new URLSearchParams({ ...params, key: process.env.YOUTUBE_API_KEY });
  const res = await fetch(`${API}/${path}?${qs}`, { signal: AbortSignal.timeout(30_000) });
  const json = await res.json();
  if (!res.ok) throw new Error(`YouTube API ${res.status}: ${json.error?.message || ''}`);
  return json;
}

/** @returns {Promise<{t:string,id:string,ch:string,n:number}[] | null>} null 代表沒設定金鑰 */
export async function fetchPlaylists() {
  if (!process.env.YOUTUBE_API_KEY) {
    log('未設定 YOUTUBE_API_KEY，略過 YouTube 播放清單');
    return null;
  }
  const out = [];
  for (const ch of CHANNELS) {
    const c = await api('channels', { part: 'id', forHandle: ch.handle });
    const channelId = c.items?.[0]?.id;
    if (!channelId) {
      log(`找不到頻道 ${ch.handle}`);
      continue;
    }
    let pageToken = '';
    let count = 0;
    do {
      const r = await api('playlists', {
        part: 'snippet,contentDetails',
        channelId,
        maxResults: '50',
        ...(pageToken ? { pageToken } : {}),
      });
      for (const p of r.items || []) {
        if (!p.contentDetails?.itemCount) continue;
        const th = p.snippet.thumbnails || {};
        out.push({
          t: p.snippet.title,
          id: p.id,
          ch: ch.name,
          n: p.contentDetails.itemCount,
          img: (th.medium || th.default || {}).url || '',
        });
        count++;
      }
      pageToken = r.nextPageToken || '';
      await sleep(200);
    } while (pageToken);
    log(`YouTube ${ch.name}：${count} 個播放清單`);
  }
  return out;
}

export const playlistUrl = (id) => `https://www.youtube.com/playlist?list=${id}`;
