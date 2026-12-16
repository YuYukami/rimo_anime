// 分類篩選：把 AniList 的類型 / 作品形式、巴哈的作品類型 / 播映方式 / 作品分級，統一成中文分類。

/** 屬性（顯示順序） */
export const TAGS = [
  '動作', '冒險', '奇幻', '科幻', '機甲', '魔法少女', '靈異', '恐怖',
  '推理', '懸疑', '心理', '戀愛', '校園', '喜劇', '日常', '溫馨',
  '劇情', '歷史', '運動', '音樂', '料理', '福利',
];
export const FORMATS = ['TV', '泡麵番', '電影', 'OVA', '網路'];
export const RATINGS = ['普遍', '保護', '輔12', '輔15', '限制'];

const ANILIST_GENRE = {
  Action: '動作',
  Adventure: '冒險',
  Comedy: '喜劇',
  Drama: '劇情',
  Ecchi: '福利',
  Fantasy: '奇幻',
  Horror: '恐怖',
  'Mahou Shoujo': '魔法少女',
  Mecha: '機甲',
  Music: '音樂',
  Mystery: '推理',
  Psychological: '心理',
  Romance: '戀愛',
  'Sci-Fi': '科幻',
  'Slice of Life': '日常',
  Sports: '運動',
  Supernatural: '靈異',
  Thriller: '懸疑',
};

/** 巴哈「作品類型」→ 屬性 */
const ACG_GENRE = {
  奇幻冒險: ['奇幻', '冒險'],
  歷史傳記: ['歷史'],
  溫馨: ['溫馨'],
  幽默搞笑: ['喜劇'],
  戀愛: ['戀愛'],
  科幻未來: ['科幻'],
  運動競技: ['運動'],
  靈異神怪: ['靈異'],
  社會寫實: ['劇情'],
  青春校園: ['校園'],
  推理懸疑: ['推理', '懸疑'],
  料理美食: ['料理'],
};

const ANILIST_FORMAT = { TV: 'TV', TV_SHORT: '泡麵番', MOVIE: '電影', OVA: 'OVA', SPECIAL: 'OVA', ONA: '網路' };

function acgFormat(s) {
  if (!s) return '';
  if (/電影|劇場/.test(s)) return '電影';
  if (/OVA|OAD/i.test(s)) return 'OVA';
  if (/網路|WEB|ONA/i.test(s)) return '網路';
  if (/電視|TV/i.test(s)) return 'TV';
  return '';
}

function rating(s) {
  if (!s) return '';
  if (/普遍/.test(s)) return '普遍';
  if (/保護/.test(s)) return '保護';
  if (/15/.test(s)) return '輔15';
  if (/輔/.test(s)) return '輔12';
  if (/限制/.test(s)) return '限制';
  return '';
}

const cache = new WeakMap();

/**
 * @param {object} a 卡片資料：genres（AniList 類型陣列）、genre（巴哈作品類型）、
 *   format（AniList 作品形式）、broadcast（巴哈播映方式）、ageRating（巴哈作品分級）
 * @returns {{ tags: Set<string>, format: string, rating: string }}
 */
export function classify(a) {
  if (cache.has(a)) return cache.get(a);
  const tags = new Set();
  for (const g of a.genres || []) if (ANILIST_GENRE[g]) tags.add(ANILIST_GENRE[g]);
  for (const t of ACG_GENRE[a.genre] || []) tags.add(t);
  const r = {
    tags,
    format: ANILIST_FORMAT[a.format] || acgFormat(a.broadcast),
    rating: rating(a.ageRating),
  };
  cache.set(a, r);
  return r;
}
