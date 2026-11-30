(() => {
  "use strict";

  // ==================== 常數與儲存鍵值 ====================
  const MIN_YEAR = 2026;
  const MAX_YEAR = 2065;
  const MIN_YM = "2026-01";
  const MAX_YM = "2065-12";

  const STORAGE_KEYS = {
    CONFIG: "fr_pwa_config_v1",
    CACHE: "fr_pwa_cache_v1",
    QUEUE: "fr_pwa_queue_v1"
  };

  const DEFAULT_SETTINGS = {
    cash_goal: 80000,
    bank_goal: 45000
  };

  // 建立 2026-01 ~ 2065-12 連續 480 個月份陣列
  const ALL_YMS = [];
  for (let y = MIN_YEAR; y <= MAX_YEAR; y++) {
    for (let m = 1; m <= 12; m++) {
      ALL_YMS.push(`${y}-${String(m).padStart(2, "0")}`);
    }
  }

  // ==================== 台灣時區當下年月計算 ====================
  function getTaipeiCurrentYm() {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit"
      }).formatToParts(new Date());
      const year = parts.find((p) => p.type === "year")?.value || "2026";
      const month = parts.find((p) => p.type === "month")?.value || "01";
      const ym = `${year}-${month}`;
      if (ym < MIN_YM) return MIN_YM;
      if (ym > MAX_YM) return MAX_YM;
      return ym;
    } catch (_) {
      return MIN_YM;
    }
  }

  // ==================== 全域狀態 ====================
  const initialYm = getTaipeiCurrentYm();
  const initialYear = parseInt(initialYm.slice(0, 4), 10);
  const initialMonth = parseInt(initialYm.slice(5, 7), 10);

  const state = {
    activeTab: "overview",
    selectedYm: initialYm,
    selectedClinic: "皓品",

    // 總覽半年區間狀態
    overviewMode: initialMonth <= 6 ? "H1" : "H2", // H1 | H2 | CUSTOM
    overviewYear: initialYear,
    customStartYm: shiftYm(initialYm, -5),

    // 連線設定（僅存 localStorage）
    config: {
      gasUrl: "",
      pin: ""
    },

    // 核心資料庫快取
    data: {
      salary_log: [],
      savings_monthly: [],
      asset_snapshot: [],
      settings: { ...DEFAULT_SETTINGS }
    },
    lastSyncAt: "",

    // 離線待同步佇列
    pendingQueue: [],
    syncStatus: "offline", // synced | syncing | offline
    syncErrorMsg: "",
    isFlushing: false
  };

  // ==================== 工具函式 ====================
  function shiftYm(ym, offsetMonths) {
    const idx = ALL_YMS.indexOf(ym);
    if (idx === -1) return MIN_YM;
    const nextIdx = Math.max(0, Math.min(ALL_YMS.length - 1, idx + offsetMonths));
    return ALL_YMS[nextIdx];
  }

  function formatNTD(amount) {
    const n = Math.round(Number(amount) || 0);
    if (n < 0) {
      return `-NT$ ${Math.abs(n).toLocaleString("en-US")}`;
    }
    return `NT$ ${n.toLocaleString("en-US")}`;
  }

  function formatShortWan(amount) {
    const n = Number(amount) || 0;
    if (n === 0) return "0";
    if (n >= 10000) {
      const wan = n / 10000;
      const fixed = Number.isInteger(wan) ? String(wan) : wan.toFixed(1).replace(/\.0$/, "");
      return `${fixed}萬`;
    }
    return n.toLocaleString("en-US");
  }

  function parseMoneyInput(rawStr) {
    if (rawStr === null || rawStr === undefined) return null;
    const digits = String(rawStr).replace(/[^\d]/g, "");
    if (digits === "") return null;
    return parseInt(digits, 10);
  }

  function setMoneyInputValue(inputEl, numValue) {
    if (!inputEl) return;
    if (numValue === null || numValue === undefined || numValue === "") {
      inputEl.value = "";
      return;
    }
    const n = Math.max(0, Math.round(Number(numValue) || 0));
    inputEl.value = `NT$ ${n.toLocaleString("en-US")}`;
  }

  function bindMoneyInput(inputEl, onInputCallback) {
    if (!inputEl) return;
    inputEl.addEventListener("input", () => {
      const digits = inputEl.value.replace(/[^\d]/g, "");
      if (digits === "") {
        inputEl.value = "";
      } else {
        const num = parseInt(digits, 10);
        inputEl.value = `NT$ ${num.toLocaleString("en-US")}`;
      }
      if (typeof onInputCallback === "function") {
        onInputCallback(parseMoneyInput(inputEl.value));
      }
    });
  }

  function genId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return "sal_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add("hidden");
    }, 2400);
  }

  // ==================== 本地儲存（Offline-First） ====================
  function loadFromLocalStorage() {
    try {
      const rawCfg = localStorage.getItem(STORAGE_KEYS.CONFIG);
      if (rawCfg) {
        const parsedCfg = JSON.parse(rawCfg);
        state.config.gasUrl = String(parsedCfg.gasUrl || "").trim();
        state.config.pin = String(parsedCfg.pin || "");
      }
    } catch (_) {}

    try {
      const rawCache = localStorage.getItem(STORAGE_KEYS.CACHE);
      if (rawCache) {
        const parsedCache = JSON.parse(rawCache);
        if (parsedCache && parsedCache.data) {
          applyServerSnapshot(parsedCache.data, false);
        }
        state.lastSyncAt = parsedCache.lastSyncAt || "";
      }
    } catch (_) {}

    try {
      const rawQueue = localStorage.getItem(STORAGE_KEYS.QUEUE);
      if (rawQueue) {
        const q = JSON.parse(rawQueue);
        if (Array.isArray(q)) state.pendingQueue = q;
      }
    } catch (_) {}
  }

  function saveConfigToLocalStorage() {
    localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(state.config));
  }

  function saveCacheToLocalStorage() {
    localStorage.setItem(
      STORAGE_KEYS.CACHE,
      JSON.stringify({
        data: state.data,
        lastSyncAt: state.lastSyncAt
      })
    );
  }

  function saveQueueToLocalStorage() {
    localStorage.setItem(STORAGE_KEYS.QUEUE, JSON.stringify(state.pendingQueue));
  }

  function applyServerSnapshot(serverData, persist = true) {
    if (!serverData) return;
    state.data.salary_log = Array.isArray(serverData.salary_log) ? serverData.salary_log : [];
    state.data.savings_monthly = Array.isArray(serverData.savings_monthly) ? serverData.savings_monthly : [];
    state.data.asset_snapshot = Array.isArray(serverData.asset_snapshot) ? serverData.asset_snapshot : [];
    const s = serverData.settings || {};
    state.data.settings = {
      cash_goal: Number(s.cash_goal) > 0 ? Number(s.cash_goal) : DEFAULT_SETTINGS.cash_goal,
      bank_goal: Number(s.bank_goal) > 0 ? Number(s.bank_goal) : DEFAULT_SETTINGS.bank_goal
    };
    if (persist) {
      saveCacheToLocalStorage();
    }
  }

  // ==================== GAS 雲端同步引擎（避開 Safari CORS Preflight） ====================
  function hasCloudConfig() {
    return Boolean(state.config.gasUrl && state.config.pin);
  }

  function setSyncUiStatus(status, customMsg = "") {
    state.syncStatus = status;
    state.syncErrorMsg = customMsg;
    renderHeaderSyncStatus();
  }

  function enqueueOperation(op) {
    state.pendingQueue.push({
      ...op,
      updated_at: nowIso()
    });
    saveQueueToLocalStorage();
    saveCacheToLocalStorage();

    if (hasCloudConfig()) {
      flushAndSync(false);
    } else {
      setSyncUiStatus("offline");
    }
  }

  async function flushAndSync(isManual = false) {
    if (!hasCloudConfig()) {
      setSyncUiStatus("offline");
      if (isManual) {
        openSettingsModal();
        showToast("請先輸入 GAS 網址與通行碼");
      }
      return;
    }

    if (state.isFlushing) return;
    state.isFlushing = true;
    setSyncUiStatus("syncing");

    try {
      while (state.pendingQueue.length > 0) {
        const batch = [...state.pendingQueue];
        // 使用 Content-Type: text/plain;charset=utf-8 避免觸發瀏覽器 OPTIONS 預檢請求
        const res = await fetch(state.config.gasUrl, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain;charset=utf-8"
          },
          body: JSON.stringify({
            pin: state.config.pin,
            operations: batch
          }),
          redirect: "follow"
        });

        const result = await res.json();
        if (!result || result.status !== "ok") {
          throw new Error((result && result.message) || "同步失敗");
        }

        // 移除已成功送出的批次
        state.pendingQueue.splice(0, batch.length);
        saveQueueToLocalStorage();

        if (state.pendingQueue.length === 0 && result.data) {
          applyServerSnapshot(result.data, true);
        }
      }

      // 若佇列原本就是空的，執行 GET 拉取最新試算表資料
      if (isManual || !state.lastSyncAt || state.pendingQueue.length === 0) {
        const sep = state.config.gasUrl.includes("?") ? "&" : "?";
        const getUrl = `${state.config.gasUrl}${sep}pin=${encodeURIComponent(state.config.pin)}&_t=${Date.now()}`;
        const res = await fetch(getUrl, {
          method: "GET",
          redirect: "follow"
        });
        const result = await res.json();
        if (!result || result.status !== "ok") {
          throw new Error((result && result.message) || "讀取失敗");
        }
        if (result.data) {
          applyServerSnapshot(result.data, false);
        }
      }

      state.lastSyncAt = new Intl.DateTimeFormat("zh-TW", {
        timeZone: "Asia/Taipei",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
      }).format(new Date());
      saveCacheToLocalStorage();

      setSyncUiStatus("synced");
      renderAll();
      if (isManual) showToast("已與 Google 試算表同步完成");
    } catch (err) {
      const msg = err && err.message ? err.message : "連線異常";
      setSyncUiStatus("offline", msg === "通行碼錯誤" ? "通行碼錯誤" : "");
      if (isManual || msg === "通行碼錯誤") {
        showToast(`同步未完成：${msg}`);
      }
    } finally {
      state.isFlushing = false;
      renderHeaderSyncStatus();
    }
  }

  // ==================== 初始化下拉選單選項 ====================
  function populateYearMonthSelectors() {
    const sharedSelect = document.getElementById("shared-ym-select");
    sharedSelect.innerHTML = ALL_YMS.map(
      (ym) => `<option value="${ym}">${ym}</option>`
    ).join("");
    sharedSelect.value = state.selectedYm;

    // 總覽年份選擇器 (2026 ~ 2065)
    const yearSelect = document.getElementById("overview-year-select");
    const yearOpts = [];
    for (let y = MIN_YEAR; y <= MAX_YEAR; y++) {
      yearOpts.push(`<option value="${y}">${y} 年</option>`);
    }
    yearSelect.innerHTML = yearOpts.join("");
    yearSelect.value = String(state.overviewYear);

    // 自訂連續 6 個月選擇器（起始：2026-01 ~ 2065-07；結束：2026-06 ~ 2065-12）
    const startSelect = document.getElementById("custom-start-ym");
    const endSelect = document.getElementById("custom-end-ym");
    const validStarts = ALL_YMS.slice(0, ALL_YMS.length - 5);
    const validEnds = ALL_YMS.slice(5);

    startSelect.innerHTML = validStarts.map((ym) => `<option value="${ym}">${ym}</option>`).join("");
    endSelect.innerHTML = validEnds.map((ym) => `<option value="${ym}">${ym}</option>`).join("");

    syncCustomRangeSelectorsFromStart(state.customStartYm);
  }

  function syncCustomRangeSelectorsFromStart(startYm) {
    let idx = ALL_YMS.indexOf(startYm);
    if (idx < 0) idx = 0;
    if (idx > ALL_YMS.length - 6) idx = ALL_YMS.length - 6;
    state.customStartYm = ALL_YMS[idx];
    const endYm = ALL_YMS[idx + 5];
    document.getElementById("custom-start-ym").value = state.customStartYm;
    document.getElementById("custom-end-ym").value = endYm;
  }

  // ==================== 畫面渲染：頂部同步與年月列 ====================
  function renderHeaderSyncStatus() {
    const badge = document.getElementById("sync-badge");
    const text = document.getElementById("sync-text");
    const syncIcon = document.getElementById("sync-icon");
    const banner = document.getElementById("setup-banner");
    const footnote = document.getElementById("last-sync-info");

    badge.classList.remove("status-synced", "status-syncing", "status-offline");
    syncIcon.classList.remove("spin");

    const qLen = state.pendingQueue.length;

    if (state.syncStatus === "syncing") {
      badge.classList.add("status-syncing");
      text.textContent = "同步中...";
      syncIcon.classList.add("spin");
    } else if (state.syncStatus === "synced" && qLen === 0) {
      badge.classList.add("status-synced");
      text.textContent = "已同步";
    } else {
      badge.classList.add("status-offline");
      if (state.syncErrorMsg === "通行碼錯誤") {
        text.textContent = "通行碼錯誤";
      } else if (qLen > 0) {
        text.textContent = `離線（待傳 ${qLen}）`;
      } else {
        text.textContent = "離線／未連線";
      }
    }

    if (!hasCloudConfig()) {
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    if (footnote) {
      footnote.textContent = state.lastSyncAt
        ? `上次同步：${state.lastSyncAt}${qLen > 0 ? `（尚有 ${qLen} 筆待上傳）` : ""}`
        : "上次同步：尚未完成雲端同步";
    }
  }

  function renderSharedYmBar() {
    const bar = document.getElementById("shared-ym-bar");
    if (state.activeTab === "overview") {
      bar.classList.add("hidden");
    } else {
      bar.classList.remove("hidden");
    }

    const select = document.getElementById("shared-ym-select");
    if (select.value !== state.selectedYm) {
      select.value = state.selectedYm;
    }

    const idx = ALL_YMS.indexOf(state.selectedYm);
    document.getElementById("btn-prev-ym").disabled = idx <= 0;
    document.getElementById("btn-next-ym").disabled = idx >= ALL_YMS.length - 1;
  }

  // ==================== 畫面渲染：分頁 1 總覽 ====================
  function getOverviewSixMonths() {
    if (state.overviewMode === "H1") {
      return [1, 2, 3, 4, 5, 6].map((m) => `${state.overviewYear}-${String(m).padStart(2, "0")}`);
    }
    if (state.overviewMode === "H2") {
      return [7, 8, 9, 10, 11, 12].map((m) => `${state.overviewYear}-${String(m).padStart(2, "0")}`);
    }
    const startIdx = Math.max(0, Math.min(ALL_YMS.length - 6, ALL_YMS.indexOf(state.customStartYm)));
    return ALL_YMS.slice(startIdx, startIdx + 6);
  }

  function renderOverviewTab() {
    // 1. 區間控制顯示
    document.querySelectorAll("[data-range-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.rangeMode === state.overviewMode);
    });

    const halfControls = document.getElementById("overview-half-controls");
    const customControls = document.getElementById("overview-custom-controls");

    if (state.overviewMode === "CUSTOM") {
      halfControls.classList.add("hidden");
      customControls.classList.remove("hidden");
    } else {
      halfControls.classList.remove("hidden");
      customControls.classList.add("hidden");
      document.getElementById("overview-year-select").value = String(state.overviewYear);
      document.getElementById("overview-half-label").textContent =
        state.overviewMode === "H1" ? "上半年" : "下半年";
    }

    const months = getOverviewSixMonths();
    document.getElementById("overview-range-caption").textContent =
      `統計區間：${months[0]} ～ ${months[5]}（共 6 個月）`;

    // 2. 最新資產盤點卡片
    const sortedAssets = [...state.data.asset_snapshot].sort((a, b) =>
      b.year_month.localeCompare(a.year_month)
    );
    if (sortedAssets.length > 0) {
      const latest = sortedAssets[0];
      const total = (Number(latest.cash_total) || 0) + (Number(latest.bank_total) || 0);
      document.getElementById("latest-asset-total").textContent = formatNTD(total);
      document.getElementById("latest-asset-cash").textContent = formatNTD(latest.cash_total);
      document.getElementById("latest-asset-bank").textContent = formatNTD(latest.bank_total);
      document.getElementById("latest-asset-ym").textContent = `${latest.year_month} 盤點`;
    } else {
      document.getElementById("latest-asset-total").textContent = "NT$ 0";
      document.getElementById("latest-asset-cash").textContent = "NT$ 0";
      document.getElementById("latest-asset-bank").textContent = "NT$ 0";
      document.getElementById("latest-asset-ym").textContent = "尚未盤點";
    }

    // 3. 半年薪水統計與堆疊長條圖
    const monthlySalaryMap = {};
    months.forEach((ym) => {
      monthlySalaryMap[ym] = { haopin: 0, yuansheng: 0 };
    });

    state.data.salary_log.forEach((item) => {
      if (!monthlySalaryMap[item.year_month]) return;
      const amt = Number(item.amount) || 0;
      if (item.clinic === "皓品") {
        monthlySalaryMap[item.year_month].haopin += amt;
      } else if (item.clinic === "員生") {
        monthlySalaryMap[item.year_month].yuansheng += amt;
      }
    });

    let haopinSum = 0;
    let yuanshengSum = 0;
    let activeSalaryMonths = 0;

    months.forEach((ym) => {
      const m = monthlySalaryMap[ym];
      haopinSum += m.haopin;
      yuanshengSum += m.yuansheng;
      if (m.haopin + m.yuansheng > 0) activeSalaryMonths++;
    });

    const totalSalary = haopinSum + yuanshengSum;
    const avgSalary = Math.round(totalSalary / 6);

    document.getElementById("overview-salary-count").textContent = `已登 ${activeSalaryMonths} / 6 個月`;
    document.getElementById("overview-salary-total").textContent = formatNTD(totalSalary);
    document.getElementById("overview-salary-avg").textContent = formatNTD(avgSalary);
    document.getElementById("overview-haopin-total").textContent = formatNTD(haopinSum);
    document.getElementById("overview-yuansheng-total").textContent = formatNTD(yuanshengSum);

    renderSalaryStackedSvg(months, monthlySalaryMap);

    // 4. 半年存錢達標進度
    const cashGoalMonthly = Number(state.data.settings.cash_goal) || DEFAULT_SETTINGS.cash_goal;
    const bankGoalMonthly = Number(state.data.settings.bank_goal) || DEFAULT_SETTINGS.bank_goal;
    const halfCashGoal = cashGoalMonthly * 6;
    const halfBankGoal = bankGoalMonthly * 6;

    const savingsMap = {};
    state.data.savings_monthly.forEach((s) => {
      savingsMap[s.year_month] = {
        cash: Number(s.cash_saved) || 0,
        bank: Number(s.bank_saved) || 0
      };
    });

    let halfCashSaved = 0;
    let halfBankSaved = 0;
    months.forEach((ym) => {
      if (savingsMap[ym]) {
        halfCashSaved += savingsMap[ym].cash;
        halfBankSaved += savingsMap[ym].bank;
      }
    });

    const cashPct = halfCashGoal > 0 ? Math.round((halfCashSaved / halfCashGoal) * 100) : 0;
    const bankPct = halfBankGoal > 0 ? Math.round((halfBankSaved / halfBankGoal) * 100) : 0;

    document.getElementById("overview-cash-pct").textContent = `${cashPct}%`;
    document.getElementById("overview-cash-bar").style.width = `${Math.min(100, cashPct)}%`;
    document.getElementById("overview-cash-saved-text").textContent = `已存 ${formatNTD(halfCashSaved)}`;
    document.getElementById("overview-cash-goal-text").textContent = `半年目標 ${formatNTD(halfCashGoal)}`;

    document.getElementById("overview-bank-pct").textContent = `${bankPct}%`;
    document.getElementById("overview-bank-bar").style.width = `${Math.min(100, bankPct)}%`;
    document.getElementById("overview-bank-saved-text").textContent = `已存 ${formatNTD(halfBankSaved)}`;
    document.getElementById("overview-bank-goal-text").textContent = `半年目標 ${formatNTD(halfBankGoal)}`;

    // 5. 6 個月登記狀態矩陣（防漏登總表）
    document.getElementById("matrix-th-cash").textContent = `現金 ${formatShortWan(cashGoalMonthly)}`;
    document.getElementById("matrix-th-bank").textContent = `帳戶 ${formatShortWan(bankGoalMonthly)}`;

    const matrixHtml = months
      .map((ym) => {
        const sal = monthlySalaryMap[ym];
        const sav = savingsMap[ym] || { cash: 0, bank: 0 };

        const haopinOk = sal.haopin > 0;
        const yuanshengOk = sal.yuansheng > 0;

        const cashState =
          sav.cash >= cashGoalMonthly ? "ok" : sav.cash > 0 ? "partial" : "empty";
        const bankState =
          sav.bank >= bankGoalMonthly ? "ok" : sav.bank > 0 ? "partial" : "empty";

        const cashLabel =
          cashState === "ok" ? "達標" : cashState === "partial" ? formatShortWan(sav.cash) : "未登";
        const bankLabel =
          bankState === "ok" ? "達標" : bankState === "partial" ? formatShortWan(sav.bank) : "未登";

        return `
          <tr class="matrix-row">
            <td>${ym}</td>
            <td>
              <button type="button" class="matrix-cell-btn ${haopinOk ? "state-ok" : "state-empty"}"
                data-jump-tab="salary" data-jump-ym="${ym}" data-jump-clinic="皓品">
                <i class="dot ${haopinOk ? "green" : "gray"}"></i>
                <span>${haopinOk ? formatShortWan(sal.haopin) : "未登"}</span>
              </button>
            </td>
            <td>
              <button type="button" class="matrix-cell-btn ${yuanshengOk ? "state-ok" : "state-empty"}"
                data-jump-tab="salary" data-jump-ym="${ym}" data-jump-clinic="員生">
                <i class="dot ${yuanshengOk ? "green" : "gray"}"></i>
                <span>${yuanshengOk ? formatShortWan(sal.yuansheng) : "未登"}</span>
              </button>
            </td>
            <td>
              <button type="button" class="matrix-cell-btn state-${cashState}"
                data-jump-tab="savings" data-jump-ym="${ym}">
                <i class="dot ${cashState === "ok" ? "green" : cashState === "partial" ? "orange" : "gray"}"></i>
                <span>${cashLabel}</span>
              </button>
            </td>
            <td>
              <button type="button" class="matrix-cell-btn state-${bankState}"
                data-jump-tab="savings" data-jump-ym="${ym}">
                <i class="dot ${bankState === "ok" ? "green" : bankState === "partial" ? "orange" : "gray"}"></i>
                <span>${bankLabel}</span>
              </button>
            </td>
          </tr>
        `;
      })
      .join("");

    document.getElementById("overview-matrix-body").innerHTML = matrixHtml;
  }

  function renderSalaryStackedSvg(months, monthlySalaryMap) {
    const container = document.getElementById("salary-stacked-chart");
    const width = 340;
    const height = 185;
    const padTop = 26;
    const padBottom = 30;
    const padX = 14;
    const plotH = height - padTop - padBottom;
    const colW = (width - padX * 2) / 6;

    const totals = months.map((ym) => monthlySalaryMap[ym].haopin + monthlySalaryMap[ym].yuansheng);
    const maxVal = Math.max(100000, ...totals);

    const barsSvg = months
      .map((ym, idx) => {
        const d = monthlySalaryMap[ym];
        const total = d.haopin + d.yuansheng;
        const cx = padX + colW * idx + colW / 2;
        const barW = 28;
        const x = cx - barW / 2;

        const hHaopin = total > 0 ? (d.haopin / maxVal) * plotH : 0;
        const hYuansheng = total > 0 ? (d.yuansheng / maxVal) * plotH : 0;

        const yHaopin = padTop + plotH - hHaopin;
        const yYuansheng = yHaopin - hYuansheng;

        const shortMonth = `${ym.slice(2, 4)}/${ym.slice(5, 7)}`;
        const topLabel = total > 0 ? formatShortWan(total) : "";

        return `
          <g>
            <rect x="${x}" y="${padTop}" width="${barW}" height="${plotH}" rx="6" fill="#F1F5F9" />
            ${
              hHaopin > 0
                ? `<rect x="${x}" y="${yHaopin.toFixed(1)}" width="${barW}" height="${Math.max(3, hHaopin).toFixed(1)}" rx="4" fill="#0F766E" />`
                : ""
            }
            ${
              hYuansheng > 0
                ? `<rect x="${x}" y="${yYuansheng.toFixed(1)}" width="${barW}" height="${Math.max(3, hYuansheng).toFixed(1)}" rx="4" fill="#0284C7" />`
                : ""
            }
            ${
              topLabel
                ? `<text x="${cx}" y="${Math.max(13, yYuansheng - 6).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#334155">${topLabel}</text>`
                : ""
            }
            <text x="${cx}" y="${height - 10}" text-anchor="middle" font-size="11" font-weight="600" fill="#64748B">${shortMonth}</text>
          </g>
        `;
      })
      .join("");

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="185" role="img">
        <line x1="${padX}" y1="${padTop + plotH}" x2="${width - padX}" y2="${padTop + plotH}" stroke="#E2E8F0" stroke-width="1" />
        ${barsSvg}
      </svg>
    `;
  }

  // ==================== 畫面渲染：分頁 2 薪水 ====================
  function renderSalaryTab() {
    document.querySelectorAll(".clinic-select-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.clinic === state.selectedClinic);
    });

    const ymLogs = state.data.salary_log.filter((r) => r.year_month === state.selectedYm);
    const haopinYmSum = ymLogs
      .filter((r) => r.clinic === "皓品")
      .reduce((acc, r) => acc + (Number(r.amount) || 0), 0);
    const yuanshengYmSum = ymLogs
      .filter((r) => r.clinic === "員生")
      .reduce((acc, r) => acc + (Number(r.amount) || 0), 0);

    document.getElementById("salary-current-ym-status").textContent =
      ymLogs.length > 0 ? `${state.selectedYm} 已登 ${ymLogs.length} 筆` : `${state.selectedYm} 尚未登記`;

    document.getElementById("salary-hint-haopin").textContent =
      haopinYmSum > 0 ? `已登 ${formatNTD(haopinYmSum)}` : "本月未登記";
    document.getElementById("salary-hint-yuansheng").textContent =
      yuanshengYmSum > 0 ? `已登 ${formatNTD(yuanshengYmSum)}` : "本月未登記";

    document.getElementById("salary-total-records").textContent = `共 ${state.data.salary_log.length} 筆`;

    // 依年月由近到遠分組顯示
    const listWrap = document.getElementById("salary-history-list");
    if (state.data.salary_log.length === 0) {
      listWrap.innerHTML = `<div class="card empty-state">尚無薪水紀錄，選擇上方年月與診所即可開始回溯登記</div>`;
      return;
    }

    const grouped = {};
    state.data.salary_log.forEach((item) => {
      if (!grouped[item.year_month]) grouped[item.year_month] = [];
      grouped[item.year_month].push(item);
    });

    const sortedYms = Object.keys(grouped).sort((a, b) => b.localeCompare(a));

    listWrap.innerHTML = sortedYms
      .map((ym) => {
        const items = grouped[ym].sort((a, b) => a.clinic.localeCompare(b.clinic));
        const monthTotal = items.reduce((s, x) => s + (Number(x.amount) || 0), 0);

        const rowsHtml = items
          .map((item) => {
            const isHaopin = item.clinic === "皓品";
            return `
              <button type="button" class="salary-item-btn" data-edit-salary-id="${escapeHtml(item.id)}">
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="clinic-tag ${isHaopin ? "haopin" : "yuansheng"}">${escapeHtml(item.clinic)}</span>
                  <span style="font-size:12px;color:#94A3B8;">點擊修改／刪除</span>
                </div>
                <strong style="font-size:16px;font-weight:800;color:#0F172A;">${formatNTD(item.amount)}</strong>
              </button>
            `;
          })
          .join("");

        return `
          <div class="month-group-card">
            <div class="month-group-head">
              <span class="month-group-ym">${ym}</span>
              <span class="month-group-sum">月總計 ${formatNTD(monthTotal)}</span>
            </div>
            <div>${rowsHtml}</div>
          </div>
        `;
      })
      .join("");
  }

  // ==================== 畫面渲染：分頁 3 存錢 ====================
  function renderSavingsTab() {
    const cashGoal = Number(state.data.settings.cash_goal) || DEFAULT_SETTINGS.cash_goal;
    const bankGoal = Number(state.data.settings.bank_goal) || DEFAULT_SETTINGS.bank_goal;

    const record = state.data.savings_monthly.find((r) => r.year_month === state.selectedYm);
    const cashSaved = record ? Number(record.cash_saved) || 0 : 0;
    const bankSaved = record ? Number(record.bank_saved) || 0 : 0;

    // 現金卡片
    document.getElementById("savings-cash-title").textContent = `現金存款（目標 ${formatNTD(cashGoal)}）`;
    document.getElementById("savings-cash-current").textContent = formatNTD(cashSaved);
    document.getElementById("btn-quick-cash").textContent = `✓ 一鍵達標（${formatNTD(cashGoal)}）`;
    const cashPct = cashGoal > 0 ? Math.min(100, Math.round((cashSaved / cashGoal) * 100)) : 0;
    document.getElementById("savings-cash-bar").style.width = `${cashPct}%`;

    const cashBadge = document.getElementById("savings-cash-badge");
    cashBadge.className = "status-pill";
    if (cashSaved >= cashGoal) {
      cashBadge.classList.add("green");
      cashBadge.textContent = "已達標 ✓";
    } else if (cashSaved > 0) {
      cashBadge.classList.add("orange");
      cashBadge.textContent = `差 ${formatNTD(cashGoal - cashSaved)}`;
    } else {
      cashBadge.classList.add("gray");
      cashBadge.textContent = "尚未登記";
    }

    // 帳戶卡片
    document.getElementById("savings-bank-title").textContent = `帳戶存款（目標 ${formatNTD(bankGoal)}）`;
    document.getElementById("savings-bank-current").textContent = formatNTD(bankSaved);
    document.getElementById("btn-quick-bank").textContent = `✓ 一鍵達標（${formatNTD(bankGoal)}）`;
    const bankPct = bankGoal > 0 ? Math.min(100, Math.round((bankSaved / bankGoal) * 100)) : 0;
    document.getElementById("savings-bank-bar").style.width = `${bankPct}%`;

    const bankBadge = document.getElementById("savings-bank-badge");
    bankBadge.className = "status-pill";
    if (bankSaved >= bankGoal) {
      bankBadge.classList.add("green");
      bankBadge.textContent = "已達標 ✓";
    } else if (bankSaved > 0) {
      bankBadge.classList.add("orange");
      bankBadge.textContent = `差 ${formatNTD(bankGoal - bankSaved)}`;
    } else {
      bankBadge.classList.add("gray");
      bankBadge.textContent = "尚未登記";
    }

    // 近期月份達標清單（合併當下往前 6 個月與所有已登記月份）
    const ymSet = new Set();
    const baseYm = getTaipeiCurrentYm();
    for (let i = 0; i < 6; i++) {
      ymSet.add(shiftYm(baseYm, -i));
    }
    ymSet.add(state.selectedYm);
    state.data.savings_monthly.forEach((r) => {
      if (r.cash_saved > 0 || r.bank_saved > 0) ymSet.add(r.year_month);
    });

    const recentYms = Array.from(ymSet).sort((a, b) => b.localeCompare(a)).slice(0, 12);
    const mapByYm = {};
    state.data.savings_monthly.forEach((r) => {
      mapByYm[r.year_month] = r;
    });

    document.getElementById("savings-recent-list").innerHTML = recentYms
      .map((ym) => {
        const item = mapByYm[ym] || { cash_saved: 0, bank_saved: 0 };
        const c = Number(item.cash_saved) || 0;
        const b = Number(item.bank_saved) || 0;
        const cDot = c >= cashGoal ? "green" : c > 0 ? "orange" : "gray";
        const bDot = b >= bankGoal ? "green" : b > 0 ? "orange" : "gray";
        const isCurrent = ym === state.selectedYm;

        return `
          <button type="button" class="recent-row-btn ${isCurrent ? "is-current" : ""}" data-select-ym="${ym}">
            <strong style="font-size:14px;color:#0F172A;">${ym}</strong>
            <div style="display:flex;align-items:center;gap:12px;font-size:12.5px;color:#334155;">
              <span style="display:inline-flex;align-items:center;gap:4px;">
                <i class="dot ${cDot}"></i>現金 ${formatShortWan(c)}
              </span>
              <span style="display:inline-flex;align-items:center;gap:4px;">
                <i class="dot ${bDot}"></i>帳戶 ${formatShortWan(b)}
              </span>
            </div>
          </button>
        `;
      })
      .join("");
  }

  // ==================== 畫面渲染：分頁 4 盤點 ====================
  function populateAssetInputsForSelectedYm() {
    const existing = state.data.asset_snapshot.find((r) => r.year_month === state.selectedYm);
    const cashInput = document.getElementById("input-asset-cash");
    const bankInput = document.getElementById("input-asset-bank");
    const tag = document.getElementById("asset-ym-tag");
    const delBtn = document.getElementById("btn-delete-asset");

    if (existing) {
      setMoneyInputValue(cashInput, existing.cash_total);
      setMoneyInputValue(bankInput, existing.bank_total);
      tag.className = "status-pill green";
      tag.textContent = "已盤點";
      delBtn.classList.remove("hidden");
    } else {
      cashInput.value = "";
      bankInput.value = "";
      tag.className = "status-pill gray";
      tag.textContent = "未盤點";
      delBtn.classList.add("hidden");
    }
    updateAssetLivePreview();
  }

  function getPreviousAssetSnapshot(targetYm) {
    const candidates = state.data.asset_snapshot
      .filter((r) => r.year_month < targetYm)
      .sort((a, b) => b.year_month.localeCompare(a.year_month));
    return candidates.length > 0 ? candidates[0] : null;
  }

  function updateAssetLivePreview() {
    const cashVal = parseMoneyInput(document.getElementById("input-asset-cash").value) || 0;
    const bankVal = parseMoneyInput(document.getElementById("input-asset-bank").value) || 0;
    const total = cashVal + bankVal;

    document.getElementById("asset-live-total").textContent = formatNTD(total);

    const prev = getPreviousAssetSnapshot(state.selectedYm);
    const prevLabel = document.getElementById("asset-prev-label");
    const diffBadge = document.getElementById("asset-live-diff");

    if (!prev) {
      prevLabel.textContent = "與前一已盤點月份相比";
      diffBadge.className = "diff-badge neutral";
      diffBadge.textContent = "尚無前期紀錄";
      return;
    }

    const prevTotal = (Number(prev.cash_total) || 0) + (Number(prev.bank_total) || 0);
    const diff = total - prevTotal;
    prevLabel.textContent = `較前期（${prev.year_month}）資產增減`;

    if (diff > 0) {
      diffBadge.className = "diff-badge pos";
      diffBadge.textContent = `+${formatNTD(diff)}`;
    } else if (diff < 0) {
      diffBadge.className = "diff-badge neg";
      diffBadge.textContent = formatNTD(diff);
    } else {
      diffBadge.className = "diff-badge neutral";
      diffBadge.textContent = "NT$ 0（持平）";
    }
  }

  function renderAssetsTab() {
    populateAssetInputsForSelectedYm();
    renderAssetLineChartSvg();

    const listEl = document.getElementById("asset-history-list");
    if (state.data.asset_snapshot.length === 0) {
      listEl.innerHTML = `<div class="empty-state">尚無歷史盤點紀錄</div>`;
      return;
    }

    const sortedDesc = [...state.data.asset_snapshot].sort((a, b) =>
      b.year_month.localeCompare(a.year_month)
    );

    listEl.innerHTML = sortedDesc
      .map((item, idx) => {
        const total = (Number(item.cash_total) || 0) + (Number(item.bank_total) || 0);
        const older = sortedDesc[idx + 1];
        let diffHtml = "";
        if (older) {
          const olderTotal = (Number(older.cash_total) || 0) + (Number(older.bank_total) || 0);
          const d = total - olderTotal;
          const color = d > 0 ? "#047857" : d < 0 ? "#DC2626" : "#64748B";
          const sign = d > 0 ? "+" : "";
          diffHtml = `<span style="font-size:11.5px;font-weight:700;color:${color};">${sign}${formatNTD(d)}</span>`;
        }

        const isCurrent = item.year_month === state.selectedYm;
        return `
          <button type="button" class="recent-row-btn ${isCurrent ? "is-current" : ""}" data-select-ym="${item.year_month}">
            <div>
              <strong style="font-size:14px;color:#0F172A;">${item.year_month}</strong>
              <div style="font-size:11.5px;color:#64748B;margin-top:2px;">
                現金 ${formatShortWan(item.cash_total)} ＋ 戶頭 ${formatShortWan(item.bank_total)}
              </div>
            </div>
            <div style="text-align:right;">
              <strong style="display:block;font-size:15px;color:#0F766E;">${formatNTD(total)}</strong>
              ${diffHtml}
            </div>
          </button>
        `;
      })
      .join("");
  }

  function renderAssetLineChartSvg() {
    const container = document.getElementById("asset-line-chart");
    const sortedAsc = [...state.data.asset_snapshot]
      .sort((a, b) => a.year_month.localeCompare(b.year_month))
      .slice(-12);

    if (sortedAsc.length === 0) {
      container.innerHTML = `<div class="empty-state">完成首次盤點後將自動繪製資產趨勢折線圖</div>`;
      return;
    }

    const width = 340;
    const height = 175;
    const padX = 28;
    const padTop = 26;
    const padBottom = 30;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;

    const totals = sortedAsc.map((r) => (Number(r.cash_total) || 0) + (Number(r.bank_total) || 0));
    const minVal = Math.min(...totals);
    const maxVal = Math.max(...totals);
    const span = maxVal - minVal || Math.max(1, maxVal * 0.2);

    const points = sortedAsc.map((r, i) => {
      const total = totals[i];
      const x =
        sortedAsc.length === 1
          ? width / 2
          : padX + (i / (sortedAsc.length - 1)) * plotW;
      const y =
        maxVal === minVal
          ? padTop + plotH / 2
          : padTop + plotH - ((total - minVal) / span) * plotH;
      return { x, y, ym: r.year_month, total };
    });

    const polylinePoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaPoints =
      points.length > 1
        ? `${points[0].x.toFixed(1)},${padTop + plotH} ${polylinePoints} ${points[points.length - 1].x.toFixed(1)},${padTop + plotH}`
        : "";

    const dotsSvg = points
      .map((p, idx) => {
        const showLabel =
          points.length <= 6 || idx === 0 || idx === points.length - 1 || idx % 2 === 0;
        const shortYm = `${p.ym.slice(2, 4)}/${p.ym.slice(5, 7)}`;
        return `
          <g>
            <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#FFFFFF" stroke="#0F766E" stroke-width="2.5" />
            ${
              showLabel
                ? `<text x="${p.x.toFixed(1)}" y="${Math.max(13, p.y - 8).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="#0F766E">${formatShortWan(p.total)}</text>
                   <text x="${p.x.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="10" fill="#64748B">${shortYm}</text>`
                : ""
            }
          </g>
        `;
      })
      .join("");

    container.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="175" role="img">
        <defs>
          <linearGradient id="assetAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#14B8A6" stop-opacity="0.26" />
            <stop offset="100%" stop-color="#14B8A6" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        <line x1="${padX}" y1="${padTop + plotH}" x2="${width - padX}" y2="${padTop + plotH}" stroke="#E2E8F0" stroke-width="1" />
        ${areaPoints ? `<polygon points="${areaPoints}" fill="url(#assetAreaGrad)" />` : ""}
        ${
          points.length > 1
            ? `<polyline fill="none" stroke="#0F766E" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" points="${polylinePoints}" />`
            : ""
        }
        ${dotsSvg}
      </svg>
    `;
  }

  // ==================== 全域重繪與分頁切換 ====================
  function renderAll() {
    renderHeaderSyncStatus();
    renderSharedYmBar();
    renderOverviewTab();
    renderSalaryTab();
    renderSavingsTab();
    renderAssetsTab();
  }

  function switchTab(tabName, targetYm = null, targetClinic = null) {
    state.activeTab = tabName;
    if (targetYm && ALL_YMS.includes(targetYm)) {
      state.selectedYm = targetYm;
    }
    if (targetClinic) {
      state.selectedClinic = targetClinic;
    }

    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `tab-${tabName}`);
    });

    document.querySelectorAll(".tab-item").forEach((btn) => {
      const isCurrent = btn.dataset.tab === tabName;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-selected", String(isCurrent));
    });

    renderAll();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function changeSelectedYm(newYm) {
    if (!ALL_YMS.includes(newYm)) return;
    state.selectedYm = newYm;
    document.getElementById("input-savings-cash").value = "";
    document.getElementById("input-savings-bank").value = "";
    renderSharedYmBar();
    if (state.activeTab === "salary") renderSalaryTab();
    if (state.activeTab === "savings") renderSavingsTab();
    if (state.activeTab === "assets") renderAssetsTab();
  }

  // ==================== 通用對話框控制 ====================
  function openCustomDialog({ title, message, extraHtml = "", buttons = [] }) {
    const modal = document.getElementById("modal-dialog");
    document.getElementById("dialog-title").textContent = title;
    document.getElementById("dialog-message").textContent = message;

    const extraEl = document.getElementById("dialog-extra");
    if (extraHtml) {
      extraEl.innerHTML = extraHtml;
      extraEl.classList.remove("hidden");
    } else {
      extraEl.innerHTML = "";
      extraEl.classList.add("hidden");
    }

    const actionsEl = document.getElementById("dialog-actions");
    actionsEl.innerHTML = "";
    buttons.forEach((b) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `dialog-btn ${b.variant || "cancel"}`;
      btn.textContent = b.label;
      btn.addEventListener("click", () => {
        if (b.onClick) {
          const shouldClose = b.onClick();
          if (shouldClose !== false) closeCustomDialog();
        } else {
          closeCustomDialog();
        }
      });
      actionsEl.appendChild(btn);
    });

    modal.classList.remove("hidden");
  }

  function closeCustomDialog() {
    document.getElementById("modal-dialog").classList.add("hidden");
  }

  // ==================== 業務邏輯：薪水新增／覆蓋／修改／刪除 ====================
  function upsertSalaryLocal(id, ym, clinic, amount) {
    const idx = state.data.salary_log.findIndex((r) => r.id === id);
    const entry = {
      id,
      year_month: ym,
      clinic,
      amount,
      updated_at: nowIso()
    };
    if (idx >= 0) {
      state.data.salary_log[idx] = entry;
    } else {
      state.data.salary_log.push(entry);
    }
    enqueueOperation({
      action: "upsert_salary",
      id,
      year_month: ym,
      clinic,
      amount
    });
  }

  function deleteSalaryLocal(id) {
    state.data.salary_log = state.data.salary_log.filter((r) => r.id !== id);
    enqueueOperation({
      action: "delete_salary",
      id
    });
  }

  function handleSalaryFormSubmit(e) {
    e.preventDefault();
    const inputEl = document.getElementById("input-salary-amount");
    const amount = parseMoneyInput(inputEl.value);
    if (!amount || amount <= 0) {
      showToast("請輸入大於 0 的薪水金額");
      inputEl.focus();
      return;
    }

    const ym = state.selectedYm;
    const clinic = state.selectedClinic;
    const duplicates = state.data.salary_log.filter(
      (r) => r.year_month === ym && r.clinic === clinic
    );

    if (duplicates.length === 0) {
      upsertSalaryLocal(genId(), ym, clinic, amount);
      inputEl.value = "";
      renderAll();
      showToast(`已儲存 ${ym} ${clinic} 薪水`);
      return;
    }

    const existingSum = duplicates.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    openCustomDialog({
      title: `${ym}「${clinic}」已有薪水紀錄`,
      message: `目前已登記金額為 ${formatNTD(existingSum)}，你要將原紀錄覆蓋為 ${formatNTD(amount)}，還是另外新增一筆紀錄？`,
      buttons: [
        {
          label: `覆蓋更新原金額（改為 ${formatNTD(amount)}）`,
          variant: "primary",
          onClick: () => {
            const primaryId = duplicates[0].id;
            // 若同月同診所有多筆舊紀錄，先清除多餘筆數再更新主筆
            for (let i = 1; i < duplicates.length; i++) {
              deleteSalaryLocal(duplicates[i].id);
            }
            upsertSalaryLocal(primaryId, ym, clinic, amount);
            inputEl.value = "";
            renderAll();
            showToast(`已更新 ${ym} ${clinic} 薪水`);
          }
        },
        {
          label: "另新增一筆紀錄",
          variant: "secondary",
          onClick: () => {
            upsertSalaryLocal(genId(), ym, clinic, amount);
            inputEl.value = "";
            renderAll();
            showToast(`已另新增一筆 ${ym} ${clinic} 薪水`);
          }
        },
        {
          label: "取消",
          variant: "cancel"
        }
      ]
    });
  }

  function openEditSalaryModal(id) {
    const item = state.data.salary_log.find((r) => r.id === id);
    if (!item) return;

    openCustomDialog({
      title: `編輯 ${item.year_month} ${item.clinic} 薪水`,
      message: "可直接修改金額或刪除此筆薪水紀錄：",
      extraHtml: `
        <input
          id="dialog-salary-input"
          type="text"
          inputmode="numeric"
          pattern="[0-9]*"
          class="money-input"
          value="NT$ ${Number(item.amount).toLocaleString("en-US")}"
        />
      `,
      buttons: [
        {
          label: "儲存修改",
          variant: "primary",
          onClick: () => {
            const newAmt = parseMoneyInput(document.getElementById("dialog-salary-input").value);
            if (!newAmt || newAmt <= 0) {
              showToast("金額須大於 0");
              return false;
            }
            upsertSalaryLocal(item.id, item.year_month, item.clinic, newAmt);
            renderAll();
            showToast("已更新薪水紀錄");
          }
        },
        {
          label: "刪除此筆紀錄",
          variant: "danger",
          onClick: () => {
            deleteSalaryLocal(item.id);
            renderAll();
            showToast("已刪除該筆薪水紀錄");
          }
        },
        {
          label: "取消",
          variant: "cancel"
        }
      ]
    });

    bindMoneyInput(document.getElementById("dialog-salary-input"));
  }

  // ==================== 業務邏輯：存錢手動確認 ====================
  function updateSavingsLocal(ym, field, amount) {
    let rec = state.data.savings_monthly.find((r) => r.year_month === ym);
    if (!rec) {
      rec = {
        year_month: ym,
        cash_saved: 0,
        bank_saved: 0,
        updated_at: nowIso()
      };
      state.data.savings_monthly.push(rec);
    }

    if (field === "cash") rec.cash_saved = amount;
    if (field === "bank") rec.bank_saved = amount;
    rec.updated_at = nowIso();

    enqueueOperation({
      action: "upsert_savings",
      year_month: ym,
      cash_saved: rec.cash_saved,
      bank_saved: rec.bank_saved
    });

    renderAll();
  }

  // ==================== 業務邏輯：盤點儲存與刪除 ====================
  function handleAssetFormSubmit(e) {
    e.preventDefault();
    const cashVal = parseMoneyInput(document.getElementById("input-asset-cash").value);
    const bankVal = parseMoneyInput(document.getElementById("input-asset-bank").value);

    if (cashVal === null && bankVal === null) {
      showToast("請輸入現金或戶頭盤點金額");
      return;
    }

    const cashTotal = cashVal || 0;
    const bankTotal = bankVal || 0;
    const total = cashTotal + bankTotal;
    const ym = state.selectedYm;

    const idx = state.data.asset_snapshot.findIndex((r) => r.year_month === ym);
    const snapshot = {
      year_month: ym,
      cash_total: cashTotal,
      bank_total: bankTotal,
      total,
      updated_at: nowIso()
    };

    if (idx >= 0) {
      state.data.asset_snapshot[idx] = snapshot;
    } else {
      state.data.asset_snapshot.push(snapshot);
    }

    enqueueOperation({
      action: "upsert_asset",
      year_month: ym,
      cash_total: cashTotal,
      bank_total: bankTotal
    });

    renderAll();
    showToast(`已儲存 ${ym} 資產盤點`);
  }

  function handleDeleteAssetMonth() {
    const ym = state.selectedYm;
    openCustomDialog({
      title: `刪除 ${ym} 盤點紀錄？`,
      message: "刪除後該月份將恢復為「未盤點」狀態。",
      buttons: [
        {
          label: "確定刪除",
          variant: "danger",
          onClick: () => {
            state.data.asset_snapshot = state.data.asset_snapshot.filter((r) => r.year_month !== ym);
            enqueueOperation({
              action: "delete_asset",
              year_month: ym
            });
            renderAll();
            showToast(`已刪除 ${ym} 盤點紀錄`);
          }
        },
        {
          label: "取消",
          variant: "cancel"
        }
      ]
    });
  }

  // ==================== 設定抽屜控制 ====================
  function openSettingsModal() {
    document.getElementById("input-gas-url").value = state.config.gasUrl;
    document.getElementById("input-gas-pin").value = state.config.pin;
    setMoneyInputValue(document.getElementById("input-goal-cash"), state.data.settings.cash_goal);
    setMoneyInputValue(document.getElementById("input-goal-bank"), state.data.settings.bank_goal);
    renderHeaderSyncStatus();
    document.getElementById("modal-settings").classList.remove("hidden");
  }

  function closeSettingsModal() {
    document.getElementById("modal-settings").classList.add("hidden");
  }

  function handleSettingsSubmit(e) {
    e.preventDefault();
    const url = document.getElementById("input-gas-url").value.trim();
    const pin = document.getElementById("input-gas-pin").value;
    const cashGoal = parseMoneyInput(document.getElementById("input-goal-cash").value) || DEFAULT_SETTINGS.cash_goal;
    const bankGoal = parseMoneyInput(document.getElementById("input-goal-bank").value) || DEFAULT_SETTINGS.bank_goal;

    if (url && !url.startsWith("https://script.google.com/")) {
      showToast("請輸入正確的 Google Apps Script 網址");
      return;
    }

    const goalsChanged =
      cashGoal !== state.data.settings.cash_goal || bankGoal !== state.data.settings.bank_goal;

    state.config.gasUrl = url;
    state.config.pin = pin;
    saveConfigToLocalStorage();

    state.data.settings.cash_goal = cashGoal;
    state.data.settings.bank_goal = bankGoal;
    saveCacheToLocalStorage();

    if (goalsChanged) {
      enqueueOperation({
        action: "update_settings",
        settings: {
          cash_goal: cashGoal,
          bank_goal: bankGoal
        }
      });
    }

    closeSettingsModal();
    renderAll();

    if (hasCloudConfig()) {
      flushAndSync(true);
    } else {
      showToast("已儲存本機目標設定");
    }
  }

  function exportJsonBackup() {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            exported_at: nowIso(),
            data: state.data
          },
          null,
          2
        )
      ],
      { type: "application/json" }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `財務半年盤整備份_${getTaipeiCurrentYm()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ==================== iOS Safari 專屬動態 PNG App Icon 產生器 ====================
  function setupIosPngTouchIcon() {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 180;
        canvas.height = 180;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, 180, 180);
        const pngDataUrl = canvas.toDataURL("image/png");
        const link = document.getElementById("apple-touch-icon");
        if (link) link.href = pngDataUrl;
      } catch (_) {}
    };
    img.src = "./icon.svg";
  }

  // ==================== 事件綁定 ====================
  function bindEvents() {
    // 底部 4 分頁切換
    document.querySelectorAll(".tab-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // 頂部重新同步與設定
    document.getElementById("btn-manual-sync").addEventListener("click", () => flushAndSync(true));
    document.getElementById("btn-open-settings").addEventListener("click", openSettingsModal);
    document.getElementById("btn-banner-setup").addEventListener("click", openSettingsModal);
    document.getElementById("btn-close-settings").addEventListener("click", closeSettingsModal);
    document.getElementById("modal-settings").addEventListener("click", (e) => {
      if (e.target.id === "modal-settings") closeSettingsModal();
    });

    // PIN 顯示隱藏
    document.getElementById("btn-toggle-pin").addEventListener("click", (e) => {
      const pinInput = document.getElementById("input-gas-pin");
      const isPwd = pinInput.type === "password";
      pinInput.type = isPwd ? "text" : "password";
      e.currentTarget.textContent = isPwd ? "隱藏" : "顯示";
    });

    document.getElementById("form-settings").addEventListener("submit", handleSettingsSubmit);
    document.getElementById("btn-force-pull").addEventListener("click", () => {
      closeSettingsModal();
      flushAndSync(true);
    });
    document.getElementById("btn-export-json").addEventListener("click", exportJsonBackup);

    // 共用年月選擇器與上下月按鈕
    document.getElementById("shared-ym-select").addEventListener("change", (e) => {
      changeSelectedYm(e.target.value);
    });
    document.getElementById("btn-prev-ym").addEventListener("click", () => {
      changeSelectedYm(shiftYm(state.selectedYm, -1));
    });
    document.getElementById("btn-next-ym").addEventListener("click", () => {
      changeSelectedYm(shiftYm(state.selectedYm, 1));
    });

    // 總覽半年區間切換
    document.querySelectorAll("[data-range-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.overviewMode = btn.dataset.rangeMode;
        renderOverviewTab();
      });
    });

    document.getElementById("overview-year-select").addEventListener("change", (e) => {
      state.overviewYear = parseInt(e.target.value, 10);
      renderOverviewTab();
    });

    document.getElementById("btn-prev-half").addEventListener("click", () => {
      if (state.overviewMode === "H2") {
        state.overviewMode = "H1";
      } else if (state.overviewYear > MIN_YEAR) {
        state.overviewYear -= 1;
        state.overviewMode = "H2";
      }
      renderOverviewTab();
    });

    document.getElementById("btn-next-half").addEventListener("click", () => {
      if (state.overviewMode === "H1") {
        state.overviewMode = "H2";
      } else if (state.overviewYear < MAX_YEAR) {
        state.overviewYear += 1;
        state.overviewMode = "H1";
      }
      renderOverviewTab();
    });

    document.getElementById("custom-start-ym").addEventListener("change", (e) => {
      syncCustomRangeSelectorsFromStart(e.target.value);
      renderOverviewTab();
    });

    document.getElementById("custom-end-ym").addEventListener("change", (e) => {
      const endIdx = ALL_YMS.indexOf(e.target.value);
      if (endIdx >= 5) {
        syncCustomRangeSelectorsFromStart(ALL_YMS[endIdx - 5]);
        renderOverviewTab();
      }
    });

    // 總覽 6 個月矩陣點擊跳轉
    document.getElementById("overview-matrix-body").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-jump-tab]");
      if (!btn) return;
      switchTab(btn.dataset.jumpTab, btn.dataset.jumpYm, btn.dataset.jumpClinic || null);
    });

    // 薪水表單與清單互動
    document.querySelectorAll(".clinic-select-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedClinic = btn.dataset.clinic;
        renderSalaryTab();
      });
    });

    document.getElementById("form-salary").addEventListener("submit", handleSalaryFormSubmit);

    document.getElementById("salary-history-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edit-salary-id]");
      if (!btn) return;
      openEditSalaryModal(btn.dataset.editSalaryId);
    });

    // 存錢一鍵達標與自訂儲存
    document.getElementById("btn-quick-cash").addEventListener("click", () => {
      const goal = Number(state.data.settings.cash_goal) || DEFAULT_SETTINGS.cash_goal;
      updateSavingsLocal(state.selectedYm, "cash", goal);
      showToast(`${state.selectedYm} 現金存款已達標！`);
    });

    document.getElementById("btn-quick-bank").addEventListener("click", () => {
      const goal = Number(state.data.settings.bank_goal) || DEFAULT_SETTINGS.bank_goal;
      updateSavingsLocal(state.selectedYm, "bank", goal);
      showToast(`${state.selectedYm} 帳戶存款已達標！`);
    });

    document.getElementById("btn-save-cash").addEventListener("click", () => {
      const input = document.getElementById("input-savings-cash");
      const val = parseMoneyInput(input.value);
      if (val === null) {
        showToast("請輸入金額（若要重設請輸入 0）");
        return;
      }
      updateSavingsLocal(state.selectedYm, "cash", val);
      input.value = "";
      showToast(`已更新 ${state.selectedYm} 現金存款`);
    });

    document.getElementById("btn-save-bank").addEventListener("click", () => {
      const input = document.getElementById("input-savings-bank");
      const val = parseMoneyInput(input.value);
      if (val === null) {
        showToast("請輸入金額（若要重設請輸入 0）");
        return;
      }
      updateSavingsLocal(state.selectedYm, "bank", val);
      input.value = "";
      showToast(`已更新 ${state.selectedYm} 帳戶存款`);
    });

    document.getElementById("savings-recent-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-select-ym]");
      if (!btn) return;
      changeSelectedYm(btn.dataset.selectYm);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // 盤點表單與歷史清單互動
    document.getElementById("form-assets").addEventListener("submit", handleAssetFormSubmit);
    document.getElementById("btn-delete-asset").addEventListener("click", handleDeleteAssetMonth);

    document.getElementById("asset-history-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-select-ym]");
      if (!btn) return;
      changeSelectedYm(btn.dataset.selectYm);
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // 金額輸入框千分位與 NT$ 自動格式化
    bindMoneyInput(document.getElementById("input-salary-amount"));
    bindMoneyInput(document.getElementById("input-savings-cash"));
    bindMoneyInput(document.getElementById("input-savings-bank"));
    bindMoneyInput(document.getElementById("input-asset-cash"), updateAssetLivePreview);
    bindMoneyInput(document.getElementById("input-asset-bank"), updateAssetLivePreview);
    bindMoneyInput(document.getElementById("input-goal-cash"));
    bindMoneyInput(document.getElementById("input-goal-bank"));

    // 網路恢復自動觸發背景同步
    window.addEventListener("online", () => {
      if (hasCloudConfig()) flushAndSync(false);
    });
  }

  // ==================== 啟動流程 ====================
  function init() {
    loadFromLocalStorage();
    populateYearMonthSelectors();
    bindEvents();
    renderAll();
    setupIosPngTouchIcon();

    // 註冊 Service Worker 支援靜態殼層離線秒開
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    // 若已設定 GAS 連線，背景自動同步；若首次開啟無任何設定與紀錄，自動開啟設定頁引導
    if (hasCloudConfig()) {
      flushAndSync(false);
    } else if (
      state.data.salary_log.length === 0 &&
      state.data.savings_monthly.length === 0 &&
      state.data.asset_snapshot.length === 0
    ) {
      openSettingsModal();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
