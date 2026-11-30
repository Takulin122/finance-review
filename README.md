# 財務半年盤整 PWA（iPhone Safari 最佳化）

純靜態前端（HTML + CSS + Vanilla JS）搭配 Google Apps Script（GAS）與 Google 試算表自動同步的個人財務半年盤整工具。

## 檔案結構

- `index.html`：主介面與 iOS Safari PWA Meta 設定（上傳至 GitHub）
- `style.css`：簡潔白底柔和卡片樣式與 iPhone 安全區域適配（上傳至 GitHub）
- `app.js`：Offline-First 快取、離線變更佇列、即時千分位格式化、SVG 圖表與 4 分頁邏輯（上傳至 GitHub）
- `manifest.json`：PWA 安裝描述檔（上傳至 GitHub）
- `icon.svg`：App 向量圖示，前端載入時自動轉換為 180×180 PNG 供 iOS 主畫面使用（上傳至 GitHub）
- `sw.js`：Service Worker 離線靜態資源快取（上傳至 GitHub）
- `Code.gs`：Google Apps Script 後端腳本（**貼入 Google 試算表的 Apps Script，不必公開執行設定**）

## 3 步驟上線教學

### 步驟 1：建立 Google 試算表並部署 `Code.gs`
1. 新增一份空白 **Google 試算表**，點選上方選單 **「擴充功能」→「Apps Script」**。
2. 清空預設程式碼，將 `Code.gs` 內容完整貼上，並修改第 8 行的專屬通行碼：
   ```javascript
   const ACCESS_PIN = "改成你的專屬密碼";
   ```
3. 先在上方函式下拉選單選擇 `setupSheets` 按一次 **「執行」**，完成 Google 帳號權限授權（會自動建立 `Salary_Log`、`Savings_Monthly`、`Asset_Snapshot`、`Settings` 四張工作表與預設目標）。
4. 點選右上角 **「部署」→「新增部署作業」**：
   - 選取類型：**網頁應用程式（Web App）**
   - 執行身分：**我（Me）**
   - 誰可以存取：**所有人（Anyone）**
5. 點擊「部署」並複製產生的 **`https://script.google.com/macros/s/.../exec` 網址**。

### 步驟 2：上傳至 GitHub 並開啟 GitHub Pages
1. 在 GitHub 建立一個新的 Repository（公開或私有皆可，程式碼不含任何網址與密碼）。
2. 將本資料夾內的 `index.html`、`style.css`、`app.js`、`manifest.json`、`icon.svg`、`sw.js` 上傳至 Repository 根目錄並 Commit。
3. 進入該 Repository 的 **Settings → Pages**，在 **Build and deployment / Branch** 選擇 `main`（`/root`）並按下 **Save**，約 1 分鐘後即可取得 `https://<你的帳號>.github.io/<專案名稱>/` 網址。

### 步驟 3：iPhone Safari 加入主畫面與連線設定
1. 用 **iPhone Safari** 開啟你的 GitHub Pages 網址。
2. 點擊 Safari 底部中央的 **「分享」按鈕（方框向上箭頭）→「加入主畫面」→「新增」**。
3. 從 iPhone 主畫面打開「半年盤整」App，在彈出的設定視窗（或點右上角齒輪）填入剛剛複製的 **GAS 網址** 與 **通行碼（PIN）**，按下「儲存設定並立即同步」，右上角顯示綠燈 **「已同步」** 即完成！
