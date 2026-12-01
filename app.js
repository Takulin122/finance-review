(() => {
  "use strict";

  // ==================== 常數設定 ====================
  const MIN_YEAR = 2026;
  const MAX_YEAR = 2065;
  const MIN_YM = "2026-01";
  const MAX_YM = "2065-12";

  // 存錢目標固定自 2026.07 開始按月累加
  const GOAL_START_YEAR = 2026;
  const GOAL_START_MONTH = 7;

  const STORAGE_KEYS = {
    CONFIG: "fr_pwa_config_v1",
    CACHE: "fr_pwa_cache_v3",
    LEGACY_CACHE: "fr_pwa_cache_v1",
    QUEUE: "fr_pwa_queue_v3"
  };

  const DEFAULT_SETTINGS = {
    cash_goal: 80000,
    bank_goal: 45000
  };

  // 建立 2026-01 ~ 2065-12 連續 480 個月份陣列（供薪水回溯與半年薪水總覽使用）
  const ALL_YMS = [];
  for (let y = MIN_YEAR; y <= MAX_YEAR; y++) {
    for (let m = 1; m <= 12; m++) {
      ALL_YMS.push(`${y}-${String(m).padStart(2, "0")}`);
    }
  }

  // ==================== 台灣時區當下日期偵測 ====================
  function getTaipeiNowParts() {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      }).formatToParts(new Date());
      const get = (t) => parts.find((p) => p.type === t)?.value || "";
      const year = parseInt(get("year") || "2026", 10);
      const month = parseInt(get("month") || "12", 10);
      const ym = `${year}-${String(month).padStart(2, "0")}`;
      const dateTimeStr = `${year}-${String(month).padStart(2, "0")}-${get("day")} ${get("hour")}:${get("minute")}`;
      return {
        year,
        month,
        ym: ym < MIN_YM ? MIN_YM : ym > MAX_YM ? MAX_YM : ym,
        dotYm: `${year}.${String(month).padStart(2, "0")}`,
        dateTimeStr
      };
    } catch (_) {
      return {
        year: 2026,
        month: 12,
        ym: "2026-12",
        dotYm: "2026.12",
        dateTimeStr: "2026-12-01 00:00"
      };
    }
  }

  /**
   * 偵測台灣當下日期，計算自 2026.07 起至當下月份應累計的月數與目標金額
   * 例如：2026.07 -> 1 個月；2026.12 -> 6 個月；2027.01 -> 7 個月
   */
  function computeCurrentGoalStatus() {
    const now = getTaipeiNowParts();
    const rawMonths = (now.year - GOAL_START_YEAR) * 12 + (now.month - GOAL_START_MONTH) + 1;
    const monthsCount = Math.max(1, rawMonths);
    const isBeforeStart = rawMonths < 1;

    const cashMonthly = Number(state.data.settings.cash_goal) || DEFAULT_SETTINGS.cash_goal;
    const bankMonthly = Number(state.data.settings.bank_goal) || DEFAULT_SETTINGS.bank_goal;

    const cashTarget = cashMonthly * monthsCount;
    const bankTarget = bankMonthly * monthsCount;
    const totalTarget = cashTarget + bankTarget;

    let cashSaved = 0;
    let bankSaved = 0;
    state.data.deposit_log.forEach((item) => {
      const amt = Number(item.amount) || 0;
      if (item.bucket === "bank") {
        bankSaved += amt;
      } else {
        cashSaved += amt;
      }
    });

    const totalSaved = cashSaved + bankSaved;

    // 差額(<0) 與 餘額(>=0)
    const cashDiff = cashSaved - cashTarget;
    const bankDiff = bankSaved - bankTarget;
    const totalDiff = totalSaved - totalTarget;

    return {
      dotYm: now.dotYm,
      isBeforeStart,
      monthsCount,
      cashMonthly,
      bankMonthly,
      cashTarget,
      bankTarget,
      totalTarget,
      cashSaved,
      bankSaved,
      totalSaved,
      cashDiff,
      bankDiff,
      totalDiff
    };
  }

  // ==================== 全域狀態 ====================
  const initNow = getTaipeiNowParts();

  const state = {
    activeTab: "savings", // savings | salary | overview
    selectedYm: initNow.ym,
    selectedClinic: "皓品",
    activeDepositBucket: "cash", // cash | bank

    // 半年薪水區間狀態
    overviewMode: initNow.month <= 6 ? "H1" : "H2",
    overviewYear: Math.min(MAX_YEAR, Math.max(MIN_YEAR, initNow.year)),
    customStartYm: shiftYm(initNow.ym, -5),

    config: {
      gasUrl: "",
      pin: ""
    },

    data: {
      deposit_log: [],
      salary_log: [],
      settings: { ...DEFAULT_SETTINGS }
    },
    lastSyncAt: "",

    pendingQueue: [],
    syncStatus: "offline",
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

  function formatDiffSigned(diffAmount) {
    const n = Math.round(Number(diffAmount) || 0);
    if (n < 0) {
      return `-NT$ ${Math.abs(n).toLocaleString("en-US")}`;
    }
    return `+NT$ ${n.toLocaleString("en-US")}`;
  }

  function formatShortWan(amount) {
    const n = Number(amount) || 0;
    if (n === 0) return "0";
    const abs = Math.abs(n);
    const sign = n < 0 ? "-" : "";
    if (abs >= 10000) {
      const wan = abs / 10000;
      const fixed = Number.isInteger(wan) ? String(wan) : wan.toFixed(1).replace(/\.0$/, "");
      return `${sign}${fixed}萬`;
    }
    return `${sign}${abs.toLocaleString("en-US")}`;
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

  function genId(prefix = "rec") {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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

  // ==================== 本地快取與無痛升級遷移 ====================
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
      } else {
        // 若使用者在舊版已有薪水紀錄，自動無痛保留遷移過來
        const legacy = localStorage.getItem(STORAGE_KEYS.LEGACY_CACHE);
        if (legacy) {
          const parsedLegacy = JSON.parse(legacy);
          if (parsedLegacy && parsedLegacy.data) {
            if (Array.isArray(parsedLegacy.data.salary_log)) {
              state.data.salary_log = parsedLegacy.data.salary_log;
            }
            if (parsedLegacy.data.settings) {
              state.data.settings = {
                cash_goal: Number(parsedLegacy.data.settings.cash_goal) || DEFAULT_SETTINGS.cash_goal,
                bank_goal: Number(parsedLegacy.data.settings.bank_goal) || DEFAULT_SETTINGS.bank_goal
              };
            }
            saveCacheToLocalStorage();
          }
        }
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
    if (Array.isArray(serverData.deposit_log)) {
      state.data.deposit_log = serverData.deposit_log;
    }
    if (Array.isArray(serverData.salary_log)) {
      state.data.salary_log = serverData.salary_log;
    }
    const s = serverData.settings || {};
    state.data.settings = {
      cash_goal: Number(s.cash_goal) > 0 ? Number(s.cash_goal) : DEFAULT_SETTINGS.cash_goal,
      bank_goal: Number(s.bank_goal) > 0 ? Number(s.bank_goal) : DEFAULT_SETTINGS.bank_goal
    };
    if (persist) {
      saveCacheToLocalStorage();
    }
  }

  // ==================== GAS 雲端同步引擎 ====================
  function hasCloudConfig() {
    return Boolean(state.config.gasUrl && state.config.pin);
  }

  function setSyncUiStatus(status, customMsg = "") {
    state.syncStatus = status;
    state.syncErrorMsg = customMsg;
    renderHeaderSyncStatus();
  }

  function enqueueOperations(opsArray) {
    const now = nowIso();
    opsArray.forEach((op) => {
      state.pendingQueue.push({
        ...op,
        updated_at: now
      });
    });
    saveQueueToLocalStorage();
    saveCacheToLocalStorage();

    if (hasCloudConfig()) {
      flushAndSync(false);
    } else {
      setSyncUiStatus("offline");
    }
  }

  function enqueueOperation(op) {
    enqueueOperations([op]);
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

        state.pendingQueue.splice(0, batch.length);
        saveQueueToLocalStorage();

        if (state.pendingQueue.length === 0 && result.data) {
          applyServerSnapshot(result.data, true);
        }
      }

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

  // ==================== 初始化年月下拉選單 ====================
  function populateYearMonthSelectors() {
    const sharedSelect = document.getElementById("shared-ym-select");
    sharedSelect.innerHTML = ALL_YMS.map(
      (ym) => `<option value="${ym}">${ym}</option>`
    ).join("");
    sharedSelect.value = state.selectedYm;

    const yearSelect = document.getElementById("overview-year-select");
    const yearOpts = [];
    for (let y = MIN_YEAR; y <= MAX_YEAR; y++) {
      yearOpts.push(`<option value="${y}">${y} 年</option>`);
    }
    yearSelect.innerHTML = yearOpts.join("");
    yearSelect.value = String(state.overviewYear);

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

  // ==================== 畫面渲染：頂部狀態列 ====================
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
        text.textContent = `本機快取（待傳 ${qLen}）`;
      } else {
        text.textContent = "離線／本機模式";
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
        : "上次同步：尚未綁定雲端試算表";
    }
  }

  function renderSharedYmBar() {
    const bar = document.getElementById("shared-ym-bar");
    // 只有「薪水登記」分頁需要切換月份；存錢頁與總覽頁不顯示頂部月份列
    if (state.activeTab === "salary") {
      bar.classList.remove("hidden");
    } else {
      bar.classList.add("hidden");
    }

    const select = document.getElementById("shared-ym-select");
    if (select.value !== state.selectedYm) {
      select.value = state.selectedYm;
    }

    const idx = ALL_YMS.indexOf(state.selectedYm);
    document.getElementById("btn-prev-ym").disabled = idx <= 0;
    document.getElementById("btn-next-ym").disabled = idx >= ALL_YMS.length - 1;
  }

  // ==================== 畫面渲染：分頁 1 存錢目標（不以月份分，紅字差額／綠字餘額） ====================
  function renderSavingsTab() {
    const st = computeCurrentGoalStatus();

    // 頂部自動偵測日期膠囊
    document.getElementById("board-date-badge").textContent = st.isBeforeStart
      ? `當下：${st.dotYm}（預覽 2026.07 首月目標）`
      : `當下：${st.dotYm}（自 2026.07 起累計 ${st.monthsCount} 個月）`;

    // 總計差額（紅）／餘額（綠）
    const totalLabelEl = document.getElementById("total-diff-label");
    const totalNumEl = document.getElementById("total-diff-amount");
    const totalSubEl = document.getElementById("total-diff-sub");

    if (st.totalDiff < 0) {
      totalLabelEl.textContent = "目前總差額（尚未達標）";
      totalNumEl.className = "diff-hero-num is-deficit";
      totalNumEl.textContent = formatDiffSigned(st.totalDiff);
    } else {
      totalLabelEl.textContent = st.totalDiff > 0 ? "目前總餘額（超出目標可花用）" : "目前總餘額（剛好達標 ✓）";
      totalNumEl.className = "diff-hero-num is-surplus";
      totalNumEl.textContent = formatDiffSigned(st.totalDiff);
    }
    totalSubEl.textContent = `目前已存 ${formatNTD(st.totalSaved)} ／ 當下目標 ${formatNTD(st.totalTarget)}`;

    // 現金小卡（餘額綠、差額紅）
    document.querySelector("#tab-savings .bucket-card:nth-child(1) .bucket-rule").textContent =
      `月存 ${formatShortWan(st.cashMonthly)}`;
    const cashDiffEl = document.getElementById("cash-diff-pill");
    if (st.cashDiff < 0) {
      cashDiffEl.className = "bucket-diff-num is-deficit";
      cashDiffEl.textContent = `差額 ${formatDiffSigned(st.cashDiff)}`;
    } else {
      cashDiffEl.className = "bucket-diff-num is-surplus";
      cashDiffEl.textContent = `餘額 ${formatDiffSigned(st.cashDiff)}`;
    }
    const cashPct = st.cashTarget > 0 ? Math.max(0, Math.min(100, Math.round((st.cashSaved / st.cashTarget) * 100))) : 0;
    document.getElementById("cash-progress-bar").style.width = `${cashPct}%`;
    document.getElementById("cash-saved-val").textContent = formatNTD(st.cashSaved);
    document.getElementById("cash-target-val").textContent = formatNTD(st.cashTarget);

    // 帳戶小卡（餘額綠、差額紅）
    document.querySelector("#tab-savings .bucket-card:nth-child(2) .bucket-rule").textContent =
      `月存 ${formatShortWan(st.bankMonthly)}`;
    const bankDiffEl = document.getElementById("bank-diff-pill");
    if (st.bankDiff < 0) {
      bankDiffEl.className = "bucket-diff-num is-deficit";
      bankDiffEl.textContent = `差額 ${formatDiffSigned(st.bankDiff)}`;
    } else {
      bankDiffEl.className = "bucket-diff-num is-surplus";
      bankDiffEl.textContent = `餘額 ${formatDiffSigned(st.bankDiff)}`;
    }
    const bankPct = st.bankTarget > 0 ? Math.max(0, Math.min(100, Math.round((st.bankSaved / st.bankTarget) * 100))) : 0;
    document.getElementById("bank-progress-bar").style.width = `${bankPct}%`;
    document.getElementById("bank-saved-val").textContent = formatNTD(st.bankSaved);
    document.getElementById("bank-target-val").textContent = formatNTD(st.bankTarget);

    // 隨時存錢明細列表（由新到舊）
    const countEl = document.getElementById("deposit-records-count");
    const listEl = document.getElementById("deposit-history-list");
    countEl.textContent = `共 ${state.data.deposit_log.length} 筆`;

    if (state.data.deposit_log.length === 0) {
      listEl.innerHTML = `<div class="empty-state">尚無存錢紀錄，點擊上方「＋ 現金存錢」或「＋ 帳戶存錢」隨時記錄</div>`;
      return;
    }

    const sortedLogs = [...state.data.deposit_log].sort((a, b) =>
      String(b.updated_at || b.date_str).localeCompare(String(a.updated_at || a.date_str))
    );

    listEl.innerHTML = sortedLogs
      .map((item) => {
        const isBank = item.bucket === "bank";
        const amt = Number(item.amount) || 0;
        const amtClass = amt >= 0 ? "is-surplus" : "is-deficit";
        const amtStr = amt >= 0 ? `+${formatNTD(amt)}` : formatNTD(amt);
        const noteText = item.note ? escapeHtml(item.note) : "存入記錄";

        return `
          <button type="button" class="recent-row-btn" data-edit-deposit-id="${escapeHtml(item.id)}">
            <div>
              <div style="display:flex;align-items:center;gap:7px;">
                <span class="deposit-type-tag ${isBank ? "bank" : "cash"}">${isBank ? "帳戶" : "現金"}</span>
                <strong style="font-size:13.5px;color:#0F172A;">${noteText}</strong>
              </div>
              <div style="font-size:11.5px;color:#94A3B8;margin-top:3px;">${escapeHtml(item.date_str || "")}</div>
            </div>
            <strong class="${amtClass}" style="font-size:15.5px;font-weight:800;">${amtStr}</strong>
          </button>
        `;
      })
      .join("");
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

    const listWrap = document.getElementById("salary-history-list");
    if (state.data.salary_log.length === 0) {
      listWrap.innerHTML = `<div class="card empty-state">尚無薪水紀錄，選擇上方年月與診所即可回溯登記</div>`;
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

  // ==================== 畫面渲染：分頁 3 半年總覽 ====================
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
    // 1. 頂部當下存錢目標紅綠摘要
    const st = computeCurrentGoalStatus();
    document.getElementById("ov-date-eyebrow").textContent =
      `自 2026.07 起至 ${st.dotYm}（共 ${st.monthsCount} 個月）`;

    const netBadge = document.getElementById("ov-net-badge");
    if (st.totalDiff < 0) {
      netBadge.className = "diff-inline-badge is-deficit";
      netBadge.textContent = `差額 ${formatDiffSigned(st.totalDiff)}`;
    } else {
      netBadge.className = "diff-inline-badge is-surplus";
      netBadge.textContent = `餘額 ${formatDiffSigned(st.totalDiff)}`;
    }

    document.getElementById("ov-cash-summary").textContent =
      `${formatNTD(st.cashSaved)} / 目標 ${formatShortWan(st.cashTarget)}`;
    const ovCashDiff = document.getElementById("ov-cash-diff");
    ovCashDiff.className = `mini-diff-text ${st.cashDiff < 0 ? "is-deficit" : "is-surplus"}`;
    ovCashDiff.textContent = `${st.cashDiff < 0 ? "差額" : "餘額"} ${formatDiffSigned(st.cashDiff)}`;

    document.getElementById("ov-bank-summary").textContent =
      `${formatNTD(st.bankSaved)} / 目標 ${formatShortWan(st.bankTarget)}`;
    const ovBankDiff = document.getElementById("ov-bank-diff");
    ovBankDiff.className = `mini-diff-text ${st.bankDiff < 0 ? "is-deficit" : "is-surplus"}`;
    ovBankDiff.textContent = `${st.bankDiff < 0 ? "差額" : "餘額"} ${formatDiffSigned(st.bankDiff)}`;

    // 2. 半年薪水區間控制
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
      `薪水統計區間：${months[0]} ～ ${months[5]}（共 6 個月）`;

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

    const matrixHtml = months
      .map((ym) => {
        const sal = monthlySalaryMap[ym];
        const haopinOk = sal.haopin > 0;
        const yuanshengOk = sal.yuansheng > 0;
        const mSum = sal.haopin + sal.yuansheng;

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
            <td style="font-weight:700;color:${mSum > 0 ? "#0F766E" : "#94A3B8"};">
              ${mSum > 0 ? formatNTD(mSum) : "—"}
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

  // ==================== 全域重繪與分頁切換 ====================
  function renderAll() {
    renderHeaderSyncStatus();
    renderSharedYmBar();
    renderSavingsTab();
    renderSalaryTab();
    renderOverviewTab();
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
    renderSharedYmBar();
    if (state.activeTab === "salary") renderSalaryTab();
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

  // ==================== 業務邏輯：隨時記錄存錢（現金／帳戶） ====================
  function openDepositModal(bucket) {
    state.activeDepositBucket = bucket === "bank" ? "bank" : "cash";
    const isBank = state.activeDepositBucket === "bank";
    const st = computeCurrentGoalStatus();

    document.getElementById("deposit-modal-title").textContent = isBank
      ? "記錄帳戶存錢"
      : "記錄現金存錢";
    document.getElementById("btn-submit-deposit").textContent = isBank
      ? "確認存入帳戶"
      : "確認存入現金";

    const amountInput = document.getElementById("input-deposit-amount");
    const noteInput = document.getElementById("input-deposit-note");
    amountInput.value = "";
    noteInput.value = "";

    // 建立常用快捷金額膠囊
    const monthlyAmt = isBank ? st.bankMonthly : st.cashMonthly;
    const currentDiff = isBank ? st.bankDiff : st.cashDiff;
    const chips = [
      { label: `+${formatShortWan(monthlyAmt)}（1個月目標）`, val: monthlyAmt }
    ];

    if (currentDiff < 0 && Math.abs(currentDiff) !== monthlyAmt) {
      chips.push({
        label: `補齊差額 +${formatNTD(Math.abs(currentDiff))}`,
        val: Math.abs(currentDiff)
      });
    }

    const presets = isBank ? [20000, 10000, 5000] : [50000, 20000, 10000];
    presets.forEach((v) => {
      if (v !== monthlyAmt) chips.push({ label: `+${formatShortWan(v)}`, val: v });
    });

    const chipsContainer = document.getElementById("deposit-quick-chips");
    chipsContainer.innerHTML = chips
      .map(
        (c) =>
          `<button type="button" class="quick-chip-btn" data-fill-amt="${c.val}">${escapeHtml(c.label)}</button>`
      )
      .join("");

    document.getElementById("modal-deposit").classList.remove("hidden");
    setTimeout(() => amountInput.focus(), 80);
  }

  function closeDepositModal() {
    document.getElementById("modal-deposit").classList.add("hidden");
  }

  function upsertDepositLocal(id, dateStr, bucket, amount, note) {
    const idx = state.data.deposit_log.findIndex((r) => r.id === id);
    const entry = {
      id,
      date_str: dateStr,
      bucket,
      amount,
      note,
      updated_at: nowIso()
    };
    if (idx >= 0) {
      state.data.deposit_log[idx] = entry;
    } else {
      state.data.deposit_log.push(entry);
    }

    enqueueOperation({
      action: "upsert_deposit",
      id,
      date_str: dateStr,
      bucket,
      amount,
      note
    });
  }

  function deleteDepositLocal(id) {
    state.data.deposit_log = state.data.deposit_log.filter((r) => r.id !== id);
    enqueueOperation({
      action: "delete_deposit",
      id
    });
  }

  function handleDepositSubmit(e) {
    e.preventDefault();
    const amt = parseMoneyInput(document.getElementById("input-deposit-amount").value);
    if (!amt || amt <= 0) {
      showToast("請輸入大於 0 的存入金額");
      return;
    }
    const note = document.getElementById("input-deposit-note").value.trim();
    const nowParts = getTaipeiNowParts();
    const bucket = state.activeDepositBucket;

    upsertDepositLocal(genId("dep"), nowParts.dateTimeStr, bucket, amt, note);
    closeDepositModal();
    renderAll();
    showToast(`已記錄${bucket === "bank" ? "帳戶" : "現金"}存入 ${formatNTD(amt)}`);
  }

  function openEditDepositModal(id) {
    const item = state.data.deposit_log.find((r) => r.id === id);
    if (!item) return;
    const isBank = item.bucket === "bank";
    const isNegative = Number(item.amount) < 0;

    openCustomDialog({
      title: `編輯${isBank ? "帳戶" : "現金"}紀錄`,
      message: isNegative
        ? `時間：${item.date_str}（此筆為負向校準紀錄，若不再需要可直接刪除）`
        : `時間：${item.date_str}，可修改金額、備註或刪除此筆紀錄：`,
      extraHtml: isNegative
        ? ""
        : `
          <div style="display:flex;flex-direction:column;gap:10px;">
            <input
              id="dialog-dep-amount"
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              class="money-input"
              value="NT$ ${Math.abs(Number(item.amount)).toLocaleString("en-US")}"
            />
            <input
              id="dialog-dep-note"
              type="text"
              class="text-input"
              placeholder="備註（選填）"
              value="${escapeHtml(item.note || "")}"
            />
          </div>
        `,
      buttons: [
        ...(isNegative
          ? []
          : [
              {
                label: "儲存修改",
                variant: "primary",
                onClick: () => {
                  const newAmt = parseMoneyInput(document.getElementById("dialog-dep-amount").value);
                  if (!newAmt || newAmt <= 0) {
                    showToast("金額須大於 0");
                    return false;
                  }
                  const newNote = document.getElementById("dialog-dep-note").value.trim();
                  upsertDepositLocal(item.id, item.date_str, item.bucket, newAmt, newNote);
                  renderAll();
                  showToast("已更新存錢紀錄");
                }
              }
            ]),
        {
          label: "刪除此筆紀錄",
          variant: "danger",
          onClick: () => {
            deleteDepositLocal(item.id);
            renderAll();
            showToast("已刪除該筆存錢紀錄");
          }
        },
        {
          label: "取消",
          variant: "cancel"
        }
      ]
    });

    if (!isNegative) {
      bindMoneyInput(document.getElementById("dialog-dep-amount"));
    }
  }

  // ==================== 直接校準目前總額 ====================
  function openCalibrateModal() {
    const st = computeCurrentGoalStatus();
    setMoneyInputValue(document.getElementById("input-cal-cash"), Math.max(0, st.cashSaved));
    setMoneyInputValue(document.getElementById("input-cal-bank"), Math.max(0, st.bankSaved));
    document.getElementById("modal-calibrate").classList.remove("hidden");
  }

  function closeCalibrateModal() {
    document.getElementById("modal-calibrate").classList.add("hidden");
  }

  function handleCalibrateSubmit(e) {
    e.preventDefault();
    const targetCash = parseMoneyInput(document.getElementById("input-cal-cash").value);
    const targetBank = parseMoneyInput(document.getElementById("input-cal-bank").value);

    if (targetCash === null && targetBank === null) {
      showToast("請輸入目前累積現金或帳戶總額");
      return;
    }

    const st = computeCurrentGoalStatus();
    const nowParts = getTaipeiNowParts();
    let changed = false;

    if (targetCash !== null) {
      const deltaCash = targetCash - st.cashSaved;
      if (deltaCash !== 0) {
        upsertDepositLocal(genId("cal"), nowParts.dateTimeStr, "cash", deltaCash, "總額盤點校準");
        changed = true;
      }
    }

    if (targetBank !== null) {
      const deltaBank = targetBank - st.bankSaved;
      if (deltaBank !== 0) {
        upsertDepositLocal(genId("cal"), nowParts.dateTimeStr, "bank", deltaBank, "總額盤點校準");
        changed = true;
      }
    }

    closeCalibrateModal();
    renderAll();
    showToast(changed ? "已校準對齊目前存款總額" : "金額無變動");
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
      upsertSalaryLocal(genId("sal"), ym, clinic, amount);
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
            upsertSalaryLocal(genId("sal"), ym, clinic, amount);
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
      showToast("已儲存目標設定");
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
    a.download = `財務半年盤整備份_${getTaipeiNowParts().ym}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ==================== iOS Safari 專屬動態 PNG App Icon ====================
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
    document.querySelectorAll(".tab-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.getElementById("overview-go-savings").addEventListener("click", () => {
      switchTab("savings");
    });

    // 隨時存錢雙按鈕與 Modal
    document.getElementById("btn-deposit-cash").addEventListener("click", () => openDepositModal("cash"));
    document.getElementById("btn-deposit-bank").addEventListener("click", () => openDepositModal("bank"));
    document.getElementById("btn-close-deposit").addEventListener("click", closeDepositModal);
    document.getElementById("modal-deposit").addEventListener("click", (e) => {
      if (e.target.id === "modal-deposit") closeDepositModal();
    });
    document.getElementById("deposit-quick-chips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-amt]");
      if (!chip) return;
      setMoneyInputValue(document.getElementById("input-deposit-amount"), Number(chip.dataset.fillAmt));
    });
    document.getElementById("form-deposit").addEventListener("submit", handleDepositSubmit);

    // 點擊單筆存錢明細編輯／刪除
    document.getElementById("deposit-history-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edit-deposit-id]");
      if (!btn) return;
      openEditDepositModal(btn.dataset.editDepositId);
    });

    // 直接校準總額 Modal
    document.getElementById("btn-calibrate-totals").addEventListener("click", openCalibrateModal);
    document.getElementById("btn-close-calibrate").addEventListener("click", closeCalibrateModal);
    document.getElementById("modal-calibrate").addEventListener("click", (e) => {
      if (e.target.id === "modal-calibrate") closeCalibrateModal();
    });
    document.getElementById("form-calibrate").addEventListener("submit", handleCalibrateSubmit);

    // 頂部同步與設定
    document.getElementById("btn-manual-sync").addEventListener("click", () => flushAndSync(true));
    document.getElementById("btn-open-settings").addEventListener("click", openSettingsModal);
    document.getElementById("btn-banner-setup").addEventListener("click", openSettingsModal);
    document.getElementById("btn-close-settings").addEventListener("click", closeSettingsModal);
    document.getElementById("modal-settings").addEventListener("click", (e) => {
      if (e.target.id === "modal-settings") closeSettingsModal();
    });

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

    // 薪水回溯月份選擇器
    document.getElementById("shared-ym-select").addEventListener("change", (e) => {
      changeSelectedYm(e.target.value);
    });
    document.getElementById("btn-prev-ym").addEventListener("click", () => {
      changeSelectedYm(shiftYm(state.selectedYm, -1));
    });
    document.getElementById("btn-next-ym").addEventListener("click", () => {
      changeSelectedYm(shiftYm(state.selectedYm, 1));
    });

    // 半年總覽區間切換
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

    // 綁定所有金額欄位自動千分位
    bindMoneyInput(document.getElementById("input-deposit-amount"));
    bindMoneyInput(document.getElementById("input-cal-cash"));
    bindMoneyInput(document.getElementById("input-cal-bank"));
    bindMoneyInput(document.getElementById("input-salary-amount"));
    bindMoneyInput(document.getElementById("input-goal-cash"));
    bindMoneyInput(document.getElementById("input-goal-bank"));

    window.addEventListener("online", () => {
      if (hasCloudConfig()) flushAndSync(false);
    });
  }

  // ==================== 啟動 ====================
  function init() {
    loadFromLocalStorage();
    populateYearMonthSelectors();
    bindEvents();
    renderAll();
    setupIosPngTouchIcon();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    if (hasCloudConfig()) {
      flushAndSync(false);
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
