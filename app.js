import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { FIREBASE_CONFIG, ALLOWED_EMAIL } from "./firebase-config.js";

const app = initializeApp(FIREBASE_CONFIG);
const auth = getAuth(app);
const db = getFirestore(app);

const LOCAL_KEYS = {
  stocks: "ba_stocks_v1",
  mfs: "ba_mfs_v1",
  banks: "ba_banks_v1",
  market: "ba_market_v1"
};

let state = {
  stocks: loadLocal(LOCAL_KEYS.stocks, []),
  mfs: loadLocal(LOCAL_KEYS.mfs, []),
  banks: loadLocal(LOCAL_KEYS.banks, []),
  market: loadLocal(LOCAL_KEYS.market, { stocks: {}, mfs: {}, ipos: [], overlap: null, updated_at: null })
};

let allocChart = null;
let pnlChart = null;

function loadLocal(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

function saveLocal() {
  localStorage.setItem(LOCAL_KEYS.stocks, JSON.stringify(state.stocks));
  localStorage.setItem(LOCAL_KEYS.mfs, JSON.stringify(state.mfs));
  localStorage.setItem(LOCAL_KEYS.banks, JSON.stringify(state.banks));
  localStorage.setItem(LOCAL_KEYS.market, JSON.stringify(state.market));
}

async function persistHoldings() {
  saveLocal();
  renderAll();
  if (!auth.currentUser || auth.currentUser.email !== ALLOWED_EMAIL) return;
  try {
    await setDoc(
      doc(db, "portfolio", "holdings"),
      { stocks: state.stocks, mfs: state.mfs, banks: state.banks },
      { merge: true }
    );
    setSyncStatus(`Saved to Firestore at ${new Date().toLocaleTimeString("en-IN")}`);
  } catch (err) {
    setSyncStatus(`Local saved; Firestore sync failed: ${err.message}`);
  }
}

function setSyncStatus(msg) {
  const el = document.getElementById("syncStatus");
  if (el) el.textContent = msg;
}

function fmtINR(val) {
  const n = Number(val) || 0;
  return "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

// Auth wiring
document.getElementById("googleLoginBtn").addEventListener("click", async () => {
  const errEl = document.getElementById("loginError");
  errEl.classList.add("hidden");
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    errEl.textContent = e.message;
    errEl.classList.remove("hidden");
  }
});

document.getElementById("logoutBtn").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async (user) => {
  const loginScreen = document.getElementById("loginScreen");
  const appContent = document.getElementById("appContent");
  const errEl = document.getElementById("loginError");

  if (!user) {
    loginScreen.classList.remove("hidden");
    appContent.classList.add("hidden");
    return;
  }
  if (user.email !== ALLOWED_EMAIL) {
    await signOut(auth);
    errEl.textContent = `Access denied for ${user.email}.`;
    errEl.classList.remove("hidden");
    return;
  }

  loginScreen.classList.add("hidden");
  appContent.classList.remove("hidden");
  await refreshFromCloud();
});

async function refreshFromCloud() {
  setSyncStatus("Loading portfolio & latest market feed...");
  try {
    const [holdingsSnap, marketSnap, overlapSnap] = await Promise.all([
      getDoc(doc(db, "portfolio", "holdings")),
      getDoc(doc(db, "market_data", "latest")),
      getDoc(doc(db, "market_data", "mf_overlap"))
    ]);

    if (holdingsSnap.exists()) {
      const h = holdingsSnap.data();
      state.stocks = h.stocks || [];
      state.mfs = h.mfs || [];
      state.banks = h.banks || [];
    }
    if (marketSnap.exists()) {
      const m = marketSnap.data();
      state.market = {
        stocks: m.stocks || {},
        mfs: m.mfs || {},
        ipos: m.ipos || [],
        overlap: overlapSnap.exists() ? overlapSnap.data() : null,
        updated_at: m.updated_at || null
      };
    }
    saveLocal();
    renderAll();
    setSyncStatus(`Synced (${state.market.updated_at ? new Date(state.market.updated_at).toLocaleString("en-IN") : "no cron run yet"})`);
  } catch (e) {
    renderAll();
    setSyncStatus(`Offline/local mode: ${e.message}`);
  }
}

document.getElementById("syncCloudBtn").addEventListener("click", refreshFromCloud);

document.getElementById("exportJsonBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `bharatalpha-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
  });
});

