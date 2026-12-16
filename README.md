# Rimo Anime：我的新番清單

私人追番網站，放在 GitHub Pages 上，不需要自己的伺服器。

- **本季新番**：列出台灣有播的本季新番。每天由 GitHub Actions 自動爬巴哈姆特 ACG 資料庫、動畫瘋與 AniList 更新兩次。
- **待看 / 已看過**：按「＋ 加入待看」把動畫放進待看清單，看完按「✓ 看完了」移到已看過。
- 每部動畫都會列出**開播日期、動畫名稱、製作公司、觀看網站**。觀看網站可以自己補連結，也可以寫備註。
- 舊番可以用中文搜尋（動畫瘋所有動畫、木棉花 / Ani-One 的 YouTube 播放清單），或用日文 / 英文搜尋 AniList，也可以全部手動新增。
- 待看清單裡沒有直接 Netflix 連結的，會附上「🔍 Netflix」站內搜尋。
- 清單存在瀏覽器裡。若要在手機和電腦之間同步，可以存到 GitHub **私人 Gist**。

## 資料夾結構

```
docs/                 ← GitHub Pages 網站（純 HTML/CSS/JS，不需要打包）
  index.html
  css/style.css
  js/app.js           ← 畫面與操作
  js/store.js         ← 待看清單（localStorage + Gist 同步）
  js/sites.js         ← 觀看網站規則（爬蟲與網頁共用）
  js/match.js         ← 標題比對（爬蟲與網頁共用）
  data/season.json    ← 爬蟲產出的本季新番資料
  data/catalog.json   ← 舊番目錄（動畫瘋所有動畫 + YouTube 播放清單）
scraper/              ← Node.js 爬蟲
  scrape.mjs          ← 主程式
  bahamut.mjs         ← 巴哈 ACG / 動畫瘋解析
  anilist.mjs         ← AniList GraphQL
  youtube.mjs         ← YouTube 播放清單（需 API 金鑰）
  serve.mjs           ← 本機預覽伺服器
.github/workflows/scrape.yml  ← 每天自動更新資料
```

## 上傳到 GitHub

1. 在 GitHub 建立一個新的 repository，例如 `rimo-anime`。
2. 把這個資料夾推上去：
   ```bash
   git init
   git add .
   git commit -m "init"
   git branch -M main
   git remote add origin https://github.com/<你的帳號>/rimo-anime.git
   git push -u origin main
   ```
3. 到 repo 的 **Settings → Pages**，Source 選 **Deploy from a branch**，Branch 選 `main`，資料夾選 `/docs`，然後按 Save。
4. 到 **Settings → Actions → General**，在 Workflow permissions 選 **Read and write permissions**，讓爬蟲可以提交資料。
5. 到 **Actions** 分頁，選「更新本季新番」，按 **Run workflow** 先跑一次。
6. 網址是 `https://<你的帳號>.github.io/rimo-anime/`。

> **關於隱私**：免費帳號的 GitHub Pages 需要公開 repo，所以「本季新番」的資料任何人都看得到（本來就是公開資訊）。
> 你的**待看 / 已看過清單不在 repo 裡**，只存在你的瀏覽器，或你自己的私人 Gist。網頁也加了 `noindex`，不會被搜尋引擎收錄。

## YouTube 播放清單（建議設定）

設定後，爬蟲每天會抓木棉花（@MuseTW）和 Ani-One（@AniOneAsia）頻道的所有播放清單。新番和舊番都會直接連到該動畫的播放清單，不再只是搜尋結果。金鑰免費，每天約用 20～40 單位，免費額度是 10,000。

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建立一個專案（名稱隨意）。
2. 到「API 和服務 → 程式庫」，搜尋 **YouTube Data API v3**，然後按「啟用」。
3. 到「API 和服務 → 憑證」，選「建立憑證 → API 金鑰」。建議按「編輯 API 金鑰」，在「API 限制」只勾選 YouTube Data API v3。
4. 到 GitHub repo 的 **Settings → Secrets and variables → Actions → New repository secret**：
   - Name：`YOUTUBE_API_KEY`
   - Secret：貼上剛剛的金鑰
5. 到 Actions 手動跑一次「更新本季新番」。

要加其他頻道的話，修改 `scraper/youtube.mjs` 裡的 `CHANNELS`。

## 跨裝置同步（可選）

1. 到 GitHub → Settings → Developer settings → Personal access tokens 建立一個 token：
   - Fine-grained token：Account permissions → **Gists：Read and write**。
   - 或 Classic token：只勾 `gist`。
2. 在網站右上角按「同步」，貼上 token 後按「儲存並同步」，系統會自動建立私人 Gist。
3. 把畫面上顯示的 **Gist ID** 和同一個 token 填到另一台裝置，兩台的清單就會合併同步。

## 本機執行

需要 Node.js 20 以上。

```bash
npm install
npm run scrape   # 抓本季新番 → docs/data/season.json
npm run serve    # 開 http://localhost:5173 預覽
```

## 資料怎麼來的

| 欄位 | 來源 |
|---|---|
| 中文名、日文名、台灣首播、當地首播、製作廠商、台灣代理、官網 | 巴哈姆特 ACG 資料庫「本季新作」與作品頁 |
| 動畫瘋連結、最新集數 | 巴哈姆特動畫瘋首頁「本季新番」，以及 ACG 作品頁的「動畫瘋線上看」 |
| 下一集播出時間、Netflix 等串流連結、缺漏的製作公司 | AniList |
| 舊番搜尋（中文） | 動畫瘋「所有動畫」約 2000 部，每 7 天更新一次；製作公司和首播日每次從 ACG 補 150 筆，約一週補齊 |
| YouTube 播放清單 | YouTube Data API（木棉花、Ani-One 官方頻道） |
| 往期新番（含台灣沒代理的） | 巴哈 ACG「已播映」全部作品，依年份存在 `docs/data/acg/`；每次往回補 50 頁、100 部代理商資料、8 季 AniList 製作公司 |

- **台灣有播**的判斷：動畫瘋有上架，或有台灣代理商，或 AniList 上有台灣可用的串流平台。
- 代理商只有 YouTube 頻道的（木棉花、羚邦 Ani-One、曼迪等），會顯示「🔍 搜尋」連結，打開就是該代理商頻道的搜尋結果。
- 爬蟲會放慢速度（巴哈一次只送一個請求），作品頁的資料快取 7 天。之後每次更新通常只會抓新出現的作品。

## 常見問題

- **Actions 爬巴哈失敗？** GitHub 的機器在海外，偶爾可能被巴哈擋。爬蟲失敗時不會覆蓋舊資料。也可以在自己電腦跑 `npm run scrape`，再 `git push` 上去。
- **觀看網站不準？** 在待看清單按「編輯」，用「名稱 | 網址」一行一個補上。自己加的連結會保留，不會被自動資料蓋掉。
