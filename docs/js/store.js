// 待看 / 已看過清單：存在 localStorage，可選擇同步到 GitHub 私人 Gist
const KEY = 'rimo-anime:list:v1';
const SYNC_KEY = 'rimo-anime:sync:v1';
const PROVIDERS_KEY = 'rimo-anime:providers:v1';
const GIST_FILE = 'rimo-anime-list.json';

const listeners = new Set();
let data = load();
migrateLegacyProviders();

// 舊版的自訂搜尋網站存在獨立 key；搬進清單資料後寫回一次並清掉舊 key，日後才會跟著同步
function migrateLegacyProviders() {
  if (localStorage.getItem(PROVIDERS_KEY) === null) return;
  localStorage.removeItem(PROVIDERS_KEY);
  localStorage.setItem(KEY, JSON.stringify(data));
}

function load() {
  let d;
  try {
    d = JSON.parse(localStorage.getItem(KEY));
  } catch {}
  if (!d || !d.items) d = { version: 1, items: {} };
  // 從舊版獨立儲存的自訂搜尋網站搬進清單資料，之後就會跟著同步
  if (!Array.isArray(d.providers)) {
    try {
      const legacy = JSON.parse(localStorage.getItem(PROVIDERS_KEY));
      if (Array.isArray(legacy)) {
        d.providers = legacy;
        d.providersUpdatedAt = Date.now();
      }
    } catch {}
    if (!Array.isArray(d.providers)) d.providers = [];
  }
  return d;
}

// ---------- 自訂搜尋網站（通用範本，跟著清單一起同步）----------
// 每筆為 { name, tpl }，tpl 裡的 {title} 會換成動畫名稱。網址由使用者自行填寫維護。
export function getProviders() {
  return data.providers || [];
}
export function setProviders(arr) {
  data.providers = Array.isArray(arr) ? arr : [];
  data.providersUpdatedAt = Date.now();
  persist();
  scheduleSync();
}

function persist() {
  localStorage.setItem(KEY, JSON.stringify(data));
  listeners.forEach((fn) => fn());
}

export const onChange = (fn) => listeners.add(fn);

/** 未刪除的項目 */
export function all() {
  return Object.values(data.items).filter((it) => !it.deleted);
}
export function get(id) {
  const it = data.items[id];
  return it && !it.deleted ? it : null;
}

export function upsert(id, patch) {
  const now = Date.now();
  const prev = data.items[id];
  data.items[id] = {
    ...(prev && !prev.deleted ? prev : { addedAt: now }),
    ...patch,
    id,
    deleted: false,
    updatedAt: now,
  };
  persist();
  scheduleSync();
  return data.items[id];
}

export function remove(id) {
  // 留下刪除標記，讓其他裝置同步時也會刪除
  data.items[id] = { id, deleted: true, updatedAt: Date.now() };
  persist();
  scheduleSync();
}

/** 以爬蟲最新資料更新清單中的封面 / 觀看網站等（不覆蓋使用者自己改過的欄位） */
export function refreshFromSource(id, fresh) {
  const it = get(id);
  if (!it) return;
  const keys = ['cover', 'sites', 'agency', 'acgUrl', 'anilistUrl', 'nextAiring', 'latestEpisode'];
  let changed = false;
  for (const k of keys) {
    if (fresh[k] !== undefined && JSON.stringify(fresh[k]) !== JSON.stringify(it[k])) {
      it[k] = fresh[k];
      changed = true;
    }
  }
  if (changed) localStorage.setItem(KEY, JSON.stringify(data));
}

function merge(remote) {
  let changed = false;
  for (const [id, r] of Object.entries(remote.items || {})) {
    const l = data.items[id];
    if (!l || (r.updatedAt || 0) > (l.updatedAt || 0)) {
      data.items[id] = r;
      changed = true;
    }
  }
  // 自訂搜尋網站整組以較新的時間戳為準
  if ((remote.providersUpdatedAt || 0) > (data.providersUpdatedAt || 0)) {
    data.providers = Array.isArray(remote.providers) ? remote.providers : [];
    data.providersUpdatedAt = remote.providersUpdatedAt;
    changed = true;
  }
  return changed;
}

// ---------- 匯出 / 匯入 ----------
export function exportJSON() {
  return JSON.stringify({ ...data, exportedAt: new Date().toISOString() }, null, 2);
}
export function importJSON(text) {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed.items !== 'object') throw new Error('格式不正確');
  // 匯入的資料視為最新
  const now = Date.now();
  for (const it of Object.values(parsed.items)) it.updatedAt = Math.max(it.updatedAt || 0, now);
  if (Array.isArray(parsed.providers)) parsed.providersUpdatedAt = now;
  merge(parsed);
  persist();
  scheduleSync();
}

// ---------- GitHub Gist 同步 ----------
export function getSync() {
  try {
    return JSON.parse(localStorage.getItem(SYNC_KEY)) || {};
  } catch {
    return {};
  }
}
export function setSync(cfg) {
  if (cfg) localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
  else localStorage.removeItem(SYNC_KEY);
}

const syncListeners = new Set();
export const onSyncState = (fn) => syncListeners.add(fn);
let syncState = { state: 'off', message: '未啟用同步' };
function setState(state, message) {
  syncState = { state, message };
  syncListeners.forEach((fn) => fn(syncState));
}
export const getSyncState = () => syncState;

async function gh(path, opts = {}) {
  const { token } = getSync();
  const res = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 120)}`);
  return res.json();
}

let pushTimer;
let syncing = false;
function scheduleSync() {
  if (!getSync().token) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncNow(), 1500);
}

/** 拉取遠端 → 合併 → 推回（以每筆 updatedAt 較新者為準） */
export async function syncNow() {
  const cfg = getSync();
  if (!cfg.token) return setState('off', '未啟用同步');
  if (syncing) return scheduleSync();
  syncing = true;
  setState('busy', '同步中…');
  try {
    if (!cfg.gistId) {
      const g = await gh('/gists', {
        method: 'POST',
        body: JSON.stringify({
          description: 'Rimo Anime 待看清單（自動同步）',
          public: false,
          files: { [GIST_FILE]: { content: JSON.stringify(data) } },
        }),
      });
      setSync({ ...cfg, gistId: g.id });
    } else {
      const g = await gh(`/gists/${cfg.gistId}`);
      const file = g.files?.[GIST_FILE];
      if (file) {
        const text = file.truncated ? await (await fetch(file.raw_url)).text() : file.content;
        if (merge(JSON.parse(text))) persist();
      }
      await gh(`/gists/${cfg.gistId}`, {
        method: 'PATCH',
        body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(data) } } }),
      });
    }
    setState('on', `已同步（${new Date().toLocaleTimeString('zh-TW')}）`);
  } catch (err) {
    console.error(err);
    setState('err', `同步失敗：${err.message}`);
  } finally {
    syncing = false;
  }
}
