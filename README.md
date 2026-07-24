# 交易試算與紀錄

風報比試算、進場檢核與交易紀錄的手機端工具。可安裝為 PWA，離線可用，並支援同步至 Google Sheets。

---

## 檔案結構

```
.
├── index.html                 主程式（單一檔案，無建置流程）
├── manifest.json              PWA 設定
├── sw.js                      Service Worker，負責離線快取
├── icon-192.png               PWA 圖示
├── icon-512.png
├── icon-maskable-512.png      Android 自適應圖示
├── apple-touch-icon.png       iOS 主畫面圖示
└── favicon-32.png
```

---

## 部署到 GitHub Pages

### 1. 建立 repository

到 GitHub 建立新的 repository，例如 `trade-journal`。可選 Public 或 Private，Private 的 Pages 功能需要付費方案。

### 2. 上傳檔案

網頁上傳：進入 repo → **Add file** → **Upload files** → 把上述所有檔案拖進去 → Commit。

或用指令：

```bash
git init
git add .
git commit -m "init"
git branch -M main
git remote add origin https://github.com/<你的帳號>/trade-journal.git
git push -u origin main
```

**注意**：所有檔案要放在 repository 根目錄，不要包在子資料夾裡。

### 3. 開啟 Pages

repo → **Settings** → 左側 **Pages** →
Source 選 **Deploy from a branch**，Branch 選 **main**，資料夾選 **/ (root)** → Save。

等 1 到 2 分鐘，網址會是：

```
https://<你的帳號>.github.io/trade-journal/
```

### 4. 加到手機主畫面

**iOS Safari**：開啟網址 → 分享按鈕 → 加入主畫面
**Android Chrome**：開啟網址 → 右上選單 → 安裝應用程式

> **這一步不能省略。** iOS Safari 會清除連續 7 天未使用的網站資料。加到主畫面後才不受此限制，紀錄才能長期保留。

---

## 連接 Google Sheets

1. 開啟你的交易紀錄試算表 → **擴充功能** → **Apps Script**
2. 貼上 `AppsScript_接收端_v3.gs` 全部內容並儲存
3. 執行一次 `setup()`，授權後會建立或補齊三張工作表
4. **部署** → **新增部署作業** → 類型選「網頁應用程式」
   - 執行身分：**我**
   - 具有存取權的使用者：**任何人**
5. 複製產生的 `/exec` 網址
6. 在 App 的「Google Sheets 同步」欄位貼上，按「測試連線」
7. 到試算表確認「觀察名單」是否新增一列測試資料

同步時機：存入觀察清單、買入、賣出、以及編輯任何檢討欄位。

> App 以 `no-cors` 模式送出，瀏覽器收不到回應，因此「測試連線」只代表已送出。請直接到試算表確認結果。

---

## 資料存放位置

| 資料 | 位置 | 說明 |
|---|---|---|
| 交易紀錄、資金設定 | 瀏覽器 localStorage | 綁定裝置，不跨裝置同步 |
| 同步後的紀錄 | Google Sheets | 跨裝置、可備份、可自行編輯 |

換手機或清除瀏覽器資料時，localStorage 會消失，但已同步到 Sheets 的資料仍在。**建議設定好 Sheets 同步再開始正式記錄。**

---

## 改版流程

修改 `index.html` 後，記得把 `sw.js` 開頭的版本號 +1：

```js
const CACHE = 'trade-journal-v2';   // v1 → v2
```

否則 Service Worker 會繼續提供舊的快取版本。改完 push 上去，使用者下次開啟就會自動更新。

---

## 新增欄位的做法

資料格式以 JSON 為準，欄位順序不影響對應，因此新增欄位不會破壞既有紀錄。

1. 在 `index.html` 的資料物件加入新欄位
2. 在 Apps Script 的 `SCHEMA` 對應陣列加入欄位名稱
3. 在 `FIELDS` 加入該欄位的取值方式
4. 試算表執行 `setup()` 補上表頭，再執行 `rebuild()` 重新展開舊資料

每一列都保留完整的 `_json`，舊紀錄可依新格式還原，缺少的資料留空。

---

## 免責聲明

本工具僅供個人部位試算與交易紀錄使用。所有數據由使用者自行輸入，計算結果不構成投資建議。實際下單請以券商即時報價為準。
