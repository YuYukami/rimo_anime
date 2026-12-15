// 共用工具：HTTP 抓取（含重試與節流）、併發控制、標題正規化

export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchText(url, { retries = 3, headers = {} } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept-Language': 'zh-TW,zh;q=0.9', ...headers },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 429 && attempt < retries) {
        // 被限流：依 Retry-After 或遞增等待
        const wait = (Number(res.headers.get('retry-after')) || 20 * (attempt + 1)) * 1000;
        log(`429 限流，${wait / 1000} 秒後重試 ${url}`);
        await sleep(wait);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(1500 * (attempt + 1));
    }
  }
  throw lastErr;
}

/** 以固定併發數處理陣列，每個 worker 之間保持間隔，避免對來源網站造成負擔。 */
export async function mapLimit(items, limit, fn, { gapMs = 300 } = {}) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        results[i] = { __error: err };
      }
      await sleep(gapMs);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** 正規化標題以便跨來源比對：全形轉半形、去空白與標點、轉小寫。 */
export function normTitle(s) {
  if (!s) return '';
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(/[・･·、，,。．.!！?？:：;；\-‐–—~〜～'"“”‘’「」『』【】\[\]()（）<>《》〈〉♪☆★／/\\&＆#＃*＊]/g, '');
}

export function absUrl(href, base) {
  if (!href) return '';
  if (href.startsWith('//')) return 'https:' + href;
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

export function log(...args) {
  console.log(new Date().toISOString().slice(11, 19), ...args);
}
