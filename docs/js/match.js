// 標題比對：爬蟲（Node）與網頁前端共用。

const ZH_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/** 把各種「第幾季」寫法統一成 §2、§3…（第二季 / 第2期 / Season 2 / 2nd Season / II） */
function canonSeason(s) {
  return s
    .replace(/第\s*([一二三四五六七八九十]|\d+)\s*[季期部]/g, (_, n) => ` §${ZH_NUM[n] || Number(n)} `)
    .replace(/season\s*(\d+)/gi, (_, n) => ` §${Number(n)} `)
    .replace(/(\d+)(?:st|nd|rd|th)\s*season/gi, (_, n) => ` §${Number(n)} `)
    .replace(/\s(II|III|IV)(?=\s|$)/g, (_, r) => ` §${{ II: 2, III: 3, IV: 4 }[r]} `);
}

/** 正規化標題以便跨來源比對：統一季數寫法、全形轉半形、去空白與標點、轉小寫。 */
export function normTitle(s) {
  if (!s) return '';
  return canonSeason(String(s).normalize('NFKC'))
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(/[・･·、，,。．.!！?？:：;；\-‐–—~〜～'"“”‘’「」『』【】\[\]()（）<>《》〈〉♪☆★／/\\&＆#＃*＊|｜]/g, '');
}

const seasonsOf = (k) => [...new Set((k.match(/§\d+/g) || []).filter((x) => x !== '§1'))].sort();

/**
 * 在 YouTube 播放清單中找這部動畫（每個頻道取最接近的一個）。
 * 規則：清單標題要包含動畫名稱；季數要一致（動畫沒寫季數，清單也不能是第 2 季以上）。
 * @param {string[]} titles 動畫的各種名稱（中文優先）
 * @param {{t:string,id:string,ch:string,n?:number}[]} playlists
 */
export function findPlaylists(titles, playlists) {
  const wants = titles.map(normTitle).filter((k) => k.length >= 3);
  if (!wants.length || !playlists?.length) return [];
  const best = new Map(); // ch → { p, extra }
  for (const p of playlists) {
    const pk = p._k || (p._k = normTitle(p.t));
    for (const w of wants) {
      if (!pk.includes(w)) continue;
      const ws = seasonsOf(w).join();
      const ps = seasonsOf(pk).join();
      if (ws !== ps) continue;
      const extra = pk.length - w.length;
      const cur = best.get(p.ch);
      if (!cur || extra < cur.extra) best.set(p.ch, { p, extra });
      break;
    }
  }
  return [...best.values()].map((b) => b.p);
}

/** 標題完全相同（正規化後）才算同一部 */
export function sameTitle(a, b) {
  const x = normTitle(a);
  return x.length >= 2 && x === normTitle(b);
}