// Stocks form & CSV
document.getElementById("stockForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const symbol = document.getElementById("stockSymbol").value.trim().toUpperCase();
  const bucket = document.getElementById("stockBucket").value;
  const qty = parseFloat(document.getElementById("stockQty").value);
  const avgPrice = parseFloat(document.getElementById("stockAvg").value);

  const idx = state.stocks.findIndex((s) => s.symbol === symbol);
  const item = { symbol, bucket, qty, avgPrice };
  if (idx >= 0) state.stocks[idx] = item;
  else state.stocks.push(item);

  e.target.reset();
  await persistHoldings();
});

document.getElementById("csvInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return;
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const symIdx = headers.findIndex((h) => h.includes("instrument") || h.includes("symbol"));
  const qtyIdx = headers.findIndex((h) => h.includes("qty") || h.includes("quantity"));
  const avgIdx = headers.findIndex((h) => h.includes("avg") || h.includes("price"));
  if (symIdx < 0 || qtyIdx < 0 || avgIdx < 0) return;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim());
    const rawSym = (cols[symIdx] || "").replace(/^["']|["']$/g, "").trim().toUpperCase();
    const qty = parseFloat(cols[qtyIdx]);
    const avgPrice = parseFloat(cols[avgIdx]);
    if (!rawSym || !Number.isFinite(qty) || qty <= 0) continue;
    const symbol = rawSym.endsWith(".NS") || rawSym.endsWith(".BO") ? rawSym : `${rawSym}.NS`;
    const bucket = symbol.includes("GOLDBEES") ? "Gold ETF" : symbol.startsWith("SGB") ? "SGB" : "Equity";
    const idx = state.stocks.findIndex((s) => s.symbol === symbol);
    const entry = { symbol, bucket, qty, avgPrice };
    if (idx >= 0) state.stocks[idx] = entry;
    else state.stocks.push(entry);
  }
  await persistHoldings();
});

// Auto-disable "Held Months" when SIP is selected
const mfModeEl = document.getElementById("mfMode");
const mfHoldEl = document.getElementById("mfHoldMonths");
mfModeEl.addEventListener("change", () => {
  const isSip = mfModeEl.value === "SIP";
  mfHoldEl.disabled = isSip;
  if (isSip) mfHoldEl.value = "";
  mfHoldEl.placeholder = isSip ? "N/A for SIP (FIFO)" : "Held Months (Lump Sum only)";
});

// MF form (supports multiple lots/folios + optional Months Held for SIP)
document.getElementById("mfForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = document.getElementById("mfCode").value.trim();
  const name = document.getElementById("mfName").value.trim();
  const plan = document.getElementById("mfPlan").value;
  const mode = mfModeEl.value;
  const units = parseFloat(document.getElementById("mfUnits").value);
  const avgNav = parseFloat(document.getElementById("mfAvgNav").value);
  const rawMonths = mfHoldEl.value.trim();
  const holdMonths = mode === "SIP" || rawMonths === "" ? null : parseInt(rawMonths, 10);

  state.mfs.push({
    id: `${code}-${Date.now()}`,
    code,
    name,
    plan,
    mode,
    units,
    avgNav,
    holdMonths
  });

  e.target.reset();
  mfHoldEl.disabled = false;
  mfHoldEl.placeholder = "Held Months (Lump Sum only)";
  await persistHoldings();
});

function scoreMF(mf) {
  const isRegular = mf.plan === "Regular" || /regular/i.test(mf.name);
  const isSip = mf.mode === "SIP" || mf.holdMonths === null || mf.holdMonths === undefined;
  const shortTermTax = !isSip && mf.holdMonths <= 12;
  const pnlPct = mf.pnlPct ?? 0;

  if (isRegular && isSip) {
    return {
      action: "PAUSE SIP / SWITCH",
      note: "Regular plan eats ongoing commission. Stop future SIPs here and start a new SIP in Direct – Growth; redeem old units only in FIFO order after checking which installments crossed 12 months."
    };
  }
  if (isRegular && shortTermTax) {
    return {
      action: "WAIT (>12 MO)",
      note: "Regular plan costs higher fees, but selling within 12 months can trigger 20% equity STCG. Review switching to Direct – Growth once this lot crosses 12 months."
    };
  }
  if (isRegular) {
    return {
      action: "SWITCH (ALTERNATIVE)",
      note: "Regular plan carries higher fees. Evaluate moving to Direct – Growth or a low-cost index fund (checking your ₹1.25L annual LTCG exemption first)."
    };
  }
  if (pnlPct < -12) {
    return {
      action: "STAY / WATCH",
      note: `Down ${Math.abs(pnlPct).toFixed(1)}%. Avoid panic-exiting a dip unless the fund trails its category peers over 3+ years.`
    };
  }
  return {
    action: "STAY",
    note: isSip
      ? "Direct SIP structure is clean. Note that taxes on any future redemption follow FIFO (each installment aged separately)."
      : "Direct plan structure is clean. Keep holding if it still fits your goal."
  };
}

