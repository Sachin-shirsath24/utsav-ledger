// ==============================================================================
// UTSAVLEDGER - APPLICATION JAVASCRIPT
// Handles State, Offline LocalStorage, Live QR, WhatsApp Share & Supabase Sync
// ==============================================================================

// -----------------------------------------------------------------------------
// SUPABASE INIT — Universal Cloud Sync across all devices
// -----------------------------------------------------------------------------
const DEFAULT_SUPABASE_URL = "https://nkbcpqbgmaytqneyphta.supabase.co";
const DEFAULT_SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5rYmNwcWJnbWF5dHFuZXlwaHRhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTI5MjUxODEsImV4cCI6MjEwODUwMTE4MX0.mVtKOt_mSNOIn-xW4fCSj45gCnYx6bnfH2alGh2CA-E";

function purgePersistedAuthTokens(targetStorage) {
  if (!targetStorage) return;
  try {
    const keysToRemove = [];
    for (let i = 0; i < targetStorage.length; i++) {
      const k = targetStorage.key(i);
      if (k && ((k.startsWith("sb-") && k.includes("-auth-token")) || k === "supabase.auth.token")) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach(k => targetStorage.removeItem(k));
  } catch (e) {}
}

function getTabAuthStorage() {
  try {
    const testKey = "__utsav_tab_test__";
    window.sessionStorage.setItem(testKey, "1");
    window.sessionStorage.removeItem(testKey);
    return window.sessionStorage;
  } catch (e) {
    const mem = new Map();
    return {
      getItem: k => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => { mem.set(k, String(v)); },
      removeItem: k => { mem.delete(k); }
    };
  }
}

function initSupabaseFromStorage() {
  // Always pin to the verified project endpoint; purge untrusted overrides & persistent localStorage auth tokens
  try {
    localStorage.removeItem("utsav_sb_url");
    localStorage.removeItem("utsav_sb_key");
    purgePersistedAuthTokens(window.localStorage);
  } catch (e) {}

  try {
    supabaseClient = supabase.createClient(DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_KEY, {
      auth: {
        storage: getTabAuthStorage(),
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    console.log("✅ Supabase client initialized (tab-scoped sessionStorage auth)");

    // Verify database connectivity against public-readable expenses table
    supabaseClient.from("expenses_simple").select("id").limit(1).then(({ error }) => {
      if (!error) {
        updateSupabaseBadge(true, "✅ Cloud Live (Sync Active)");
      } else {
        console.warn("⚠️ Supabase connection warning (check table):", error.message);
        updateSupabaseBadge(false, "⚠️ Cloud Offline (Check SQL)");
      }
    }).catch(err => {
      console.warn("⚠️ Supabase connection catch:", err);
      updateSupabaseBadge(false, "⚠️ Cloud Offline (Local Mode)");
    });

    return true;
  } catch (e) {
    console.warn("⚠️ Supabase init failed:", e);
    supabaseClient = null;
    updateSupabaseBadge(false, "Not Connected");
    return false;
  }
}

function updateSupabaseBadge(connected, text = null) {
  const badge = document.getElementById("supabaseStatusBadge");
  if (!badge) return;
  if (connected) {
    badge.className = "ml-auto text-[9px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300";
    badge.innerText = text || "✅ Cloud Live";
  } else {
    badge.className = "ml-auto text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300";
    badge.innerText = text || "⚠️ Offline Mode";
  }
}

function getTargetBudget() {
  return parseFloat(localStorage.getItem("utsav_target_budget")) || 200000;
}

let collections = [];
let expenses = [];
let volunteers = [];
let galleryItems = [];
let currentReceiptNumber = "SJ-2027-0001";
let supabaseClient = null;
let currentAuthProfile = null; // Verified strictly via Supabase Auth JWT + sync_my_auth_profile RPC

// -----------------------------------------------------------------------------
// CORE UTILITIES: XSS Protection & Indian Standard Time (IST) Helpers
// -----------------------------------------------------------------------------
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function sanitizeSafeUrl(url, allowDataImage = true) {
  if (!url || typeof url !== "string") return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (allowDataImage && /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^assets\/img\/[A-Za-z0-9_.-]+(\?v=\d+)?$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch (e) {}
  return "";
}

function isAllowedImageFile(file, maxSizeMb = 8) {
  if (!file) return false;
  const allowedTypes = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"];
  if (!allowedTypes.includes((file.type || "").toLowerCase())) {
    alert("⚠️ For security reasons, only JPG, PNG, or WEBP photos are allowed (SVG and other file types are blocked).");
    return false;
  }
  if (file.size > maxSizeMb * 1024 * 1024) {
    alert(`⚠️ Photo size must be smaller than ${maxSizeMb} MB.`);
    return false;
  }
  return true;
}

function getLocalDateIso(dateObj = new Date()) {
  // Use Indian Standard Time (Asia/Kolkata, UTC+05:30)
  try {
    const parts = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(dateObj);
    const y = parts.find(p => p.type === "year")?.value;
    const m = parts.find(p => p.type === "month")?.value;
    const d = parts.find(p => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch (e) {}
  // Fallback: local browser offset
  const d = new Date(dateObj.getTime() - dateObj.getTimezoneOffset() * 60000);
  return d.toISOString().split("T")[0];
}

// Initialize when DOM loads
document.addEventListener("DOMContentLoaded", async () => {
  lucide.createIcons();
  
  // 1. Initialize Supabase Client and Local Data FIRST before checking URL
  const sbConnected = initSupabaseFromStorage();
  loadStoredData();
  loadVolunteers();
  loadOrgBrandSettings();
  setupInitialQrs();
  updateLiveStats();
  renderCollectionsTable();
  renderExpensesTable();
  updateNextReceiptNumber();
  populateVolunteerDropdown();
  loadGallery();
  checkVolunteerAuthUI();
  bindDelegatedActionListeners();
  init3dAndSmoothScrollUI();

  // 2. NOW check if page was opened via WhatsApp Digital Receipt Link (?receipt=SJ-2027-0001)
  // Data is loaded, so verification lookup will succeed immediately!
  await checkUrlForReceiptVerification();

  // Initialize today's date in expense date picker with local date
  const expenseDateInput = document.getElementById("expenseDate");
  if (expenseDateInput && !expenseDateInput.value) {
    expenseDateInput.value = getLocalDateIso();
  }

  // 3. If Supabase is connected, restore verified Auth session, fetch cloud data & subscribe
  if (sbConnected) {
    await refreshAuthSessionProfile();
    await loadFromSupabase();
    subscribeToSupabaseChanges();
    initAuthRecoveryListener();
  }

  // Initialize Festival Countdown to 19 Feb 2027
  startFestivalCountdown();
});

function startFestivalCountdown() {
  const targetDate = new Date("2027-02-19T00:00:00+05:30").getTime();

  function update() {
    const now = new Date().getTime();
    const diff = targetDate - now;

    if (diff <= 0) {
      const daysEl = document.getElementById("countDays");
      if (daysEl) daysEl.innerText = "0";
      return;
    }

    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const secs = Math.floor((diff % (1000 * 60)) / 1000);

    const dEl = document.getElementById("countDays");
    const hEl = document.getElementById("countHours");
    const mEl = document.getElementById("countMins");
    const sEl = document.getElementById("countSecs");

    if (dEl) dEl.innerText = String(days);
    if (hEl) hEl.innerText = String(hours).padStart(2, "0");
    if (mEl) mEl.innerText = String(mins).padStart(2, "0");
    if (sEl) sEl.innerText = String(secs).padStart(2, "0");
  }

  update();
  setInterval(update, 1000);
}

// -----------------------------------------------------------------------------
// 1. DATA INITIALIZATION & LOCALSTORAGE
// -----------------------------------------------------------------------------
function loadOrgBrandSettings() {
  const orgName = localStorage.getItem("utsav_org_name") || "Shivaji Raje Sanghatana";
  const badge = localStorage.getItem("utsav_event_badge") || "19 Feb Utsav";
  const subtitle = localStorage.getItem("utsav_event_subtitle") || "Chhatrapati Shivaji Maharaj Jayanti Mahotsav (19 February)";

  const headerOrg = document.getElementById("headerOrgName");
  const headerBadge = document.getElementById("headerEventBadge");
  const receiptTitle = document.getElementById("receiptOrgTitle");
  const receiptSubtitle = document.getElementById("receiptEventSubtitle");

  if (headerOrg) headerOrg.innerText = orgName;
  if (headerBadge) headerBadge.innerText = badge;
  if (receiptTitle) receiptTitle.innerText = orgName;
  if (receiptSubtitle) receiptSubtitle.innerText = subtitle;

  const prevDateEl = document.getElementById("prevDate");
  if (prevDateEl) {
    const now = new Date();
    const dStr = now.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
    const tStr = now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
    prevDateEl.innerText = `${dStr} | ${tStr}`;
  }
}

function loadVolunteers() {
  // Purge legacy insecure secret code caches from localStorage
  try {
    localStorage.removeItem("utsav_vol_secret_codes");
    localStorage.removeItem("utsav_active_volunteer_id");
  } catch (e) {}

  const stored = localStorage.getItem("utsav_volunteers");
  const deletedVols = getDeletedVolunteers();

  if (stored !== null) {
    try {
      volunteers = JSON.parse(stored);
      if (!Array.isArray(volunteers)) volunteers = [];
      volunteers = volunteers.filter(v =>
        v &&
        v.id &&
        v.id !== "vol-1" &&
        v.id !== "vol-2" &&
        v.id !== "vol-3" &&
        !deletedVols.includes(v.id)
      ).map(v => {
        const { secretCode, pin, ...safeVol } = v;
        return safeVol;
      });
    } catch (e) {
      volunteers = [];
    }
  } else {
    volunteers = [];
  }

  localStorage.setItem("utsav_volunteers", JSON.stringify(volunteers));
  populateVolunteerDropdown();
  renderAdminVolunteersTable();
  renderPublicVolunteers();
}

function saveVolunteers(volToSync = null) {
  const sanitized = volunteers.map(v => {
    const { secretCode, pin, ...safeVol } = v;
    return safeVol;
  });
  volunteers = sanitized;
  localStorage.setItem("utsav_volunteers", JSON.stringify(volunteers));
  populateVolunteerDropdown();
  renderAdminVolunteersTable();
  renderPublicVolunteers();

  // Cloud sync to Supabase only when authenticated as ADMIN
  if (supabaseClient && isCurrentUserAdmin()) {
    if (volToSync) {
      syncVolunteerToSupabase(volToSync);
    } else {
      volunteers.forEach(v => syncVolunteerToSupabase(v));
    }
  }
}

async function syncVolunteerToSupabase(vol) {
  if (!supabaseClient || !vol || !isCurrentUserAdmin()) return false;
  const payload = {
    id: vol.id,
    full_name: vol.name,
    phone: vol.phone || "",
    email: (vol.email || "").toLowerCase().trim(),
    area: vol.area || "",
    role: (vol.role || "VOLUNTEER").toUpperCase(),
    photo_url: vol.photoUrl || "",
    is_active: true
  };
  try {
    const { error } = await supabaseClient.from("volunteers_simple").upsert(payload, { onConflict: "id" });
    if (error) {
      console.warn("Supabase volunteer sync note:", error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn("Supabase volunteer sync exception:", e);
    return false;
  }
}

function renderPublicVolunteers() {
  const container = document.getElementById("publicVolunteerGrid");
  const countBadge = document.getElementById("publicVolTotalCount");
  if (!container) return;

  if (countBadge) {
    countBadge.innerText = `${volunteers.length} Authorized Volunteers`;
  }

  container.innerHTML = "";

  if (volunteers.length === 0) {
    container.innerHTML = `<div class="col-span-full text-center py-6 text-slate-400 text-xs">No volunteer records available. Add volunteers from the Admin Panel.</div>`;
    return;
  }

  volunteers.forEach(v => {
    // Total collection and count by this volunteer
    const volCollections = collections.filter(c => c.volunteer === v.name && (c.status === "RECEIVED" || c.status === "PENDING_VERIFY"));
    const totalAmount = volCollections.reduce((sum, c) => sum + c.amount, 0);
    const receiptCount = volCollections.length;

    const safeVolPhoto = sanitizeSafeUrl(v.photoUrl, true);
    const safeTel = String(v.phone || "").replace(/[^\d+]/g, "");
    const photoHtml = safeVolPhoto
      ? `<img src="${escapeHtml(safeVolPhoto)}" alt="${escapeHtml(v.name)}" class="w-9 h-9 rounded-full object-cover border-2 border-orange-400 shadow-xs">`
      : `<div class="w-9 h-9 rounded-full bg-gradient-to-br from-bhagwa-500 to-amber-600 text-white font-bold flex items-center justify-center text-xs shadow-xs border border-orange-300">${escapeHtml((v.name || "U").charAt(0))}</div>`;

    const card = document.createElement("div");
    card.className = "bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-orange-300 transition flex flex-col justify-between";
    card.innerHTML = `
      <div>
        <div class="flex items-start justify-between gap-1 mb-1.5">
          <div class="flex items-center gap-2.5">
            ${photoHtml}
            <div>
              <h4 class="text-xs font-bold text-slate-800 leading-tight">${escapeHtml(v.name)}</h4>
              <p class="text-[10px] text-slate-400">${escapeHtml(v.area || "Society Area")}</p>
            </div>
          </div>
          <span class="text-[10px] font-mono bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-semibold">
            ${receiptCount} receipts
          </span>
        </div>

        <div class="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
          ${safeTel
            ? `<a href="tel:${escapeHtml(safeTel)}" class="text-[11px] font-mono font-semibold text-slate-600 hover:text-bhagwa-700 flex items-center gap-1"><i data-lucide="phone" class="w-3 h-3 text-slate-400"></i> ${escapeHtml(v.phone)}</a>`
            : `<span class="text-[11px] font-semibold text-slate-500 flex items-center gap-1"><i data-lucide="shield-check" class="w-3 h-3 text-emerald-600"></i> ${escapeHtml(v.role || "Authorized Volunteer")}</span>`}
          <span class="font-extrabold text-emerald-700">₹${totalAmount.toLocaleString("en-IN")}</span>
        </div>
      </div>
    `;
    container.appendChild(card);
  });

  lucide.createIcons();
}

function populateVolunteerDropdown() {
  const select = document.getElementById("volunteerSelect");
  if (!select) return;

  const activeVol = getActiveLoggedInVolunteer();
  select.innerHTML = "";

  if (activeVol) {
    const opt = document.createElement("option");
    opt.value = activeVol.name;
    opt.innerText = `${activeVol.name} (${activeVol.area || activeVol.phone})`;
    select.appendChild(opt);
    select.value = activeVol.name;
    return;
  }

  if (volunteers.length === 0) {
    select.innerHTML = `<option value="Authorized Volunteer">Authorized Volunteer</option>`;
    return;
  }

  volunteers.forEach(v => {
    const opt = document.createElement("option");
    opt.value = v.name;
    opt.innerText = `${v.name} (${v.area || v.phone})`;
    select.appendChild(opt);
  });
}
// -----------------------------------------------------------------------------
// DELETED RECORDS REGISTRY (Tombstone tracker to prevent re-appearance on refresh)
// -----------------------------------------------------------------------------
function getDeletedReceipts() {
  try {
    const raw = localStorage.getItem("utsav_deleted_receipts");
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function markReceiptAsDeleted(receiptNo, id = null) {
  const list = getDeletedReceipts();
  if (id && !list.includes(id)) list.push(id);
  localStorage.setItem("utsav_deleted_receipts", JSON.stringify(list));
}

function unmarkReceiptAsDeleted(receiptNo, id = null) {
  let list = getDeletedReceipts();
  list = list.filter(item => item !== receiptNo && item !== id);
  localStorage.setItem("utsav_deleted_receipts", JSON.stringify(list));
}

function getDeletedExpenses() {
  try {
    const raw = localStorage.getItem("utsav_deleted_expenses");
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function markExpenseAsDeleted(id) {
  const list = getDeletedExpenses();
  if (id && !list.includes(id)) list.push(id);
  localStorage.setItem("utsav_deleted_expenses", JSON.stringify(list));
}

function unmarkExpenseAsDeleted(id) {
  if (!id) return;
  let list = getDeletedExpenses();
  list = list.filter(item => item !== id);
  localStorage.setItem("utsav_deleted_expenses", JSON.stringify(list));
}

function getDeletedVolunteers() {
  try {
    const raw = localStorage.getItem("utsav_deleted_volunteers");
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function markVolunteerAsDeleted(id) {
  const list = getDeletedVolunteers();
  if (id && !list.includes(id)) list.push(id);
  localStorage.setItem("utsav_deleted_volunteers", JSON.stringify(list));
}

function unmarkVolunteerAsDeleted(id) {
  if (!id) return;
  let list = getDeletedVolunteers();
  list = list.filter(item => item !== id);
  localStorage.setItem("utsav_deleted_volunteers", JSON.stringify(list));
}

function loadStoredData() {
  const storedCollections = localStorage.getItem("utsav_collections");
  const storedExpenses = localStorage.getItem("utsav_expenses");
  const deletedReceipts = getDeletedReceipts();
  const deletedExpenses = getDeletedExpenses();

  if (storedCollections !== null) {
    try {
      collections = JSON.parse(storedCollections);
      if (!Array.isArray(collections)) collections = [];
      // Clean out deleted records by unique ID
      collections = collections.filter(c => 
        c && 
        c.id &&
        !deletedReceipts.includes(c.id)
      );
    } catch (e) {
      collections = [];
    }
  } else {
    collections = [];
  }

  if (storedExpenses !== null) {
    try {
      expenses = JSON.parse(storedExpenses);
      if (!Array.isArray(expenses)) expenses = [];
      expenses = expenses.filter(e => 
        e && 
        e.id &&
        !deletedExpenses.includes(e.id)
      );
    } catch (e) {
      expenses = [];
    }
  } else {
    expenses = [];
  }
}

function saveCollections(recordToSync = null, syncToCloud = true) {
  localStorage.setItem("utsav_collections", JSON.stringify(collections));
  updateLiveStats();
  renderCollectionsTable();
  // Auto-sync explicit new entry to Supabase when authenticated
  if (syncToCloud && supabaseClient && recordToSync && getActiveLoggedInVolunteer()) {
    return syncCollectionToSupabase(recordToSync);
  }
  return Promise.resolve(false);
}

function saveExpenses(recordToSync = null) {
  try {
    localStorage.setItem("utsav_expenses", JSON.stringify(expenses));
  } catch (err) {
    console.warn("⚠️ localStorage quota reached for expenses, compressing:", err);
    // Fallback: save without heavy base64 images if storage is restricted
    try {
      const lightweightExpenses = expenses.map(e => ({
        ...e,
        billUrl: (e.billUrl && e.billUrl.length > 50000) ? "" : e.billUrl
      }));
      localStorage.setItem("utsav_expenses", JSON.stringify(lightweightExpenses));
    } catch (e2) {
      console.error("Critical localStorage quota exceeded:", e2);
    }
  }
  updateLiveStats();
  renderExpensesTable();
  // Auto-sync explicit new entry to Supabase when authenticated
  if (supabaseClient && recordToSync && getActiveLoggedInVolunteer()) {
    syncExpenseToSupabase(recordToSync);
  }
}

// -----------------------------------------------------------------------------
// 2. TAB SWITCHING LOGIC
// -----------------------------------------------------------------------------
function switchTab(tabName) {
  document.querySelectorAll(".tab-view").forEach(el => {
    el.classList.add("hidden");
    el.classList.remove("tab-enter-3d");
  });
  document.querySelectorAll(".tab-btn").forEach(el => {
    el.classList.remove("border-amber-400", "text-amber-100", "bg-white/10");
    el.classList.add("border-transparent", "text-stone-300");
  });
  document.querySelectorAll(".mob-tab-btn").forEach(el => {
    el.classList.remove("text-bhagwa-700", "bg-orange-50", "font-bold");
    el.classList.add("text-slate-500", "font-semibold");
  });

  const activeView = document.getElementById(`view-${tabName}`);
  const activeTabBtn = document.getElementById(`tab-${tabName}`);
  const activeMobBtn = document.getElementById(`mob-tab-${tabName}`);

  if (activeView) {
    activeView.classList.remove("hidden");
    void activeView.offsetWidth; // trigger smooth 3D tab entrance reliably
    activeView.classList.add("tab-enter-3d");
  }
  if (activeTabBtn) {
    activeTabBtn.classList.remove("border-transparent", "text-stone-300");
    activeTabBtn.classList.add("border-amber-400", "text-amber-100", "bg-white/10");
  }
  if (activeMobBtn) {
    activeMobBtn.classList.remove("text-slate-500", "font-semibold");
    activeMobBtn.classList.add("text-bhagwa-700", "bg-orange-50", "font-bold");
  }

  if (tabName === "donation") {
    checkVolunteerAuthUI();
  }

  if (tabName === "expenses") {
    const expDate = document.getElementById("expenseDate");
    if (expDate && !expDate.value) {
      expDate.value = new Date().toISOString().split("T")[0];
    }
    renderExpensesTable();
  }

  lucide.createIcons();
  refreshScrollReveals();
}

// -----------------------------------------------------------------------------
// 3. DONATION SUBMIT & RECEIPT GENERATOR
// -----------------------------------------------------------------------------
// Smart Accounting Counter: Never mutates already issued receipts (protects donor receipts)
// Automatically rolls back if the latest receipt is cancelled, and preserves numbers for existing donors
async function updateNextReceiptNumber() {
  let maxNum = 0;
  collections.forEach(c => {
    if (c.status !== "CANCELLED" && c.status !== "CANCELLED_FAKE" && c.receiptNo) {
      const match = c.receiptNo.match(/(\d+)$/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
  });

  // Check Supabase Cloud highest receipt_no only if local is empty and authenticated
  if (supabaseClient && collections.length === 0 && currentAuthProfile) {
    try {
      const { data, error } = await supabaseClient
        .from("collections_simple")
        .select("receipt_no")
        .order("receipt_no", { ascending: false })
        .limit(1);

      if (!error && data && data.length > 0) {
        const cloudMatch = data[0].receipt_no.match(/(\d+)$/);
        if (cloudMatch) {
          const cloudNum = parseInt(cloudMatch[1], 10);
          if (cloudNum > maxNum) maxNum = cloudNum;
        }
      }
    } catch (e) {
      console.warn("Cloud receipt sequence check note:", e);
    }
  }

  const nextNum = maxNum + 1;
  currentReceiptNumber = `SJ-2027-${String(nextNum).padStart(4, "0")}`;
  const el = document.getElementById("autoReceiptNo");
  if (el) el.innerText = `Receipt: ${currentReceiptNumber}`;
}

function setPaymentMode(mode) {
  document.getElementById("paymentMode").value = mode;

  // Visual button active states
  const btnCash = document.getElementById("btn-mode-cash");
  const btnUpi = document.getElementById("btn-mode-upi");
  const btnPledge = document.getElementById("btn-mode-pledge");
  const upiSection = document.getElementById("upiSection");

  [btnCash, btnUpi, btnPledge].forEach(btn => {
    if (btn) {
      btn.className = "py-2 px-1 text-xs font-bold rounded-lg border-2 border-slate-200 bg-white text-slate-700 transition text-center shadow-xs";
    }
  });

  if (mode === "CASH") {
    btnCash.className = "py-2 px-1 text-xs font-bold rounded-lg border-2 border-bhagwa-600 bg-orange-50 text-bhagwa-800 transition text-center shadow-xs";
    if (upiSection) upiSection.classList.add("hidden");
  } else if (mode === "UPI") {
    btnUpi.className = "py-2 px-1 text-xs font-bold rounded-lg border-2 border-amber-500 bg-amber-100 text-amber-900 transition text-center shadow-sm";
    if (upiSection) {
      upiSection.classList.remove("hidden");
      const amount = document.getElementById("donationAmount")?.value || "500";
      generateLiveUpiQr(amount);
    }
  } else if (mode === "PLEDGE") {
    btnPledge.className = "py-2 px-1 text-xs font-bold rounded-lg border-2 border-slate-700 bg-slate-100 text-slate-900 transition text-center shadow-xs";
    if (upiSection) upiSection.classList.add("hidden");
  }
}

function togglePaymentMode() {
  const mode = document.getElementById("paymentMode")?.value || "CASH";
  setPaymentMode(mode);
}

function setQuickDonationAmt(amount) {
  const input = document.getElementById("donationAmount");
  if (input) {
    input.value = amount;
    const mode = document.getElementById("paymentMode")?.value;
    if (mode === "UPI") {
      generateLiveUpiQr(amount);
    }
  }
}

function renderQrSafely(container, text, size = 120) {
  if (!container) return;
  container.innerHTML = "";

  if (typeof QRCode !== "undefined") {
    try {
      new QRCode(container, {
        text: text,
        width: size,
        height: size,
        colorDark: "#1e293b",
        colorLight: "#ffffff",
        correctLevel: QRCode.CorrectLevel.M
      });
      return;
    } catch (e) {
      console.warn("QRCode canvas error:", e);
    }
  }

  // Safe offline fallback: Never leak UPI IDs or financial parameters to third-party servers
  container.innerHTML = `<div class="p-3 text-center text-[10px] text-amber-900 font-semibold border border-amber-300 rounded-lg bg-amber-50">Loading QR code... Please wait a moment or refresh.</div>`;
}

// Helper: NPCI compliant Clean ASCII Payee Name (prevents scanner crashes)
function getCleanUpiPayeeName() {
  const rawName = localStorage.getItem("utsav_upi_name") || "Shivaji Raje Sanghatana";
  // Strip non-ASCII characters to prevent NPCI barcode scanner parsing errors
  const asciiOnly = rawName.replace(/[^\x20-\x7E]/g, "").trim();
  return asciiOnly.length >= 3 ? asciiOnly : "Shivaji Raje Sanghatana";
}

// Helper: Clean Active UPI ID (Zero dummy fallback - Admin configuration only!)
function getActiveUpiId() {
  const stored = localStorage.getItem("utsav_upi_id");
  if (stored && stored.trim() && stored.trim() !== "shivajiraje@upi") {
    return stored.trim();
  }
  return "";
}

// Helper: Standard NPCI UPI Intent Builder (Spec v1.6)
function buildStandardUpiUrl(amount) {
  const upiId = getActiveUpiId();
  if (!upiId) return "";
  const cleanName = encodeURIComponent(getCleanUpiPayeeName());

  let url = `upi://pay?pa=${upiId}&pn=${cleanName}&cu=INR&tn=ShivJayanti2027`;

  if (amount) {
    const num = parseFloat(amount);
    if (!isNaN(num) && num > 0) {
      // NPCI standard recommends 2 decimal format (e.g. 500.00)
      url += `&am=${num.toFixed(2)}`;
    }
  }
  return url;
}

function checkUpiIdStatus() {
  const upiId = getActiveUpiId();
  return {
    isConfigured: Boolean(upiId),
    upiId: upiId
  };
}

function generateLiveUpiQr(amount) {
  const upiQrContainer = document.getElementById("liveUpiQr");
  if (!upiQrContainer) return;

  const { isConfigured, upiId } = checkUpiIdStatus();
  const upiName = localStorage.getItem("utsav_upi_name") || "Shivaji Raje Sanghatana";

  // Update locked account display
  const displayId = document.getElementById("displayLockedUpiId");
  const displayName = document.getElementById("displayLockedUpiName");
  if (displayId) {
    if (isConfigured) {
      displayId.innerText = upiId;
    } else {
      displayId.innerHTML = `<span class="text-amber-700 font-semibold text-xs">⚠️ Loading / official account not configured yet</span>`;
    }
  }
  if (displayName) displayName.innerText = upiName;

  if (isConfigured) {
    const upiUrl = buildStandardUpiUrl(amount);
    renderQrSafely(upiQrContainer, upiUrl, 130);
  } else {
    upiQrContainer.innerHTML = `<div class="p-2 text-center text-[10px] text-slate-500 font-semibold"><i data-lucide="clock" class="w-5 h-5 mx-auto mb-1 text-amber-500"></i>Loading official account...</div>`;
    lucide.createIcons();
  }
}

// -----------------------------------------------------------------------------
// DIRECT ONLINE DONATION MODAL LOGIC (HEADER ONLINE QR BUTTON)
// -----------------------------------------------------------------------------
let currentDirectAmount = 501;

function openDirectUpiModal() {
  const orgName = localStorage.getItem("utsav_org_name") || "Shivaji Raje Sanghatana";
  const { isConfigured, upiId } = checkUpiIdStatus();

  document.getElementById("directModalOrgName").innerText = orgName;
  const idEl = document.getElementById("directModalUpiId");
  if (idEl) {
    idEl.innerText = isConfigured ? upiId : "Loading official UPI ID...";
  }

  setDirectUpiAmount(currentDirectAmount);

  document.getElementById("directUpiModal").classList.remove("hidden");
  lucide.createIcons();
}

function closeDirectUpiModal() {
  document.getElementById("directUpiModal").classList.add("hidden");
}

function setDirectUpiAmount(amount) {
  currentDirectAmount = amount;
  const upiUrl = buildStandardUpiUrl(amount);

  document.getElementById("directModalAmountDisplay").innerText = `Scan & Pay: ₹${amount.toLocaleString("en-IN")}.00`;

  // Highlight selected chip
  document.querySelectorAll(".amt-chip").forEach(btn => {
    if (btn.innerText.includes(amount.toString()) || (amount === 1100 && btn.innerText.includes("1,100")) || (amount === 2100 && btn.innerText.includes("2,100"))) {
      btn.className = "amt-chip px-2.5 py-1 text-xs font-bold rounded-lg border-2 border-bhagwa-600 bg-orange-100 text-bhagwa-800 shadow-xs";
    } else {
      btn.className = "amt-chip px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-300 hover:border-bhagwa-500 bg-slate-50 text-slate-700";
    }
  });

  const box = document.getElementById("directModalQrBox");
  renderQrSafely(box, upiUrl, 160);
}

function handleDirectCustomAmt(val) {
  const amt = parseFloat(val);
  if (!isNaN(amt) && amt > 0) {
    currentDirectAmount = amt;
    const upiUrl = buildStandardUpiUrl(amt);
    const displayEl = document.getElementById("directModalAmountDisplay");
    if (displayEl) {
      displayEl.innerText = `Scan & Pay: ₹${amt.toLocaleString("en-IN")}.00`;
    }
    // Deselect preset chips
    document.querySelectorAll(".amt-chip").forEach(btn => {
      btn.className = "amt-chip px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-300 hover:border-bhagwa-500 bg-slate-50 text-slate-700";
    });
    const box = document.getElementById("directModalQrBox");
    renderQrSafely(box, upiUrl, 160);
  }
}

function setDirectUpiOpenAmount() {
  // Amount is null -> generates open/flexible UPI intent without &am= parameter
  const upiUrl = buildStandardUpiUrl(null);

  document.getElementById("directModalAmountDisplay").innerText = "Scan with PhonePe/GPay and enter any amount";

  document.querySelectorAll(".amt-chip").forEach(btn => {
    btn.className = "amt-chip px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-300 hover:border-bhagwa-500 bg-slate-50 text-slate-700";
  });
  const openBtn = document.getElementById("btn-chip-open");
  if (openBtn) {
    openBtn.className = "amt-chip px-2.5 py-1 text-xs font-bold rounded-lg border-2 border-bhagwa-600 bg-orange-100 text-bhagwa-800 shadow-xs";
  }

  const customInput = document.getElementById("directCustomAmtInput");
  if (customInput) customInput.value = "";

  const box = document.getElementById("directModalQrBox");
  renderQrSafely(box, upiUrl, 160);
}

function copyUpiId() {
  const upiId = getActiveUpiId();
  if (!upiId) {
    alert("⚠️ Official UPI ID is not configured yet. Please set it in the Admin Panel.");
    return;
  }
  navigator.clipboard.writeText(upiId).then(() => {
    alert(`✓ UPI ID copied: ${upiId}\nYou can paste it in PhonePe or Google Pay to send payment directly.`);
  }).catch(() => {
    prompt("Copy UPI ID:", upiId);
  });
}

// Helper: Detect fake/random UTR patterns (e.g. 111111111111, 123456789012, 000000000000)
function isSuspiciousUtr(utr) {
  if (!utr || utr.length !== 12) return true;
  // All identical digits (e.g. 999999999999, 111111111111)
  if (/^(\d)\1{11}$/.test(utr)) return true;
  // Obvious sequences
  if (utr === "123456789012" || utr === "012345678901" || utr === "987654321098") return true;
  // Starting with triple zeroes (NPCI UTRs start with year/julian date, not 000)
  if (utr.startsWith("0000")) return true;
  return false;
}

function validateUtrLive(val) {
  const clean = val.replace(/[^0-9]/g, "");
  const badge = document.getElementById("utrStatusBadge");
  const input = document.getElementById("transactionRef");
  if (!badge || !input) return;

  input.value = clean;

  if (clean.length === 0) {
    badge.innerText = "0/12 digits required";
    badge.className = "text-[10px] font-mono font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full border border-amber-300";
    input.className = "w-full text-xs px-3 py-2 border-2 border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-bhagwa-500 font-mono font-bold tracking-widest text-slate-900 bg-white shadow-inner";
    return;
  }

  if (clean.length < 12) {
    badge.innerText = `🟡 ${clean.length}/12 digits`;
    badge.className = "text-[10px] font-mono font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full border border-amber-300";
    input.className = "w-full text-xs px-3 py-2 border-2 border-amber-400 rounded-lg focus:outline-none focus:ring-2 focus:ring-bhagwa-500 font-mono font-bold tracking-widest text-slate-900 bg-white shadow-inner";
  } else {
    // Exactly 12 digits: Check fake patterns
    if (isSuspiciousUtr(clean)) {
      badge.innerText = `🚨 Suspicious / Fake UTR pattern!`;
      badge.className = "text-[10px] font-mono font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full border border-rose-300";
      input.className = "w-full text-xs px-3 py-2 border-2 border-rose-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 font-mono font-bold tracking-widest text-rose-900 bg-rose-50";
      return;
    }

    // Check duplicate
    const duplicate = collections.find(c => c.transactionRef && c.transactionRef === clean);
    if (duplicate) {
      badge.innerText = `🚨 Duplicate UTR!`;
      badge.className = "text-[10px] font-mono font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full border border-rose-300";
      input.className = "w-full text-xs px-3 py-2 border-2 border-rose-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500 font-mono font-bold tracking-widest text-rose-900 bg-rose-50";
    } else {
      badge.innerText = `✓ Valid 12-digit UTR`;
      badge.className = "text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full border border-emerald-300";
      input.className = "w-full text-xs px-3 py-2 border-2 border-emerald-500 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono font-bold tracking-widest text-emerald-900 bg-emerald-50/40";
    }
  }
}

async function handleDonationSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();

  const submitBtn = document.getElementById("btnGenerateReceiptSubmit");
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : "";
  const restoreSubmitBtn = () => {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.classList.remove("opacity-70", "cursor-not-allowed");
      if (origBtnHtml) submitBtn.innerHTML = origBtnHtml;
    }
  };

  try {
    const activeVol = getActiveLoggedInVolunteer();
    if (!activeVol) {
      alert("⚠️ Only authorized logged-in volunteers can issue receipts!\nPlease sign in first using your registered Email ID and password.");
      checkVolunteerAuthUI();
      return;
    }

    const donorNameEl = document.getElementById("donorName");
    const phoneEl = document.getElementById("donorPhone");
    const societyEl = document.getElementById("donorSociety");
    const wingEl = document.getElementById("donorWing");
    const flatEl = document.getElementById("donorFlat");
    const amountEl = document.getElementById("donationAmount");
    const modeEl = document.getElementById("paymentMode");

    const donorName = donorNameEl ? donorNameEl.value.trim() : "";
    let rawPhoneDigits = (phoneEl ? phoneEl.value : "").replace(/\D/g, "");
    if (rawPhoneDigits.length === 12 && rawPhoneDigits.startsWith("91")) {
      rawPhoneDigits = rawPhoneDigits.slice(2);
    } else if (rawPhoneDigits.length === 11 && rawPhoneDigits.startsWith("0")) {
      rawPhoneDigits = rawPhoneDigits.slice(1);
    }
    const phone = rawPhoneDigits;
    const society = societyEl ? societyEl.value.trim() : "";
    const wing = wingEl ? wingEl.value : "";
    const flat = flatEl ? flatEl.value.trim() : "";
    const amount = parseFloat(amountEl ? amountEl.value : "");
    const mode = (modeEl ? modeEl.value : "CASH") || "CASH";
    const volunteer = activeVol.name;

    if (!donorName) {
      alert("⚠️ Please enter the Donor's Full Name!");
      if (donorNameEl) donorNameEl.focus();
      return;
    }
    if (!/^[0-9]{10}$/.test(phone)) {
      alert("⚠️ Please enter a valid 10-digit Donor Mobile Number (for WhatsApp receipt)!");
      if (phoneEl) phoneEl.focus();
      return;
    }
    if (!society) {
      alert("⚠️ Please enter the Society / Street name!");
      if (societyEl) societyEl.focus();
      return;
    }
    if (!flat) {
      alert("⚠️ Please enter the Flat / House Number!");
      if (flatEl) flatEl.focus();
      return;
    }

    // Strict Donation Amount Validation
    if (isNaN(amount) || amount <= 0) {
      alert("⚠️ Please enter a valid donation amount (minimum ₹1)!");
      if (amountEl) amountEl.focus();
      return;
    }
    if (amount > 10000000) {
      alert("⚠️ Donation amount exceeds the maximum allowed limit (₹1 Crore)!");
      if (amountEl) amountEl.focus();
      return;
    }

    const now = new Date();
    // Accurate IST Date (solves UTC date mismatch before 05:30 AM IST)
    const todayIso = getLocalDateIso(now);
    const dateFormatted = now.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
    const nowTime = now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
    const fullDateTime = `${dateFormatted} | ${nowTime}`;

    let transactionRef = "";

    // STRICT PAYMENT SUCCESS GATE FOR ONLINE UPI
    if (mode === "UPI") {
      const txEl = document.getElementById("transactionRef");
      transactionRef = (txEl ? txEl.value : "").trim().replace(/[^0-9]/g, "");

      if (!transactionRef) {
        alert("⚠️ Receipt cannot be generated without confirmed payment!\n\nPlease enter the 12-digit UTR number from the donor's PhonePe/Google Pay success screen below.");
        if (txEl) txEl.focus();
        return;
      }

      if (transactionRef.length !== 12) {
        alert(`⚠️ Invalid UTR number (${transactionRef.length}/12 digits)!\n\nA bank UTR number is always exactly 12 digits (e.g. 429182736152). Please re-check on the donor's payment screen.`);
        if (txEl) txEl.focus();
        return;
      }

      // Check suspicious/random patterns (e.g. 111111111111, 123456789012, 000000000000)
      if (isSuspiciousUtr(transactionRef)) {
        alert(`🚨 Fake UTR Pattern Detected:\n\nThis UTR number (${transactionRef}) appears invalid (repeating digits or dummy sequence).\n\nPlease verify and enter the genuine 12-digit bank UTR from the donor's PhonePe/Google Pay receipt.`);
        if (txEl) txEl.focus();
        return;
      }

      // 1. Local Duplicate UTR check
      const duplicate = collections.find(c => c.transactionRef && c.transactionRef === transactionRef && c.status !== "CANCELLED");
      if (duplicate) {
        alert(`🚨 Duplicate Payment Detected:\n\nThis UTR number (${transactionRef}) has already been used for Receipt No. ${duplicate.receiptNo} (${duplicate.donorName})!\n\nTwo receipts cannot be issued for the same payment.`);
        if (txEl) txEl.focus();
        return;
      }

      // 2. Real-Time Cloud Duplicate UTR check (prevents cross-device simultaneous UTR reuse)
      if (supabaseClient) {
        try {
          const { data: cloudUtr, error: cUtrErr } = await supabaseClient
            .from("collections_simple")
            .select("receipt_no, donor_name, payment_status")
            .eq("utr_number", transactionRef)
            .neq("payment_status", "CANCELLED")
            .limit(1);

          if (!cUtrErr && cloudUtr && cloudUtr.length > 0) {
            alert(`🚨 Cloud Duplicate UTR Detected:\n\nThis UTR number (${transactionRef}) was already recorded from another device for Receipt No. ${cloudUtr[0].receipt_no} (${cloudUtr[0].donor_name})!\n\nPlease enter a valid unused UTR.`);
            if (txEl) txEl.focus();
            return;
          }
        } catch (err) {
          console.warn("Cloud UTR check warning:", err);
        }
      }
    }

    // Duplicate Warning for Same Flat or Phone
    const duplicatePhoneOrFlat = collections.find(c =>
      c.status !== "CANCELLED" &&
      ((c.phone && phone && c.phone === phone) || (flat && c.flat && c.flat === flat && c.wing === wing && c.society === society))
    );

    if (duplicatePhoneOrFlat) {
      const cont = confirm(`⚠️ Possible Duplicate Entry Warning:\n\nReceipt No. ${duplicatePhoneOrFlat.receiptNo} has already been recorded for ${duplicatePhoneOrFlat.donorName} (Flat: ${duplicatePhoneOrFlat.wing}-${duplicatePhoneOrFlat.flat}) for ₹${duplicatePhoneOrFlat.amount}.\n\nDo you still want to create a new receipt?`);
      if (!cont) return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add("opacity-70", "cursor-not-allowed");
      submitBtn.innerText = "⏳ Saving Receipt & Preparing WhatsApp...";
    }

    const isOptIn = document.getElementById("donorOptInCheck") ? document.getElementById("donorOptInCheck").checked : false;

    // Collision-free Receipt Number via atomic cloud sequence
    let finalReceiptNo = currentReceiptNumber;
    if (supabaseClient) {
      try {
        const { data: rpcNo, error: rpcErr } = await supabaseClient.rpc("get_next_receipt_number");
        if (!rpcErr && rpcNo) {
          finalReceiptNo = rpcNo;
        }
      } catch (re) {
        console.warn("RPC receipt sequence fallback:", re);
      }
    }

    const newRecord = {
      id: "col-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6),
      receiptNo: finalReceiptNo,
      donorName,
      phone,
      society,
      wing,
      flat,
      amount,
      mode,
      transactionRef: transactionRef,
      status: mode === "PLEDGE" ? "PLEDGED" : (mode === "UPI" ? "PENDING_VERIFY" : "RECEIVED"),
      volunteer,
      isPublicOptIn: isOptIn,
      date: todayIso,
      time: nowTime,
      dateTime: fullDateTime,
      createdAt: now.toISOString(),
      _isLocalOfflineOnly: !supabaseClient
    };

    // ONLY NOW: Add to collections register & persist
    unmarkReceiptAsDeleted(newRecord.receiptNo, newRecord.id);
    collections.unshift(newRecord);
    saveCollections(newRecord, false);

    let cloudSynced = false;
    if (supabaseClient) {
      cloudSynced = await syncCollectionToSupabase(newRecord);
    }
    updateNextReceiptNumber();

    // Update Live Preview Card
    const setElText = (id, txt) => {
      const el = document.getElementById(id);
      if (el) el.innerText = txt;
    };
    setElText("prevReceiptNo", newRecord.receiptNo);
    setElText("prevDonorName", newRecord.donorName);
    setElText("prevAddress", `${newRecord.wing}, ${newRecord.society} (Flat: ${newRecord.flat})`);
    setElText("prevPaymentMode", `${newRecord.mode} (${newRecord.status})`);
    setElText("prevAmount", `₹${newRecord.amount.toFixed(2)}`);
    setElText("prevVolunteer", newRecord.volunteer);
    setElText("prevDate", fullDateTime);

    // Show/Hide UTR on Receipt Card
    const utrRow = document.getElementById("prevUtrRow");
    const utrDisplay = document.getElementById("prevUtr");
    if (utrRow && utrDisplay) {
      if (newRecord.mode === "UPI" && newRecord.transactionRef) {
        utrDisplay.innerText = newRecord.transactionRef;
        utrRow.classList.remove("hidden");
      } else {
        utrRow.classList.add("hidden");
      }
    }

    // Generate Receipt Verification QR safely (never throws if QRCode library isn't ready yet)
    const qrBox = document.getElementById("receiptQr");
    const currentBaseUrl = (window.location.protocol === "http:" || window.location.protocol === "https:")
      ? (window.location.origin + window.location.pathname)
      : getSafeLiveBaseUrl();
    const directVerifyUrl = `${currentBaseUrl}?receipt=${encodeURIComponent(newRecord.receiptNo)}`;
    renderQrSafely(qrBox, directVerifyUrl, 52);

    // Populate and show Instant WhatsApp Action Banner (always works even if popup blocker blocks post-await window.open)
    updateReceiptWhatsAppReadyBar(newRecord, cloudSynced);

    // Auto Send WhatsApp Receipt if checked
    const shouldSendWhatsApp = document.getElementById("autoWhatsAppCheck")?.checked;
    if (shouldSendWhatsApp && newRecord.phone) {
      shareReceiptPdfOnWhatsApp(newRecord, { fromAsyncSubmit: true });
    } else {
      alert(`✓ Receipt No. ${newRecord.receiptNo} generated successfully and added to the register!\nAmount: ₹${newRecord.amount}\nPayment: ${newRecord.mode}${newRecord.transactionRef ? ' (UTR: ' + newRecord.transactionRef + ')' : ''}${!cloudSynced && supabaseClient ? '\n\n⚠️ Note: Cloud sync failed — check internet/login.' : ''}`);
    }

    const formEl = document.getElementById("donationForm");
    if (formEl) formEl.reset();
    const txRef = document.getElementById("transactionRef");
    if (txRef) txRef.value = "";
    const utrBadge = document.getElementById("utrStatusBadge");
    if (utrBadge) {
      utrBadge.innerText = "0/12 digits required";
      utrBadge.className = "text-[10px] font-mono font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full border border-amber-300";
    }
    setPaymentMode("CASH");
    updateNextReceiptNumber();
  } catch (err) {
    console.error("handleDonationSubmit error:", err);
    alert("⚠️ Could not generate receipt: " + (err?.message || "Unexpected error. Please try again."));
  } finally {
    restoreSubmitBtn();
  }
}

function getSafeLiveBaseUrl() {
  const raw = localStorage.getItem("utsav_live_url") || "";
  const safeConfigured = sanitizeSafeUrl(raw, false);
  if (safeConfigured) return safeConfigured.replace(/\/+$/, "");
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    return (window.location.origin + window.location.pathname).replace(/\/+$/, "");
  }
  return "https://shivajiraje.vercel.app";
}

function copyOnlyReceiptLink() {
  const receiptNo = document.getElementById("prevReceiptNo")?.innerText || "SJ-2027-0001";
  const baseUrl = getSafeLiveBaseUrl();
  const directLink = `${baseUrl}?receipt=${encodeURIComponent(receiptNo)}&download=pdf`;

  navigator.clipboard.writeText(directLink).then(() => {
    alert(`✓ Direct PDF receipt link copied to clipboard!\n${directLink}`);
  }).catch(() => {
    prompt("Copy receipt link:", directLink);
  });
}

// -----------------------------------------------------------------------------
// PDF DOCUMENT GENERATION & WHATSAPP PDF SHARING
// -----------------------------------------------------------------------------

// Helper to generate a genuine PDF Blob using html2pdf
async function generateReceiptPdfBlob(item) {
  if (typeof html2pdf === "undefined") return null;

  populateStandaloneReceiptCard(item);

  const card = document.getElementById("standaloneReceiptCard");
  const view = document.getElementById("standaloneReceiptView");
  if (!card || !view) return null;

  const wasViewHidden = view.classList.contains("hidden");
  const wasCardHidden = card.classList.contains("hidden");

  if (wasViewHidden || wasCardHidden) {
    view.style.position = "fixed";
    view.style.left = "-9999px";
    view.style.top = "0";
    view.style.width = "800px";
    view.classList.remove("hidden");
    card.classList.remove("hidden");
  }

  const opt = {
    margin: [6, 6, 6, 6],
    filename: `Receipt-${item.receiptNo}.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2, useCORS: true, logging: false },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  };

  try {
    const pdfBlob = await html2pdf().set(opt).from(card).outputPdf('blob');
    return pdfBlob;
  } finally {
    if (wasViewHidden || wasCardHidden) {
      view.style.position = "";
      view.style.left = "";
      view.style.top = "";
      view.style.width = "";
      if (wasViewHidden) view.classList.add("hidden");
      if (wasCardHidden) card.classList.add("hidden");
    }
  }
}

// Download Active Receipt as clean .pdf file
async function downloadActiveReceiptPdf(item = null) {
  if (!item) {
    const currentReceiptNo = document.getElementById("prevReceiptNo")?.innerText?.trim();
    if (currentReceiptNo) {
      item = collections.find(c => c.receiptNo && c.receiptNo.toUpperCase() === currentReceiptNo.toUpperCase());
    }
    if (!item && collections.length > 0) {
      item = collections[0];
    }
  }

  if (!item) {
    alert("⚠️ No receipt has been generated yet!");
    return;
  }

  if (typeof html2pdf === "undefined") {
    window.print();
    return;
  }

  populateStandaloneReceiptCard(item);

  const card = document.getElementById("standaloneReceiptCard");
  const view = document.getElementById("standaloneReceiptView");
  if (!card || !view) return;

  const wasViewHidden = view.classList.contains("hidden");
  const wasCardHidden = card.classList.contains("hidden");

  if (wasViewHidden || wasCardHidden) {
    view.style.position = "fixed";
    view.style.left = "-9999px";
    view.style.top = "0";
    view.style.width = "800px";
    view.classList.remove("hidden");
    card.classList.remove("hidden");
  }

  const opt = {
    margin: [6, 6, 6, 6],
    filename: `Receipt-${item.receiptNo}.pdf`,
    image: { type: 'jpeg', quality: 0.98 },
    html2canvas: { scale: 2, useCORS: true, logging: false },
    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
  };

  try {
    await html2pdf().set(opt).from(card).save();
  } catch (err) {
    console.warn("html2pdf save error, fallback to print:", err);
    window.print();
  } finally {
    if (wasViewHidden || wasCardHidden) {
      view.style.position = "";
      view.style.left = "";
      view.style.top = "";
      view.style.width = "";
      if (wasViewHidden) view.classList.add("hidden");
      if (wasCardHidden) card.classList.add("hidden");
    }
  }
}

// Clean & normalize Indian phone numbers to international 91 format for WhatsApp
function getCleanWhatsAppPhone(rawPhone) {
  if (!rawPhone) return "";
  let digits = rawPhone.toString().replace(/[^0-9]/g, "");
  // Strip leading zeroes (e.g. 09822..., 0091...)
  digits = digits.replace(/^0+/, "");
  // If 10 digits (standard Indian mobile number), prepend 91
  if (digits.length === 10) {
    digits = "91" + digits;
  }
  return digits;
}

function buildWhatsAppShareUrl(item) {
  if (!item) return "";
  const cleanPhone = getCleanWhatsAppPhone(item.phone);
  if (!cleanPhone || cleanPhone.length < 10) return "";
  const encodedMsg = encodeURIComponent(formatWhatsAppReceipt(item));
  const ua = navigator.userAgent || "";
  const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  return isMobileDevice
    ? `https://wa.me/${cleanPhone}?text=${encodedMsg}`
    : `https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodedMsg}`;
}

function updateReceiptWhatsAppReadyBar(item, cloudSynced = true) {
  const bar = document.getElementById("receiptWhatsAppReadyBar");
  const summaryEl = document.getElementById("receiptReadySummaryText");
  const syncBadge = document.getElementById("receiptCloudSyncBadge");
  const anchor = document.getElementById("directWhatsAppSendAnchor");
  if (!bar) return;

  const waUrl = buildWhatsAppShareUrl(item);
  if (summaryEl) {
    summaryEl.innerText = `Receipt ${item.receiptNo} ready for ${item.donorName} (₹${item.amount})`;
  }
  if (syncBadge) {
    if (cloudSynced || !supabaseClient) {
      syncBadge.innerText = supabaseClient ? "✓ Cloud Saved" : "Saved Locally";
      syncBadge.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 shrink-0";
    } else {
      syncBadge.innerText = "⚠️ Local Only (Cloud Sync Failed)";
      syncBadge.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 shrink-0";
    }
  }
  if (anchor) {
    if (waUrl) {
      anchor.href = waUrl;
      anchor.classList.remove("hidden");
    } else {
      anchor.href = "#";
      anchor.classList.add("hidden");
    }
  }

  bar.classList.remove("hidden");
  lucide.createIcons();
  try {
    bar.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (e) {}
}

// Share receipt directly to WhatsApp with donor's phone number fetched automatically (PC/Laptop + Mobile)
function shareReceiptPdfOnWhatsApp(item = null, options = {}) {
  // 1. Resolve item from parameter or active receipt preview
  if (!item) {
    const docReceiptNo = document.getElementById("receiptDocNo")?.innerText?.trim();
    const prevReceiptNo = document.getElementById("prevReceiptNo")?.innerText?.trim();
    const searchNo = docReceiptNo || prevReceiptNo;

    if (searchNo) {
      item = collections.find(c => c.receiptNo && c.receiptNo.toUpperCase() === searchNo.toUpperCase());
    }
    if (!item && collections.length > 0) {
      item = collections[0];
    }
  }

  // Fallback: If not found in collections yet, resolve directly from current form inputs
  if (!item) {
    const fName = document.getElementById("donorName")?.value?.trim();
    const fPhone = document.getElementById("donorPhone")?.value?.trim();
    const fAmt = document.getElementById("donationAmount")?.value?.trim();
    if (fName && fPhone) {
      item = {
        receiptNo: currentReceiptNumber || "SJ-2027-0001",
        donorName: fName,
        phone: fPhone,
        society: document.getElementById("donorSociety")?.value || "",
        wing: document.getElementById("donorWing")?.value || "",
        flat: document.getElementById("donorFlat")?.value || "",
        amount: parseFloat(fAmt || "0"),
        mode: document.getElementById("paymentMode")?.value || "CASH",
        status: "RECEIVED",
        volunteer: document.getElementById("volunteerSelect")?.value || "Sachin Shirsat",
        date: new Date().toISOString().split("T")[0]
      };
    }
  }

  if (!item) {
    alert("⚠️ No receipt selected yet!");
    return;
  }

  const rawPhone = item.phone || (document.getElementById("donorPhone") ? document.getElementById("donorPhone").value : "");
  const cleanPhone = getCleanWhatsAppPhone(rawPhone);

  if (!cleanPhone || cleanPhone.length < 10) {
    alert("⚠️ Donor phone number is missing or invalid!\nPlease enter a valid 10-digit mobile number.");
    return;
  }

  const waUrl = buildWhatsAppShareUrl({ ...item, phone: cleanPhone });
  if (!waUrl) return;

  // Attempt to open WhatsApp in a new tab/app; keep directWhatsAppSendAnchor visible as 1-tap fallback
  const opened = window.open(waUrl, "_blank", "noopener,noreferrer");

  if (options && options.fromAsyncSubmit && !opened) {
    // Note: when `noopener` is used OR when the browser blocks post-await popups, window.open returns null.
    // Never navigate the current dashboard away with window.location.href; the visible #receiptWhatsAppReadyBar lets the operator tap directly!
    console.log("WhatsApp link ready in #receiptWhatsAppReadyBar:", waUrl);
  }
}

function shareWhatsApp() {
  shareReceiptPdfOnWhatsApp();
}

function sendWhatsAppReceipt(item) {
  shareReceiptPdfOnWhatsApp(item);
}

function formatReceiptDateTime(item) {
  if (!item) return "";
  if (item.dateTime) return item.dateTime;

  // Format date part nicely as DD-MM-YYYY if it's YYYY-MM-DD
  let dStr = item.date || "";
  if (dStr && /^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
    const parts = dStr.split("-");
    dStr = `${parts[2]}-${parts[1]}-${parts[0]}`;
  }

  if (item.time) {
    return `${dStr} | ${item.time}`;
  }

  if (item.createdAt) {
    try {
      const d = new Date(item.createdAt);
      if (!isNaN(d.getTime())) {
        const formattedDate = d.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
        const formattedTime = d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
        return `${formattedDate} | ${formattedTime}`;
      }
    } catch (e) {}
  }

  if (dStr) return dStr;
  const now = new Date();
  const defDate = now.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" }).replace(/\//g, "-");
  const defTime = now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
  return `${defDate} | ${defTime}`;
}

function formatWhatsAppReceipt(item) {
  const orgName = localStorage.getItem("utsav_org_name") || "Shivaji Raje Sanghatana";
  const eventSubtitle = localStorage.getItem("utsav_event_subtitle") || "Chhatrapati Shivaji Maharaj Jayanti Mahotsav (19 February)";
  const baseUrl = getSafeLiveBaseUrl();
  // Direct PDF download link
  const directReceiptLink = `${baseUrl}?receipt=${encodeURIComponent(item.receiptNo)}&amount=${item.amount}&download=pdf`;
  const displayDateTime = formatReceiptDateTime(item);

  return `🚩 *Jai Bhavani | Jai Shivaji* 🚩
=============================
🏛️ *${orgName.toUpperCase()}*
✨ *${eventSubtitle}*
=============================

Warm greetings Mr./Ms. *${item.donorName}*,
Your contribution for the festival has been received and your official digital receipt is ready in PDF format:

📄 *Receipt No:* ${item.receiptNo}
📅 *Date & Time:* ${displayDateTime}
🏠 *Address:* ${item.wing || ''}, ${item.society || ''} ${item.flat ? '(Flat: ' + item.flat + ')' : ''}
💰 *Amount:* ₹${parseFloat(item.amount).toLocaleString("en-IN")}/- (${formatMarathiCurrencyWords(item.amount)})
💳 *Mode:* ${item.mode} (${item.status || 'RECEIVED'})${item.transactionRef ? `\n🔢 *Bank UTR No:* ${item.transactionRef}` : ''}
👤 *Volunteer:* ${item.volunteer || 'Authorized Committee'}

📥 *Click the link below to view & download your official A4 PDF receipt:*

${directReceiptLink}

(Note: Clicking the link above opens your official verified PDF receipt directly.)

Thank you sincerely for your generous support! 🙏
|| Jai Bhavani | Jai Shivaji ||`;
}

function isAuthorizedToShareReceipt() {
  return Boolean(getActiveLoggedInVolunteer());
}

function resendWhatsApp(id) {
  const item = collections.find(c => c.id === id);
  if (!item) return;

  if (!isAuthorizedToShareReceipt()) {
    alert("🔒 Unauthorized action! Please sign in with an authorized Volunteer or Admin account before sending receipts on WhatsApp.");
    switchTab("donation");
    return;
  }

  shareReceiptPdfOnWhatsApp(item);
}

// -----------------------------------------------------------------------------
// 5. PUBLIC DIGITAL RECEIPT DIRECT LINK VERIFICATION
// -----------------------------------------------------------------------------
// 5. STANDALONE DIGITAL RECEIPT VIEW (WHATSAPP DONOR LINK)
// When ?receipt=SJ-2027-XXXX is opened:
// Hides all management screens & displays only the clean official printable receipt
// -----------------------------------------------------------------------------

function formatMarathiCurrencyWords(num) {
  if (!num || isNaN(num) || num <= 0) return "Zero Rupees Only";
  num = Math.floor(num);

  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  const twoDigits = (n) => {
    if (n < 20) return ones[n];
    const t = Math.floor(n / 10);
    const o = n % 10;
    return tens[t] + (o ? " " + ones[o] : "");
  };

  let words = [];

  if (num >= 10000000) {
    const cr = Math.floor(num / 10000000);
    words.push((cr < 100 ? twoDigits(cr) : cr) + " Crore");
    num %= 10000000;
  }
  if (num >= 100000) {
    const lk = Math.floor(num / 100000);
    words.push(twoDigits(lk) + " Lakh");
    num %= 100000;
  }
  if (num >= 1000) {
    const th = Math.floor(num / 1000);
    words.push(twoDigits(th) + " Thousand");
    num %= 1000;
  }
  if (num >= 100) {
    const h = Math.floor(num / 100);
    words.push(ones[h] + " Hundred");
    num %= 100;
  }
  if (num > 0) {
    words.push(twoDigits(num));
  }

  return words.join(" ") + " Rupees Only";
}

let isExternalDonorReceipt = false;

function checkUrlForReceiptVerification() {
  try {
    const params = new URLSearchParams(window.location.search);
    const receiptQuery = params.get("receipt") || params.get("no");
    if (receiptQuery && receiptQuery.trim() !== "") {
      isExternalDonorReceipt = true;
      enterStandaloneReceiptMode(receiptQuery.trim(), true);
    }
  } catch (err) {
    console.error("URL check error:", err);
  }
}

async function enterStandaloneReceiptMode(receiptNo, isExternal = false) {
  if (isExternal) {
    isExternalDonorReceipt = true;
  }

  // 1. Immediately hide main web app components
  const header = document.getElementById("appMainHeader");
  const summary = document.getElementById("appLiveSummarySection");
  const main = document.getElementById("appMainContainer");
  const footer = document.getElementById("appFooter");
  const mobileNav = document.getElementById("mobileBottomNav");
  const backTopBtn = document.getElementById("backToTopBtn");
  const pubModal = document.getElementById("publicReceiptModal");

  if (header) header.classList.add("hidden");
  if (summary) summary.classList.add("hidden");
  if (main) main.classList.add("hidden");
  if (footer) footer.classList.add("hidden");
  if (mobileNav) mobileNav.classList.add("hidden");
  if (backTopBtn) backTopBtn.classList.add("hidden");
  if (pubModal) pubModal.classList.add("hidden");

  // Security: If opened via WhatsApp link (isExternalDonorReceipt),
  // strictly hide dashboard access buttons so website dashboard cannot be opened!
  if (isExternalDonorReceipt) {
    document.querySelectorAll(".receipt-dashboard-btn").forEach(btn => btn.classList.add("hidden"));
    const verifiedBadge = document.getElementById("donorVerifiedBadge");
    if (verifiedBadge) verifiedBadge.classList.remove("hidden");
  } else {
    document.querySelectorAll(".receipt-dashboard-btn").forEach(btn => btn.classList.remove("hidden"));
    const verifiedBadge = document.getElementById("donorVerifiedBadge");
    if (verifiedBadge) verifiedBadge.classList.add("hidden");
  }

  // 2. Display the standalone receipt container
  const view = document.getElementById("standaloneReceiptView");
  const loading = document.getElementById("receiptDocLoading");
  const errorBox = document.getElementById("receiptDocError");
  const card = document.getElementById("standaloneReceiptCard");

  if (!view) return;
  view.classList.remove("hidden");
  if (loading) loading.classList.remove("hidden");
  if (errorBox) errorBox.classList.add("hidden");
  if (card) card.classList.add("hidden");

  // 3. Search for the receipt record in memory
  const cleanReceiptNo = receiptNo.trim().toUpperCase();
  let item = collections.find(c => c.receiptNo && c.receiptNo.toUpperCase() === cleanReceiptNo);

  // If not found in local collections (e.g. mobile donor opened link on fresh browser),
  // ensure Supabase is initialized and fetch directly from Supabase Cloud
  if (!item) {
    if (!supabaseClient) {
      initSupabaseFromStorage();
    }
    if (supabaseClient) {
      try {
        let data = null;
        let error = null;
        if (currentAuthProfile) {
          const res = await supabaseClient
            .from("collections_simple")
            .select("*")
            .ilike("receipt_no", cleanReceiptNo)
            .maybeSingle();
          data = res.data;
          error = res.error;
        } else {
          const res = await supabaseClient.rpc("get_receipt_by_number_rpc", {
            p_receipt_no: cleanReceiptNo
          });
          error = res.error;
          data = Array.isArray(res.data) && res.data.length > 0 ? res.data[0] : null;
        }

        if (data && !error) {
          let cTime = "";
          if (data.created_at) {
            try {
              cTime = new Date(data.created_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: true });
            } catch (e) {}
          }
          item = {
            id: data.id,
            receiptNo: data.receipt_no,
            donorName: data.donor_name,
            phone: data.phone,
            society: data.society,
            wing: data.wing,
            flat: data.flat,
            amount: parseFloat(data.amount),
            mode: data.payment_mode,
            status: data.payment_status,
            volunteer: data.volunteer_name,
            transactionRef: data.utr_number || "",
            utr: data.utr_number || "",
            date: data.collected_date,
            time: cTime,
            createdAt: data.created_at
          };
          collections.unshift(item);
        }
      } catch (e) {
        console.warn("Supabase single receipt fetch warning:", e);
      }
    }
  }

  // 4. Render Receipt or Error (Security: Strictly reject forged URL parameters)
  if (loading) loading.classList.add("hidden");

  if (item) {
    populateStandaloneReceiptCard(item);
    if (card) card.classList.remove("hidden");

    // Check if auto-download requested via &download=pdf
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("download") === "pdf" || urlParams.get("pdf") === "true") {
      setTimeout(() => {
        downloadOrPrintPdfReceipt();
      }, 700);
    }
  } else {
    // Authentic validation: Show error for non-existent or cancelled receipts
    if (errorBox) {
      const errorText = document.getElementById("receiptDocErrorText");
      if (errorText) {
        errorText.innerText = `Receipt No. "${receiptNo}" was not found or has been cancelled. Please verify the official receipt number.`;
      }
      errorBox.classList.remove("hidden");
    }
  }

  lucide.createIcons();
}

function populateStandaloneReceiptCard(item) {
  const orgName = localStorage.getItem("utsav_org_name") || "Shivaji Raje Sanghatana";
  const eventSubtitle = localStorage.getItem("utsav_event_subtitle") || "Chhatrapati Shivaji Maharaj Jayanti Mahotsav (19 February)";

  const orgEl = document.getElementById("receiptDocOrgName");
  const subEl = document.getElementById("receiptDocSubtitle");
  const noEl = document.getElementById("receiptDocNo");
  const dateEl = document.getElementById("receiptDocDate");
  const dateTimeEl = document.getElementById("receiptDocDateTime");
  const nameEl = document.getElementById("receiptDocDonorName");
  const phoneEl = document.getElementById("receiptDocPhone");
  const addrEl = document.getElementById("receiptDocAddress");
  const modeEl = document.getElementById("receiptDocMode");
  const utrRow = document.getElementById("receiptDocUtrRow");
  const utrEl = document.getElementById("receiptDocUtr");
  const volEl = document.getElementById("receiptDocVolunteer");
  const amtEl = document.getElementById("receiptDocAmount");
  const wordsEl = document.getElementById("receiptDocInWords");

  const fullDateTime = formatReceiptDateTime(item);

  if (orgEl) orgEl.innerText = orgName;
  if (subEl) subEl.innerText = eventSubtitle;
  if (noEl) noEl.innerText = item.receiptNo;
  if (dateEl) dateEl.innerText = fullDateTime;
  if (dateTimeEl) dateTimeEl.innerText = fullDateTime;
  if (nameEl) nameEl.innerText = item.donorName;
  if (phoneEl) {
    phoneEl.innerText = item.phone ? `+91 ${item.phone}` : "Not available";
  }

  let addressText = [];
  if (item.wing) addressText.push(item.wing);
  if (item.society) addressText.push(item.society);
  if (item.flat) addressText.push(`(Flat: ${item.flat})`);
  if (addrEl) addrEl.innerText = addressText.join(", ") || "Local Resident";

  if (modeEl) {
    modeEl.innerText = `${item.mode} (${item.status || 'RECEIVED'})`;
  }

  if (utrRow && utrEl) {
    const utr = item.transactionRef || item.utr;
    if (utr) {
      utrEl.innerText = utr;
      utrRow.classList.remove("hidden");
    } else {
      utrRow.classList.add("hidden");
    }
  }

  if (volEl) volEl.innerText = item.volunteer || "Authorized Committee";
  if (amtEl) amtEl.innerText = `₹${parseFloat(item.amount).toLocaleString("en-IN")}.00`;
  if (wordsEl) wordsEl.innerText = formatMarathiCurrencyWords(item.amount);

  // Generate QR Code for Receipt Card
  const qrBox = document.getElementById("receiptDocQrCode");
  if (qrBox) {
    qrBox.innerHTML = "";
    const baseUrl = getSafeLiveBaseUrl();
    const verifyUrl = `${baseUrl}?receipt=${encodeURIComponent(item.receiptNo)}`;

    new QRCode(qrBox, {
      text: verifyUrl,
      width: 72,
      height: 72,
      colorDark: "#1e293b",
      colorLight: "#ffffff"
    });
  }
}

async function downloadOrPrintPdfReceipt() {
  const card = document.getElementById("standaloneReceiptCard");
  const no = document.getElementById("receiptDocNo")?.innerText?.trim() || "SJ-2027";
  if (typeof html2pdf !== "undefined" && card) {
    const opt = {
      margin: [6, 6, 6, 6],
      filename: `Receipt-${no}.pdf`,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, logging: false },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };
    try {
      await html2pdf().set(opt).from(card).save();
      return;
    } catch (e) {
      console.warn("html2pdf save error, falling back to print:", e);
    }
  }
  window.print();
}

function exitReceiptViewToApp() {
  // Security Lockdown: External donors visiting via WhatsApp link cannot access the dashboard
  if (isExternalDonorReceipt) {
    alert("🔒 This is an official digital donation receipt. The committee dashboard and ledger are reserved exclusively for authorized members.");
    return;
  }

  if (window.history && window.history.replaceState) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  const view = document.getElementById("standaloneReceiptView");
  if (view) view.classList.add("hidden");

  const header = document.getElementById("appMainHeader");
  const summary = document.getElementById("appLiveSummarySection");
  const main = document.getElementById("appMainContainer");
  const footer = document.getElementById("appFooter");
  const mobileNav = document.getElementById("mobileBottomNav");

  if (header) header.classList.remove("hidden");
  if (summary) summary.classList.remove("hidden");
  if (main) main.classList.remove("hidden");
  if (footer) footer.classList.remove("hidden");
  if (mobileNav) mobileNav.classList.remove("hidden");

  switchTab("donation");
  lucide.createIcons();
}

function showPublicReceiptModal(receiptNo) {
  enterStandaloneReceiptMode(receiptNo);
}

function openStandaloneReceiptView(receiptNo) {
  enterStandaloneReceiptMode(receiptNo);
}

function closePublicReceiptModal() {
  exitReceiptViewToApp();
}

// -----------------------------------------------------------------------------
// 4. EXPENSE VOUCHER & BILL UPLOAD
// -----------------------------------------------------------------------------
let uploadedBillDataUrl = "";

function previewBillImage(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!isAllowedImageFile(file)) {
    if (e.target) e.target.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = function(event) {
    const img = new Image();
    img.onload = function() {
      // Auto-compress and scale down mobile camera pictures to max 800px
      const canvas = document.createElement("canvas");
      const MAX_WIDTH = 800;
      const MAX_HEIGHT = 800;
      let width = img.width;
      let height = img.height;

      if (width > height) {
        if (width > MAX_WIDTH) {
          height = Math.round((height * MAX_WIDTH) / width);
          width = MAX_WIDTH;
        }
      } else {
        if (height > MAX_HEIGHT) {
          width = Math.round((width * MAX_HEIGHT) / height);
          height = MAX_HEIGHT;
        }
      }

      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);

      // 0.65 quality JPEG -> ~40-60KB (super lightweight, ultra safe)
      uploadedBillDataUrl = canvas.toDataURL("image/jpeg", 0.65);
      const previewImg = document.getElementById("billPreviewImg");
      if (previewImg) previewImg.src = uploadedBillDataUrl;
      const previewContainer = document.getElementById("billPreviewContainer");
      if (previewContainer) previewContainer.classList.remove("hidden");
    };
    img.onerror = function() {
      alert("⚠️ Invalid photo file. Please select a valid JPG or PNG bill photo.");
      uploadedBillDataUrl = "";
      if (e.target) e.target.value = "";
    };
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
}

function handleExpenseSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();

  const activeVol = getActiveLoggedInVolunteer();
  if (!activeVol) {
    alert("🔒 Unauthorized action! Please sign in with an authorized Volunteer or Admin account to record expenses.");
    switchTab("donation");
    return;
  }

  try {
    const categoryEl = document.getElementById("expenseCategory");
    const vendorEl = document.getElementById("expenseVendor");
    const amountEl = document.getElementById("expenseAmount");
    const dateEl = document.getElementById("expenseDate");
    const descEl = document.getElementById("expenseDesc");

    const category = categoryEl ? categoryEl.value : "Miscellaneous";
    const vendor = vendorEl ? vendorEl.value.trim() : "";
    const rawAmount = amountEl ? amountEl.value.trim() : "";
    const amount = parseFloat(rawAmount);
    const date = (dateEl && dateEl.value) ? dateEl.value : getLocalDateIso();
    const desc = descEl ? descEl.value.trim() : "";

    // User-friendly validations
    if (!vendor) {
      alert("⚠️ Please enter the Vendor / Shop name!");
      if (vendorEl) vendorEl.focus();
      return;
    }

    if (isNaN(amount) || amount <= 0) {
      alert("⚠️ Please enter a valid expense amount (e.g. 500)!");
      if (amountEl) amountEl.focus();
      return;
    }

    const newExpense = {
      id: "exp-" + Date.now(),
      category,
      vendor,
      amount,
      date,
      billUrl: uploadedBillDataUrl || "",
      desc,
      createdAt: new Date().toISOString()
    };

    if (typeof unmarkExpenseAsDeleted === "function") {
      unmarkExpenseAsDeleted(newExpense.id);
    }
    expenses.unshift(newExpense);
    saveExpenses(newExpense);

    alert(`✅ Expense voucher recorded successfully!\n\nVendor: ${newExpense.vendor}\nAmount: ₹${newExpense.amount.toLocaleString("en-IN")}\nCategory: ${newExpense.category}`);
    
    const form = document.getElementById("expenseForm");
    if (form) form.reset();
    
    const preview = document.getElementById("billPreviewContainer");
    if (preview) preview.classList.add("hidden");
    
    uploadedBillDataUrl = "";

    // Reset date to today's date for convenient next entry
    if (dateEl) {
      dateEl.value = new Date().toISOString().split("T")[0];
    }
  } catch (err) {
    console.error("Expense submit exception:", err);
    alert("⚠️ Error recording expense: " + err.message);
  }
}

// -----------------------------------------------------------------------------
// 5. RENDERING & STATISTICS
// -----------------------------------------------------------------------------
function updateLiveStats() {
  const currentBudget = getTargetBudget();
  const totalCollected = collections
    .filter(c => c.status === "RECEIVED" || c.status === "PENDING_VERIFY")
    .reduce((sum, c) => sum + c.amount, 0);

  const totalSpent = expenses.reduce((sum, e) => sum + e.amount, 0);
  const balance = totalCollected - totalSpent;

  const formatInr = n => {
    if (n < 0) return "-₹" + Math.abs(n).toLocaleString("en-IN");
    return "₹" + n.toLocaleString("en-IN");
  };

  // Top header stats
  document.getElementById("statTarget").innerText = formatInr(currentBudget);
  document.getElementById("statCollected").innerText = formatInr(totalCollected);
  document.getElementById("statSpent").innerText = formatInr(totalSpent);
  const balEl = document.getElementById("statBalance");
  if (balEl) {
    balEl.innerText = formatInr(balance);
    if (balance < 0) {
      balEl.className = "text-xl font-bold font-mono text-rose-600";
    } else {
      balEl.className = "text-xl font-bold font-mono text-emerald-700";
    }
  }

  // Public Transparency stats
  document.getElementById("pubStatCollected").innerText = formatInr(totalCollected);
  document.getElementById("pubStatSpent").innerText = formatInr(totalSpent);
  const pubBalEl = document.getElementById("pubStatBalance");
  if (pubBalEl) {
    pubBalEl.innerText = formatInr(balance);
    if (balance < 0) {
      pubBalEl.className = "text-xl font-bold text-rose-600";
    } else {
      pubBalEl.className = "text-xl font-bold text-emerald-800";
    }
  }

  // Progress Bar
  const pct = currentBudget > 0 ? Math.min(100, Math.round((totalCollected / currentBudget) * 100)) : 0;
  document.getElementById("publicProgressPct").innerText = `${pct}% (Target: ${formatInr(currentBudget)})`;
  document.getElementById("publicProgressBar").style.width = `${pct}%`;

  // Update public volunteers team tally on dashboard
  renderPublicVolunteers();
  renderPublicDonorWall();
  renderCategoryBudgetWatch();
}

function renderPublicDonorWall() {
  const grid = document.getElementById("publicDonorWallGrid");
  const countBadge = document.getElementById("publicOptInCount");
  if (!grid) return;

  const optInDonors = collections.filter(c => 
    c.isPublicOptIn === true && 
    (c.status === "RECEIVED" || c.status === "PENDING_VERIFY")
  );

  if (countBadge) countBadge.innerText = `${optInDonors.length} Donors`;

  if (optInDonors.length === 0) {
    grid.innerHTML = `<div class="col-span-full py-4 text-center text-slate-400 text-xs italic">Donors who opt in to display their names while issuing receipts will be honoured here.</div>`;
    return;
  }

  grid.innerHTML = optInDonors.map(d => `
    <div class="bg-white/90 p-2.5 rounded-xl border border-amber-200/90 shadow-2xs flex items-center justify-between">
      <div class="truncate mr-2">
        <p class="font-bold text-slate-900 text-xs truncate flex items-center gap-1">
          <span class="text-amber-600">🚩</span> ${escapeHtml(d.donorName)}
        </p>
        <p class="text-[10px] text-slate-500 font-medium">${escapeHtml(d.society)} (${escapeHtml(d.wing)}-${escapeHtml(d.flat)})</p>
      </div>
      <span class="text-xs font-mono font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">₹${d.amount.toLocaleString("en-IN")}</span>
    </div>
  `).join("");
}

const EXPENSE_CATEGORY_CONFIG = [
  { key: "Mandap & Stage", label: "Mandap & Stage Setup", ratio: 0.25, aliases: ["\u092e\u0902\u0921\u092a \u0935 \u0921\u0947\u0915\u094b\u0930\u0947\u0936\u0928"] },
  { key: "Prasad & Annadanam", label: "Prasad & Annadanam", ratio: 0.20, aliases: ["\u092a\u094d\u0930\u0938\u093e\u0926 \u0935 \u0935\u093e\u091f\u092a"] },
  { key: "Sound & DJ System", label: "Sound & DJ System", ratio: 0.15, aliases: ["\u0938\u093e\u0909\u0902\u0921 \u0935 \u0932\u093e\u0908\u091f\u093f\u0902\u0917"] },
  { key: "Decoration & Lighting", label: "Decoration & Lighting", ratio: 0.125, aliases: ["\u0927\u094d\u0935\u091c \u0935 \u092d\u0917\u0935\u0947 \u091d\u0947\u0902\u0921\u0947"] },
  { key: "Statue & Pujan Items", label: "Statue & Pujan Items", ratio: 0.075, aliases: [] },
  { key: "Cultural & Powada", label: "Cultural, Powada & Dhol", ratio: 0.075, aliases: ["\u092a\u094b\u0935\u093e\u0921\u0947 \u0935 \u0935\u094d\u092f\u093e\u0916\u094d\u092f\u093e\u0928"] },
  { key: "Police & Govt Permissions", label: "Permissions & Govt Fees", ratio: 0.05, aliases: [] },
  { key: "Miscellaneous", label: "Miscellaneous Expenses", ratio: 0.075, aliases: ["\u0907\u0924\u0930 \u0938\u0902\u0915\u0940\u0930\u094d\u0923"] }
];

function normalizeExpenseCategoryKey(rawCategory) {
  const val = (rawCategory || "").trim();
  if (!val) return "Miscellaneous";
  const matched = EXPENSE_CATEGORY_CONFIG.find(
    c => c.key === val || c.label === val || c.aliases.includes(val)
  );
  return matched ? matched.key : "Miscellaneous";
}

function renderCategoryBudgetWatch() {
  const container = document.getElementById("expenseCategoryBudgetBars");
  if (!container) return;

  const targetBudget = getTargetBudget();
  const targetLabel = document.getElementById("expenseBudgetTargetLabel");
  if (targetLabel) {
    targetLabel.innerText = `Target: ₹${targetBudget.toLocaleString("en-IN")}`;
  }

  const spentByCategory = {};
  expenses.forEach(e => {
    const key = normalizeExpenseCategoryKey(e.category);
    spentByCategory[key] = (spentByCategory[key] || 0) + (parseFloat(e.amount) || 0);
  });

  container.innerHTML = EXPENSE_CATEGORY_CONFIG.map(cat => {
    const limit = Math.max(1, Math.round(targetBudget * cat.ratio));
    const spent = spentByCategory[cat.key] || 0;
    const rawPct = Math.round((spent / limit) * 100);
    const barPct = Math.min(100, rawPct);
    const isNearLimit = rawPct >= 85;
    const isOverLimit = spent > limit;
    const barColor = isOverLimit ? "bg-rose-600" : (isNearLimit ? "bg-amber-500" : "bg-bhagwa-500");
    const textColor = isOverLimit ? "text-rose-700 font-bold" : (isNearLimit ? "text-amber-700 font-semibold" : "text-slate-600");
    const badgeHtml = isOverLimit
      ? `<span class="ml-1 text-[9px] bg-rose-100 text-rose-700 px-1.5 py-0.2 rounded font-bold">Over Limit!</span>`
      : "";

    return `
      <div>
        <div class="flex justify-between items-center mb-0.5 gap-2">
          <span class="font-semibold text-slate-800 truncate">${escapeHtml(cat.label)}${badgeHtml}</span>
          <span class="${textColor} shrink-0 font-mono">₹${spent.toLocaleString("en-IN")} / ₹${limit.toLocaleString("en-IN")} (${rawPct}%)</span>
        </div>
        <div class="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
          <div class="${barColor} h-full transition-all duration-300" style="width: ${barPct}%"></div>
        </div>
      </div>
    `;
  }).join("");
}

function renderCollectionsTable(filterQuery = "") {
  const tbody = document.getElementById("collectionTableBody");
  tbody.innerHTML = "";

  const filtered = collections.filter(c => {
    // Completely hide cancelled or deleted receipts so they NEVER appear in the registry
    if (c.status === "CANCELLED" || c.status === "CANCELLED_FAKE") return false;
    if (isFollowUpFilterActive && c.status !== "PLEDGED") return false;
    if (!filterQuery) return true;
    const q = filterQuery.toLowerCase();
    return (
      (c.donorName && c.donorName.toLowerCase().includes(q)) ||
      (c.receiptNo && c.receiptNo.toLowerCase().includes(q)) ||
      (c.flat && c.flat.toLowerCase().includes(q)) ||
      (c.society && c.society.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center py-6 text-slate-400">No entries found.</td></tr>`;
    return;
  }

  filtered.forEach(c => {
    let statusBadge = "";
    let verifyActionBtns = "";

    if (c.status === "PLEDGED") {
      statusBadge = `<span class="bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full font-bold text-[10px]">⏳ Pledged</span>`;
    } else if (c.status === "PENDING_VERIFY") {
      statusBadge = `<span class="bg-amber-50 text-amber-900 px-2 py-0.5 rounded-full font-bold text-[10px] border border-amber-300">🟡 Bank Verify Pending</span>`;
      verifyActionBtns = `
        <button type="button" data-action="verify-utr" data-id="${escapeHtml(c.id)}" class="text-[10px] bg-emerald-600 hover:bg-emerald-700 text-white px-1.5 py-0.5 rounded font-bold ml-1 shadow-xs" title="Verify payment against bank statement">✓ Verify</button>
        <button type="button" data-action="reject-utr" data-id="${escapeHtml(c.id)}" class="text-[10px] bg-rose-600 hover:bg-rose-700 text-white px-1.5 py-0.5 rounded font-bold ml-0.5 shadow-xs" title="Cancel receipt if UTR is fake/uncredited">❌ Fake</button>
      `;
    } else if (c.status === "CANCELLED_FAKE") {
      statusBadge = `<span class="bg-rose-100 text-rose-800 px-2 py-0.5 rounded-full font-bold text-[10px] line-through border border-rose-300" title="${escapeHtml(c.cancelledReason || '')}">❌ Cancelled / Fake</span>`;
    } else if (c.status === "CANCELLED") {
      statusBadge = `<span class="bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-bold text-[10px] line-through border border-slate-300" title="${escapeHtml(c.cancelledReason || '')}">🚫 Cancelled</span>`;
    } else {
      statusBadge = `<span class="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold text-[10px]">🟢 ✓ Verified</span>`;
    }

    const utrInfo = (c.mode === "UPI" && c.transactionRef)
      ? `<span class="block text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 mt-0.5">UTR: ${escapeHtml(c.transactionRef)}</span>`
      : "";

    const dtStr = formatReceiptDateTime(c) || c.date || "-";
    const dtParts = dtStr.includes("|") ? dtStr.split("|") : [dtStr, ""];
    const dPart = dtParts[0]?.trim() || "";
    const tPart = dtParts[1]?.trim() || "";

    const tr = document.createElement("tr");
    tr.className = "hover:bg-slate-50 transition";
    tr.innerHTML = `
      <td class="p-3 font-mono font-bold text-bhagwa-700">${escapeHtml(c.receiptNo)}</td>
      <td class="p-3 text-xs text-slate-700 whitespace-nowrap">
        <span class="font-bold text-slate-900 block font-mono text-[11px]">${escapeHtml(dPart)}</span>
        ${tPart ? `<span class="text-[10px] text-slate-500 font-semibold block">${escapeHtml(tPart)}</span>` : ''}
      </td>
      <td class="p-3 font-semibold text-slate-800">${escapeHtml(c.donorName)}${c.phone ? `<br><span class="text-[10px] text-slate-400">${escapeHtml(c.phone)}</span>` : ""}</td>
      <td class="p-3">${escapeHtml(c.society)} (${escapeHtml(c.wing)} - ${escapeHtml(c.flat)})</td>
      <td class="p-3 font-bold ${(c.status === 'CANCELLED_FAKE' || c.status === 'CANCELLED') ? 'line-through text-slate-400' : (c.status === 'PLEDGED' ? 'text-amber-600' : 'text-emerald-700')}">₹${c.amount.toLocaleString("en-IN")}</td>
      <td class="p-3 font-mono">${escapeHtml(c.mode)}${utrInfo}</td>
      <td class="p-3">${statusBadge}</td>
      <td class="p-3 text-slate-500">${escapeHtml(c.volunteer)}</td>
      <td class="p-3 whitespace-nowrap">
        <button type="button" data-action="view-receipt" data-id="${escapeHtml(c.id)}" class="text-[11px] bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 px-2 py-1 rounded font-semibold" title="Preview & print receipt">
          📜 Receipt
        </button>
        ${c.status === 'PLEDGED' ? `<button type="button" data-action="follow-up" data-id="${escapeHtml(c.id)}" class="text-[11px] bg-amber-500 hover:bg-amber-600 text-white font-bold px-2 py-1 rounded ml-1 shadow-2xs" title="Send WhatsApp pledge reminder">🔔 Follow-Up</button>` : ''}
        <button type="button" data-action="resend-wa" data-id="${escapeHtml(c.id)}" class="text-[11px] bg-emerald-50 hover:bg-emerald-100 text-emerald-700 px-2 py-1 rounded ml-1 font-semibold" title="Send receipt to donor on WhatsApp">
          💬 WhatsApp
        </button>
        ${verifyActionBtns}
        <button type="button" data-action="cancel-receipt" data-id="${escapeHtml(c.id)}" class="text-[11px] bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-2 py-0.5 rounded ml-1 font-bold shadow-2xs" title="Treasurer/Admin Only: Cancel receipt with reason">
          🚫 Cancel
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function adminVerifyUtr(id) {
  const item = collections.find(c => c.id === id);
  if (!item) return;

  if (!isCurrentUserAdminOrTreasurer()) {
    alert("🔒 Chief Admin or Treasurer login is required! Please sign in with an authorized account.");
    promptAdminPin();
    return;
  }

  if (!supabaseClient) {
    alert("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  const { error } = await supabaseClient.rpc("admin_verify_utr_rpc", {
    p_id: id,
    p_approve: true,
    p_reason: null
  });

  if (error) {
    alert("🚨 Server verification error: " + error.message);
    return;
  }

  item.status = "RECEIVED";
  item.verifiedBy = currentAuthProfile?.name || "Treasurer";
  item.verifiedAt = new Date().toISOString();
  localStorage.setItem("utsav_collections", JSON.stringify(collections));
  updateLiveStats();
  renderCollectionsTable();
  alert(`✓ Receipt No. ${item.receiptNo} (UTR: ${item.transactionRef}) has been verified against the bank statement!`);
}

async function adminRejectFakeUtr(id) {
  const item = collections.find(c => c.id === id);
  if (!item) return;

  if (!isCurrentUserAdminOrTreasurer()) {
    alert("🔒 Chief Admin or Treasurer login is required! Please sign in with an authorized account.");
    promptAdminPin();
    return;
  }

  if (!supabaseClient) {
    alert("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  const reason = prompt("Enter reason for cancelling receipt (e.g. UTR not found in bank / fake screenshot):", "Amount not credited in bank statement (Fake UTR)");
  if (!reason) return;

  const { error } = await supabaseClient.rpc("admin_verify_utr_rpc", {
    p_id: id,
    p_approve: false,
    p_reason: reason.trim()
  });

  if (error) {
    alert("🚨 Server error: " + error.message);
    return;
  }

  item.status = "CANCELLED_FAKE";
  item.cancelledReason = reason.trim();
  item.cancelledBy = currentAuthProfile?.name || "Treasurer";
  item.cancelledAt = new Date().toISOString();
  localStorage.setItem("utsav_collections", JSON.stringify(collections));
  updateLiveStats();
  renderCollectionsTable();
  alert(`❌ Fake UTR receipt cancelled! ₹${item.amount} has been deducted from totals and logged to the audit trail.`);
}

function filterCollections() {
  const q = document.getElementById("searchCollection").value;
  renderCollectionsTable(q);
}

let isFollowUpFilterActive = false;

function toggleFollowUpFilter() {
  isFollowUpFilterActive = !isFollowUpFilterActive;
  const btn = document.getElementById("btnFilterFollowUp");
  if (btn) {
    if (isFollowUpFilterActive) {
      btn.className = "text-xs bg-amber-600 border border-amber-700 font-bold px-3 py-2 rounded-lg text-white flex items-center gap-1.5 shadow-sm";
    } else {
      btn.className = "text-xs bg-amber-50 hover:bg-amber-100 border border-amber-300 font-bold px-3 py-2 rounded-lg text-amber-900 flex items-center gap-1.5";
    }
  }
  renderCollectionsTable(document.getElementById("searchCollection")?.value || "");
}

function sendFollowUpReminder(id) {
  const item = collections.find(c => c.id === id);
  if (!item || !item.phone) {
    alert("⚠️ Donor phone number is not available!");
    return;
  }

  if (!isAuthorizedToShareReceipt()) {
    alert("🔒 Unauthorized action! Please sign in with an authorized Volunteer or Admin account to send follow-up reminders.");
    switchTab("donation");
    return;
  }

  const cleanPhone = getCleanWhatsAppPhone(item.phone);
  const upiId = getActiveUpiId();
  const upiPayUrl = upiId ? `upi://pay?pa=${upiId}&pn=${encodeURIComponent(getCleanUpiPayeeName())}&am=${item.amount}&cu=INR&tn=ShivJayanti2027` : "";

  let msg = `🚩 *Jai Shivray! Warm Greetings* 🚩\n\n` +
    `*Shivaji Raje Sanghatana — 19 February Shiv Jayanti Mahotsav 2027*\n\n` +
    `Respected *${item.donorName}*,\n` +
    `This is a polite reminder regarding your pledge of *₹${item.amount.toLocaleString("en-IN")}* for the Shiv Jayanti Mahotsav (Receipt No. *${item.receiptNo}*).\n\n`;

  if (upiId) {
    msg += `You can conveniently send your contribution online via our official UPI below:\n` +
      `💳 *UPI ID:* \`${upiId}\`\n\n` +
      `Direct UPI Payment Link:\n${upiPayUrl}\n\n`;
  }

  msg += `After completing payment, please share the 12-digit UTR number with us so we can immediately issue your official verified digital receipt.\n\n` +
    `|| Jai Bhavani | Jai Shivaji ||\n` +
    `*Shivaji Raje Sanghatana Festival Committee*`;

  const encodedMsg = encodeURIComponent(msg);
  const ua = navigator.userAgent || "";
  const isTouchScreen = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  const isMobileUa = /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i.test(ua);
  const isSmallScreen = window.innerWidth <= 1024 || window.screen.width <= 1024;
  const isMobile = isMobileUa || (isTouchScreen && isSmallScreen);

  const nativeWhatsAppUri = `whatsapp://send?phone=${cleanPhone}&text=${encodedMsg}`;

  if (isMobile) {
    window.location.href = nativeWhatsAppUri;
  } else {
    window.open(`https://web.whatsapp.com/send?phone=${cleanPhone}&text=${encodedMsg}`, "_blank", "noopener,noreferrer");
  }
}

function renderExpensesTable() {
  const tbody = document.getElementById("expenseTableBody");
  if (!tbody) return;
  tbody.innerHTML = "";
  
  const countEl = document.getElementById("expenseCountText");
  if (countEl) countEl.innerText = `${expenses.length} entries`;

  if (expenses.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="text-center py-6 text-slate-400">No expenses recorded yet.</td></tr>`;
    return;
  }

  expenses.forEach(e => {
    const billBtn = e.billUrl 
      ? `<button type="button" data-action="view-bill" data-id="${escapeHtml(e.id)}" class="text-bhagwa-600 underline font-semibold cursor-pointer">View Bill</button>`
      : `<span class="text-slate-400">No photo</span>`;

    const tr = document.createElement("tr");
    tr.className = "hover:bg-slate-50 transition";
    tr.innerHTML = `
      <td class="p-2.5 font-mono text-slate-500">${escapeHtml(e.date || "-")}</td>
      <td class="p-2.5 font-semibold text-slate-800">${escapeHtml(e.category || "-")}</td>
      <td class="p-2.5">${escapeHtml(e.vendor || "-")}<br><span class="text-[10px] text-slate-400">${escapeHtml(e.desc || "")}</span></td>
      <td class="p-2.5 font-bold text-rose-700">₹${(e.amount || 0).toLocaleString("en-IN")}</td>
      <td class="p-2.5 whitespace-nowrap">
        ${billBtn}
        <button type="button" data-action="delete-expense" data-id="${escapeHtml(e.id)}" class="text-[11px] bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-2 py-0.5 rounded ml-2 font-bold shadow-2xs" title="Admin Only: Delete expense record">
          🔒 Delete
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function viewBillByExpenseId(expId) {
  const item = expenses.find(e => e.id === expId);
  if (item && item.billUrl) {
    showBillModal(item.billUrl);
  } else {
    alert("No bill photo is attached to this expense.");
  }
}

function showBillModal(imgUrl) {
  const safeUrl = sanitizeSafeUrl(imgUrl, true);
  if (!safeUrl) {
    alert("⚠️ Invalid bill image link!");
    return;
  }
  const modal = document.getElementById("galleryLightboxModal");
  const img = document.getElementById("lightboxImage");
  if (modal && img) {
    img.src = safeUrl;
    modal.classList.remove("hidden");
  } else {
    const win = window.open("", "_blank", "noopener,noreferrer");
    if (win && win.document) {
      const imgEl = win.document.createElement("img");
      imgEl.src = safeUrl;
      imgEl.style.maxWidth = "100%";
      imgEl.style.height = "auto";
      win.document.body.appendChild(imgEl);
    }
  }
}

function viewReceiptDirectly(id) {
  const item = collections.find(c => c.id === id);
  if (!item) return;

  // 1. Update preview card in donation tab
  const prevRecNoEl = document.getElementById("prevReceiptNo");
  if (prevRecNoEl) prevRecNoEl.innerText = item.receiptNo;
  const prevDonorEl = document.getElementById("prevDonorName");
  if (prevDonorEl) prevDonorEl.innerText = item.donorName;
  const prevAddrEl = document.getElementById("prevAddress");
  if (prevAddrEl) prevAddrEl.innerText = `${item.wing}, ${item.society} (Flat: ${item.flat})`;
  const prevModeEl = document.getElementById("prevPaymentMode");
  if (prevModeEl) prevModeEl.innerText = `${item.mode} (${item.status})`;
  const prevAmtEl = document.getElementById("prevAmount");
  if (prevAmtEl) prevAmtEl.innerText = `₹${item.amount.toFixed(2)}`;
  const prevVolEl = document.getElementById("prevVolunteer");
  if (prevVolEl) prevVolEl.innerText = item.volunteer;
  const prevDateEl = document.getElementById("prevDate");
  if (prevDateEl) prevDateEl.innerText = formatReceiptDateTime(item);

  const utrRow = document.getElementById("prevUtrRow");
  const utrDisplay = document.getElementById("prevUtr");
  if (utrRow && utrDisplay) {
    if (item.mode === "UPI" && item.transactionRef) {
      utrDisplay.innerText = item.transactionRef;
      utrRow.classList.remove("hidden");
    } else {
      utrRow.classList.add("hidden");
    }
  }

  const qrBox = document.getElementById("receiptQr");
  if (qrBox) {
    qrBox.innerHTML = "";
    const currentBaseUrl = window.location.origin + window.location.pathname;
    const directVerifyUrl = `${currentBaseUrl}?receipt=${encodeURIComponent(item.receiptNo)}`;
    new QRCode(qrBox, {
      text: directVerifyUrl,
      width: 52,
      height: 52
    });
  }

  // 2. Open full official standalone receipt view directly for instant preview & PDF/WhatsApp actions
  openStandaloneReceiptView(item.receiptNo);
}

function setupInitialQrs() {
  // Notice board QR
  const noticeBox = document.getElementById("noticeBoardQr");
  if (noticeBox) {
    noticeBox.innerHTML = "";
    new QRCode(noticeBox, {
      text: window.location.href,
      width: 80,
      height: 80,
      colorDark: "#c2410c",
      colorLight: "#ffffff"
    });
  }

  // Initial receipt QR
  const qrBox = document.getElementById("receiptQr");
  if (qrBox) {
    qrBox.innerHTML = "";
    const currentBaseUrl = window.location.origin + window.location.pathname;
    new QRCode(qrBox, {
      text: `${currentBaseUrl}?receipt=SJ-2027-0001`,
      width: 52,
      height: 52
    });
  }
}

// -----------------------------------------------------------------------------
// 6. CSV EXPORT & SECURE FORMATTING
// -----------------------------------------------------------------------------
function formatCsvCell(val) {
  if (val === null || val === undefined) return '""';
  let s = String(val);
  // Neutralize CSV formula injection (=, +, -, @, tab, carriage return)
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  // Escape quotes by doubling them per RFC 4180
  s = s.replace(/"/g, '""');
  return `"${s}"`;
}

function exportCollectionsCsv() {
  let csv = "ReceiptNo,DateTime,DonorName,Phone,Society,Wing,Flat,Amount,Mode,Status,Volunteer,Date\n";
  collections.forEach(c => {
    csv += `${formatCsvCell(c.receiptNo)},${formatCsvCell(formatReceiptDateTime(c))},${formatCsvCell(c.donorName)},${formatCsvCell(c.phone)},${formatCsvCell(c.society)},${formatCsvCell(c.wing)},${formatCsvCell(c.flat)},${Number(c.amount) || 0},${formatCsvCell(c.mode)},${formatCsvCell(c.status)},${formatCsvCell(c.volunteer)},${formatCsvCell(c.date)}\n`;
  });

  // \uFEFF Byte Order Mark ensures Marathi/Devanagari renders correctly in Excel
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `ShivJayanti_Collections_${getLocalDateIso()}.csv`;
  link.click();
}

// -----------------------------------------------------------------------------
// 7. SUPABASE AUTHENTICATION & ROLE-BASED ACCESS CONTROL (Option 1: JWT + RLS)
// -----------------------------------------------------------------------------

// Purge any legacy insecure PIN/secret caches from localStorage
try {
  localStorage.removeItem("utsav_admin_pin");
  localStorage.removeItem("utsav_admin_pin_hash");
  localStorage.removeItem("utsav_vol_secret_codes");
  localStorage.removeItem("utsav_active_volunteer_id");
  if (localStorage.getItem("utsav_upi_id") === "shivajiraje@upi") {
    localStorage.removeItem("utsav_upi_id");
  }
} catch (e) {}

function isCurrentUserAdmin() {
  return Boolean(currentAuthProfile && currentAuthProfile.role === "ADMIN");
}

function isCurrentUserAdminOrTreasurer() {
  return Boolean(currentAuthProfile && (currentAuthProfile.role === "ADMIN" || currentAuthProfile.role === "TREASURER"));
}

async function refreshAuthSessionProfile() {
  if (!supabaseClient || !supabaseClient.auth) {
    currentAuthProfile = null;
    checkVolunteerAuthUI();
    return null;
  }

  try {
    const { data: sessData } = await supabaseClient.auth.getSession();
    if (!sessData?.session?.user) {
      currentAuthProfile = null;
      checkVolunteerAuthUI();
      return null;
    }

    const { data: rows, error } = await supabaseClient.rpc("sync_my_auth_profile");
    if (!error && Array.isArray(rows) && rows.length > 0) {
      const r = rows[0];
      currentAuthProfile = {
        id: r.id,
        name: r.full_name,
        phone: r.phone || "",
        email: r.email || sessData.session.user.email || "",
        area: r.area || "",
        role: (r.role || "VOLUNTEER").toUpperCase()
      };
    } else {
      currentAuthProfile = null;
    }
  } catch (e) {
    console.warn("Auth profile sync note:", e);
    currentAuthProfile = null;
  }

  checkVolunteerAuthUI();
  return currentAuthProfile;
}

// Client-side brute-force UI cooldown (backed by Supabase Auth server-side rate limits)
function getAuthLockState(scope) {
  try {
    const raw = JSON.parse(localStorage.getItem(`utsav_auth_lock_${scope}`) || "{}");
    const now = Date.now();
    if (raw.lockedUntil && now < raw.lockedUntil) {
      return { locked: true, remainingSec: Math.ceil((raw.lockedUntil - now) / 1000), fails: raw.fails || 5 };
    }
    if (raw.lockedUntil && now >= raw.lockedUntil) {
      localStorage.removeItem(`utsav_auth_lock_${scope}`);
      return { locked: false, remainingSec: 0, fails: 0 };
    }
    return { locked: false, remainingSec: 0, fails: raw.fails || 0 };
  } catch (e) {
    return { locked: false, remainingSec: 0, fails: 0 };
  }
}

function recordAuthFailure(scope) {
  const state = getAuthLockState(scope);
  const fails = (state.fails || 0) + 1;
  const payload = { fails };
  if (fails >= 5) {
    payload.lockedUntil = Date.now() + 120000;
  }
  try { localStorage.setItem(`utsav_auth_lock_${scope}`, JSON.stringify(payload)); } catch (e) {}
  return payload;
}

function clearAuthFailures(scope) {
  try { localStorage.removeItem(`utsav_auth_lock_${scope}`); } catch (e) {}
}

let _adminBootstrapMode = false;

async function promptAdminPin() {
  if (isCurrentUserAdmin()) {
    openConfigModal();
    return;
  }

  const emailInput = document.getElementById("adminAuthEmailInput");
  const pinInput = document.getElementById("adminPinInput");
  const err = document.getElementById("pinErrorMsg");
  const modalDesc = document.getElementById("adminPinModalDesc");
  const modalLabel = document.getElementById("adminPinModalLabel");
  const modalBtn = document.getElementById("adminPinModalBtn");
  const setupNameBox = document.getElementById("adminBootstrapNameBox");

  if (emailInput) emailInput.value = localStorage.getItem("utsav_admin_email") || "";
  if (pinInput) pinInput.value = "";
  if (err) err.classList.add("hidden");

  _adminBootstrapMode = false;
  if (supabaseClient) {
    try {
      const { data: needsBootstrap, error: bsErr } = await supabaseClient.rpc("check_admin_bootstrap_needed");
      if (!bsErr && needsBootstrap === true) {
        _adminBootstrapMode = true;
      }
    } catch (e) {}
  }

  if (_adminBootstrapMode) {
    if (modalDesc) modalDesc.innerHTML = "⚠️ <strong>First-Time Admin Setup:</strong> No admin is registered yet. Create the Chief Admin account using your <strong>Email ID and password</strong>.";
    if (modalLabel) modalLabel.innerText = "New Admin Password (min 6 chars):";
    if (modalBtn) modalBtn.innerText = "Setup Chief Admin";
    if (setupNameBox) setupNameBox.classList.remove("hidden");
  } else {
    if (modalDesc) modalDesc.innerHTML = "The Chief Admin's registered <strong>Email ID and Password</strong> are required to change UPI bank accounts or system settings.";
    if (modalLabel) modalLabel.innerText = "Admin Password:";
    if (modalBtn) modalBtn.innerText = "Sign In";
    if (setupNameBox) setupNameBox.classList.add("hidden");
  }

  document.getElementById("adminPinModal").classList.remove("hidden");
  lucide.createIcons();
}

function closeAdminPinModal() {
  document.getElementById("adminPinModal").classList.add("hidden");
}

function getSafeAuthRedirectUrl() {
  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    return window.location.origin + window.location.pathname;
  }
  const saved = (localStorage.getItem("utsav_live_url") || "").trim();
  if (saved && (saved.startsWith("https://") || saved.startsWith("http://"))) {
    return saved.replace(/\/+$/, "");
  }
  return "https://shivajiraje.vercel.app";
}

async function handleAdminPinSubmit(e) {
  if (e && e.preventDefault) e.preventDefault();
  const lockState = getAuthLockState("admin");
  const err = document.getElementById("pinErrorMsg");
  const showErr = (msg) => {
    if (err) {
      err.innerText = msg;
      err.classList.remove("hidden");
    }
  };

  if (lockState.locked) {
    showErr(`⏳ Login is temporarily locked due to too many failed attempts. Please try again in ${lockState.remainingSec} seconds.`);
    return;
  }

  if (!supabaseClient || !supabaseClient.auth) {
    showErr("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  const emailInput = document.getElementById("adminAuthEmailInput");
  const pinInput = document.getElementById("adminPinInput");
  const nameInput = document.getElementById("adminBootstrapNameInput");
  const submitBtn = document.getElementById("adminPinModalBtn");

  const email = (emailInput ? emailInput.value : "").trim().toLowerCase();
  const password = pinInput ? pinInput.value.trim() : "";

  if (!email || !email.includes("@")) {
    showErr("⚠️ Please enter a valid Admin Email ID!");
    return;
  }
  if (!password || password.length < 6) {
    showErr("⚠️ Password must be at least 6 characters!");
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.dataset.origText = submitBtn.innerText;
    submitBtn.innerText = "Verifying...";
  }

  try {
    if (_adminBootstrapMode) {
      // First-time Admin Bootstrap (only succeeds on DB when zero admins exist)
      let authUser = null;
      let { data: signInData, error: signInErr } = await supabaseClient.auth.signInWithPassword({ email, password });
      if (!signInErr && signInData?.user) {
        authUser = signInData.user;
      } else {
        const fullName = (nameInput ? nameInput.value.trim() : "") || "Chief Admin";
        const redirectUrl = getSafeAuthRedirectUrl();
        const { data: signUpData, error: signUpErr } = await supabaseClient.auth.signUp({
          email,
          password,
          options: {
            data: { full_name: fullName },
            emailRedirectTo: redirectUrl
          }
        });
        if (signUpErr) {
          showErr("⚠️ Error creating Admin account: " + signUpErr.message);
          return;
        }
        authUser = signUpData?.user || null;
        if (Array.isArray(authUser?.identities) && authUser.identities.length === 0) {
          showErr("⚠️ This email already exists in Supabase Auth, so no new confirmation email was sent. Please enter the existing password or update/confirm the user in Supabase Dashboard → Authentication → Users.");
          return;
        }
        if (!signUpData?.session) {
          showErr("✉️ A confirmation link has been sent to your email! Please confirm your email and sign in again (or confirm the user in Supabase Dashboard → Authentication → Users).");
          return;
        }
      }

      if (authUser) {
        const fullName = (nameInput ? nameInput.value.trim() : "") || "Chief Admin";
        const { error: bsErr } = await supabaseClient.rpc("bootstrap_first_admin_rpc", {
          p_full_name: fullName,
          p_phone: ""
        });
        if (bsErr) {
          showErr("⚠️ Admin setup error: " + bsErr.message);
          return;
        }
      }
    } else {
      const { data: authRes, error: authErr } = await supabaseClient.auth.signInWithPassword({
        email,
        password
      });
      if (authErr || !authRes?.user) {
        const failState = recordAuthFailure("admin");
        showErr(failState.lockedUntil
          ? "🔒 5 consecutive failed attempts! Please wait 2 minutes or use 'Forgot Password?'."
          : "Incorrect Admin email or password!");
        return;
      }
    }

    const profile = await refreshAuthSessionProfile();
    if (!profile || profile.role !== "ADMIN") {
      recordAuthFailure("admin");
      showErr("🚨 Unauthorized access! This email is not registered as Chief Admin (ADMIN).");
      return;
    }

    clearAuthFailures("admin");
    localStorage.setItem("utsav_admin_email", email);
    await loadFromSupabase();
    closeAdminPinModal();
    openConfigModal();
  } catch (ex) {
    showErr("⚠️ Sign-in error: " + (ex.message || "Please try again."));
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      if (submitBtn.dataset.origText) submitBtn.innerText = submitBtn.dataset.origText;
    }
  }
}

function clearCachedSessionStorage() {
  try {
    ["utsav_collections", "utsav_expenses", "utsav_volunteers", "utsav_audit_logs"].forEach(k => {
      localStorage.removeItem(k);
    });
    purgePersistedAuthTokens(window.localStorage);
    purgePersistedAuthTokens(window.sessionStorage);
  } catch (e) {}
  collections = [];
  expenses = [];
  volunteers = [];
}

async function logoutAdmin() {
  if (supabaseClient && supabaseClient.auth) {
    try { await supabaseClient.auth.signOut(); } catch (e) {}
  }
  currentAuthProfile = null;
  clearCachedSessionStorage();
  checkVolunteerAuthUI();
  closeConfigModal();
  await loadFromSupabase();
  alert("✓ You have been signed out safely.");
}

function switchAdminTab(subTab) {
  document.querySelectorAll(".admin-subview").forEach(el => el.classList.add("hidden"));
  document.querySelectorAll(".admin-tab-btn").forEach(el => {
    el.classList.remove("border-bhagwa-600", "text-bhagwa-700");
    el.classList.add("border-transparent", "text-slate-500");
  });

  const activeView = document.getElementById(`adm-view-${subTab}`);
  const activeBtn = document.getElementById(`adm-tab-${subTab}`);

  if (activeView) activeView.classList.remove("hidden");
  if (activeBtn) {
    activeBtn.classList.remove("border-transparent", "text-slate-500");
    activeBtn.classList.add("border-bhagwa-600", "text-bhagwa-700");
  }
  lucide.createIcons();
}

function openConfigModal() {
  if (!isCurrentUserAdmin()) {
    promptAdminPin();
    return;
  }

  // Populate Org Details
  document.getElementById("orgNameInput").value = localStorage.getItem("utsav_org_name") || "Shivaji Raje Sanghatana";
  document.getElementById("eventBadgeInput").value = localStorage.getItem("utsav_event_badge") || "19 Feb Utsav";
  document.getElementById("eventSubtitleInput").value = localStorage.getItem("utsav_event_subtitle") || "Chhatrapati Shivaji Maharaj Jayanti Mahotsav (19 February)";

  // Populate Budget & UPI
  document.getElementById("targetBudgetInput").value = getTargetBudget();
  document.getElementById("liveUrlInput").value = localStorage.getItem("utsav_live_url") || "";
  document.getElementById("upiIdInput").value = getActiveUpiId();
  document.getElementById("upiNameInput").value = localStorage.getItem("utsav_upi_name") || "Shivaji Raje Sanghatana";
  document.getElementById("supabaseUrlInput").value = DEFAULT_SUPABASE_URL;
  document.getElementById("supabaseKeyInput").value = DEFAULT_SUPABASE_KEY;
  if (document.getElementById("adminEmailInput")) {
    document.getElementById("adminEmailInput").value = currentAuthProfile?.email || localStorage.getItem("utsav_admin_email") || "";
  }
  document.getElementById("newAdminPinInput").value = "";
  document.getElementById("confirmAdminPinInput").value = "";

  // Render Volunteers
  renderAdminVolunteersTable();

  // Reset to first tab
  switchAdminTab("general");

  document.getElementById("configModal").classList.remove("hidden");
  lucide.createIcons();
}

function closeConfigModal() {
  document.getElementById("configModal").classList.add("hidden");
}

function renderAdminVolunteersTable() {
  const tbody = document.getElementById("adminVolunteerTableBody");
  if (!tbody) return;
  tbody.innerHTML = "";

  const countBadge = document.getElementById("adminVolCount");
  if (countBadge) countBadge.innerText = volunteers.length;

  if (volunteers.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center py-4 text-slate-400">No volunteers added yet. Add a volunteer above.</td></tr>`;
    return;
  }

  volunteers.forEach(v => {
    const volunteerTotal = collections
      .filter(c => c.volunteer === v.name && c.status === "RECEIVED")
      .reduce((sum, c) => sum + c.amount, 0);

    const safeAdminPhoto = sanitizeSafeUrl(v.photoUrl, true);
    const thumbHtml = safeAdminPhoto
      ? `<img src="${escapeHtml(safeAdminPhoto)}" alt="${escapeHtml(v.name)}" class="w-7 h-7 rounded-full object-cover border border-orange-400">`
      : `<div class="w-7 h-7 rounded-full bg-orange-100 text-bhagwa-700 font-bold flex items-center justify-center text-[10px]">${escapeHtml((v.name || "U").charAt(0))}</div>`;

    const roleUpper = (v.role || "VOLUNTEER").toUpperCase();
    const roleBadge = roleUpper === "ADMIN"
      ? `<span class="text-[10px] font-bold bg-rose-100 text-rose-800 px-2 py-0.5 rounded border border-rose-200">ADMIN</span>`
      : (roleUpper === "TREASURER"
        ? `<span class="text-[10px] font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded border border-amber-200">TREASURER</span>`
        : `<span class="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded border border-emerald-200">VOLUNTEER</span>`);

    const authStatusBadge = v.authBound
      ? `<span class="text-[10px] font-semibold text-emerald-700">✓ Email Auth Active</span>`
      : `<span class="text-[10px] font-semibold text-amber-700">⏳ First OTP Login Pending</span>`;

    const safeId = escapeHtml(v.id);
    const isSelf = currentAuthProfile && currentAuthProfile.id === v.id;

    const tr = document.createElement("tr");
    tr.className = "hover:bg-slate-50 transition";
    tr.innerHTML = `
      <td class="p-2.5 font-bold text-slate-800 flex items-center gap-2">
        ${thumbHtml}
        <span>${escapeHtml(v.name)}</span>
      </td>
      <td class="p-2.5 font-mono text-slate-600">
        <span>${escapeHtml(v.phone || "-")}</span>
        ${v.email ? `<span class="block text-[10px] text-slate-500 font-sans truncate max-w-[160px]">${escapeHtml(v.email)}</span>` : ""}
      </td>
      <td class="p-2.5 text-slate-600">${escapeHtml(v.area || "-")}</td>
      <td class="p-2.5">
        <div class="flex flex-col gap-0.5 items-start">
          ${roleBadge}
          ${authStatusBadge}
        </div>
      </td>
      <td class="p-2.5 font-bold text-emerald-700">₹${volunteerTotal.toLocaleString("en-IN")}</td>
      <td class="p-2.5 text-center">
        ${isSelf
          ? `<span class="text-[10px] text-slate-400 font-semibold">Active Account</span>`
          : `<button type="button" data-action="delete-volunteer" data-id="${safeId}" class="px-2 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold rounded text-[11px]" title="Remove volunteer from committee list">Remove</button>`}
      </td>
    `;
    tbody.appendChild(tr);
  });
  lucide.createIcons();
}

let tempVolunteerPhotoUrl = "";

function previewVolunteerPhoto(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (!isAllowedImageFile(file)) {
    if (e.target) e.target.value = "";
    return;
  }

  const reader = new FileReader();
  reader.onload = function(event) {
    const safeUrl = sanitizeSafeUrl(event.target.result, true);
    if (!safeUrl) {
      alert("⚠️ Invalid photo file!");
      return;
    }
    tempVolunteerPhotoUrl = safeUrl;
    const previewImg = document.getElementById("newVolPhotoPreviewImg");
    const previewBox = document.getElementById("newVolPhotoPreviewBox");
    if (previewImg) previewImg.src = tempVolunteerPhotoUrl;
    if (previewBox) previewBox.classList.remove("hidden");
  };
  reader.readAsDataURL(file);
}

async function addNewVolunteer() {
  if (!isCurrentUserAdmin()) {
    alert("🚨 Only Chief Admin can add new volunteers!");
    promptAdminPin();
    return;
  }

  const name = document.getElementById("newVolName").value.trim();
  const phone = document.getElementById("newVolPhone").value.trim();
  const email = document.getElementById("newVolEmail") ? document.getElementById("newVolEmail").value.trim().toLowerCase() : "";
  const area = document.getElementById("newVolArea").value.trim();
  const roleEl = document.getElementById("newVolRole");
  const role = roleEl ? roleEl.value : "VOLUNTEER";

  if (!name || !phone || !email || !email.includes("@")) {
    alert("⚠️ Please enter the volunteer's name, phone number, and a valid Email ID (Email is required for Supabase Auth login)!");
    return;
  }

  const newVol = {
    id: "vol-" + Date.now(),
    name,
    phone,
    email,
    area,
    role,
    photoUrl: tempVolunteerPhotoUrl || ""
  };

  const synced = await syncVolunteerToSupabase(newVol);
  if (!synced) {
    alert("⚠️ Error saving volunteer to database! Please verify you are signed in with an ADMIN account.");
    return;
  }

  unmarkVolunteerAsDeleted(newVol.id);
  volunteers.push(newVol);
  localStorage.setItem("utsav_volunteers", JSON.stringify(volunteers));
  populateVolunteerDropdown();
  renderAdminVolunteersTable();
  renderPublicVolunteers();

  document.getElementById("newVolName").value = "";
  document.getElementById("newVolPhone").value = "";
  if (document.getElementById("newVolEmail")) document.getElementById("newVolEmail").value = "";
  document.getElementById("newVolArea").value = "";
  const photoInput = document.getElementById("newVolPhoto");
  if (photoInput) photoInput.value = "";
  const previewBox = document.getElementById("newVolPhotoPreviewBox");
  if (previewBox) previewBox.classList.add("hidden");
  tempVolunteerPhotoUrl = "";

  alert(`✓ New ${role} '${name}' (${email}) added successfully!\n\nThey can now set their password and sign in via 'Set Password / Forgot? (Email OTP)'.`);
}

async function deleteVolunteer(id) {
  if (!isCurrentUserAdmin()) {
    alert("🚨 Only Chief Admin can remove volunteers!");
    promptAdminPin();
    return;
  }

  if (currentAuthProfile && currentAuthProfile.id === id) {
    alert("⚠️ You cannot delete your own active Admin account!");
    return;
  }

  const vol = volunteers.find(v => v.id === id);
  if (!vol) return;

  if (confirm(`Are you sure you want to permanently remove '${vol.name}' from the committee list?`)) {
    if (supabaseClient) {
      const { error } = await supabaseClient.from("volunteers_simple").delete().eq("id", id);
      if (error) {
        alert("🚨 Server error: " + error.message);
        return;
      }
    }
    markVolunteerAsDeleted(id);
    volunteers = volunteers.filter(v => v.id !== id);
    localStorage.setItem("utsav_volunteers", JSON.stringify(volunteers));
    populateVolunteerDropdown();
    renderAdminVolunteersTable();
    renderPublicVolunteers();
    alert(`✓ Volunteer '${vol.name}' removed from the committee list.`);
  }
}

// =============================================================================
// VOLUNTEER AUTHENTICATION & LOGIN GATE (Supabase Auth JWT Session)
// =============================================================================
function getActiveLoggedInVolunteer() {
  return currentAuthProfile;
}

function checkVolunteerAuthUI() {
  const activeVol = getActiveLoggedInVolunteer();
  const loginContainer = document.getElementById("volunteerLoginContainer");
  const activeContainer = document.getElementById("donationActiveContainer");
  const nameEl = document.getElementById("activeVolSessionName");
  const areaEl = document.getElementById("activeVolSessionArea");
  const prevVolEl = document.getElementById("prevVolunteer");

  if (activeVol) {
    if (loginContainer) loginContainer.classList.add("hidden");
    if (activeContainer) activeContainer.classList.remove("hidden");
    if (nameEl) nameEl.innerText = activeVol.name;
    if (areaEl) areaEl.innerText = `${activeVol.role || "VOLUNTEER"} • ${activeVol.area || "Main Committee"}`;
    if (prevVolEl) prevVolEl.innerText = activeVol.name;
    populateVolunteerDropdown();
  } else {
    if (loginContainer) loginContainer.classList.remove("hidden");
    if (activeContainer) activeContainer.classList.add("hidden");
    const errBox = document.getElementById("volLoginError");
    if (errBox) errBox.classList.add("hidden");
  }
  lucide.createIcons();
}

async function handleVolunteerLogin(e) {
  if (e && e.preventDefault) e.preventDefault();
  const errBox = document.getElementById("volLoginError");
  const errText = document.getElementById("volLoginErrorText");
  const showVolErr = (msg) => {
    if (errBox && errText) {
      errText.innerText = msg;
      errBox.classList.remove("hidden");
    }
  };

  const lockState = getAuthLockState("volunteer");
  if (lockState.locked) {
    showVolErr(`🔒 Login is temporarily locked due to too many failed attempts. Please try again in ${lockState.remainingSec} seconds or use 'Forgot Password?'.`);
    return;
  }

  if (!supabaseClient || !supabaseClient.auth) {
    showVolErr("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  const identifierInput = document.getElementById("volLoginPhone");
  const codeInput = document.getElementById("volLoginCode");
  const submitBtn = document.getElementById("volLoginSubmitBtn");

  const email = (identifierInput ? identifierInput.value : "").trim().toLowerCase();
  const password = codeInput ? codeInput.value.trim() : "";

  if (!email || !email.includes("@") || !password) {
    showVolErr("Please enter both your registered Email ID and password!");
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.dataset.origHtml = submitBtn.innerHTML;
    submitBtn.innerText = "Verifying...";
  }

  try {
    const { data: authData, error: authErr } = await supabaseClient.auth.signInWithPassword({
      email,
      password
    });

    if (authErr || !authData?.user) {
      const failState = recordAuthFailure("volunteer");
      showVolErr(failState.lockedUntil
        ? "🔒 5 consecutive failed attempts! Login locked for 2 minutes. Reset via 'Forgot Password? (Email OTP)'."
        : "Incorrect email or password! (For first-time login, use 'Set Password via Email OTP')");
      return;
    }

    const profile = await refreshAuthSessionProfile();
    if (!profile) {
      await supabaseClient.auth.signOut();
      showVolErr("🚨 This email is not registered in the active committee list or the account is inactive. Please contact Admin.");
      return;
    }

    clearAuthFailures("volunteer");
    if (errBox) errBox.classList.add("hidden");
    if (identifierInput) identifierInput.value = "";
    if (codeInput) codeInput.value = "";

    await loadFromSupabase();
    alert(`🚩 Welcome, ${profile.name} (${profile.role})!\nYou are signed in and authorized to issue receipts.`);
  } catch (ex) {
    showVolErr("⚠️ Sign-in error: " + (ex.message || ""));
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      if (submitBtn.dataset.origHtml) submitBtn.innerHTML = submitBtn.dataset.origHtml;
    }
  }
}

async function logoutVolunteer() {
  const activeVol = getActiveLoggedInVolunteer();
  const name = activeVol ? activeVol.name : "Volunteer";
  if (confirm(`${name}, are you sure you want to sign out?`)) {
    if (supabaseClient && supabaseClient.auth) {
      try { await supabaseClient.auth.signOut(); } catch (e) {}
    }
    currentAuthProfile = null;
    clearCachedSessionStorage();
    checkVolunteerAuthUI();
    await loadFromSupabase();
  }
}

function toggleVolLoginPasswordVisibility() {
  const input = document.getElementById("volLoginCode");
  if (!input) return;
  input.type = input.type === "password" ? "text" : "password";
}

async function saveAdminSettings() {
  if (!isCurrentUserAdmin()) {
    alert("🚨 Only Chief Admin can modify settings!");
    promptAdminPin();
    return;
  }

  const orgName = document.getElementById("orgNameInput").value.trim();
  const eventBadge = document.getElementById("eventBadgeInput").value.trim();
  const eventSubtitle = document.getElementById("eventSubtitleInput").value.trim();
  const targetBudget = parseFloat(document.getElementById("targetBudgetInput").value);
  const liveUrl = document.getElementById("liveUrlInput").value.trim();
  const upiId = document.getElementById("upiIdInput").value.trim();
  const upiName = document.getElementById("upiNameInput").value.trim();
  const url = document.getElementById("supabaseUrlInput").value.trim();
  const key = document.getElementById("supabaseKeyInput").value.trim();
  const adminEmail = document.getElementById("adminEmailInput") ? document.getElementById("adminEmailInput").value.trim().toLowerCase() : "";
  const newPin = document.getElementById("newAdminPinInput").value.trim();
  const confirmPin = document.getElementById("confirmAdminPinInput").value.trim();

  if (adminEmail && !adminEmail.includes("@")) {
    alert("⚠️ Please enter a valid Admin Email ID!");
    return;
  }

  // Handle Admin Supabase Auth Password update if requested
  if (newPin) {
    if (newPin !== confirmPin) {
      alert("⚠️ New password and confirm password do not match!");
      return;
    }
    if (newPin.length < 6) {
      alert("⚠️ For security, password must be at least 6 characters!");
      return;
    }
    if (supabaseClient && supabaseClient.auth) {
      const { error: pwdErr } = await supabaseClient.auth.updateUser({ password: newPin });
      if (pwdErr) {
        alert("⚠️ Password update error: " + pwdErr.message);
        return;
      }
    }
  }

  if (adminEmail) localStorage.setItem("utsav_admin_email", adminEmail);
  if (orgName) localStorage.setItem("utsav_org_name", orgName);
  if (eventBadge) localStorage.setItem("utsav_event_badge", eventBadge);
  if (eventSubtitle) localStorage.setItem("utsav_event_subtitle", eventSubtitle);
  const safeLiveUrl = liveUrl ? sanitizeSafeUrl(liveUrl, false) : "";
  if (liveUrl && !safeLiveUrl) {
    alert("⚠️ Please enter a valid https:// website URL!");
    return;
  }
  if (safeLiveUrl) localStorage.setItem("utsav_live_url", safeLiveUrl);
  if (!isNaN(targetBudget) && targetBudget > 0) localStorage.setItem("utsav_target_budget", targetBudget);
  if (upiId) localStorage.setItem("utsav_upi_id", upiId);
  if (upiName) localStorage.setItem("utsav_upi_name", upiName);

  // Sync display settings to Supabase (RLS enforces is_admin())
  if (supabaseClient) {
    const cloudSettings = [
      { key: "upi_id", value: upiId },
      { key: "upi_name", value: upiName },
      { key: "org_name", value: orgName },
      { key: "event_badge", value: eventBadge },
      { key: "event_subtitle", value: eventSubtitle },
      { key: "target_budget", value: String(targetBudget || "") },
      { key: "live_url", value: safeLiveUrl },
      { key: "admin_email", value: adminEmail }
    ].filter(item => Boolean(item.value));

    for (const item of cloudSettings) {
      const { error } = await supabaseClient.from("settings_simple").upsert({
        key: item.key,
        value: item.value,
        updated_at: new Date().toISOString()
      }, { onConflict: "key" });
      if (error) {
        alert("⚠️ Settings save error (" + item.key + "): " + error.message);
        return;
      }
    }
  }

  const currentMode = document.getElementById("paymentMode")?.value;
  if (currentMode === "UPI") {
    const amount = document.getElementById("donationAmount")?.value || "500";
    generateLiveUpiQr(amount);
  }

  loadOrgBrandSettings();
  updateLiveStats();
  alert("✓ All Admin settings saved and synced to the cloud!");
  closeConfigModal();
}

// -----------------------------------------------------------------------------
// 8. AUDIT LOG & RECEIPT CANCELLATION (Server-Enforced via RPC)
// -----------------------------------------------------------------------------
function getAuditLogs() {
  try {
    const raw = localStorage.getItem("utsav_audit_logs");
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

function logAuditEvent(action, entityType, entityId, details, performedBy = "Member") {
  const actor = currentAuthProfile ? `${currentAuthProfile.name} (${currentAuthProfile.role})` : performedBy;
  const log = {
    id: "log-" + Date.now(),
    action,
    entityType,
    entityId: String(entityId),
    details,
    performedBy: actor,
    timestamp: new Date().toISOString()
  };

  const logs = getAuditLogs();
  logs.unshift(log);
  localStorage.setItem("utsav_audit_logs", JSON.stringify(logs.slice(0, 100)));

  if (supabaseClient && currentAuthProfile) {
    supabaseClient.from("audit_logs").insert([{
      action,
      entity_type: entityType,
      entity_id: String(entityId),
      details,
      performed_by: actor
    }]).then(({ error }) => {
      if (error) console.warn("Audit log note:", error.message);
    }).catch(err => console.warn("Audit log catch:", err));
  }
}

async function cancelCollectionWithReason(id) {
  const item = collections.find(c => c.id === id);
  if (!item) return;

  if (!isCurrentUserAdminOrTreasurer()) {
    alert("🚨 Unauthorized action! Only Chief Admin or Treasurer can cancel receipts.");
    promptAdminPin();
    return;
  }

  if (!supabaseClient) {
    alert("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  const reason = prompt(`Enter reason for cancelling Receipt No. ${item.receiptNo}:\n(e.g. Incorrect amount, Donor request, Duplicate entry)`, "Technical error / Duplicate entry");
  if (!reason) {
    alert("⚠️ Receipt was not cancelled because no reason was entered.");
    return;
  }

  if (confirm(`⚠️ Confirm: Permanently cancel Receipt No. ${item.receiptNo} (${item.donorName} - ₹${item.amount})?\n\nThis entry will be removed from collections and recorded in the audit log.`)) {
    const { error } = await supabaseClient.rpc("admin_cancel_collection_rpc", {
      p_id: id,
      p_reason: reason.trim()
    });

    if (error) {
      alert("🚨 Server error: " + error.message);
      return;
    }

    markReceiptAsDeleted(item.receiptNo);
    markReceiptAsDeleted(id);
    collections = collections.filter(c => c.id !== id);
    localStorage.setItem("utsav_collections", JSON.stringify(collections));

    updateLiveStats();
    renderCollectionsTable();
    await updateNextReceiptNumber();

    alert(`✓ Receipt No. ${item.receiptNo} (${item.donorName}) has been cancelled.`);
  }
}

async function deleteCollection(id) {
  await cancelCollectionWithReason(id);
}

async function deleteExpense(id) {
  const item = expenses.find(e => e.id === id);
  if (!item) return;

  if (!isCurrentUserAdmin()) {
    alert("🚨 Access Denied!\n\nOnly Chief Admin (ADMIN) can delete expense records.");
    promptAdminPin();
    return;
  }

  if (!supabaseClient) {
    alert("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  if (confirm(`⚠️ Warning: Permanently delete expense (${item.vendor} - ₹${item.amount})?`)) {
    const { error } = await supabaseClient.from("expenses_simple").delete().eq("id", id);
    if (error) {
      alert("🚨 Server error: " + error.message);
      return;
    }

    markExpenseAsDeleted(id);
    expenses = expenses.filter(e => e.id !== id);
    localStorage.setItem("utsav_expenses", JSON.stringify(expenses));
    updateLiveStats();
    renderExpensesTable();

    alert(`✓ Expense entry deleted successfully.`);
  }
}

async function confirmResetAllData() {
  if (!isCurrentUserAdmin()) {
    alert("🚨 Only Chief Admin (ADMIN) can reset data!");
    promptAdminPin();
    return;
  }

  if (!supabaseClient) {
    alert("⚠️ Cloud database (Supabase) is not connected.");
    return;
  }

  if (confirm("⚠️ Warning: All collected receipts and expenses will be permanently deleted to restart fresh from ₹0. Are you sure?")) {
    const { error: rpcErr } = await supabaseClient.rpc("admin_reset_all_data_auth");
    if (rpcErr) {
      alert("🚨 Server data reset error: " + rpcErr.message);
      return;
    }

    const allRecNos = collections.map(c => c.receiptNo).filter(Boolean);
    const allColIds = collections.map(c => c.id).filter(Boolean);
    const allExpIds = expenses.map(e => e.id).filter(Boolean);
    allRecNos.forEach(r => markReceiptAsDeleted(r));
    allColIds.forEach(i => markReceiptAsDeleted(i));
    allExpIds.forEach(i => markExpenseAsDeleted(i));

    collections = [];
    expenses = [];
    localStorage.removeItem("utsav_collections");
    localStorage.removeItem("utsav_expenses");
    updateLiveStats();
    renderCollectionsTable();
    renderExpensesTable();
    updateNextReceiptNumber();
    closeConfigModal();
    alert("✓ All data cleared successfully! Balance: ₹0. New receipts will start from SJ-2027-0001.");
  }
}

// =============================================================================
// 9. SUPABASE CLOUD SYNC FUNCTIONS
// =============================================================================

// Verify connection to pinned Supabase project (reject arbitrary endpoint overrides)
async function saveSupabaseConfig() {
  if (!isCurrentUserAdmin()) {
    alert("🔒 Only Chief Admin can verify Supabase settings!");
    return;
  }
  let url = (document.getElementById("supabaseUrlInput")?.value?.trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");

  if (url !== DEFAULT_SUPABASE_URL) {
    alert("⚠️ For security, the Supabase URL is locked in code (" + DEFAULT_SUPABASE_URL + ").");
    if (document.getElementById("supabaseUrlInput")) {
      document.getElementById("supabaseUrlInput").value = DEFAULT_SUPABASE_URL;
    }
    return;
  }

  try {
    const { error } = await supabaseClient.from("expenses_simple").select("id").limit(1);
    if (error) {
      alert("⚠️ Connection Failed!\n\nDetails: " + (error.message || JSON.stringify(error)));
      return;
    }
    updateSupabaseBadge(true);
    alert("✅ Supabase Cloud Database connection is active and secure!");
  } catch (e) {
    alert("⚠️ Error connecting to Supabase: " + e.message);
  }
}

// Sync a single collection to Supabase (uses INSERT so VOLUNTEER role RLS applies cleanly)
async function syncCollectionToSupabase(col) {
  if (!supabaseClient || !col || !getActiveLoggedInVolunteer()) return false;
  try {
    const payload = {
      id: col.id,
      receipt_no: col.receiptNo,
      donor_name: col.donorName,
      phone: col.phone || "",
      society: col.society || "",
      wing: col.wing || "",
      flat: col.flat || "",
      amount: col.amount,
      payment_mode: col.mode,
      payment_status: col.status,
      volunteer_name: col.volunteer,
      utr_number: col.utr || col.transactionRef || null,
      collected_date: col.date,
      is_public_opt_in: col.isPublicOptIn || false,
      created_at: col.createdAt || new Date().toISOString()
    };

    let { error } = await supabaseClient.from("collections_simple").insert([payload]);
    if (error && (error.code === "23505" || String(error.message).includes("receipt_no"))) {
      console.warn("⚠️ Receipt collision detected on cloud for:", col.receiptNo, "Re-sequencing to protect donor data...");
      try {
        const { data: newSeq, error: rpcErr } = await supabaseClient.rpc("get_next_receipt_number");
        if (!rpcErr && newSeq) {
          col.receiptNo = newSeq;
          payload.receipt_no = newSeq;
          const retry = await supabaseClient.from("collections_simple").insert([payload]);
          error = retry.error;
        }
      } catch (errSeq) {
        console.warn("Could not re-sequence:", errSeq);
      }
    }

    if (error) {
      console.warn("Supabase sync error (collection):", error.message);
      return false;
    }
    // Mark as synced to cloud
    col._isLocalOfflineOnly = false;
    localStorage.setItem("utsav_collections", JSON.stringify(collections));
    console.log("☁️ Collection synced to Supabase:", col.receiptNo);
    return true;
  } catch (e) {
    console.warn("Supabase sync exception:", e);
    return false;
  }
}

// Live Real-Time Subscription (Instant Updates Across All Devices)
function subscribeToSupabaseChanges() {
  if (!supabaseClient) return;
  try {
    supabaseClient
      .channel("public-db-realtime")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "collections_simple" },
        (payload) => {
          console.log("🔔 Realtime collection update from cloud:", payload);
          loadFromSupabase();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "expenses_simple" },
        (payload) => {
          console.log("🔔 Realtime expense update from cloud:", payload);
          loadFromSupabase();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "volunteers_simple" },
        (payload) => {
          console.log("🔔 Realtime volunteer update from cloud:", payload);
          loadFromSupabase();
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "settings_simple" },
        (payload) => {
          console.log("🔔 Realtime settings update from cloud:", payload);
          loadFromSupabase();
        }
      )
      .subscribe();
    console.log("📡 Real-time live subscription active on Supabase");
  } catch (err) {
    console.warn("Realtime subscription error:", err);
  }
}

// Sync a single expense to Supabase (uses INSERT so VOLUNTEER role RLS applies cleanly)
async function syncExpenseToSupabase(exp) {
  if (!supabaseClient || !exp || !getActiveLoggedInVolunteer()) return false;
  try {
    const { error } = await supabaseClient.from("expenses_simple").insert([{
      id: exp.id,
      category: exp.category,
      vendor_name: exp.vendor,
      amount: exp.amount,
      bill_date: exp.date,
      description: exp.desc || "",
      bill_image_url: exp.billUrl || null,
      created_at: exp.createdAt || new Date().toISOString()
    }]);

    if (error) {
      console.warn("Supabase sync error (expense):", error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.warn("Supabase sync exception:", e);
    return false;
  }
}

// Sync ALL existing LocalStorage data to Supabase
async function syncAllToSupabase() {
  if (!isCurrentUserAdmin()) {
    alert("🔒 Only Chief Admin can perform Cloud Sync!");
    return;
  }
  if (!supabaseClient) {
    alert("⚠️ Supabase is not connected! Check Admin panel configuration.");
    return;
  }

  let colOk = 0, expOk = 0, volOk = 0;

  for (const col of collections) {
    const ok = await syncCollectionToSupabase(col);
    if (ok) colOk++;
  }
  for (const exp of expenses) {
    const ok = await syncExpenseToSupabase(exp);
    if (ok) expOk++;
  }
  for (const vol of volunteers) {
    const ok = await syncVolunteerToSupabase(vol);
    if (ok) volOk++;
  }

  alert(`✅ Sync Complete!\n✓ ${colOk}/${collections.length} receipts synced to cloud\n✓ ${expOk}/${expenses.length} expenses synced to cloud\n✓ ${volOk}/${volunteers.length} volunteers synced to cloud`);
}

// Load data FROM Supabase (for multi-device sync)
async function loadFromSupabase() {
  if (!supabaseClient) return;

  try {
    let colData = null;
    let colErr = null;
    if (currentAuthProfile) {
      const res = await supabaseClient
        .from("collections_simple")
        .select("*")
        .order("receipt_no", { ascending: false });
      colData = res.data;
      colErr = res.error;
    } else {
      const res = await supabaseClient.rpc("get_public_collections_rpc");
      colData = res.data;
      colErr = res.error;
    }

    const { data: expData, error: expErr } = await supabaseClient
      .from("expenses_simple")
      .select("*")
      .order("bill_date", { ascending: false });

    const deletedReceipts = getDeletedReceipts();
    const deletedExpenses = getDeletedExpenses();

    // 1. SMART MERGE COLLECTIONS: Clean & Realtime Multi-Device Sync
    if (!colErr && Array.isArray(colData)) {
      const mergedMap = new Map();

      // First add cloud records (Cloud is Single Source of Truth for verified history)
      colData.forEach(r => {
        if (!r || !r.id || deletedReceipts.includes(r.id)) return;

        const cloudItem = {
          id: r.id,
          receiptNo: r.receipt_no,
          donorName: r.donor_name,
          phone: r.phone,
          society: r.society,
          wing: r.wing,
          flat: r.flat,
          amount: parseFloat(r.amount),
          mode: r.payment_mode,
          status: r.payment_status,
          volunteer: r.volunteer_name,
          transactionRef: r.utr_number || "",
          utr: r.utr_number || "",
          isPublicOptIn: r.is_public_opt_in || false,
          cancelledReason: r.cancelled_reason || null,
          cancelledBy: r.cancelled_by || null,
          cancelledAt: r.cancelled_at || null,
          verifiedBy: r.verified_by || null,
          verifiedAt: r.verified_at || null,
          date: r.collected_date,
          createdAt: r.created_at,
          _isLocalOfflineOnly: false
        };

        // Key by unique record ID so receipts are never hidden or collided in memory
        mergedMap.set(r.id, cloudItem);
      });

      // Keep only genuine pending offline local collections that haven't reached cloud yet
      const cloudIds = new Set(colData.map(r => r.id));
      const cloudReceipts = new Set(colData.map(r => r.receipt_no));
      const pendingOffline = [];
      collections.forEach(c => {
        if (c && c.id && !deletedReceipts.includes(c.id)) {
          if (!cloudIds.has(c.id) && !cloudReceipts.has(c.receiptNo) && c._isLocalOfflineOnly === true) {
            mergedMap.set(c.id, c);
            pendingOffline.push(c);
          }
        }
      });

      collections = Array.from(mergedMap.values()).sort((a, b) => {
        return (b.receiptNo || "").localeCompare(a.receiptNo || "");
      });

      localStorage.setItem("utsav_collections", JSON.stringify(collections));
      updateLiveStats();
      renderCollectionsTable();
      updateNextReceiptNumber();

      // Push any pending offline records to cloud now that connection is active
      pendingOffline.forEach(c => {
        syncCollectionToSupabase(c);
      });
    } else if (colErr) {
      console.warn("⚠️ Supabase collections fetch warning (local data preserved):", colErr.message);
    }

    // 2. SMART MERGE EXPENSES: Cloud is Single Source of Truth for cross-device sync!
    if (!expErr && Array.isArray(expData)) {
      // Clean and set expenses strictly from cloud so deleted items on mobile A disappear immediately on mobile B
      const cloudExpenses = expData
        .filter(r => r && r.id && !deletedExpenses.includes(r.id))
        .map(r => ({
          id: r.id,
          category: r.category,
          vendor: r.vendor_name,
          amount: parseFloat(r.amount),
          date: r.bill_date,
          desc: r.description,
          billUrl: r.bill_image_url,
          createdAt: r.created_at
        }));

      expenses = cloudExpenses.sort((a, b) => {
        return (b.date || "").localeCompare(a.date || "");
      });

      localStorage.setItem("utsav_expenses", JSON.stringify(expenses));
      renderExpensesTable();
    } else if (expErr) {
      console.warn("⚠️ Supabase expenses fetch warning (local data preserved):", expErr.message);
    }

    // Load Volunteers from Supabase (committee view when authenticated, safe public RPC otherwise)
    try {
      const deletedVols = getDeletedVolunteers();
      let volData = null;
      let volErr = null;

      if (currentAuthProfile) {
        const res = await supabaseClient
          .from("volunteers_simple")
          .select("id, full_name, phone, email, area, photo_url, role, auth_user_id, is_active, created_at")
          .order("created_at", { ascending: true });
        volData = res.data;
        volErr = res.error;
      } else {
        const res = await supabaseClient.rpc("get_public_volunteers_rpc");
        volData = res.data;
        volErr = res.error;
      }

      if (!volErr && Array.isArray(volData)) {
        const cloudVols = volData
          .filter(v =>
            v &&
            v.id &&
            v.id !== "vol-1" &&
            v.id !== "vol-2" &&
            v.id !== "vol-3" &&
            !deletedVols.includes(v.id)
          )
          .map(v => ({
            id: v.id,
            name: v.full_name,
            phone: v.phone || "",
            email: v.email || "",
            area: v.area || "",
            role: (v.role || "VOLUNTEER").toUpperCase(),
            photoUrl: v.photo_url || "",
            authBound: Boolean(v.auth_user_id)
          }));

        volunteers = cloudVols;
        localStorage.setItem("utsav_volunteers", JSON.stringify(volunteers));
        populateVolunteerDropdown();
        renderAdminVolunteersTable();
      }
    } catch (ve) {
      console.warn("Supabase volunteer fetch note:", ve);
    }

    // 4. Cloud Display Settings Sync (Safe non-secret display config only)
    try {
      const { data: setData, error: setErr } = await supabaseClient
        .from("settings_simple")
        .select("key, value");

      if (!setErr && setData && Array.isArray(setData)) {
        setData.forEach(s => {
          if (s.key === "upi_id" && s.value) {
            localStorage.setItem("utsav_upi_id", s.value);
          } else if (s.key === "upi_name" && s.value) {
            localStorage.setItem("utsav_upi_name", s.value);
          } else if (s.key === "org_name" && s.value) {
            localStorage.setItem("utsav_org_name", s.value);
          } else if (s.key === "event_badge" && s.value) {
            localStorage.setItem("utsav_event_badge", s.value);
          } else if (s.key === "event_subtitle" && s.value) {
            localStorage.setItem("utsav_event_subtitle", s.value);
          } else if (s.key === "target_budget" && s.value) {
            localStorage.setItem("utsav_target_budget", s.value);
          } else if (s.key === "live_url" && s.value) {
            localStorage.setItem("utsav_live_url", s.value);
          } else if (s.key === "admin_email" && s.value && isCurrentUserAdmin()) {
            localStorage.setItem("utsav_admin_email", s.value);
          }
        });

        // Immediately update page UI and QR code with fresh cloud settings
        loadOrgBrandSettings();
        setupInitialQrs();
        const currentMode = document.getElementById("paymentMode")?.value;
        if (currentMode === "UPI") {
          const amt = document.getElementById("donationAmount")?.value || "500";
          generateLiveUpiQr(amt);
        }
      }
    } catch (se) {
      console.warn("Supabase settings note:", se);
    }

    updateLiveStats();
    renderCollectionsTable();
    renderExpensesTable();
    updateNextReceiptNumber();
    if (typeof renderPublicVolunteers === "function") renderPublicVolunteers();

    // If opened via WhatsApp link, refresh receipt view with fresh cloud data
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get("receipt") || urlParams.get("no")) {
      checkUrlForReceiptVerification();
    }

    console.log("✅ Supabase data loaded successfully (Total:", collections.length, "collections)");
  } catch (e) {
    console.warn("Supabase load failed, using LocalStorage:", e);
  }
}

// =============================================================================
// 10. EVENT GALLERY SYSTEM
// =============================================================================
const DEFAULT_GALLERY_PHOTOS = [];

function loadGallery() {
  // Fresh clean storage key (removes any stuck dummy/sample photos completely)
  localStorage.removeItem("utsav_gallery"); // Wipe out old stuck sample photos
  
  const stored = localStorage.getItem("utsav_gallery_v2");
  if (stored !== null) {
    try {
      galleryItems = JSON.parse(stored);
      if (!Array.isArray(galleryItems)) galleryItems = [];
    } catch (e) {
      galleryItems = [];
    }
  } else {
    galleryItems = [];
    localStorage.setItem("utsav_gallery_v2", JSON.stringify([]));
  }
  renderGallery();
}

function saveGallery(newItem = null) {
  try {
    localStorage.setItem("utsav_gallery_v2", JSON.stringify(galleryItems));
    renderGallery();
    return true;
  } catch (err) {
    console.warn("⚠️ localStorage quota reached for gallery:", err);
    // Rollback memory state if quota exceeded so memory and storage stay in sync
    if (newItem && newItem.id) {
      galleryItems = galleryItems.filter(item => item.id !== newItem.id);
    }
    alert("⚠️ Browser storage (LocalStorage Quota) limit reached!\nThe photo is too large to save locally.\nPlease compress the photo or use a direct HTTPS URL link.");
    renderGallery();
    return false;
  }
}

function renderGallery(yearFilter = "ALL") {
  const grid = document.getElementById("galleryGrid");
  const empty = document.getElementById("galleryEmptyState");
  if (!grid) return;

  grid.innerHTML = "";
  
  const filtered = yearFilter === "ALL" 
    ? galleryItems 
    : galleryItems.filter(item => item.year === yearFilter);

  if (filtered.length === 0) {
    if (empty) empty.classList.remove("hidden");
    return;
  }

  if (empty) empty.classList.add("hidden");

  filtered.forEach(item => {
    const safeUrl = sanitizeSafeUrl(item.url, true) || "assets/img/shivneri.jpg";
    const safeTitle = escapeHtml(item.title || "Festival Photo");
    const safeYear = escapeHtml(item.year || "");
    const safeId = escapeHtml(item.id || "");
    const card = document.createElement("div");
    card.className = "card-3d tilt-3d reveal-3d is-revealed bg-white rounded-2xl border border-slate-200 overflow-hidden group flex flex-col justify-between";
    card.innerHTML = `
      <div class="relative overflow-hidden aspect-video bg-slate-100 cursor-pointer" data-action="open-gallery" data-id="${safeId}">
        <img src="${escapeHtml(safeUrl)}" alt="${safeTitle}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300" onerror="this.src='assets/img/shivneri.jpg'">
        <span class="absolute top-2 left-2 bg-black/60 backdrop-blur-xs text-white text-[10px] font-bold px-2 py-0.5 rounded-md">
          🚩 ${safeYear}
        </span>
        <div class="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white">
          <i data-lucide="zoom-in" class="w-6 h-6"></i>
        </div>
      </div>
      <div class="p-3">
        <h4 class="text-xs font-bold text-slate-800 line-clamp-1">${safeTitle}</h4>
        <div class="mt-2 flex items-center justify-between text-[10px] text-slate-400">
          <span>${item.type === "VIDEO" ? "🎥 Video" : "📸 Photo"}</span>
          <button type="button" data-action="delete-gallery" data-id="${safeId}" class="text-rose-500 hover:text-rose-700 font-semibold p-1" title="Remove">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>
    `;
    grid.appendChild(card);
  });

  lucide.createIcons();
}

function filterGalleryByYear(year) {
  renderGallery(year);
}

function openGalleryLightboxById(id) {
  const item = galleryItems.find(g => g.id === id);
  if (!item) return;
  openGalleryLightbox(encodeURIComponent(item.url || ""), encodeURIComponent(item.title || ""), item.year || "");
}

function openGalleryLightbox(url, title, year) {
  const modal = document.getElementById("galleryLightboxModal");
  const img = document.getElementById("lightboxImage");
  const titleEl = document.getElementById("lightboxTitle");
  const metaEl = document.getElementById("lightboxMeta");

  if (!modal || !img) return;

  let decodedUrl = "";
  let decodedTitle = "";
  try { decodedUrl = decodeURIComponent(url || ""); } catch (e) {}
  try { decodedTitle = decodeURIComponent(title || ""); } catch (e) {}

  img.src = sanitizeSafeUrl(decodedUrl, true) || "assets/img/shivneri.jpg";
  if (titleEl) titleEl.innerText = decodedTitle;
  if (metaEl) metaEl.innerText = `🚩 Shiv Jayanti Mahotsav • Year ${year || ""}`;

  modal.classList.remove("hidden");
}

function closeGalleryLightbox() {
  const modal = document.getElementById("galleryLightboxModal");
  if (modal) modal.classList.add("hidden");
}

function openGalleryUploadModal() {
  if (!isCurrentUserAdmin()) {
    alert("🔒 Chief Admin login is required to add photos to the gallery.");
    promptAdminPin();
    return;
  }
  const modal = document.getElementById("galleryUploadModal");
  if (modal) modal.classList.remove("hidden");
}

function closeGalleryUploadModal() {
  const modal = document.getElementById("galleryUploadModal");
  if (modal) modal.classList.add("hidden");
}

function submitGalleryItem() {
  const title = document.getElementById("galTitleInput")?.value?.trim();
  const year = document.getElementById("galYearInput")?.value || "2026";
  const type = document.getElementById("galTypeInput")?.value || "PHOTO";
  const urlInput = document.getElementById("galUrlInput")?.value?.trim();
  const fileInput = document.getElementById("galFileInput");

  if (!title) {
    alert("⚠️ Please enter a title or caption for the photo!");
    return;
  }

  // If file uploaded, compress via Canvas before saving to prevent LocalStorage Quota Crashes
  if (fileInput && fileInput.files && fileInput.files[0]) {
    const file = fileInput.files[0];
    if (!isAllowedImageFile(file)) {
      fileInput.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = function(readerEvent) {
      const img = new Image();
      img.onload = function() {
        try {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          const MAX_WIDTH = 1000;
          let width = img.width;
          let height = img.height;

          if (width > MAX_WIDTH) {
            height = Math.round((height * MAX_WIDTH) / width);
            width = MAX_WIDTH;
          }

          canvas.width = width;
          canvas.height = height;
          ctx.drawImage(img, 0, 0, width, height);

          // Compress to lightweight JPEG (75% quality)
          const compressedDataUrl = canvas.toDataURL("image/jpeg", 0.75);
          saveNewGalleryRecord(title, year, type, compressedDataUrl);
        } catch (err) {
          console.warn("Canvas compression fallback:", err);
          const safeRaw = sanitizeSafeUrl(readerEvent.target.result, true);
          if (safeRaw) saveNewGalleryRecord(title, year, type, safeRaw);
        }
      };
      img.onerror = function() {
        alert("⚠️ Invalid image file! Please select a JPG or PNG photo.");
      };
      img.src = readerEvent.target.result;
    };
    reader.readAsDataURL(file);
  } else if (urlInput) {
    const safeUrlInput = sanitizeSafeUrl(urlInput, false);
    if (!safeUrlInput) {
      alert("⚠️ Please enter a valid https:// photo URL!");
      return;
    }
    saveNewGalleryRecord(title, year, type, safeUrlInput);
  } else {
    alert("⚠️ Please enter a photo URL or choose a photo from your device!");
  }
}

function saveNewGalleryRecord(title, year, type, url) {
  const newItem = {
    id: "gal-" + Date.now(),
    title: title,
    year: year,
    type: type,
    url: url,
    createdAt: new Date().toISOString()
  };

  galleryItems.unshift(newItem);
  const success = saveGallery(newItem);
  if (!success) return; // Quota error rolled back memory

  closeGalleryUploadModal();

  // Reset inputs
  if (document.getElementById("galTitleInput")) document.getElementById("galTitleInput").value = "";
  if (document.getElementById("galUrlInput")) document.getElementById("galUrlInput").value = "";
  if (document.getElementById("galFileInput")) document.getElementById("galFileInput").value = "";

  alert("✅ Photo added to gallery successfully!");
}

function deleteGalleryItem(id) {
  if (!isCurrentUserAdmin()) {
    alert("🔒 Chief Admin login is required to delete gallery photos.");
    promptAdminPin();
    return;
  }

  if (confirm("Are you sure you want to permanently remove this photo from the gallery?")) {
    galleryItems = galleryItems.filter(item => item.id !== id);
    saveGallery();
    alert("✓ Photo deleted successfully!");
  }
}

// -----------------------------------------------------------------------------
// 10. 3D UI/UX DEPTH, SMOOTH SCROLLING & DELEGATED EVENT LISTENERS
// -----------------------------------------------------------------------------
function bindDelegatedActionListeners() {
  const colBody = document.getElementById("collectionTableBody");
  if (colBody && !colBody.dataset.delegated) {
    colBody.dataset.delegated = "1";
    colBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      if (action === "view-receipt") viewReceiptDirectly(id);
      else if (action === "follow-up") sendFollowUpReminder(id);
      else if (action === "resend-wa") resendWhatsApp(id);
      else if (action === "verify-utr") adminVerifyUtr(id);
      else if (action === "reject-utr") adminRejectFakeUtr(id);
      else if (action === "cancel-receipt") cancelCollectionWithReason(id);
    });
  }

  const expBody = document.getElementById("expenseTableBody");
  if (expBody && !expBody.dataset.delegated) {
    expBody.dataset.delegated = "1";
    expBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      if (action === "view-bill") viewBillByExpenseId(id);
      else if (action === "delete-expense") deleteExpense(id);
    });
  }

  const volBody = document.getElementById("adminVolunteerTableBody");
  if (volBody && !volBody.dataset.delegated) {
    volBody.dataset.delegated = "1";
    volBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      if (btn.dataset.action === "delete-volunteer") deleteVolunteer(btn.dataset.id);
    });
  }

  const galleryGrid = document.getElementById("galleryGrid");
  if (galleryGrid && !galleryGrid.dataset.delegated) {
    galleryGrid.dataset.delegated = "1";
    galleryGrid.addEventListener("click", (e) => {
      const el = e.target.closest("[data-action]");
      if (!el) return;
      const id = el.dataset.id;
      if (el.dataset.action === "delete-gallery") deleteGalleryItem(id);
      else if (el.dataset.action === "open-gallery") openGalleryLightboxById(id);
    });
  }
}

let _scrollRevealObserver = null;

function scrollToTopSmooth() {
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function bind3dTiltHandlers(root = document) {
  const finePointer = window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!finePointer || reducedMotion) return;

  root.querySelectorAll(".tilt-3d").forEach(card => {
    if (card.dataset.tiltBound === "1") return;
    card.dataset.tiltBound = "1";

    card.addEventListener("mousemove", e => {
      const rect = card.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      const rotateX = (-y * 5).toFixed(2);
      const rotateY = (x * 5).toFixed(2);
      card.style.transform = `perspective(1000px) rotateX(${rotateX}deg) rotateY(${rotateY}deg) translateY(-3px) scale(1.01)`;
    });

    card.addEventListener("mouseleave", () => {
      card.style.transform = "";
    });
  });
}

function refreshScrollReveals() {
  // Auto-tag History chapters & major cards so scroll reveals apply smoothly across tabs
  document.querySelectorAll("#view-history .rounded-3xl, #view-public > div, #view-gallery > div:first-child").forEach(el => {
    if (!el.classList.contains("card-3d")) el.classList.add("card-3d");
    if (!el.classList.contains("reveal-3d")) el.classList.add("reveal-3d");
  });
  document.querySelectorAll("#view-donation .bg-white.rounded-2xl, #view-collections > div, #view-expenses .bg-white.rounded-2xl").forEach(el => {
    if (!el.classList.contains("card-3d-static")) el.classList.add("card-3d-static");
  });

  bind3dTiltHandlers(document);

  const revealEls = document.querySelectorAll(".reveal-3d");
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (reducedMotion || !("IntersectionObserver" in window)) {
    revealEls.forEach(el => el.classList.add("is-revealed"));
    return;
  }

  if (!_scrollRevealObserver) {
    _scrollRevealObserver = new IntersectionObserver((entries, observer) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-revealed");
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.06, rootMargin: "0px 0px -24px 0px" });
  }

  revealEls.forEach(el => {
    // Only observe elements inside currently visible containers so hidden-tab cards don't pre-trigger offscreen
    if (el.offsetParent !== null && !el.classList.contains("is-revealed")) {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.95) {
        el.classList.add("is-revealed");
      } else {
        _scrollRevealObserver.observe(el);
      }
    }
  });
}

function init3dAndSmoothScrollUI() {
  const progressBar = document.getElementById("scrollProgressBar");
  const backTopBtn = document.getElementById("backToTopBtn");
  let scrollTicking = false;

  const updateScrollUi = () => {
    scrollTicking = false;
    const doc = document.documentElement;
    const scrollTop = window.scrollY || doc.scrollTop || 0;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    if (progressBar) {
      const pct = Math.min(100, Math.max(0, (scrollTop / maxScroll) * 100));
      progressBar.style.width = `${pct.toFixed(1)}%`;
    }
    if (backTopBtn) {
      const receiptView = document.getElementById("standaloneReceiptView");
      const inReceipt = receiptView && !receiptView.classList.contains("hidden");
      if (!inReceipt && scrollTop > 280) {
        backTopBtn.classList.remove("hidden");
      } else {
        backTopBtn.classList.add("hidden");
      }
    }
  };

  window.addEventListener("scroll", () => {
    if (!scrollTicking) {
      scrollTicking = true;
      window.requestAnimationFrame(updateScrollUi);
    }
  }, { passive: true });

  updateScrollUi();
  refreshScrollReveals();
}

// -----------------------------------------------------------------------------
// 11. SUPABASE AUTH FORGOT PASSWORD (6-DIGIT EMAIL OTP & RESET LINK RECOVERY)
// -----------------------------------------------------------------------------
let _recoveryTargetRole = "VOLUNTEER";
let _recoveryVerifiedEmail = "";

function setForgotStatusMsg(text, isError = false) {
  const el = document.getElementById("forgotStatusMsg");
  if (!el) return;
  el.innerText = text;
  el.className = isError
    ? "p-2.5 rounded-xl text-xs font-semibold bg-rose-50 border border-rose-200 text-rose-700"
    : "p-2.5 rounded-xl text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800";
  el.classList.remove("hidden");
}

function openForgotPasswordModal(role = "VOLUNTEER") {
  _recoveryTargetRole = role === "ADMIN" ? "ADMIN" : "VOLUNTEER";
  closeAdminPinModal();

  const modal = document.getElementById("forgotPasswordModal");
  const emailInput = document.getElementById("forgotEmailInput");
  const otpBox = document.getElementById("forgotOtpStepBox");
  const otpInput = document.getElementById("forgotOtpCodeInput");
  const statusEl = document.getElementById("forgotStatusMsg");
  const roleBadge = document.getElementById("forgotPwdRoleBadge");

  if (otpBox) otpBox.classList.add("hidden");
  if (otpInput) otpInput.value = "";
  if (statusEl) statusEl.classList.add("hidden");

  if (roleBadge) {
    roleBadge.innerText = _recoveryTargetRole === "ADMIN"
      ? "An OTP / link valid for 15 minutes will be sent to the registered email to reset your Admin account password."
      : "An OTP / link valid for 15 minutes will be sent to the registered email to reset your Volunteer account password.";
  }
  if (emailInput) {
    emailInput.value = _recoveryTargetRole === "ADMIN" ? (localStorage.getItem("utsav_admin_email") || "") : "";
  }
  if (modal) modal.classList.remove("hidden");
  lucide.createIcons();
}

function closeForgotPasswordModal() {
  const modal = document.getElementById("forgotPasswordModal");
  if (modal) modal.classList.add("hidden");
}

async function sendRecoveryEmailOtp() {
  const emailEl = document.getElementById("forgotEmailInput");
  const btn = document.getElementById("btnSendResetOtp");
  const email = (emailEl ? emailEl.value : "").trim().toLowerCase();

  if (!email || !email.includes("@")) {
    setForgotStatusMsg("⚠️ Please enter a valid registered Email ID!", true);
    return;
  }
  if (!supabaseClient) {
    setForgotStatusMsg("⚠️ Cloud database (Supabase) is not connected. Please check your internet connection or Supabase settings.", true);
    return;
  }

  if (btn) { btn.disabled = true; btn.innerText = "Sending..."; }

  try {
    // Verify on server that email belongs to an active Admin or Volunteer before sending OTP
    let registeredRole = null;
    try {
      const { data: rpcRows, error: rpcErr } = await supabaseClient.rpc("check_registered_auth_email", { p_email: email });
      if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
        registeredRole = rpcRows[0].role;
      }
    } catch (e) {}

    if (!registeredRole) {
      setForgotStatusMsg("⚠️ This Email ID is not registered in the Admin or Volunteer list! Please ask the Admin to add it first.", true);
      return;
    }

    _recoveryTargetRole = registeredRole;
    _recoveryVerifiedEmail = email;

    const redirectUrl = getSafeAuthRedirectUrl();
    try {
      localStorage.setItem("utsav_pending_pwd_recovery", JSON.stringify({
        email,
        role: registeredRole,
        ts: Date.now()
      }));
    } catch (e) {}

    const { error } = await supabaseClient.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: redirectUrl
      }
    });

    if (error) {
      try { localStorage.removeItem("utsav_pending_pwd_recovery"); } catch (e) {}
      setForgotStatusMsg("⚠️ Error sending email: " + error.message, true);
      return;
    }

    const otpBox = document.getElementById("forgotOtpStepBox");
    if (otpBox) otpBox.classList.remove("hidden");
    setForgotStatusMsg("✓ A login / password reset link has been sent to your email! Open your inbox and click the link directly (check Spam/Junk folder too).", false);
  } catch (err) {
    setForgotStatusMsg("⚠️ Error: " + (err.message || "Please try again."), true);
  } finally {
    if (btn) { btn.disabled = false; btn.innerText = "Send OTP / Link"; }
  }
}

async function verifyRecoveryEmailOtp() {
  const email = (document.getElementById("forgotEmailInput")?.value || _recoveryVerifiedEmail || "").trim().toLowerCase();
  const token = (document.getElementById("forgotOtpCodeInput")?.value || "").trim();
  const btn = document.getElementById("btnVerifyResetOtp");

  if (!email || !token || token.length < 6) {
    setForgotStatusMsg("⚠️ Please enter the 6-digit OTP code sent to your email!", true);
    return;
  }
  if (!supabaseClient) return;

  if (btn) { btn.disabled = true; btn.innerText = "Verifying..."; }

  try {
    let { data, error } = await supabaseClient.auth.verifyOtp({ email, token, type: "email" });
    if (error) {
      ({ data, error } = await supabaseClient.auth.verifyOtp({ email, token, type: "recovery" }));
    }

    if (error || !data?.user) {
      setForgotStatusMsg("⚠️ Incorrect or expired OTP code! Please request a new OTP.", true);
      return;
    }

    _recoveryVerifiedEmail = (data.user.email || email).toLowerCase();
    closeForgotPasswordModal();
    openSetNewPasswordModal(_recoveryVerifiedEmail, _recoveryTargetRole);
  } catch (err) {
    setForgotStatusMsg("⚠️ OTP verification error: " + (err.message || ""), true);
  } finally {
    if (btn) { btn.disabled = false; btn.innerText = "Verify OTP"; }
  }
}

function openSetNewPasswordModal(email = "", role = "") {
  const modal = document.getElementById("setNewPasswordModal");
  const label = document.getElementById("setNewPwdAccountLabel");
  const errEl = document.getElementById("setNewPwdError");
  const p1 = document.getElementById("newRecoveredPasswordInput");
  const p2 = document.getElementById("confirmRecoveredPasswordInput");

  if (email) _recoveryVerifiedEmail = email.toLowerCase();
  if (role) _recoveryTargetRole = role;
  if (p1) p1.value = "";
  if (p2) p2.value = "";
  if (errEl) errEl.classList.add("hidden");
  if (label && _recoveryVerifiedEmail) {
    label.innerText = `Email verified (${_recoveryVerifiedEmail})! Please set a new password.`;
  }
  if (modal) modal.classList.remove("hidden");
  lucide.createIcons();
}

async function submitNewRecoveredPassword(e) {
  if (e && e.preventDefault) e.preventDefault();
  const p1 = (document.getElementById("newRecoveredPasswordInput")?.value || "").trim();
  const p2 = (document.getElementById("confirmRecoveredPasswordInput")?.value || "").trim();
  const errEl = document.getElementById("setNewPwdError");
  const btn = document.getElementById("btnSaveRecoveredPassword");

  const showErr = (msg) => {
    if (errEl) { errEl.innerText = msg; errEl.classList.remove("hidden"); }
  };

  if (p1.length < 6) {
    showErr("⚠️ For security, your new password must be at least 6 characters!");
    return;
  }
  if (p1 !== p2) {
    showErr("⚠️ Both passwords do not match!");
    return;
  }
  if (!supabaseClient) {
    showErr("⚠️ Supabase connection is unavailable.");
    return;
  }

  if (btn) { btn.disabled = true; btn.innerText = "Saving..."; }

  try {
    // 1. Update official Supabase Auth password for this verified email session
    const { data: userRes, error: updErr } = await supabaseClient.auth.updateUser({ password: p1 });
    if (updErr) {
      showErr("⚠️ Password update error: " + updErr.message);
      return;
    }

    const activeEmail = (userRes?.user?.email || _recoveryVerifiedEmail || "").toLowerCase();

    // 2. Audit recovery & bind auth_user_id via JWT-verified Postgres RPC
    let serverRole = null;
    try {
      const { data: rpcRole, error: rpcErr } = await supabaseClient.rpc("complete_password_recovery_rpc", {
        p_new_hash_or_code: ""
      });
      if (!rpcErr && rpcRole) serverRole = rpcRole;
    } catch (e2) {}

    if (serverRole === "ADMIN" || _recoveryTargetRole === "ADMIN") {
      clearAuthFailures("admin");
    } else {
      clearAuthFailures("volunteer");
    }

    await refreshAuthSessionProfile();
    await loadFromSupabase();

    const modal = document.getElementById("setNewPasswordModal");
    if (modal) modal.classList.add("hidden");
    try { localStorage.removeItem("utsav_pending_pwd_recovery"); } catch (e) {}
    alert("✓ New password saved successfully! Your account is now securely signed in.");
  } catch (err) {
    showErr("⚠️ Error: " + (err.message || ""));
  } finally {
    if (btn) { btn.disabled = false; btn.innerText = "✓ Save New Password"; }
  }
}

function hasPendingPasswordRecovery(sessionEmail = "") {
  try {
    const raw = JSON.parse(localStorage.getItem("utsav_pending_pwd_recovery") || "null");
    if (!raw || !raw.ts) return false;
    if (Date.now() - raw.ts > 20 * 60 * 1000) {
      localStorage.removeItem("utsav_pending_pwd_recovery");
      return false;
    }
    if (sessionEmail && raw.email && raw.email.toLowerCase() === sessionEmail.toLowerCase()) {
      return raw.role || true;
    }
  } catch (e) {}
  return false;
}

async function handleRecoveredSession(session, forceOpen = false) {
  const email = session?.user?.email ? session.user.email.toLowerCase() : "";
  if (!email) return;

  const pendingRole = hasPendingPasswordRecovery(email);
  const urlHasAuthToken = window.location.hash.includes("access_token") || window.location.hash.includes("type=") || window.location.search.includes("code=");
  if (!forceOpen && !pendingRole && !urlHasAuthToken) return;

  let role = (typeof pendingRole === "string" ? pendingRole : "VOLUNTEER");
  try {
    const { data: rpcRows } = await supabaseClient.rpc("check_registered_auth_email", { p_email: email });
    if (Array.isArray(rpcRows) && rpcRows.length > 0) role = rpcRows[0].role;
  } catch (e) {}

  openSetNewPasswordModal(email, role);
  if (window.history && window.history.replaceState && (window.location.hash.includes("access_token") || window.location.search.includes("code="))) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }
}

async function initAuthRecoveryListener() {
  if (!supabaseClient || !supabaseClient.auth) return;
  try {
    if (supabaseClient.auth.onAuthStateChange) {
      supabaseClient.auth.onAuthStateChange(async (event, session) => {
        if (event === "SIGNED_OUT") {
          currentAuthProfile = null;
          checkVolunteerAuthUI();
        } else if (event === "PASSWORD_RECOVERY") {
          await handleRecoveredSession(session, true);
        } else if (event === "SIGNED_IN") {
          await refreshAuthSessionProfile();
          await handleRecoveredSession(session, false);
        }
      });
    }
    // Also check active session immediately in case link was already processed on load
    if (supabaseClient.auth.getSession) {
      const { data } = await supabaseClient.auth.getSession();
      if (data?.session) {
        await handleRecoveredSession(data.session, false);
      }
    }
  } catch (e) {
    console.warn("Auth recovery listener note:", e);
  }
}



