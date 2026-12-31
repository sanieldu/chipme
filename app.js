/* chipme — poker buy-in counter & settle-up ledger.
   Everything lives in localStorage so a refresh never loses the game. */
(() => {
  "use strict";

  const KEY = "chipme:v1";
  // finished games live under their own key, so starting a new game never touches them
  const HKEY = "chipme:history";
  const loadHistory = () => { try { const h = JSON.parse(localStorage.getItem(HKEY)); return Array.isArray(h) ? h : []; } catch (_) { return []; } };
  const saveHistory = (h) => { try { localStorage.setItem(HKEY, JSON.stringify(h)); return true; } catch (_) { return false; } };
  const PRESETS = [20, 25, 50];
  const CHIP_COLORS = ["#e23d3d", "#2b6cb8", "#1e9b4a", "#f07a2c", "#232325", "#6b4aa0", "#f2c230", "#f1ede3"];
  const PRESET_COLORS = ["#2b6cb8", "#1e9b4a", "#f07a2c"];   // $20 blue, $25 green, $50 orange
  const CUSTOM_COLOR = "#6b4aa0";                            // the purple C chip: type your own
  // blind levels offered on the setup page (cents); the chip set itself comes from chips.js
  const BLINDS = [
    { sb: 10, bb: 20 }, { sb: 25, bb: 50 }, { sb: 50, bb: 100 }, { sb: 100, bb: 200 }, { sb: 200, bb: 500 },
  ];
  // one colour per chip value; the smallest chip in a game is always white
  const WHITE = { name: "white", color: "#f1ede3" };
  const LOOK = {
    5: { name: "pink", color: "#e07a9a" }, 10: { name: "sky", color: "#5aa3d6" }, 20: { name: "yellow", color: "#f2c230" },
    25: { name: "purple", color: "#7a56a8" }, 50: { name: "orange", color: "#f07a2c" }, 100: { name: "red", color: "#d63a3a" },
    200: { name: "blue", color: "#2b6cb8" }, 500: { name: "green", color: "#1e9b4a" }, 1000: { name: "teal", color: "#1f8f86" },
    2500: { name: "black", color: "#232325" }, 10000: { name: "grey", color: "#8a8e96" },
  };
  const AV_COLORS = ["#e23d3d", "#f2a900", "#12a37a", "#e8639c", "#7b4fd0", "#0ea5c6", "#f2702a", "#5b6472"];

  const $ = (s, el = document) => el.querySelector(s);
  const app = $("#app");
  const fx = $("#fx");
  const hud = $("#hud");   // names and figures laid over the 3D table
  // if the 3D table can't load, fall back to the flat one
  addEventListener("error", (e) => { if (e.target?.id === "stageJs") document.documentElement.classList.add("no-gl"); }, true);
  const modal = $("#modal");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------------- state ---------------- */
  const fresh = () => ({
    stage: "setup",          // setup | table | settle
    buyIn: 20,
    players: [],             // {id, name, color, busted, final}
    log: [],                 // {id, pid, type: buyin|rebuy|bust|back, amount, ts}
    blinds: null,            // {sb, bb} in cents; asked before showing chip counts
    settleAnyway: false,
    startedAt: null,
    savedId: null,           // the past-games record this game was saved as
    buyInPicked: false,      // setup asks one thing at a time: players, buy-in, blinds, chips
    setupStep: "players",    // the setup screen showing: players | buyin | blinds | chips
  });

  let state = load();
  let undoSnap = null;

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && Array.isArray(s.players)) {
        if (s.buyInPicked === undefined) s.buyInPicked = !!s.blinds || s.stage !== "setup";
        return { ...fresh(), ...s };
      }
    } catch (_) {}
    return fresh();
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (_) {}
  }
  function commit(mutator, { undoable = false, msg, ms } = {}) {
    if (undoable) undoSnap = JSON.stringify(state);
    mutator(state);
    save();
    render();
    if (msg) toast(msg, undoable, ms);
  }
  // keep multiple tabs in sync
  addEventListener("storage", (e) => { if (e.key === KEY) { state = load(); render(); } });

  const uid = () => Math.random().toString(36).slice(2, 9);
  const cents = (n) => Math.round(n * 100) / 100;
  const money = (n, sign = false) => {
    const v = cents(n);
    const s = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return (v < 0 ? "−$" : sign && v > 0 ? "+$" : "$") + s;
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // first letter of each word, taken as a whole character (an emoji or accented letter stays intact)
  const seg = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter() : null;
  const firstChar = (w) => (seg ? seg.segment(w)[Symbol.iterator]().next().value?.segment : Array.from(w)[0]) || "";
  const initials = (n) => n.trim().split(/\s+/).map(firstChar).slice(0, 2).join("").toUpperCase() || "?";
  const C = (x) => Math.round(x * 100);   // dollars -> whole cents
  // every amount someone types: above $0 and at most $10,000; anything over $1,000 is confirmed first
  const MAX_AMOUNT = 10000, BIG_AMOUNT = 1000;
  const MAX_STACK = 1000000;   // one player can win everyone's buy-ins, so a stack can be far bigger
  function amountProblem(v, what = "an amount") {
    if (!(v > 0)) return `Enter ${what} above $0`;
    if (v > MAX_AMOUNT) return `${money(MAX_AMOUNT)} is the most chipme takes`;
    return null;
  }
  // Leaving a field applies what was typed, which redraws the screen. If that happens between
  // pressing and releasing a button, the tap is lost, so those edits wait for the tap to land.
  const edits = new Map();   // key -> { run, timer }
  let pressing = false;
  function laterEdit(key, run, ms = 0) {
    const was = edits.get(key); if (was) clearTimeout(was.timer);
    const e = { run };
    e.timer = setTimeout(() => { if (pressing) return; edits.delete(key); run(); }, ms);
    edits.set(key, e);
  }
  function flushEdits() {
    const all = [...edits.values()]; edits.clear();
    all.forEach((e) => { clearTimeout(e.timer); e.run(); });
  }
  addEventListener("pointerdown", () => { pressing = true; }, true);
  ["pointerup", "pointercancel"].forEach((t) => addEventListener(t, () => setTimeout(() => { pressing = false; flushEdits(); }, 0), true));
  // just before any button acts, so it always sees the latest numbers
  addEventListener("click", (e) => { if (e.target.closest?.("button")) flushEdits(); }, true);

  const player = (id) => state.players.find((p) => p.id === id);
  const totalIn = (pid) => state.log.filter((l) => l.pid === pid && (l.type === "buyin" || l.type === "rebuy")).reduce((a, l) => a + l.amount, 0);
  const totalOut = (pid) => state.log.filter((l) => l.pid === pid && l.type === "cashout").reduce((a, l) => a + l.amount, 0);
  // money in play: everything bought in, less what players took home when they cashed out early
  const inPlay = () => cents(state.players.reduce((a, p) => a + totalIn(p.id) - totalOut(p.id), 0));
  const seated = (p) => !p.busted && !p.left;
  const entries = (pid) => state.log.filter((l) => l.pid === pid && (l.type === "buyin" || l.type === "rebuy")).length;
  const time = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  /* ---------------- blinds & chip breakdown (cents) ---------------- */
  const blindLabel = (c) => (c < 100 ? `${c}¢` : money(c / 100));
  const blindsText = (b) => `${blindLabel(b.sb)}/${blindLabel(b.bb)}`;

  // The table's chip set is planned once from the blinds and the main buy-in, so everyone plays
  // with the same chips; a rebuy of another size is counted in that same set.
  const planCache = new Map();
  // The chips a game can use: the ones the blinds need are always in (the smallest chip that
  // divides both blinds, plus a chip for each blind); the host picks the rest and the highest chip.
  function chipOptions(blinds) {
    const C = ChipOpt.CANDS;
    const d0 = [...C].reverse().find((v) => blinds.sb % v === 0 && blinds.bb % v === 0) || 5;
    const required = [...new Set([d0, blinds.sb, blinds.bb].filter((v) => C.includes(v)))].sort((a, b) => a - b);
    const values = C.filter((v) => v >= d0 && v % d0 === 0);
    return { d0, required, values, tops: values.filter((v) => v >= required[required.length - 1]) };
  }
  // the chips in use: the host's pick for these blinds, else the optimiser's suggestion
  function chipSetFor(blinds) {
    const key = `${blinds.sb}/${blinds.bb}`;
    if (state.chips && state.chips.key === key) return state.chips.set;
    const { required } = chipOptions(blinds);
    const T = Math.round(state.buyIn * 100);
    const k = `${key}/${T}`;
    if (!planCache.has(k)) planCache.set(k, ChipOpt.plan(blinds, T));
    return [...new Set([...planCache.get(k).set, ...required])].sort((a, b) => a - b);
  }
  // counts for `T` cents in the chosen set; a stack too small for every chip drops the biggest
  // ones first, so players still get small chips to post blinds and make change
  function countsIn(set, T, bb) {
    for (let k = set.length; k >= 1; k--) {
      const c = ChipOpt.counts(set.slice(0, k), T, bb);
      if (c) return set.map((_, i) => c.n[i] || 0);
    }
    const c = ChipOpt.counts(set, T, bb, false);
    return c ? c.n : set.map((d, i) => (i === 0 ? T / d : 0));
  }
  function tablePlan(blinds) {
    const set = chipSetFor(blinds);
    const T = Math.round(state.buyIn * 100);
    const t = T - (T % set[0]);
    return { set, n: countsIn(set, t, blinds.bb) };
  }
  function chipsHTML(blinds) {
    const { required, values } = chipOptions(blinds);
    const set = chipSetFor(blinds);
    const top = set[set.length - 1];
    const shown = [...new Set([...values.filter((v) => v <= top), ...set])].sort((a, b) => a - b);
    const gaps = set.slice(1).map((v, i) => [set[i], v]).filter(([a, b]) => b / a > 5);
    return `
      <div class="pills" id="denoms">
        ${shown.map((v) => required.includes(v)
          ? `<button class="pill sel locked" type="button" disabled title="Needed for the blinds">${blindLabel(v)}</button>`
          : `<button class="pill ${set.includes(v) ? "sel" : ""}" type="button" data-d="${v}" aria-pressed="${set.includes(v)}">${blindLabel(v)}</button>`).join("")}
      </div>
      <form class="chip-fields" id="chipFields">
        <label class="inline-field"><span class="muted">Highest chip</span>
          <span class="money"><input id="topChip" class="input" type="number" inputmode="decimal" min="0.05" step="0.05" value="${top / 100}" /></span></label>
        ${otherChipOpen
          ? `<span class="inline-field unfold-in"><span class="money"><input id="addChip" class="input" type="number" inputmode="decimal" min="0.05" step="0.05" placeholder="Other value" aria-label="Another chip value" /></span><button class="btn" type="submit">Add</button></span>`
          : `<button class="btn small quiet" type="button" id="otherChip">+ Other value</button>`}
      </form>
      ${gaps.length ? `<p class="muted hint">Big jump from ${gaps.map(([a, b]) => `${blindLabel(a)} to ${blindLabel(b)}`).join(" and ")}: making change will take a lot of small chips.</p>` : ""}`;
  }
  // values outside the usual ones (a $3 or $50 chip) borrow a spare colour
  const SPARE = [{ name: "brown", color: "#8a5a3c" }, { name: "pink", color: "#d0658e" }, { name: "navy", color: "#2c3e6b" }, { name: "lime", color: "#7fae3a" }, { name: "grey", color: "#8a8e96" }];
  const chipLook = (set) => {
    let k = 0;
    return set.map((c, i) => (i === 0 ? WHITE : LOOK[c] || SPARE[k++ % SPARE.length]));
  };

  function chipBreakdown(amount, blinds) {
    let total = Math.round(amount * 100);
    if (!(total > 0) || !blinds) return null;
    const { set, n: planned } = tablePlan(blinds);
    const leftover = total % set[0];
    total -= leftover;
    let n = planned;
    if (total !== Math.round(state.buyIn * 100) - (Math.round(state.buyIn * 100) % set[0])) {
      n = countsIn(set, total, blinds.bb);
    }
    const look = chipLook(set);
    const rows = set.map((c, i) => ({ cents: c, n: n[i], ...look[i] })).filter((r) => r.n > 0).reverse();
    const unused = set.filter((c, i) => !n[i] && c > Math.max(...set.filter((_, j) => n[j])));
    return { rows, unused, total: rows.reduce((a, r) => a + r.n, 0), leftover: leftover / 100, bbs: Math.floor(total / blinds.bb) };
  }

  function breakdownHTML(amount, players = 0, compact = false) {
    if (!state.blinds) return compact ? "" : `<div class="breakdown wait muted">Pick the blinds and chipme will tell you how many chips to hand out.</div>`;
    const b = chipBreakdown(amount, state.blinds);
    if (!b) return "";
    const rows = b.rows.map((r) => `
      <li>${chipHTML(r.color, blindLabel(r.cents), compact ? 28 : 34)}
        <span class="grow"><b class="num">${r.n}</b> × ${blindLabel(r.cents)} <span class="muted">${r.name}</span></span>
        ${compact ? "" : `<span class="num muted">${money((r.n * r.cents) / 100)}</span>`}</li>`).join("");
    const bank = players > 1 && !compact
      ? `<p class="muted bank">For ${players} players you'll need ${b.rows.map((r) => `${r.n * players} ${r.name}`).join(", ")}.</p>` : "";
    const left = b.leftover ? `<p class="muted bank">+ ${money(b.leftover)} that can't be made with chips.</p>` : "";
    const lots = !compact && b.total > 60 ? `<p class="bank warn">That's ${b.total} chips each: too many to play with. Add a bigger chip value.</p>` : "";
    const box = !compact && b.unused.length ? `<p class="muted bank">${b.unused.map(blindLabel).join(" and ")} chips stay in the box: too big to hand out at this buy-in.</p>` : "";
    const short = !compact && b.bbs < 40 ? `<p class="muted bank">Heads up: that's only ${b.bbs} big blinds, a short stack at ${blindsText(state.blinds)}.</p>` : "";
    return `<div class="breakdown ${compact ? "compact" : ""}">
      <div class="bd-head">${compact ? "That's" : "Give each player"} <b class="num">${b.total} chips</b> <span class="muted">· ${b.bbs} big blinds</span></div>
      <ul>${rows}</ul>${lots}${bank}${left}${box}${short}</div>`;
  }

  /* ---------------- render ---------------- */
  // the entrance plays on a screen's first paint only, never on the re-renders a tap causes
  let shownStage = null;
  let home = false;   // the home screen sits over a saved game without touching it
  const gameOn = () => state.stage !== "setup" || state.log.length > 0;
  function render() {
    try { renderScreen(); }
    catch (err) { console.error(err); renderCrash(); }
  }
  // if a saved game can't be drawn, say so and offer a way out instead of a blank page
  function renderCrash() {
    shownStage = null;
    app.classList.remove("enter");
    hud.innerHTML = ""; document.body.dataset.screen = "home";
    app.innerHTML = `
      ${heading("Something went", "wrong.")}
      <p class="sub">chipme couldn't draw this game. Your past games are safe.</p>
      <div class="row wrap" style="margin-top:20px">
        <button class="btn primary" id="crashRetry">Try again</button>
        <button class="btn danger" id="crashReset">Reset this game</button>
      </div>`;
    $("#crashRetry").onclick = () => render();
    $("#crashReset").onclick = () => { state = fresh(); undoSnap = null; save(); home = false; render(); };
  }
  function renderScreen() {
    const screen = home ? "home" : state.stage === "setup" ? `setup:${setupStep()}` : state.stage;
    const fresh = shownStage !== screen;
    shownStage = screen;
    app.classList.toggle("enter", fresh && !reduced);
    if (fresh) boardShown = false;
    if (home) renderHome();
    else if (state.stage === "setup") renderSetup(fresh);
    else if (state.stage === "table") renderTable(fresh);
    else renderSettle();
    document.body.dataset.screen = home ? "home" : state.stage === "setup" ? setupStep() : state.stage === "table" ? (tableTab === "table" ? "table" : "list") : "settle";
    showScene();
  }
  // the 3D chips carry the eye from one screen to the next; the panel just fades up
  function go(mutator, opts) {
    if (!opts || !opts.undoable) { undoSnap = null; hideToast(); }
    commit(mutator, opts); scrollTo(0, 0);
    return Promise.resolve();
  }
  const heading = (...lines) => `<h1 class="reveal">${lines.join(" ")}</h1>`;
  const sec = (label, body, d = 0) => `<section class="sec reveal" style="--d:${d}"><h2>${label}</h2>${body}</section>`;

  function avatar(p) {
    return `<span class="avatar" style="--c:${p.color}"><span>${esc(initials(p.name))}</span></span>`;
  }

  // a chip in a list: the flat twin of the ones on the table
  function chipHTML(color, label = "", size = 40) {
    return `<span class="chip ${color === "#f1ede3" || color === "#f2c230" ? "pale" : ""}" style="--c:${color};--size:${size}px"><span>${label}</span></span>`;
  }

  /* ----- the 3D table: what stands where. stage.js moves the chips; names are drawn here ----- */
  // everything a player bought, chip by chip, biggest values at the bottom of the tower
  function stackOf(amounts) {
    const sum = new Map();
    amounts.forEach((amt) => {
      const b = state.blinds && chipBreakdown(amt, state.blinds);
      (b ? b.rows.map((r) => ({ color: r.color, label: blindLabel(r.cents), n: r.n })) : [{ color: CHIP_COLORS[0], label: "", n: Math.max(4, Math.round((amt / state.buyIn) * 12)) }])
        .forEach((r) => { const had = sum.get(r.label); if (had) had.n += r.n; else sum.set(r.label, r); });
    });
    return [...sum.values()];
  }
  // a counted stack keeps the mix of a buy-in, sized to its value, so towers compare by money
  function countedStack(amt) {
    const b = state.blinds && chipBreakdown(state.buyIn, state.blinds), k = amt / state.buyIn;
    if (!b || !(amt > 0)) return amt > 0 ? stackOf([amt]) : null;
    const rows = b.rows.map((r) => ({ color: r.color, label: blindLabel(r.cents), n: Math.round(r.n * k) })).filter((r) => r.n);
    return rows.length ? rows : [{ color: b.rows[b.rows.length - 1].color, label: blindLabel(b.rows[b.rows.length - 1].cents), n: 1 }];
  }
  const boughtBy = (pid) => state.log.filter((l) => l.pid === pid && (l.type === "buyin" || l.type === "rebuy")).map((l) => l.amount);
  const mark = (p) => ({ id: p.id, color: p.color, mark: initials(p.name) });
  let sceneFx = null;   // how the next change should look: { type, owner }
  function sceneNow() {
    const phone = innerWidth < 900;
    if (home) return { view: "rack", pad: [56, 0, 20, 0], items: [["#f1ede3", "25¢", 9], ["#f07a2c", "50¢", 5], ["#2b6cb8", "$2", 13], ["#1e9b4a", "$5", 7]].map(([color, label, n]) => ({ key: "h" + label, color, label, n })) };
    if (state.stage === "setup") {
      const step = setupStep();
      if (step === "players") return { view: "table", pad: [56, 0, 0, 0], seats: state.players.map(mark) };
      if (step === "buyin") {
        const custom = customBuyOpen || (state.buyInPicked && !PRESETS.includes(state.buyIn));
        return { view: "faces", pad: [56, 0, 10, 0], items: [
          ...PRESETS.map((v, i) => ({ key: String(v), color: PRESET_COLORS[i], label: "$" + v, on: !custom && state.buyInPicked && state.buyIn === v })),
          { key: "custom", color: CUSTOM_COLOR, label: custom && state.buyInPicked && !PRESETS.includes(state.buyIn) ? money(state.buyIn) : "C", on: custom }] };
      }
      if (step === "blinds") {
        const b = state.blinds;
        if (!b) return { view: "faces", pad: [56, 0, 10, 0], items: [{ key: "b", color: PRESET_COLORS[PRESETS.indexOf(state.buyIn)] || CUSTOM_COLOR, label: money(state.buyIn), on: true }] };
        const look = chipLook([b.sb, b.bb]);
        return { view: "rack", pad: [56, 0, 10, 0], items: (b.sb === b.bb ? [b.sb] : [b.sb, b.bb]).map((v, i) => ({ key: "b" + i, color: look[i].color, label: blindLabel(v), n: i ? 8 : 5 })) };
      }
      return { view: "rack", pad: [56, 0, 10, 0], items: chipBreakdown(state.buyIn, state.blinds).rows.slice().reverse().map((r) => ({ key: "d" + r.cents, color: r.color, label: blindLabel(r.cents), n: r.n })) };
    }
    if (state.stage === "table") {
      const pad = tableTab !== "table" ? phone ? [150, 0, 30, 0] : [190, 0, 100, 0] : phone ? [150, 0, 112, 0] : [36, 60, 112, 150];
      return { view: "table", pad, seats: state.players.map((p) => ({ ...mark(p), stack: seated(p) ? stackOf(boughtBy(p.id)) : null })) };
    }
    // counting: a tower becomes the counted stack once it is typed; when it all adds up they line up by result
    const { rows, canSettle } = computeSettle();
    const seats = rows.map((r) => ({ ...mark(r.p), net: r.net, stack: r.p.left ? (r.cashed ? countedStack(r.cashed) : null) : r.p.busted || r.final === 0 ? null : (r.final == null ? stackOf(boughtBy(r.p.id)) : countedStack(r.final)) }));
    return canSettle ? { view: "rank", pad: [phone ? 150 : 190, 0, 34, 0], seats: seats.sort((a, b) => b.net - a.net) } : { view: "table", pad: [phone ? 150 : 190, 0, 30, 0], seats };
  }
  function showScene() {
    const sc = sceneNow(), how = sceneFx || {}; sceneFx = null;
    window.chipScene = sc;   // stage.js picks this up if it loads later
    if (window.ChipStage) window.ChipStage.show(sc, how);
  }
  // names over the towers. The percentages only matter if the 3D table can't run.
  function seatsHTML(mode, extra, tight) {
    const n = state.players.length;
    return `<div class="seats ${mode} ${n >= 7 || tight ? "crowd" : ""}">${state.players.map((p, i) => {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / Math.max(n, 1);
      const tag = p.left ? "left" : p.busted ? "out" : money(totalIn(p.id));
      const tap = mode === "table" ? ` data-open="${p.id}" role="button" tabindex="0" aria-label="${esc(p.name)}: actions"` : "";
      return `<div class="seat ${seated(p) ? "" : "out"}" data-anchor="${p.id}" data-seat="${p.id}" style="--fx:${(50 + 36 * Math.cos(a)).toFixed(1)}%;--fy:${(52 + 34 * Math.sin(a)).toFixed(1)}%"${tap}>
        <span class="seat-tag"><b title="${esc(p.name)}">${esc(p.name)}</b>${extra ? extra(p) : mode === "table" ? `<em>${tag}</em>` : ""}${mode === "setup" ? `<button class="seat-x" data-rm="${p.id}" aria-label="Remove ${esc(p.name)}">×</button>` : ""}</span>
      </div>`;
    }).join("")}</div>`;
  }

  /* ----- home: the game in progress waits here untouched, with past games under it ----- */
  const fmtDate = (ts) => new Date(ts).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  function pastGamesHTML() {
    const hist = loadHistory().sort((a, b) => b.date - a.date);
    if (!hist.length) return `<p class="muted">No saved games yet. Save one after the final count.</p>`;
    return `<div class="history">${hist.map((g) => `
      <details class="game">
        <summary>
          <span class="g-head"><b>${fmtDate(g.date)}</b><span class="muted mono">${g.blinds ? blindsText(g.blinds) : "No blinds set"} · ${g.players.length} players · ${money(g.total)} in</span></span>
          <span class="g-res mono"><span><span class="pos">▲</span> ${esc(g.winner.name)} <span class="pos">${money(g.winner.net, true)}</span></span><span><span class="neg">▼</span> ${esc(g.loser.name)} <span class="neg">${money(g.loser.net, true)}</span></span></span>
        </summary>
        <table class="g-table">
          <thead><tr><th>Player</th><th>Bought in</th><th>Left with</th><th>Result</th></tr></thead>
          <tbody>${[...g.players].sort((a, b) => b.net - a.net).map((p) => `<tr>
            <td>${esc(p.name)}${p.buyins > 1 ? ` <span class="muted mono">×${p.buyins}</span>` : ""}</td>
            <td class="mono">${money(p.in)}</td><td class="mono">${money(p.out)}</td>
            <td class="mono ${p.net > 0 ? "pos" : p.net < 0 ? "neg" : "muted"}">${money(p.net, true)}</td></tr>`).join("")}</tbody>
        </table>
        ${g.transfers && g.transfers.length ? `<p class="muted g-pay">${g.transfers.map((t) => `${esc(t.from)} → ${esc(t.to)} ${money(t.amt)}`).join(" · ")}</p>` : ""}
        <div class="row"><span class="grow"></span><button class="btn small quiet danger" data-delgame="${g.id}">Delete</button></div>
      </details>`).join("")}</div>`;
  }
  function renderHome() {
    const where = { setup: "Seating players", table: "Playing", settle: "Counting chips" }[state.stage];
    const n = state.players.length;
    const started = state.startedAt ? time(state.startedAt) : null;
    const hist = loadHistory();
    hud.innerHTML = "";
    app.innerHTML = `
      ${heading(gameOn() ? "Your game is saved" : "Poker night, squared up")}
      ${gameOn() ? `<div class="reveal" style="--d:1">
        <div class="saved">
          <div class="saved-row"><span class="muted">Status</span><b>${where}</b></div>
          <div class="saved-row"><span class="muted">Players</span><b>${n ? state.players.map((p) => esc(p.name)).join(", ") : "None yet"}</b></div>
          <div class="saved-row"><span class="muted">Money in play</span><b class="mono">${money(inPlay())}</b></div>
          ${started ? `<div class="saved-row"><span class="muted">Dealt</span><b class="mono">${started}</b></div>` : ""}
        </div>
        <div class="row wrap" style="margin-top:14px">
          <button class="btn primary" id="resume">Resume game <kbd>↵</kbd></button>
          <button class="btn" id="fresh">Start a new game</button>
        </div></div>` : `<button class="btn primary reveal" style="--d:1" id="resume">Set up a game</button>`}
      ${sec(`Past games${hist.length ? ` <span class="muted">${hist.length}</span>` : ""}`, pastGamesHTML(), 2)}`;
    $("#resume").onclick = leaveHome;
    const f = $("#fresh"); if (f) f.onclick = confirmReset;
    app.querySelectorAll("[data-delgame]").forEach((b) => b.onclick = () => {
      const all = loadHistory(), gone = all.find((g) => g.id === b.dataset.delgame);
      saveHistory(all.filter((g) => g.id !== gone.id));
      if (state.savedId === gone.id) commit((s) => { s.savedId = null; });
      render();
      toast(`Deleted the game from ${fmtDate(gone.date)}`, () => { saveHistory([...loadHistory(), gone]); render(); });
    });
    $("#resume").focus({ preventScroll: true });
  }
  function screenSwap(fn) { fn(); scrollTo(0, 0); }
  function leaveHome() { screenSwap(() => { home = false; render(); }); }
  function openHome() {
    if (!gameOn() && !loadHistory().length) { scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" }); return; }
    if (home) return;
    screenSwap(() => { home = true; render(); });
  }

  /* ----- setup ----- */
  let blindsCustomOpen = false;
  // Setup is four short screens, one question each: who's playing, the buy-in, the blinds, the
  // chips. A thin row at the top shows the answers so far and steps back to any of them.
  const SETUP = [["players", "Players"], ["buyin", "Buy-in"], ["blinds", "Blinds"], ["chips", "Chips"]];
  let customBuyOpen = false, otherChipOpen = false;
  function canReach(k) {
    const two = state.players.length >= 2;
    return k === "players" || (k === "buyin" && two) || (k === "blinds" && two && state.buyInPicked) || (k === "chips" && two && state.buyInPicked && !!state.blinds);
  }
  const setupStep = () => (canReach(state.setupStep) ? state.setupStep : "players");
  function toStep(k) {
    if (!canReach(k)) return;
    screenSwap(() => { state.setupStep = k; save(); render(); });
  }
  function crumbsHTML(step) {
    const answer = {
      players: state.players.length ? String(state.players.length) : "",
      buyin: state.buyInPicked ? money(state.buyIn) : "",
      blinds: state.blinds ? blindsText(state.blinds) : "",
      chips: "",
    };
    return `<nav class="crumbs" aria-label="Setup steps">${SETUP.map(([k, label]) => `
      <button class="crumb ${k === step ? "on" : ""}" data-step="${k}" ${canReach(k) ? "" : "disabled"} ${k === step ? 'aria-current="step"' : ""} aria-label="${label}${answer[k] ? `: ${answer[k]}` : ""}">${answer[k] && k !== step ? (k === "players" ? `${answer[k]} players` : answer[k]) : label}</button>`).join("")}</nav>`;
  }

  function renderSetup(fresh) {
    const step = setupStep();
    const bl = state.blinds;
    const n = state.players.length;
    const custom = state.buyInPicked && !PRESETS.includes(state.buyIn);
    const customBlinds = blindsCustomOpen || (bl && !BLINDS.some((b) => b.sb === bl.sb && b.bb === bl.bb));
    const showCustom = customBuyOpen || custom;
    let body = "", bar = "";

    hud.innerHTML = "";
    if (step === "players") {
      hud.innerHTML = seatsHTML("setup");
      body = `
        ${heading("Who's", "playing?")}
        <form id="addForm" class="line-form reveal" style="--d:1">
          <input id="nameIn" class="input grow" placeholder="Friend's name" maxlength="24" autocomplete="off" aria-label="Friend's name" />
          <button class="btn" type="submit">Add</button>
        </form>`;
      bar = `<button class="btn felt block" id="next" ${n < 2 ? "disabled" : ""}>${n < 2 ? `Add ${n ? "one more player" : "two players"} to start` : "Next: the buy-in"}</button>`;
    } else if (step === "buyin") {
      body = `
        ${heading("What's the", "buy-in?")}
        ${showCustom ? "" : `<p class="sub reveal" style="--d:1">Tap a chip. C is for any other amount.</p>`}
        ${showCustom ? `
          <form class="line-form reveal" id="customForm">
            <div class="money grow"><input id="customBuy" class="input" type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="Any amount" aria-label="Custom buy-in" value="${custom ? state.buyIn : ""}" /></div>
            <button class="btn primary" type="submit">Set buy-in</button>
          </form>` : ""}`;
      hud.innerHTML = `<div id="presets" class="presets">${[...PRESETS, "custom"].map((v, i) => {
        const c = v === "custom", on = c ? showCustom : !showCustom && state.buyInPicked && state.buyIn === v;
        return `<button class="preset ${on ? "sel" : ""}" data-anchor="${v}" data-size="1" data-v="${v}" style="--c:${c ? CUSTOM_COLOR : PRESET_COLORS[i]}" aria-pressed="${on}" aria-label="${c ? "Custom buy-in" : `$${v} buy-in`}">${c ? "C" : "$" + v}</button>`;
      }).join("")}</div>`;
    } else if (step === "blinds") {
      body = `
        ${heading("What are", "the blinds?")}
        <div class="pills big reveal" style="--d:1" id="blinds">
          ${BLINDS.map((b, i) => `<button class="pill ${bl && !customBlinds && bl.sb === b.sb && bl.bb === b.bb ? "sel" : ""}" data-b="${i}">${blindsText(b)}</button>`).join("")}
          <button class="pill ${customBlinds ? "sel" : ""}" data-b="custom">Custom</button>
        </div>
        ${customBlinds ? `
          <form class="line-form reveal" id="customBlinds">
            <div class="money grow"><input id="sbIn" class="input" type="number" inputmode="decimal" min="0.05" step="0.05" placeholder="Small" aria-label="Small blind" value="${bl ? bl.sb / 100 : ""}" /></div>
            <span class="muted">/</span>
            <div class="money grow"><input id="bbIn" class="input" type="number" inputmode="decimal" min="0.05" step="0.05" placeholder="Big" aria-label="Big blind" value="${bl ? bl.bb / 100 : ""}" /></div>
            <button class="btn primary" type="submit">Set</button>
          </form>` : ""}`;
    } else {
      body = `
        ${heading("Which chips", "do you have?")}
        <div class="reveal" style="--d:1">${chipsHTML(bl)}</div>
        <div class="reveal" style="--d:2">${breakdownHTML(state.buyIn, n)}</div>`;
      const rows = chipBreakdown(state.buyIn, bl).rows;
      hud.innerHTML = `<div class="seats">${rows.map((r, i) => `<div class="tagged" data-anchor="d${r.cents}" style="--fx:${((i + 0.5) / rows.length) * 100}%;--fy:60%"><b>${r.n}</b> × ${blindLabel(r.cents)}</div>`).join("")}</div>`;
      bar = `<button class="btn felt block" id="start">Deal everyone in · ${money(state.buyIn)} each <kbd>D</kbd></button>`;
    }

    app.innerHTML = `${crumbsHTML(step)}${body}${bar ? `<div class="bar">${bar}</div>` : ""}`;

    app.querySelectorAll(".crumb").forEach((c) => c.onclick = () => { if (c.dataset.step !== step) toStep(c.dataset.step); });
    const nx = $("#next"); if (nx) nx.onclick = () => { if (!$("#nameIn")?.value.trim() || seatTyped()) toStep("buyin"); };

    // seats whoever is in the name box; false if they can't be
    const seatTyped = () => {
      const name = $("#nameIn").value.trim();
      if (state.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) { toast(`${name} is already at the table`); return false; }
      commit((s) => s.players.push(newPlayer(name)));
      return true;
    };
    const af = $("#addForm");
    if (af) af.onsubmit = (e) => {
      e.preventDefault();
      const name = $("#nameIn").value.trim();
      if (!name) { if (state.players.length >= 2) toStep("buyin"); return; }
      if (seatTyped()) $("#nameIn").focus();
    };
    hud.querySelectorAll("[data-rm]").forEach((b) => b.onclick = () => commit((s) => { s.players = s.players.filter((p) => p.id !== b.dataset.rm); }));

    const pr = $("#presets");
    if (pr) pr.onclick = (e) => {
      const b = e.target.closest(".preset"); if (!b) return;
      if (b.dataset.v === "custom") { customBuyOpen = true; render(); $("#customBuy")?.focus(); $("#customBuy")?.select(); return; }
      customBuyOpen = false;
      commit((s) => { s.buyIn = +b.dataset.v; s.buyInPicked = true; });
      setTimeout(() => toStep("blinds"), reduced ? 0 : 520);
    };
    const cfm = $("#customForm");
    if (cfm) cfm.onsubmit = (e) => {
      e.preventDefault();
      const inp = $("#customBuy"), v = cents(parseFloat(inp.value));
      if (amountProblem(v, "a buy-in")) { toast(amountProblem(v, "a buy-in")); return inp.focus(); }
      withAmount(v, "a buy-in", () => {
        customBuyOpen = false;
        commit((s) => { s.buyIn = v; s.buyInPicked = true; });
        toStep("blinds");
      });
    };

    const blp = $("#blinds");
    if (blp) blp.onclick = (e) => {
      const b = e.target.closest(".pill"); if (!b) return;
      if (b.dataset.b === "custom") { blindsCustomOpen = true; render(); $("#sbIn")?.focus(); return; }
      blindsCustomOpen = false;
      const { sb, bb } = BLINDS[+b.dataset.b];
      commit((s) => { s.blinds = { sb, bb }; });
      setTimeout(() => toStep("chips"), reduced ? 0 : 900);   // long enough to see the two blinds land
    };
    const cb = $("#customBlinds");
    if (cb) cb.onsubmit = (e) => {
      e.preventDefault();
      const sb = Math.round(parseFloat($("#sbIn").value) * 100);
      const bb = Math.round(parseFloat($("#bbIn").value) * 100);
      if (!(sb > 0)) { toast("Enter a small blind above $0"); return $("#sbIn").focus(); }
      if (!(bb > 0)) { toast("Enter a big blind above $0"); return $("#bbIn").focus(); }
      if (bb < sb) { toast("The small blind can't be bigger than the big blind"); return $("#sbIn").focus(); }
      if (bb > 100000) { toast("Blinds that big aren't supported"); return $("#bbIn").focus(); }
      if (sb % 5 || bb % 5) return toast("Blinds need to be in 5¢ steps");
      commit((s) => { s.blinds = { sb, bb }; });
      toStep("chips");
    };

    let applyTop = () => true;
    if (step === "chips") {
      const dn = $("#denoms");
      if (dn) dn.onclick = (e) => {
        const b = e.target.closest("[data-d]"); if (!b) return;
        const v = +b.dataset.d, set = chipSetFor(bl);
        const next = set.includes(v) ? set.filter((x) => x !== v) : [...set, v].sort((a, c) => a - c);
        commit((s) => { s.chips = { key: `${bl.sb}/${bl.bb}`, set: next }; });
      };
      // a typed chip value must be a multiple of the smallest chip, so blinds and change still work
      const chipValue = (input, min) => {
        const { d0 } = chipOptions(bl);
        const v = Math.round(parseFloat(input.value) * 100);
        if (!(v > 0)) { input.focus(); return null; }
        if (v % d0) { toast(`Chip values need to be multiples of ${blindLabel(d0)}`); input.focus(); return null; }
        if (min && v < min) { toast(`The highest chip can't be below ${blindLabel(min)}: the blinds need it`); input.value = min / 100; return null; }
        return v;
      };
      const saveSet = (next) => commit((s) => { s.chips = { key: `${bl.sb}/${bl.bb}`, set: [...new Set(next)].sort((a, c) => a - c) }; });
      const tc = $("#topChip");
      applyTop = () => {   // true unless the typed value can't be used
        const set = chipSetFor(bl), { required } = chipOptions(bl);
        if (Math.round(parseFloat(tc.value) * 100) === set[set.length - 1]) return true;
        const top = chipValue(tc, required[required.length - 1]);
        if (top) saveSet([...set.filter((x) => x < top), top, ...required]);
        return !!top;
      };
      tc.onchange = () => laterEdit("top", () => { if (tc.isConnected) applyTop(); });
      const oc = $("#otherChip");
      if (oc) oc.onclick = () => { otherChipOpen = true; render(); $("#addChip")?.focus(); };
      const cf = $("#chipFields");
      if (cf) cf.onsubmit = (e) => {
        e.preventDefault();
        const add = $("#addChip");
        if (!add) return;
        const v = chipValue(add);
        if (!v) return;
        const set = chipSetFor(bl);
        if (set.includes(v)) return toast(`${blindLabel(v)} is already in`);
        otherChipOpen = false;
        saveSet([...set, v]);
        toast(v > set[set.length - 1] ? `Added ${blindLabel(v)} as the highest chip` : `Added ${blindLabel(v)}`);
      };
    }

    const st = $("#start");
    if (st) st.onclick = () => {
      if (!applyTop()) return;   // a highest chip typed but not yet applied
      go((s) => {
        tableTab = "table";
        s.stage = "table";
        s.startedAt = Date.now();
        if (s.blinds) s.chips = { key: `${s.blinds.sb}/${s.blinds.bb}`, set: chipSetFor(s.blinds) };
        s.players.forEach((p) => { if (!totalIn(p.id)) s.log.push({ id: uid(), pid: p.id, type: "buyin", amount: s.buyIn, ts: Date.now() }); });
      });
    };
    if (step === "players" && !fresh && !n) $("#nameIn")?.focus({ preventScroll: true });
  }

  function newPlayer(name) {
    return { id: uid(), name, color: AV_COLORS[state.players.length % AV_COLORS.length], busted: false, final: null };
  }

  /* ----- table: the 3D table fills the screen; players and the ledger slide over it ----- */
  let shownPot = null;   // the figure counts up to its new value instead of jumping
  let tableTab = "table", clockTimer = 0;
  const clockText = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
  };
  function playerRows() {
    return state.players.map((p) => {
      const n = entries(p.id), tin = totalIn(p.id), tout = totalOut(p.id);
      const tag = p.left ? `<span class="tag">left</span>` : p.busted ? `<span class="tag bust">out</span>` : n > 1 ? `<span class="tag">×${n}</span>` : "";
      const meta = p.left
        ? `cashed out ${money(tout)} · <span class="${tout - tin >= 0 ? "pos" : "neg"}">${money(tout - tin, true)}</span>`
        : `${n} buy-in${n === 1 ? "" : "s"}${tout ? ` · cashed ${money(tout)}` : ""}`;
      return `
      <div class="pcard ${seated(p) ? "" : "busted"} ${p.left ? "left" : ""}" data-pid="${p.id}">
        ${avatar(p)}
        <div class="info">
          <div class="name">${esc(p.name)}${tag}</div>
          <div class="meta">${meta}</div>
        </div>
        <div class="in">${money(tin)}<small>in</small></div>
        <div class="actions">
          ${seated(p)
            ? `<button class="btn small" data-act="rebuy" data-pid="${p.id}" aria-label="Rebuy for ${esc(p.name)}">Rebuy</button>
               <button class="btn small" data-act="cashout" data-pid="${p.id}" aria-label="Cash out ${esc(p.name)}">Cash out</button>
               ${pendingBust && pendingBust.id === p.id
                 ? `<button class="btn small danger confirm" data-act="bust" data-pid="${p.id}" aria-label="Confirm ${esc(p.name)} is out">Tap to confirm</button>`
                 : `<button class="btn small danger" data-act="bust" data-pid="${p.id}" aria-label="Bust ${esc(p.name)}">Bust</button>`}`
            : `<button class="btn small felt" data-act="rebuy" data-pid="${p.id}" aria-label="Buy ${esc(p.name)} back in">Buy back in</button>`}
        </div>
      </div>`;
    }).join("");
  }
  function renderTable(fresh) {
    const total = inPlay();   // everything bought in so far, less early cash-outs; not a hand's pot
    const active = state.players.filter(seated).length;
    const rebuys = state.log.filter((l) => l.type === "rebuy").length;
    const gone = state.players.filter((p) => p.left).length;
    const tabs = [["table", "Table"], ["players", "Players"], ["ledger", "Ledger"]];

    let body = "";
    if (tableTab === "players") {
      body = `<div class="players reveal" id="players">${playerRows()}</div>
        <div class="row wrap tools">
          <button class="btn small" id="addLate">Add player <kbd>N</kbd></button>
          <button class="btn small" id="changeBuy">Change buy-in</button>
          <button class="btn small quiet danger" id="reset">New game</button>
        </div>`;
    } else if (tableTab === "ledger") body = `<div class="reveal">${feedHTML()}</div>`;

    hud.innerHTML = `
      <header class="hero" id="pot">
        <span class="hero-score" id="potTotal">${money(total)}</span>
        <span class="hero-label">in play${state.blinds ? ` at ${blindsText(state.blinds)}` : ""}</span>
        <span class="hero-meta"><span id="clock">${state.startedAt ? clockText(Date.now() - state.startedAt) : ""}</span><span>${active} of ${state.players.length} playing</span>${rebuys ? `<span>${rebuys} rebuy${rebuys === 1 ? "" : "s"}</span>` : ""}${gone ? `<span>${gone} cashed out</span>` : ""}</span>
      </header>
      ${tableTab === "table" ? `${seatsHTML("table")}<button class="add-seat" id="addLate">Add player</button>` : ""}`;
    app.innerHTML = `${body}
      <div class="bar dock">
        <nav class="tabs" role="tablist">
          ${tabs.map(([k, label]) => `<button class="tab ${k === tableTab ? "on" : ""}" role="tab" aria-selected="${k === tableTab}" data-tab="${k}">${label}</button>`).join("")}
        </nav>
        <button class="btn primary" id="toSettle">Count chips</button>
      </div>`;
    countPot(fresh ? 0 : shownPot, total);

    // the game clock ticks while this screen is up
    clearInterval(clockTimer);
    if (state.startedAt) clockTimer = setInterval(() => {
      const c = $("#clock");
      if (!c || state.stage !== "table" || home) return clearInterval(clockTimer);
      c.textContent = clockText(Date.now() - state.startedAt);
    }, 1000);

    app.querySelectorAll("[data-tab]").forEach((t) => t.onclick = () => {
      if (t.dataset.tab === tableTab) return;
      tableTab = t.dataset.tab;
      screenSwap(() => { render(); const on = $(".tab.on"); if (on) on.focus({ preventScroll: true }); });
    });
    app.querySelectorAll("[data-act]").forEach((b) => b.onclick = () => {
      const p = player(b.dataset.pid);
      if (b.dataset.act === "rebuy") openRebuy(p);
      else if (b.dataset.act === "cashout") openCashOut(p);
      else askBust(p);
    });
    hud.querySelectorAll("[data-open]").forEach((el) => {
      const open = () => openPlayerSheet(player(el.dataset.open));
      el.onclick = open;
      el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
    });
    const al = $("#addLate"); if (al) al.onclick = openAddLate;
    const cb = $("#changeBuy"); if (cb) cb.onclick = openChangeBuy;
    const rs = $("#reset"); if (rs) rs.onclick = confirmReset;
    $("#toSettle").onclick = () => go((s) => { s.stage = "settle"; });
    bindLedger();
  }

  // the ledger as a play-by-play feed, newest first, each line marked in the player's colour
  function feedHTML() {
    if (!state.log.length) return `<p class="muted">Nothing yet.</p>`;
    const say = (l, p) => ({
      buyin: `${esc(p.name)} buys in for ${money(l.amount)}`,
      rebuy: `${esc(p.name)} rebuys for ${money(l.amount)}`,
      bust: `${esc(p.name)} is out`,
      back: `${esc(p.name)} is back in`,
      cashout: `${esc(p.name)} cashes out ${money(l.amount)}`,
    })[l.type];
    return `<ul class="feed">${[...state.log].reverse().map((l) => {
      const p = player(l.pid); if (!p) return "";
      return `<li class="play ${l.type}" style="--av:${p.color}">
        <span class="play-text">${say(l, p)}</span>
        <span class="play-time">${time(l.ts)}</span>
        <button class="x" data-del="${l.id}" aria-label="Delete this entry">×</button>
      </li>`;
    }).join("")}</ul>`;
  }

  // tapping a seat: an iOS-style sheet with that player's actions
  function openPlayerSheet(p) {
    if (!p) return;
    const n = entries(p.id), tin = totalIn(p.id), tout = totalOut(p.id);
    const status = p.left ? `Cashed out ${money(tout)}` : p.busted ? "Busted" : "Playing";
    openModal(`
      <div class="sheet">
        <div class="sheet-head">${avatar(p)}<div><h3>${esc(p.name)}</h3><p class="muted">${status} · ${money(tin)} in over ${n} buy-in${n === 1 ? "" : "s"}</p></div></div>
        <div class="sheet-actions">
          ${seated(p)
            ? `<button class="btn felt block" id="shRebuy">Rebuy</button>
               <button class="btn block" id="shCash">Cash out</button>
               <button class="btn block danger" id="shBust">Bust</button>`
            : `<button class="btn felt block" id="shRebuy">Buy back in</button>`}
          <button class="btn block quiet" data-close>Cancel</button>
        </div>
      </div>`, (m) => {
      $("#shRebuy", m).onclick = () => { modal.close(); openRebuy(player(p.id)); };
      const c = $("#shCash", m); if (c) c.onclick = () => { modal.close(); openCashOut(player(p.id)); };
      const bb = $("#shBust", m);
      if (bb) {
        let armed = 0;
        bb.onclick = () => {
          if (!armed) { armed = Date.now(); bb.textContent = `Tap again: ${p.name} is out`; bb.classList.add("confirm"); return; }
          if (Date.now() - armed < 400) return;
          modal.close(); bust(player(p.id));
        };
      }
    });
  }

  let potRaf = 0;
  function countPot(from, to) {
    const el = $("#potTotal");
    shownPot = to;
    if (!el) return;
    cancelAnimationFrame(potRaf);
    if (reduced || from == null || from === to) { el.textContent = money(to); return; }
    const t0 = performance.now(), dur = 950;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      el.textContent = money(Math.round((from + (to - from) * e) * 100) / 100);
      if (k < 1) potRaf = requestAnimationFrame(step);
    };
    el.textContent = money(from);
    potRaf = requestAnimationFrame(step);
  }

  // a player's status is whatever their latest ledger entry says, so deleting an old entry
  // never brings back someone who busted or left again later
  function replayStatus(s, pid) {
    const p = s.players.find((x) => x.id === pid);
    if (!p) return;
    let busted = false, left = false;
    s.log.filter((l) => l.pid === pid).forEach((l) => {
      if (l.type === "bust") { busted = true; left = false; }
      else if (l.type === "cashout") { left = true; busted = false; }
      else if (l.type === "buyin" || l.type === "rebuy") { busted = false; left = false; }
    });
    p.busted = busted; p.left = left; p.final = null;
  }
  function bindLedger() {
    app.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => {
      const l = state.log.find((x) => x.id === b.dataset.del);
      const p = player(l.pid);
      if ((l.type === "buyin" || l.type === "rebuy") && inPlay() - l.amount < 0)
        return toast("More has been cashed out than that would leave. Delete the cash-out first", false, 4200);
      sceneFx = { type: l.type === "buyin" || l.type === "rebuy" ? "cashout" : "", owner: l.pid };
      commit((s) => {
        s.log = s.log.filter((x) => x.id !== l.id);
        replayStatus(s, l.pid);
      }, { undoable: true, msg: `Removed ${p ? p.name + "'s " : ""}entry` });
    });
  }

  // Bust asks for a second tap, so a double tap can't bust someone and then open their buy-back
  let pendingBust = null, pendingTimer = 0;
  function askBust(p) {
    const now = Date.now();
    if (pendingBust && pendingBust.id === p.id) {
      if (now - pendingBust.at < 400) return;
      pendingBust = null; clearTimeout(pendingTimer);
      return bust(p);
    }
    pendingBust = { id: p.id, at: now };
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => { pendingBust = null; if (state.stage === "table" && !home) render(); }, 3000);
    render();
  }
  function bust(p) {
    sceneFx = { type: "bust", owner: p.id };   // the tower topples
    commit((s) => {
      const pp = s.players.find((x) => x.id === p.id);
      pp.busted = true; pp.final = null;
      s.log.push({ id: uid(), pid: p.id, type: "bust", amount: 0, ts: Date.now() });
    }, { undoable: true, msg: `${p.name} busted out` });
  }

  function rebuy(p, amount) {
    sceneFx = { type: "rebuy", owner: p.id, drop: true };   // new chips drop onto the tower
    commit((s) => {
      const pp = s.players.find((x) => x.id === p.id);
      pp.busted = false; pp.left = false; pp.final = null;
      s.log.push({ id: uid(), pid: p.id, type: "rebuy", amount, ts: Date.now() });
    }, { undoable: true, msg: `${p.name} rebought for ${money(amount)}` });
    floatText(`+${money(amount)}`, p);
  }

  /* ----- settle ----- */
  // Only counts from players still at the table are used: anyone who busted sits at $0 and anyone
  // who left is counted by their cash-out, whatever was typed for them earlier. Maths is in cents.
  function computeSettle() {
    const rows = state.players.map((p) => ({
      p, key: p.id, inC: C(totalIn(p.id)), cashedC: C(totalOut(p.id)),
      finalC: seated(p) ? (p.final == null ? null : C(p.final)) : 0,
      counted: seated(p),
    }));
    const r = Settle.settle(rows, typeof state.settleAnyway === "number" ? state.settleAnyway : null);
    rows.forEach((x) => { x.in = x.inC / 100; x.cashed = x.cashedC / 100; x.final = x.finalC == null ? null : x.finalC / 100; x.net = x.netC / 100; x.adj = x.adjC / 100; });
    return { ...r, tin: r.tinC / 100, tout: r.toutC / 100, diff: r.diffC / 100 };
  }
  // the fewest e-transfers that square everyone up
  function transfersFor(rows) {
    const by = Object.fromEntries(rows.map((r) => [r.key, r.p]));
    return Settle.transfers(rows.map((r) => ({ key: r.key, v: r.netC }))).map((t) => ({ from: by[t.from], to: by[t.to], amt: t.amtC / 100 }));
  }

  let boardShown = false;
  let typing = null;   // the stack being typed, kept as typed while the screen redraws
  function renderSettle() {
    const { rows, missing, tin, tout, diff, diffC, balanced, canSettle, approved } = computeSettle();
    const transfers = canSettle ? transfersFor(rows) : [];
    const ranked = [...rows].sort((a, b) => b.net - a.net);
    const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.net)));
    const top = ranked[0], bottom = ranked[ranked.length - 1];
    const growBars = canSettle && !boardShown;   // the bars draw once, when the board first appears
    boardShown = canSettle;
    const live = rows.filter((r) => r.counted).length, counted = live || rows.length;
    const saved = isSaved(), stale = !!state.savedId && !saved;

    let balHTML;
    if (missing.length) {
      balHTML = `<div class="balance wait"><span class="icon">○</span><div><strong>Waiting on ${missing.length} stack${missing.length === 1 ? "" : "s"}</strong><span class="muted">${missing.map((r) => esc(r.p.name)).join(", ")}</span></div></div>`;
    } else if (balanced) {
      balHTML = `<div class="balance ok"><span class="icon">✓</span><div><strong>Everything balances</strong><span class="muted mono">${money(tout)} counted = ${money(tin)} bought in</span></div></div>`;
    } else {
      const each = Math.abs(diffC) / counted / 100;
      balHTML = `<div class="balance off"><span class="icon">▲</span><div class="grow"><strong>Off by ${money(Math.abs(diff))}, ${diff > 0 ? "too many chips" : "chips missing"}</strong>
        <span class="muted"><span class="mono">${money(tout)}</span> counted against <span class="mono">${money(tin)}</span> bought in. ${live ? "Recount, or split the difference." : "Nobody is left at the table to count. If someone still has chips, go back and undo their bust, or fix the ledger."}</span>
        <label class="row"><input type="checkbox" id="anyway" ${approved ? "checked" : ""}/> Settle anyway: ${diff > 0 ? "take" : "share"} ${money(Math.abs(diff))} ${diff > 0 ? "from" : "across"} ${live ? `the ${counted} counted stack${counted === 1 ? "" : "s"}` : `all ${counted} players`} (about ${money(each)} each, to the cent)</label></div></div>`;
    }

    const netTag = Object.fromEntries(rows.map((r) => [r.p.id, r]));
    hud.innerHTML = `
      <header class="hero">
        <span class="hero-score">${money(tout)}</span>
        <span class="hero-label">counted of ${money(tin)} bought in</span>
      </header>
      ${seatsHTML("settle", (p) => { const r = netTag[p.id]; return canSettle ? `<em class="${r.net > 0 ? "pos" : r.net < 0 ? "neg" : ""}">${money(r.net, true)}</em>` : `<em>${r.final == null ? "?" : money(r.p.left ? r.cashed : r.final)}</em>`; }, canSettle && rows.length > 4 && innerWidth < 900)}`;
    app.innerHTML = `
      ${heading("What's everyone got?")}
      <div class="stacks reveal" style="--d:1">
        ${rows.map((r) => `
          <div class="stack-row">
            <div class="row">${avatar(r.p)}<div class="grow"><div class="who">${esc(r.p.name)}</div>
              <div class="delta ${r.final == null ? "muted" : r.net > 0 ? "pos" : r.net < 0 ? "neg" : "muted"}" data-delta="${r.p.id}">in ${money(r.in)}${r.cashed && !r.p.left ? ` · cashed ${money(r.cashed)}` : ""}${r.final == null ? "" : ` · ${money(r.net, true)}`}${r.adj ? ` <span class="muted">(${money(r.adj, true)} split)</span>` : ""}</div></div></div>
            ${r.p.left
              ? `<div class="left-amt"><span class="muted">cashed out</span><b>${money(r.cashed)}</b></div>`
              : r.p.busted
                ? `<div class="left-amt"><span class="muted">busted</span><b>$0</b></div>`
                : `<div class="money"><input class="input" type="text" inputmode="decimal" autocomplete="off" data-final="${r.p.id}" value="${r.p.final ?? ""}" placeholder="0" aria-label="${esc(r.p.name)}'s final stack" /></div>`}
          </div>`).join("")}
      </div>

      <div class="reveal" style="--d:2">${balHTML}</div>

      ${canSettle ? `
        ${sec("Who pays who", transfers.length
          ? `<ul class="transfers">${transfers.map((t) => `<li>
              ${avatar(t.from)}
              <span><b>${esc(t.from.name)}</b><span class="arrow">→</span><b>${esc(t.to.name)}</b></span>
              <span class="amt">${money(t.amt)}</span></li>`).join("")}</ul>
             <div class="row" style="margin-top:12px"><button class="btn small" id="copy">Copy summary</button></div>`
          : `<p class="muted">Everyone broke even. Nobody owes anything.</p>`, 3)}

        ${sec("Leaderboard", `
          <div class="podium">
            <div><div class="lbl">Top winner</div><div class="who">${esc(top.p.name)}</div><div class="amt ${top.net > 0 ? "pos" : ""}">${money(top.net, true)}</div></div>
            <div><div class="lbl">Biggest loser</div><div class="who">${esc(bottom.p.name)}</div><div class="amt ${bottom.net < 0 ? "neg" : ""}">${money(bottom.net, true)}</div></div>
          </div>
          <div>
            <ul class="board ${growBars ? "grow" : ""}">${ranked.map((r, i) => {
              const w = (Math.abs(r.net) / maxAbs) * 50;
              return `<li><span class="rank">${i + 1}</span>${avatar(r.p)}<span class="nm">${esc(r.p.name)}</span>
                <span class="bar-wrap"><span class="bar-fill" style="${r.net >= 0 ? `left:50%;width:${w}%;background:var(--green);--o:left` : `right:50%;width:${w}%;background:var(--red);--o:right`}"></span></span>
                <span class="val ${r.net > 0 ? "pos" : r.net < 0 ? "neg" : "muted"}">${money(r.net, true)}</span></li>`;
            }).join("")}</ul>
          </div>`, 5)}

        ${sec("Save", saved
          ? `<p class="muted lead-in">Saved under Past games on the home screen.</p>`
          : `<p class="muted lead-in">${stale ? "This game changed since you saved it. Saving again updates the copy under Past games." : ""}</p><p class="muted lead-in">Save keeps the date, blinds, players, buy-ins and results on this device, under Past games.</p>
             <button class="btn small quiet danger" id="newGame2">Start a new game without saving</button>`, 6)}` : ""}

      <div class="bar">
        <button class="btn" id="back">Back to table</button>
        ${canSettle && !saved
          ? `<button class="btn primary grow" id="saveGame">${stale ? "Save changes" : "Save game"}</button>`
          : `<button class="btn ${saved ? "primary" : ""} grow" id="newGame">New game</button>`}
      </div>`;

    // a stack counts as it's typed; a bad one is explained when the field is left
    const applyStack = (id, raw, live) => {
      const txt = raw.replace(/[$,\s]/g, "");
      let v = null;
      if (txt !== "") {
        v = Number(txt);
        if (!Number.isFinite(v) || v < 0) { if (!live) toast("Enter a stack of $0 or more"); return; }
        if (v > MAX_STACK) { if (!live) toast(`${money(MAX_STACK)} is the most chipme takes`); return; }
        v = cents(v);
      }
      const p = player(id);
      if (!p || p.final === v) return;
      const wasBalanced = computeSettle().balanced;
      // the redraw replaces every field, so carry over whichever one has focus: it may already
      // be the next player's, with a number half typed
      const act = document.activeElement, fid = act && act.dataset ? act.dataset.final : null;
      const keep = fid ? { id: fid, raw: act.value, at: act.selectionStart, end: act.selectionEnd } : null;
      typing = keep;
      commit((s) => { s.players.find((x) => x.id === id).final = v; });
      if (keep) {
        typing = keep;
        const el = app.querySelector(`[data-final="${keep.id}"]`);
        if (el) { el.value = keep.raw; el.focus({ preventScroll: true }); try { el.setSelectionRange(keep.at, keep.end); } catch (_) {} }
      }
      if (!wasBalanced && computeSettle().balanced) confetti();
    };
    // each field waits on its own timer, so typing in one never drops another's number
    const queueStack = (id, raw, live, ms) => laterEdit("stack:" + id, () => { if (state.stage === "settle") applyStack(id, raw, live); }, ms);
    app.querySelectorAll("[data-final]").forEach((inp) => {
      const id = inp.dataset.final;
      inp.oninput = () => {
        typing = { id, raw: inp.value, at: inp.selectionStart };
        queueStack(id, inp.value, true, 220);
      };
      inp.onchange = () => queueStack(id, inp.value, false, 0);   // after focus has moved on
      inp.onblur = () => { setTimeout(() => { if (typing && typing.id === id && document.activeElement?.dataset?.final !== id) typing = null; }, 0); };
      inp.onkeydown = (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        const all = [...app.querySelectorAll("[data-final]")], next = all[all.indexOf(inp) + 1];
        inp.blur(); queueStack(id, inp.value, false, 0); flushEdits();
        if (next) app.querySelector(`[data-final="${next.dataset.final}"]`)?.focus();
      };
    });
    // the field being typed in keeps its text and caret through the redraw
    if (typing) {
      const el = app.querySelector(`[data-final="${typing.id}"]`);
      if (el) { el.value = typing.raw; el.focus({ preventScroll: true }); try { el.setSelectionRange(typing.at, typing.at); } catch (_) {} }
    }
    const any = $("#anyway"); if (any) any.onchange = () => commit((s) => { s.settleAnyway = any.checked ? diffC : false; });
    const cp = $("#copy"); if (cp) cp.onclick = () => copySummary(transfers, ranked);
    [$("#saveGame")].forEach((b) => { if (b) b.onclick = saveGame; });
    $("#back").onclick = () => go((s) => { s.stage = "table"; });
    [$("#newGame"), $("#newGame2")].forEach((b) => { if (b) b.onclick = confirmReset; });
  }

  // what a saved game was saved with, to tell when it has changed since
  const gameSig = () => JSON.stringify([state.settleAnyway, state.log.map((l) => l.id), state.players.map((p) => [p.id, p.busted, !!p.left, p.final])]);
  const isSaved = () => !!state.savedId && (!state.savedSig || state.savedSig === gameSig());

  // one finished game, as kept under Past games
  function saveGame() {
    const { rows, tin, canSettle } = computeSettle();   // worked out afresh: a stack may have just changed
    if (!canSettle) return toast("The count changed. Check the balance, then save");
    const transfers = transfersFor(rows);
    const ranked = [...rows].sort((a, b) => b.net - a.net);
    const pick = (r) => ({ name: r.p.name, net: r.net });
    const rec = {
      id: state.savedId || uid(),
      date: state.startedAt || Date.now(),
      savedAt: Date.now(),
      blinds: state.blinds,
      buyIn: state.buyIn,
      total: tin,
      players: rows.map((r) => ({ name: r.p.name, color: r.p.color, in: r.in, buyins: entries(r.p.id), out: cents((r.final || 0) + r.cashed), net: r.net })),
      winner: pick(ranked[0]),
      loser: pick(ranked[ranked.length - 1]),
      transfers: transfers.map((t) => ({ from: t.from.name, to: t.to.name, amt: t.amt })),
    };
    const hist = loadHistory().filter((g) => g.id !== rec.id);
    hist.push(rec);
    if (!saveHistory(hist)) return toast("Couldn't save: this browser is blocking storage");
    const again = !!state.savedId;
    commit((s) => { s.savedId = rec.id; s.savedSig = gameSig(); }, { msg: again ? "Saved game updated" : "Game saved to Past games" });
  }

  function copySummary(transfers, ranked) {
    const lines = ["♠ chipme settle-up", ""];
    transfers.forEach((t) => lines.push(`${t.from.name} → ${t.to.name}: ${money(t.amt)}`));
    lines.push("", "Results:");
    ranked.forEach((r) => lines.push(`${r.p.name}: ${money(r.net, true)}`));
    const text = lines.join("\n");
    (navigator.clipboard?.writeText(text) || Promise.reject()).then(() => toast("Copied to clipboard"), () => {
      openModal(`<h3>Summary</h3><textarea class="input" rows="10" style="margin-top:12px">${esc(text)}</textarea><div class="row" style="margin-top:12px"><button class="btn primary block" data-close>Done</button></div>`);
    });
  }

  /* ---------------- modals ---------------- */
  function openModal(html, onOpen) {
    modal.innerHTML = `<div class="modal-body">${html}</div>`;
    modal.showModal();
    modal.querySelectorAll("[data-close]").forEach((b) => b.onclick = () => modal.close());
    onOpen && onOpen(modal);
  }
  modal.addEventListener("click", (e) => { if (e.target === modal) modal.close(); });

  function amountPicker(def) {
    const opts = [...new Set([def / 2, def, def * 1.5, def * 2].map(cents))].filter((v) => v > 0);
    return `<div class="money amount-big"><input id="amt" class="input num" type="number" inputmode="decimal" min="0.01" max="${MAX_AMOUNT}" step="0.01" value="${def}" aria-label="Amount" /></div>
      <div class="quick">${opts.map((v) => `<button type="button" class="btn small ${v === def ? "primary" : ""}" data-q="${v}">${money(v)}</button>`).join("")}</div>
      <div id="bd">${breakdownHTML(def, 0, true)}</div>`;
  }
  function bindPicker(m) {
    const amt = $("#amt", m);
    const bd = $("#bd", m);
    const fit = () => { const n = Math.max(1, amt.value.length); amt.style.setProperty("--n", n); amt.parentElement.classList.toggle("long", n > 5); };
    fit();
    const refresh = () => { fit(); if (bd) bd.innerHTML = breakdownHTML(parseFloat(amt.value), 0, true); };
    amt.addEventListener("input", () => {
      refresh();
      m.querySelectorAll("[data-q]").forEach((x) => x.classList.toggle("primary", +x.dataset.q === +amt.value));
    });
    m.querySelectorAll("[data-q]").forEach((b) => b.onclick = () => {
      amt.value = b.dataset.q;
      m.querySelectorAll("[data-q]").forEach((x) => x.classList.toggle("primary", x === b));
      refresh();
    });
    amt.addEventListener("focus", () => amt.select());
    amt.select();
    return amt;
  }
  // checks a typed amount; anything over $1,000 asks once before it goes through
  function withAmount(v, what, then) {
    const bad = amountProblem(v, what);
    if (bad) { toast(bad); return; }
    if (v <= BIG_AMOUNT) return then();
    openModal(`<h3>${money(v)}?</h3><p class="muted">That's a big amount. Check it's right before it goes in the ledger.</p>
      <div class="row" style="margin-top:14px"><button class="btn" data-close>Fix it</button><button class="btn primary grow" id="bigOk">Yes, ${money(v)}</button></div>`,
      (m) => { $("#bigOk", m).onclick = () => { modal.close(); then(); }; });
  }

  function openRebuy(p) {
    openModal(`
      <form id="f">
        <h3>${!seated(p) ? "Back in" : "Rebuy"} · ${esc(p.name)}</h3>
        <p class="muted" style="margin:0">Same as the buy-in, or more / less.</p>
        ${amountPicker(state.buyIn)}
        <div class="row" style="margin-top:14px"><button type="button" class="btn" data-close>Cancel</button><button class="btn felt grow">Rebuy</button></div>
      </form>`, (m) => {
      const amt = bindPicker(m);
      $("#f", m).onsubmit = (e) => {
        e.preventDefault();
        const v = cents(parseFloat(amt.value));
        if (amountProblem(v, "a rebuy")) { toast(amountProblem(v, "a rebuy")); return amt.focus(); }
        modal.close();
        withAmount(v, "a rebuy", () => rebuy(player(p.id), v));
      };
    });
  }

  // One player leaves with their chips while everyone else keeps playing. Their result is fixed
  // now; who pays whom is still worked out with everyone at the end.
  function openCashOut(p) {
    const tin = totalIn(p.id), before = totalOut(p.id);   // money they already took home earlier
    openModal(`
      <form id="f">
        <h3>Cash out · ${esc(p.name)}</h3>
        <p class="muted" style="margin:0">Count just their stack. Everyone else keeps playing.</p>
        <label class="field-lbl" for="amt">Leaving with</label>
        <div class="money"><input id="amt" class="input" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0" /></div>
        <p class="advice" id="advice"></p>
        <div class="row" style="margin-top:14px"><button type="button" class="btn" data-close>Cancel</button><button class="btn felt grow">Cash out</button></div>
      </form>`, (m) => {
      const amt = $("#amt", m);
      const show = () => {
        const v = cents(parseFloat(amt.value));
        const was = `Bought in for <b>${money(tin)}</b>${before ? `, took <b>${money(before)}</b> earlier` : ""}`;
        if (!(v >= 0) || amt.value === "") { $("#advice", m).innerHTML = `${was}.`; return; }
        const net = cents(v + before - tin);
        $("#advice", m).innerHTML = net === 0
          ? `${was}: they leave even.`
          : `${was}: they leave <b class="${net > 0 ? "pos" : "neg"}">${money(net, true)}</b>. They're settled up with everyone at the end of the night.`;
      };
      amt.addEventListener("input", show); show(); amt.focus();
      $("#f", m).onsubmit = (e) => {
        e.preventDefault();
        const v = cents(parseFloat(amt.value));
        if (amt.value === "" || !(v >= 0)) { toast("Enter the stack they're leaving with, $0 or more"); return amt.focus(); }
        if (v > inPlay()) return toast(`Only ${money(inPlay())} is in play`);
        modal.close();
        sceneFx = { type: "cashout", owner: p.id };
        commit((s) => {
          const pp = s.players.find((x) => x.id === p.id);
          pp.left = true; pp.busted = false; pp.final = null;
          s.log.push({ id: uid(), pid: p.id, type: "cashout", amount: v, ts: Date.now() });
        }, { undoable: true, msg: `${p.name} cashed out ${money(v)} (${money(v + before - tin, true)})` });
      };
    });
  }

  // Where does the big blind fall for someone joining mid-game? Seats run clockwise in list order
  // and the big blind moves one seat clockwise each hand.
  function bbAdvice(name, afterId, bbId) {
    const who = esc(name || "The new player");
    const order = [];
    state.players.forEach((p) => { if (seated(p)) order.push(p.id); if (p.id === afterId) order.push("NEW"); });
    if (!order.includes("NEW")) order.push("NEW");
    const len = order.length, bb = order.indexOf(bbId), nw = order.indexOf("NEW");
    const bbAmt = state.blinds ? blindLabel(state.blinds.bb) : "one big blind";
    if (bb < 0 || len < 3) return `${who} can be dealt in next hand.`;
    const dist = (nw - bb + len) % len;   // seats clockwise from the big blind to the new seat
    if (dist === 1) return `<b>No premium.</b> ${who} sits right after the big blind, so the blind reaches them next hand: they just post the normal ${bbAmt} big blind and play.`;
    if (dist === len - 1) return `<b>Wait for the button.</b> ${who} sits just before the big blind, which puts them between the button and the small blind next hand. Most house rules deal them in once the button passes, or let them post ${bbAmt} to play now.`;
    return `<b>Premium of ${bbAmt}.</b> To play next hand ${who} posts a big blind (${bbAmt}) on top of the blinds. Or they wait ${dist - 1} hand${dist - 1 === 1 ? "" : "s"} for the big blind to reach them and pay nothing extra.`;
  }

  function openAddLate() {
    const active = state.players.filter(seated);
    const last = state.players[state.players.length - 1];
    const bbDefault = active.some((p) => p.id === state.bbPid) ? state.bbPid : active[0]?.id;
    const opts = (list, sel) => list.map((p) => `<option value="${p.id}" ${p.id === sel ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    openModal(`
      <form id="f">
        <h3>Pull up a chair</h3>
        <label class="field-lbl" for="nm">Name</label>
        <input id="nm" class="input" placeholder="Name" maxlength="24" autocomplete="off" />
        <div class="field-pair">
          <div><label class="field-lbl" for="after">Sits after</label><select id="after" class="input">${opts(state.players, last?.id)}</select></div>
          <div><label class="field-lbl" for="bbOn">Big blind is on</label><select id="bbOn" class="input">${opts(active, bbDefault)}</select></div>
        </div>
        <p class="advice" id="advice"></p>
        ${amountPicker(state.buyIn)}
        <div class="row" style="margin-top:14px"><button type="button" class="btn" data-close>Cancel</button><button class="btn felt grow">Buy in</button></div>
      </form>`, (m) => {
      const amt = bindPicker(m);
      const advise = () => { $("#advice", m).innerHTML = bbAdvice($("#nm", m).value.trim(), $("#after", m).value, $("#bbOn", m).value); };
      ["#nm", "#after", "#bbOn"].forEach((s) => $(s, m).addEventListener("input", advise));
      advise();
      $("#nm", m).focus();
      $("#f", m).onsubmit = (e) => {
        e.preventDefault();
        const name = $("#nm", m).value.trim();
        const v = cents(parseFloat(amt.value));
        if (!name) return $("#nm", m).focus();
        if (state.players.some((x) => x.name.toLowerCase() === name.toLowerCase())) return toast(`${name} is already at the table`);
        if (amountProblem(v, "a buy-in")) { toast(amountProblem(v, "a buy-in")); return amt.focus(); }
        const afterId = $("#after", m).value, bbId = $("#bbOn", m).value;
        modal.close();
        const p = newPlayer(name);
        withAmount(v, "a buy-in", () => { sceneFx = { type: "rebuy", owner: p.id, drop: true }; commit((s) => {
          const at = s.players.findIndex((x) => x.id === afterId);
          s.players.splice(at < 0 ? s.players.length : at + 1, 0, p);
          s.bbPid = bbId;
          s.log.push({ id: uid(), pid: p.id, type: "buyin", amount: v, ts: Date.now() });
        }, { undoable: true, msg: `${name} bought in for ${money(v)}` });
        floatText(`+${money(v)}`, p); });
      };
    });
  }

  function openChangeBuy() {
    openModal(`
      <form id="f">
        <h3>Default buy-in</h3>
        <p class="muted" style="margin:0">Used as the default for new players and rebuys. Past entries don't change.</p>
        ${amountPicker(state.buyIn)}
        <div class="row" style="margin-top:14px"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary grow">Save</button></div>
      </form>`, (m) => {
      const amt = bindPicker(m);
      $("#f", m).onsubmit = (e) => {
        e.preventDefault();
        const v = cents(parseFloat(amt.value));
        if (amountProblem(v, "a buy-in")) { toast(amountProblem(v, "a buy-in")); return amt.focus(); }
        modal.close();
        withAmount(v, "a buy-in", () => commit((s) => { s.buyIn = v; }, { msg: `Buy-in is now ${money(v)}` }));
      };
    });
  }

  function confirmReset() {
    const unsaved = state.log.length > 0 && !isSaved();
    openModal(`
      <h3>Start a new game?</h3>
      ${unsaved ? `<p class="warn-line">${state.savedId ? "This game changed since you saved it" : "This game isn't saved"}. Its ${state.savedId ? "new " : ""}buy-ins and results will be gone${state.stage === "settle" ? ": save it first from the cash-out screen" : ""}.</p>` : ""}
      <p class="muted">This clears the current ledger. Your player list stays so you can run it back.</p>
      <div class="row" style="margin-top:14px"><button class="btn" data-close>Cancel</button><button class="btn danger" id="wipe">Clear all</button><button class="btn primary grow" id="keep">Keep players</button></div>`, (m) => {
      const reset = (keep) => {
        modal.close();
        home = false;
        go((s) => {
          const players = keep ? s.players.map((p) => ({ ...p, busted: false, left: false, final: null })) : [];
          Object.assign(s, fresh(), { buyIn: s.buyIn, blinds: s.blinds, buyInPicked: s.buyInPicked, players, setupStep: "players" });
        }, { undoable: true, msg: keep ? "New game, same players" : "Table cleared", ms: 12000 });
      };
      $("#keep", m).onclick = () => reset(true);
      $("#wipe", m).onclick = () => reset(false);
    });
  }

  /* ---------------- toast ---------------- */
  let toastTimer;
  // undo: true rolls the game back to before the last change; a function undoes something else
  function hideToast() {
    const t = $("#toast");
    clearTimeout(toastTimer);
    t.classList.remove("show");
    t.inert = true;
    setTimeout(() => { if (t.classList.contains("show")) return; t.innerHTML = ""; if (t.hidePopover && t.matches(":popover-open")) t.hidePopover(); }, 400);
  }
  function toast(msg, undo = false, ms) {
    const t = $("#toast");
    t.innerHTML = `<span>${esc(msg)}</span>${undo ? `<button id="undo">Undo</button>` : ""}`;
    t.inert = false;
    if (t.showPopover) { if (t.matches(":popover-open")) t.hidePopover(); t.showPopover(); void t.offsetWidth; }
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (undo === true) undoSnap = null; hideToast(); }, ms || (undo ? 6000 : 2400));
    const u = $("#undo");
    if (u && typeof undo === "function") u.onclick = () => { undo(); hideToast(); };
    else if (u) u.onclick = () => {
      if (!undoSnap) return;
      state = JSON.parse(undoSnap); undoSnap = null;
      save(); render();
      hideToast();
    };
  }

  /* ---------------- animations ---------------- */
  const rand = (a, b) => a + Math.random() * (b - a);
  function spawn(cls, html = "", style = {}) {
    const el = document.createElement("div");
    el.className = cls; el.innerHTML = html;
    Object.assign(el.style, style);
    fx.appendChild(el);
    return el;
  }
  function animate(el, frames, opts) {
    if (reduced) { el.remove(); return; }
    const a = el.animate(frames, { fill: "forwards", ...opts });
    a.onfinish = () => el.remove();
    return a;
  }
  function center(el) {
    if (!el) return { x: innerWidth / 2, y: innerHeight / 2 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  function floatText(text, p) {
    if (reduced) return;
    requestAnimationFrame(() => {
      const at = center(hud.querySelector(`[data-seat="${p.id}"]`) || $("#pot"));
      const el = spawn("fx-float", esc(text), { left: at.x + "px", top: at.y + "px" });
      animate(el, [
        { transform: "translate(-50%,-60%) scale(.8)", opacity: 0 },
        { transform: "translate(-50%,-170%) scale(1)", opacity: 1, offset: .25 },
        { transform: "translate(-50%,-190%) scale(1)", opacity: 1, offset: .7 },
        { transform: "translate(-50%,-260%) scale(1)", opacity: 0 },
      ], { duration: 1900, easing: "cubic-bezier(.22,1,.36,1)" });
    });
  }

  // BALANCED: no burst. The balance card fills with a slow green wash, a handful of chips drift
  // up from its tick and fade.
  function confetti() {
    if (reduced) return;
    requestAnimationFrame(() => {
      const card = app.querySelector(".balance.ok");
      card?.classList.add("calm");
      const at = center(card?.querySelector(".icon"));
      for (let i = 0; i < 9; i++) {
        const el = spawn("fx-chip", "", { left: at.x - 9 + "px", top: at.y - 9 + "px", width: "18px", height: "18px" });
        el.style.setProperty("--c", CHIP_COLORS[i % CHIP_COLORS.length]);
        const dx = rand(-70, 70), rise = rand(90, 170);
        animate(el, [
          { transform: "translate(0,0) scale(.6)", opacity: 0 },
          { transform: `translate(${dx * .5}px,${-rise * .5}px) scale(.9)`, opacity: .9, offset: .35 },
          { transform: `translate(${dx}px,${-rise}px) scale(.8)`, opacity: 0 },
        ], { duration: rand(2600, 3300), delay: 300 + i * 120, easing: "cubic-bezier(.22,1,.36,1)" });
      }
    });
  }

  // shortcuts: N seat or add a player, D deal, C count the chips; never while typing or in a dialog
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || modal.open || home) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === "n") {
      e.preventDefault();
      if (state.stage === "setup") { if (setupStep() !== "players") toStep("players"); else $("#nameIn")?.focus(); }
      else if (state.stage === "table") openAddLate();
    } else if (k === "d" && state.stage === "setup") {
      const b = $("#start"); if (b && !b.disabled) b.click();
    } else if (k === "c" && state.stage === "table") {
      $("#toSettle")?.click();
    }
  });

  $("#brand").onclick = openHome;

  render();
})();