// Bank form
document.getElementById("bankForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("bankName").value.trim();
  const type = document.getElementById("bankType").value;
  const balance = parseFloat(document.getElementById("bankBalance").value) || 0;
  state.banks.push({ name, type, balance, updatedAt: new Date().toLocaleDateString("en-IN") });
  e.target.reset();
  await persistHoldings();
});

window.removeStock = async (i) => { state.stocks.splice(i, 1); await persistHoldings(); };
window.removeMF = async (i) => { state.mfs.splice(i, 1); await persistHoldings(); };
window.removeBank = async (i) => { state.banks.splice(i, 1); await persistHoldings(); };
window.editBank = async (i) => {
  const next = prompt(`Update balance for ${state.banks[i].name} (₹):`, state.banks[i].balance);
  if (next === null) return;
  const val = parseFloat(next);
  if (!Number.isFinite(val) || val < 0) return;
  state.banks[i].balance = val;
  state.banks[i].updatedAt = new Date().toLocaleDateString("en-IN");
  await persistHoldings();
};

function computeTotals() {
  let stockCurrent = 0, stockInvested = 0;
  const stockRows = state.stocks.map((s) => {
    const feed = state.market.stocks?.[s.symbol] || {};
    const ltp = typeof feed.ltp === "number" ? feed.ltp : null;
    const invested = s.qty * s.avgPrice;
    const current = ltp !== null ? s.qty * ltp : invested;
    stockInvested += invested;
    stockCurrent += current;
    const pnl = ltp !== null ? current - invested : null;
    const pnlPct = pnl !== null && invested > 0 ? (pnl / invested) * 100 : null;
    return { ...s, ltp, invested, current, pnl, pnlPct };
  });

  let mfCurrent = 0, mfInvested = 0;
  const mfRows = state.mfs.map((m) => {
    const feed = state.market.mfs?.[m.code] || {};
    const nav = typeof feed.nav === "number" ? feed.nav : null;
    const invested = m.units * m.avgNav;
    const current = nav !== null ? m.units * nav : invested;
    mfInvested += invested;
    mfCurrent += current;
    const pnl = nav !== null ? current - invested : null;
    const pnlPct = pnl !== null && invested > 0 ? (pnl / invested) * 100 : null;
    return { ...m, nav, navDate: feed.date || null, invested, current, pnl, pnlPct };
  });

  const cashTotal = state.banks.reduce((sum, b) => sum + (Number(b.balance) || 0), 0);
  const netWorth = stockCurrent + mfCurrent + cashTotal;
  return { stockRows, mfRows, stockCurrent, stockInvested, mfCurrent, mfInvested, cashTotal, netWorth };
}

function scoreMF(mf) {
  const isRegular = mf.plan === "Regular" || /regular/i.test(mf.name);
  const shortTermTax = (mf.holdMonths || 0) <= 12;
  const pnlPct = mf.pnlPct ?? 0;

  if (isRegular && shortTermTax) {
    return { action: "PAUSE SIP / WAIT", note: "Regular plan eats yearly commission, but selling within 12 months can trigger 20% equity STCG. Stop new SIPs here; review switching to Direct – Growth after 12 months." };
  }
  if (isRegular) {
    return { action: "SWITCH (ALTERNATIVE)", note: "Regular plan carries higher ongoing fees. Consider shifting future money (and evaluating LTCG/₹1.25L harvest) to the Direct – Growth version or a low-cost Index fund." };
  }
  if (pnlPct < -12) {
    return { action: "STAY / WATCH", note: `Down ${Math.abs(pnlPct).toFixed(1)}%. Avoid panic-exiting a temporary dip unless the fund lags its category peers over 3+ years.` };
  }
  return { action: "STAY", note: "Direct plan structure is clean. Keep holding if it still fits your goal and doesn't duplicate your top direct stocks." };
}

function renderAll() {
  const t = computeTotals();
  document.getElementById("kpiNetWorth").textContent = fmtINR(t.netWorth);
  document.getElementById("kpiStocks").textContent = fmtINR(t.stockCurrent);
  document.getElementById("kpiMFs").textContent = fmtINR(t.mfCurrent);
  document.getElementById("kpiCash").textContent = fmtINR(t.cashTotal);

  // Stocks table
  document.getElementById("stocksTable").innerHTML = t.stockRows.length ? `
    <table>
      <thead><tr><th>Symbol</th><th>Bucket</th><th class="num">Qty</th><th class="num">Avg</th><th class="num">LTP</th><th class="num">Value</th><th class="num">P&L</th><th></th></tr></thead>
      <tbody>${t.stockRows.map((r, i) => `
        <tr>
          <td><strong>${r.symbol}</strong></td>
          <td><span class="badge">${r.bucket}</span></td>
          <td class="num">${r.qty}</td>
          <td class="num">${fmtINR(r.avgPrice)}</td>
          <td class="num">${r.ltp !== null ? fmtINR(r.ltp) : '<span class="warn">Pending</span>'}</td>
          <td class="num">${fmtINR(r.current)}</td>
          <td class="num ${r.pnl === null ? "muted" : r.pnl >= 0 ? "pos" : "neg"}">${r.pnl !== null ? `${fmtINR(r.pnl)} (${r.pnlPct.toFixed(1)}%)` : "—"}</td>
          <td class="num"><button class="danger" onclick="removeStock(${i})">×</button></td>
        </tr>`).join("")}</tbody>
    </table>` : `<p class="muted">No stocks added yet.</p>`;

  // MF table
  document.getElementById("mfTable").innerHTML = t.mfRows.length ? `
    <table>
      <thead><tr><th>Fund</th><th>Plan</th><th class="num">Avg NAV</th><th class="num">Live NAV</th><th class="num">Value</th><th class="num">P&L</th><th>Signal</th><th></th></tr></thead>
      <tbody>${t.mfRows.map((r, i) => {
        const sig = scoreMF(r);
        return `
        <tr>
          <td><strong>${r.name}</strong> <span class="muted">(${r.code})</span></td>
          <td><span class="badge">${r.plan}</span></td>
          <td class="num">₹${Number(r.avgNav).toFixed(2)}</td>
          <td class="num">${r.nav !== null ? `₹${Number(r.nav).toFixed(2)}` : '<span class="warn">Pending</span>'}</td>
          <td class="num">${fmtINR(r.current)}</td>
          <td class="num ${r.pnl === null ? "muted" : r.pnl >= 0 ? "pos" : "neg"}">${r.pnl !== null ? `${fmtINR(r.pnl)} (${r.pnlPct.toFixed(1)}%)` : "—"}</td>
          <td><span class="badge">${sig.action}</span></td>
          <td class="num"><button class="danger" onclick="removeMF(${i})">×</button></td>
        </tr>`;
      }).join("")}</tbody>
    </table>` : `<p class="muted">No mutual funds added yet.</p>`;

  // Overlap box
  const ovBox = document.getElementById("mfOverlapBox");
  const pairs = state.market.overlap?.pairs || [];
  ovBox.innerHTML = pairs.length ? `
    <table>
      <thead><tr><th>Fund A</th><th>Fund B</th><th class="num">Overlap %</th></tr></thead>
      <tbody>${pairs.map((p) => `<tr><td>${p.fund_a}</td><td>${p.fund_b}</td><td class="num">${p.overlap_pct}%</td></tr>`).join("")}</tbody>
    </table>` : `No overlap snapshot synced yet. Once your monthly AMC holding weights are in Firestore <code>market_data/mf_overlap</code>, pairwise overlap % appears here.`;

  // Bank table
  document.getElementById("bankTable").innerHTML = state.banks.length ? `
    <table>
      <thead><tr><th>Account</th><th>Type</th><th class="num">Balance</th><th>Updated</th><th></th></tr></thead>
      <tbody>${state.banks.map((b, i) => `
        <tr>
          <td><strong>${b.name}</strong></td>
          <td><span class="badge">${b.type}</span></td>
          <td class="num info">${fmtINR(b.balance)}</td>
          <td class="muted">${b.updatedAt || "—"}</td>
          <td class="num">
            <button class="secondary" onclick="editBank(${i})">Edit</button>
            <button class="danger" onclick="removeBank(${i})">×</button>
          </td>
        </tr>`).join("")}</tbody>
    </table>` : `<p class="muted">No bank accounts added yet.</p>`;

  // IPO table (no mock data)
  const ipos = state.market.ipos || [];
  document.getElementById("ipoTable").innerHTML = ipos.length ? `
    <table>
      <thead><tr><th>Company</th><th>Board</th><th>Dates</th><th>Price Band</th><th>Subscription</th></tr></thead>
      <tbody>${ipos.map((p) => `
        <tr>
          <td><strong>${p.company_name}</strong></td>
          <td>${p.board || "—"}</td>
          <td>${p.open_date || ""} – ${p.close_date || ""}</td>
          <td>${p.price_band || "—"}</td>
          <td>${p.subscription || "—"}</td>
        </tr>`).join("")}</tbody>
    </table>` : `<p class="muted">No live IPO records synced yet.</p>`;

  renderCharts(t);
}

function renderCharts(t) {
  const allocCtx = document.getElementById("allocationChart");
  const pnlCtx = document.getElementById("pnlChart");
  if (!allocCtx || !pnlCtx || typeof Chart === "undefined") return;

  allocChart?.destroy();
  allocChart = new Chart(allocCtx, {
    type: "doughnut",
    data: {
      labels: ["Stocks / ETF / SGB", "Mutual Funds", "Bank & FD"],
      datasets: [{ data: [t.stockCurrent, t.mfCurrent, t.cashTotal] }]
    },
    options: { plugins: { title: { display: true, text: "Net Worth Mix", color: "#e2e8f0" } } }
  });

  const labels = [...t.stockRows.map((r) => r.symbol), ...t.mfRows.map((r) => r.code)];
  const values = [...t.stockRows.map((r) => r.pnl ?? 0), ...t.mfRows.map((r) => r.pnl ?? 0)];
  pnlChart?.destroy();
  pnlChart = new Chart(pnlCtx, {
    type: "bar",
    data: { labels, datasets: [{ label: "Unrealized P&L (₹)", data: values }] },
    options: { plugins: { title: { display: true, text: "Unrealized P&L by Holding", color: "#e2e8f0" } } }
  });
}

function buildAgentPrompt() {
  const t = computeTotals();
  return `Explain recommendations for my Indian portfolio in simple, everyday English (no heavy jargon).
For EVERY stock and mutual fund, give: Action (STAY, PAUSE SIP, EXIT, or ALTERNATIVE), Simple Reason, and Main Risk.
Also note FY 2026-27 equity tax awareness (short holding periods vs >12 months) and overlap with my direct stocks.

Stocks: ${JSON.stringify(t.stockRows.map((r) => ({ symbol: r.symbol, bucket: r.bucket, pnl_pct: r.pnlPct, value: Math.round(r.current) })))}
Mutual Funds: ${JSON.stringify(t.mfRows.map((r) => ({ code: r.code, name: r.name, plan: r.plan, hold_months: r.holdMonths, pnl_pct: r.pnlPct, value: Math.round(r.current) })))}
Bank Cash Total: ${Math.round(t.cashTotal)}
End with: Personal research only, not SEBI-registered advice.`;
}

document.getElementById("copyPromptBtn").addEventListener("click", async () => {
  await navigator.clipboard.writeText(buildAgentPrompt());
  setSyncStatus("Copied AI prompt to clipboard.");
});

document.getElementById("runAiBtn").addEventListener("click", async () => {
  const box = document.getElementById("aiReportBox");
  const apiKey = document.getElementById("geminiKeyInput").value.trim();
  const t = computeTotals();

  if (!apiKey) {
    const mfCards = t.mfRows.map((m) => {
      const sig = scoreMF(m);
      return `<div class="card"><strong>${m.name}</strong> <span class="badge">${sig.action}</span><p class="muted" style="margin:6px 0 0;">${sig.note}</p></div>`;
    }).join("");
    box.innerHTML = `<p class="muted">Local rule-based view (add a Gemini API key above for full AI commentary):</p>${mfCards}`;
    return;
  }

  box.innerHTML = `<p class="muted">Generating report...</p>`;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: buildAgentPrompt() }] }] })
      }
    );
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "No response received.";
    box.innerHTML = `<pre style="white-space:pre-wrap;font-family:inherit;line-height:1.5;">${text}</pre>`;
  } catch (e) {
    box.innerHTML = `<p class="neg">AI request failed: ${e.message}</p>`;
  }
});

renderAll();