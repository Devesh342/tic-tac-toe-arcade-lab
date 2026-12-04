/* ================= Constants & State ================= */
const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6]
];
const PRIORITY_SLOTS = [5, 1, 3, 7, 9, 2, 4, 6, 8];
const STORAGE_KEY = "iobm_pf_ttt_v2_leaderboard"; // kept from v2 so existing stats carry over
const SETTINGS_KEY = "iobm_pf_ttt_v3_settings";
const AI = "O";
const DIFF_LABEL = { easy: "Easy", medium: "Medium", hard: "Impossible" };
// In-memory fallback when localStorage is blocked (private mode, sandboxed previews)
const memStore = {};

const settings = Object.assign(
  { mode: "ai", diff: "medium", first: "X", sound: "on", theme: "dark", crt: true, nameX: "Devesh", nameO: "LabBot AI" },
  safeParse(localGet(SETTINGS_KEY))
);

let grid = Array(9).fill(" ");
let turn = "X";
let gameOver = false;
let winningIndices = [];
let history = [];            // [{ slot, sym }]
let busy = false;            // AI thinking or replay running
let round = 0;
let session = { X: 0, O: 0, D: 0 };
let streak = { sym: null, n: 0 };
let replayToken = 0;
let aiTimer = null;

const $ = (id) => document.getElementById(id);
const boardEl = $("board");
const statusEl = $("statusBanner");
const arrayStripEl = $("arrayStrip");
const logBoxEl = $("logBox");
const nameXInput = $("nameX");
const nameOInput = $("nameO");
const leaderboardBody = $("leaderboardBody");
const winLineEl = $("winLine");

/* ================= Storage helpers ================= */
function localGet(k) { try { return localStorage.getItem(k); } catch (e) { return k in memStore ? memStore[k] : null; } }
function localSet(k, v) { memStore[k] = v; try { localStorage.setItem(k, v); } catch (e) {} }
function localDel(k) { delete memStore[k]; try { localStorage.removeItem(k); } catch (e) {} }
function safeParse(s) { try { return JSON.parse(s) || {}; } catch (e) { return {}; } }
function saveSettings() {
  settings.nameX = nameXInput.value;
  settings.nameO = nameOInput.value;
  localSet(SETTINGS_KEY, JSON.stringify(settings));
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ================= Audio (single shared context) ================= */
let audioCtx = null;
function beep(freq, duration = 0.06, type = "square") {
  if (settings.sound !== "on") return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.05, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch (e) {}
}
function jingle(notes, gap = 0.09) {
  notes.forEach((f, i) => setTimeout(() => beep(f, 0.12), i * gap * 1000));
}

/* ================= UI helpers ================= */
function addLog(msg) {
  const line = document.createElement("div");
  const t = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  line.innerHTML = `<span class="t">${t}</span>`;
  line.appendChild(document.createTextNode("> " + msg));
  logBoxEl.appendChild(line);
  logBoxEl.scrollTop = logBoxEl.scrollHeight;
}

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1800);
}

function nameOf(sym) {
  return sym === "X" ? (nameXInput.value.trim() || "Player X") : (nameOInput.value.trim() || "Player O");
}
const vsAi = () => settings.mode === "ai";
const isAiTurn = () => vsAi() && turn === AI;

/* ================= Leaderboard ================= */
function loadLeaderboard() { return safeParse(localGet(STORAGE_KEY)); }
function saveLeaderboard(data) { localSet(STORAGE_KEY, JSON.stringify(data)); }

function recordOutcome(winnerSymbol) {
  const pX = nameOf("X"), pO = nameOf("O");
  const lb = loadLeaderboard();
  if (!lb[pX]) lb[pX] = { w: 0, l: 0, d: 0 };
  if (!lb[pO]) lb[pO] = { w: 0, l: 0, d: 0 };
  if (winnerSymbol === "X") { lb[pX].w++; lb[pO].l++; }
  else if (winnerSymbol === "O") { lb[pO].w++; lb[pX].l++; }
  else { lb[pX].d++; lb[pO].d++; }
  saveLeaderboard(lb);
  renderLeaderboard();
}

function renderLeaderboard() {
  const lb = loadLeaderboard();
  const entries = Object.entries(lb).sort((a, b) => b[1].w - a[1].w || a[1].l - b[1].l);
  leaderboardBody.innerHTML = "";
  if (!entries.length) {
    leaderboardBody.innerHTML = '<tr><td colspan="6" class="empty-note">No rounds played yet</td></tr>';
    return;
  }
  const current = [nameOf("X"), nameOf("O")];
  const medals = ["🥇", "🥈", "🥉"];
  entries.forEach(([player, st], idx) => {
    const total = st.w + st.l + st.d;
    const pct = total ? Math.round((st.w / total) * 100) : 0;
    const tr = document.createElement("tr");
    if (current.includes(player)) tr.className = "current";
    tr.innerHTML = `
      <td>${medals[idx] || idx + 1}</td>
      <td class="player" title="${escapeHtml(player)}"><strong>${escapeHtml(player)}</strong></td>
      <td style="color:var(--green);">${st.w}</td>
      <td style="color:var(--danger);">${st.l}</td>
      <td style="color:var(--cyan);">${st.d}</td>
      <td>${pct}%<div class="bar"><i style="width:${pct}%"></i></div></td>`;
    leaderboardBody.appendChild(tr);
  });
}

/* ================= Game logic ================= */
function evaluateBoard(arr) {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (arr[a] !== " " && arr[a] === arr[b] && arr[b] === arr[c]) return { winner: arr[a], line };
  }
  return { winner: " ", line: [] };
}
const other = (s) => (s === "X" ? "O" : "X");
const emptySlots = (b) => b.reduce((acc, v, i) => (v === " " ? acc.concat(i + 1) : acc), []);

// Minimax: score from `me`'s point of view; prefers faster wins and slower losses.
function minimax(b, me, toMove, depth) {
  const w = evaluateBoard(b).winner;
  if (w === me) return 10 - depth;
  if (w === other(me)) return depth - 10;
  if (!b.includes(" ")) return 0;
  let best = toMove === me ? -Infinity : Infinity;
  for (let i = 0; i < 9; i++) {
    if (b[i] !== " ") continue;
    b[i] = toMove;
    const s = minimax(b, me, other(toMove), depth + 1);
    b[i] = " ";
    best = toMove === me ? Math.max(best, s) : Math.min(best, s);
  }
  return best;
}

function bestMove(b, me) {
  const scored = emptySlots(b).map((slot) => {
    b[slot - 1] = me;
    const s = minimax(b, me, other(me), 1);
    b[slot - 1] = " ";
    return { slot, s };
  });
  const top = Math.max(...scored.map((m) => m.s));
  const ties = scored.filter((m) => m.s === top).map((m) => m.slot);
  // Among equally good moves prefer the classic priority order (center, corners, edges)
  return PRIORITY_SLOTS.find((p) => ties.includes(p));
}

function strategicMove(b, me) {
  for (const who of [me, other(me)]) {           // 1) win, 2) block
    for (let slot = 1; slot <= 9; slot++) {
      if (b[slot - 1] !== " ") continue;
      b[slot - 1] = who;
      const hit = evaluateBoard(b).winner === who;
      b[slot - 1] = " ";
      if (hit) return slot;
    }
  }
  return PRIORITY_SLOTS.find((s) => b[s - 1] === " ") || 1;  // 3) center → corners → edges
}

function chooseAiSlot() {
  const b = grid.slice();
  if (settings.diff === "easy") {
    const e = emptySlots(b);
    return e[Math.floor(Math.random() * e.length)];
  }
  if (settings.diff === "hard") return bestMove(b, AI);
  return strategicMove(b, AI);
}

/* ================= Rendering ================= */
const cells = [];
function buildBoard() {
  for (let i = 0; i < 9; i++) {
    const cell = document.createElement("button");
    cell.className = "cell";
    cell.dataset.i = i;
    cell.addEventListener("click", () => { if (!busy && !isAiTurn()) handleMove(i + 1); });
    boardEl.appendChild(cell);
    cells.push(cell);

    const box = document.createElement("div");
    box.className = "arr-box";
    arrayStripEl.appendChild(box);
  }
}

function markSvg(sym) {
  return sym === "X"
    ? '<svg class="mark" viewBox="0 0 100 100"><line x1="20" y1="20" x2="80" y2="80" pathLength="100"/><line x1="80" y1="20" x2="20" y2="80" pathLength="100"/></svg>'
    : '<svg class="mark" viewBox="0 0 100 100"><circle cx="50" cy="50" r="32" pathLength="100" transform="rotate(-90 50 50)"/></svg>';
}

function renderBoard(b = grid, opts = {}) {
  const locked = gameOver || busy || isAiTurn();
  const last = history.length ? history[history.length - 1].slot - 1 : -1;
  boardEl.dataset.turn = turn;
  boardEl.classList.toggle("dim", gameOver);
  for (let i = 0; i < 9; i++) {
    const v = b[i], cell = cells[i];
    cell.className = "cell";
    if (v === "X") cell.classList.add("x-mark", "taken");
    if (v === "O") cell.classList.add("o-mark", "taken");
    if (locked) cell.classList.add("locked");
    if (!opts.replay && winningIndices.includes(i)) cell.classList.add("win-cell");
    if (!opts.replay && i === last && !gameOver) cell.classList.add("last-move");
    if (cell.dataset.v !== v) {
      cell.innerHTML = v === " " ? `<span class="slot-num">${i + 1}</span>` : markSvg(v);
      cell.dataset.v = v;
    }
    cell.setAttribute("aria-label", `Slot ${i + 1}: ${v === " " ? "empty" : v}`);

    const box = arrayStripEl.children[i];
    const newHtml = `<small>[${i}]</small><strong>${v === " " ? "' '" : `'${v}'`}</strong>`;
    if (box.innerHTML !== newHtml) {
      box.innerHTML = newHtml;
      box.className = "arr-box flash " + (v === "X" ? "x" : v === "O" ? "o" : "");
      setTimeout(() => box.classList.remove("flash"), 350);
    }
  }
  drawWinLine(opts.replay ? [] : winningIndices);
}

function drawWinLine(line) {
  winLineEl.innerHTML = "";
  if (!line.length) return;
  const w = boardEl.offsetWidth, h = boardEl.offsetHeight;
  winLineEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
  const center = (i) => [cells[i].offsetLeft + cells[i].offsetWidth / 2, cells[i].offsetTop + cells[i].offsetHeight / 2];
  const [x1, y1] = center(line[0]);
  const [x2, y2] = center(line[2]);
  const ext = 0.18;  // extend past centers a little
  const dx = (x2 - x1) * ext, dy = (y2 - y1) * ext;
  winLineEl.innerHTML = `<line x1="${x1 - dx}" y1="${y1 - dy}" x2="${x2 + dx}" y2="${y2 + dy}" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>`;
}

function renderScores() {
  $("ptsX").textContent = session.X;
  $("ptsO").textContent = session.O;
  $("ptsD").textContent = session.D;
  $("scoreNameX").textContent = nameOf("X");
  $("scoreNameO").textContent = nameOf("O") + (vsAi() ? ` · ${DIFF_LABEL[settings.diff]}` : "");
  $("streakX").textContent = streak.sym === "X" && streak.n > 1 ? `🔥 ${streak.n} win streak` : " ";
  $("streakO").textContent = streak.sym === "O" && streak.n > 1 ? `🔥 ${streak.n} win streak` : " ";
  $("scoreX").classList.toggle("active", !gameOver && turn === "X");
  $("scoreO").classList.toggle("active", !gameOver && turn === "O");
  $("roundLabel").textContent = `Round ${round}`;
}

function renderHistory(highlight = -1) {
  const list = $("historyList");
  list.innerHTML = "";
  if (!history.length) {
    list.innerHTML = '<li class="empty-note" style="display:block">No moves yet this round</li>';
    return;
  }
  history.forEach((m, idx) => {
    const li = document.createElement("li");
    li.className = m.sym.toLowerCase() + (idx === highlight ? " now" : "");
    li.innerHTML = `<span>#${idx + 1} <span class="s">${m.sym}</span> ${escapeHtml(nameOf(m.sym))}</span><span>slot ${m.slot} → grid[${m.slot - 1}]</span>`;
    list.appendChild(li);
  });
  const box = $("historyBox");
  box.scrollTop = box.scrollHeight;
}

function renderButtons() {
  $("undoBtn").disabled = busy || gameOver || !undoTarget();
  $("hintBtn").disabled = busy || gameOver || isAiTurn();
  $("replayBtn").disabled = busy || !gameOver || !history.length;
  ["diffSeg"].forEach((id) => $(id).querySelectorAll("button").forEach((b) => (b.disabled = !vsAi())));
}

function setStatus(html, cls = "") {
  statusEl.className = "status-banner " + cls;
  statusEl.innerHTML = html;
}

function updateStatus() {
  if (gameOver) return;
  const cls = turn === "O" ? "o-turn" : "";
  if (isAiTurn()) {
    setStatus(`${escapeHtml(nameOf("O"))} [O] is thinking<span class="dots"><span>.</span><span>.</span><span>.</span></span>`, cls);
  } else {
    setStatus(`${escapeHtml(nameOf(turn))} [${turn}] — pick slot 1-9`, cls);
  }
}

function renderAll(opts) {
  renderBoard(grid, opts);
  renderScores();
  renderHistory();
  renderButtons();
  updateStatus();
  renderSettingsUI();
}

/* ================= Moves ================= */
function handleMove(slot) {
  if (gameOver || busy || grid[slot - 1] !== " ") return;

  const sym = turn;
  grid[slot - 1] = sym;
  history.push({ slot, sym });
  beep(sym === "X" ? 520 : 390);
  addLog(`applySymbol(grid, ${slot}, '${sym}') -> ${nameOf(sym)}`);

  const res = evaluateBoard(grid);
  if (res.winner !== " ") return finishRound(res.winner, res.line);
  if (!grid.includes(" ")) return finishRound("D", []);

  turn = other(turn);
  renderAll();
  maybeAiMove();
}

function maybeAiMove() {
  if (gameOver || !isAiTurn()) return;
  clearTimeout(aiTimer);
  const delay = settings.diff === "hard" ? 520 : 380;
  aiTimer = setTimeout(() => {
    if (gameOver || !isAiTurn()) return;
    const t0 = performance.now();
    const aiSlot = chooseAiSlot();
    const ms = (performance.now() - t0).toFixed(1);
    addLog(`chooseAiSlot(grid) [${DIFF_LABEL[settings.diff]}] -> ${aiSlot}${settings.diff === "hard" ? ` (${ms} ms)` : ""}`);
    handleMove(aiSlot);
  }, delay);
}

function finishRound(winner, line) {
  gameOver = true;
  winningIndices = line;
  if (winner === "D") {
    session.D++;
    streak = { sym: null, n: 0 };
    addLog("checkFull(grid) == 1 -> Draw");
    jingle([392, 330, 262]);
  } else {
    session[winner]++;
    streak = streak.sym === winner ? { sym: winner, n: streak.n + 1 } : { sym: winner, n: 1 };
    addLog(`evaluateBoard(grid) == '${winner}' (line: ${line.map((n) => n + 1).join("-")})`);
    const humanWon = !vsAi() || winner !== AI;
    if (humanWon) { jingle([523, 659, 784, 1047]); confetti(winner === "X" ? "--green" : "--amber"); }
    else jingle([330, 262, 196]);
  }
  recordOutcome(winner);
  renderAll();
  if (winner === "D") setStatus(">>> ROUND ENDED IN A DRAW! <<< <kbd>N</kbd>", "draw win");
  else setStatus(`>>> ${escapeHtml(nameOf(winner))} [${winner}] WINS! <<< <kbd>N</kbd>`, (winner === "O" ? "o-turn " : "") + "win");
  if (streak.n === 3) toast(`🔥 ${nameOf(streak.sym)} is on a 3-round streak!`);
}

function firstMoverForRound() {
  if (settings.first === "alt") return round % 2 === 1 ? "X" : "O";
  return settings.first;
}

function startNewRound() {
  replayToken++;
  clearTimeout(aiTimer);
  busy = false;
  round++;
  grid = Array(9).fill(" ");
  history = [];
  gameOver = false;
  winningIndices = [];
  turn = firstMoverForRound();
  addLog(`resetGrid(grid) -> Round ${round} started, ${turn} moves first`);
  renderAll();
  maybeAiMove();
}

/* ================= Undo / Hint / Replay ================= */
// Returns how many moves to pop so control returns to a human player.
function undoTarget() {
  if (!history.length) return 0;
  if (!vsAi()) return 1;
  let idx = -1;
  for (let i = history.length - 1; i >= 0; i--) if (history[i].sym !== AI) { idx = i; break; }
  return idx === -1 ? 0 : history.length - idx;
}

function undo() {
  const n = undoTarget();
  if (busy || gameOver || !n) return;
  clearTimeout(aiTimer);
  const popped = history.splice(history.length - n, n);
  grid = Array(9).fill(" ");
  history.forEach((m) => (grid[m.slot - 1] = m.sym));
  turn = popped[0].sym;
  addLog(`undo() -> removed ${popped.map((m) => `${m.sym}@${m.slot}`).join(", ")}`);
  beep(220, 0.05, "triangle");
  renderAll();
}

function hint() {
  if (busy || gameOver || isAiTurn()) return;
  const slot = bestMove(grid.slice(), turn);
  const cell = cells[slot - 1];
  cell.classList.remove("hint");
  void cell.offsetWidth; // restart animation
  cell.classList.add("hint");
  setTimeout(() => cell.classList.remove("hint"), 1900);
  addLog(`minimax(grid, '${turn}') suggests slot ${slot}`);
  beep(880, 0.05, "sine");
}

function replay() {
  if (busy || !gameOver || !history.length) return;
  const token = ++replayToken;
  busy = true;
  renderButtons();
  showTab("history");
  addLog(`replay() -> ${history.length} moves`);
  const temp = Array(9).fill(" ");
  renderBoard(temp, { replay: true });
  setStatus("▶ REPLAYING ROUND...", "draw");
  let k = 0;
  const step = () => {
    if (token !== replayToken) return;
    if (k >= history.length) {
      busy = false;
      renderBoard(grid);
      renderButtons();
      renderHistory();
      const res = evaluateBoard(grid);
      if (res.winner !== " ") setStatus(`>>> ${escapeHtml(nameOf(res.winner))} [${res.winner}] WINS! <<< <kbd>N</kbd>`, (res.winner === "O" ? "o-turn " : "") + "win");
      else setStatus(">>> ROUND ENDED IN A DRAW! <<< <kbd>N</kbd>", "draw win");
      return;
    }
    const m = history[k];
    temp[m.slot - 1] = m.sym;
    renderBoard(temp, { replay: true });
    renderHistory(k);
    beep(m.sym === "X" ? 520 : 390);
    k++;
    setTimeout(step, 550);
  };
  setTimeout(step, 400);
}

/* ================= Confetti ================= */
const confCanvas = $("confetti");
const confCtx = confCanvas.getContext("2d");
function confetti(colorVar) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const css = getComputedStyle(document.documentElement);
  const colors = [css.getPropertyValue(colorVar), css.getPropertyValue("--cyan"), css.getPropertyValue("--amber"), "#ffffff"];
  confCanvas.width = innerWidth;
  confCanvas.height = innerHeight;
  const rect = boardEl.getBoundingClientRect();
  const ox = rect.left + rect.width / 2, oy = rect.top + rect.height / 2;
  const parts = Array.from({ length: 140 }, () => ({
    x: ox, y: oy,
    vx: (Math.random() - 0.5) * 14, vy: Math.random() * -13 - 3,
    r: Math.random() * 5 + 3, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    c: colors[Math.floor(Math.random() * colors.length)].trim() || "#39ff14"
  }));
  let frames = 0;
  (function tick() {
    confCtx.clearRect(0, 0, confCanvas.width, confCanvas.height);
    parts.forEach((p) => {
      p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      confCtx.save();
      confCtx.translate(p.x, p.y);
      confCtx.rotate(p.rot);
      confCtx.fillStyle = p.c;
      confCtx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      confCtx.restore();
    });
    if (++frames < 150) requestAnimationFrame(tick);
    else confCtx.clearRect(0, 0, confCanvas.width, confCanvas.height);
  })();
}

/* ================= Settings UI ================= */
function renderSettingsUI() {
  const map = { modeSeg: settings.mode, diffSeg: settings.diff, firstSeg: settings.first, soundSeg: settings.sound };
  for (const [id, val] of Object.entries(map)) {
    $(id).querySelectorAll("button").forEach((b) => b.classList.toggle("active", b.dataset.v === val));
  }
  const firstTxt = settings.first === "alt" ? "alternate start" : `${settings.first} starts`;
  $("settingsSummary").textContent = (vsAi() ? `vs AI (${DIFF_LABEL[settings.diff]})` : "2 Players") + ` · ${firstTxt}`;
  document.documentElement.dataset.theme = settings.theme;
  document.body.classList.toggle("crt", settings.crt && settings.theme === "dark");
  $("themeBtn").textContent = settings.theme === "dark" ? "☀ Light" : "☾ Dark";
}

function bindSeg(id, key, onChange) {
  $(id).addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled || settings[key] === btn.dataset.v) return;
    settings[key] = btn.dataset.v;
    saveSettings();
    onChange && onChange();
    renderAll();
  });
}

function resetSession(reason) {
  session = { X: 0, O: 0, D: 0 };
  streak = { sym: null, n: 0 };
  round = 0;
  addLog(reason);
  startNewRound();
}

bindSeg("modeSeg", "mode", () => {
  if (settings.mode === "pvp" && nameOInput.value === "LabBot AI") nameOInput.value = "Talha";
  if (settings.mode === "ai" && (nameOInput.value === "Talha" || !nameOInput.value.trim())) nameOInput.value = "LabBot AI";
  saveSettings();
  resetSession(`Mode -> ${settings.mode === "ai" ? "vs AI" : "2 Players"}`);
});
bindSeg("diffSeg", "diff", () => {
  toast(`AI difficulty: ${DIFF_LABEL[settings.diff]}`);
  resetSession(`Difficulty -> ${DIFF_LABEL[settings.diff]}`);
});
bindSeg("firstSeg", "first", () => { round = 0; startNewRound(); });
bindSeg("soundSeg", "sound", () => beep(660));

[nameXInput, nameOInput].forEach((inp) =>
  inp.addEventListener("input", () => { saveSettings(); renderScores(); renderHistory(); updateStatus(); renderLeaderboard(); })
);

$("themeBtn").addEventListener("click", toggleTheme);
function toggleTheme() {
  settings.theme = settings.theme === "dark" ? "light" : "dark";
  saveSettings();
  renderSettingsUI();
  drawWinLine(winningIndices);
}
$("crtBtn").addEventListener("click", () => {
  settings.crt = !settings.crt;
  saveSettings();
  renderSettingsUI();
  if (settings.theme === "light") toast("Scanlines only show in dark theme");
});

/* ================= Tabs, buttons, modal ================= */
function showTab(which) {
  const isLog = which === "log";
  $("logBox").style.display = isLog ? "" : "none";
  $("historyBox").style.display = isLog ? "none" : "";
  $("tabLog").classList.toggle("active", isLog);
  $("tabHistory").classList.toggle("active", !isLog);
  $("clearLogBtn").style.visibility = isLog ? "visible" : "hidden";
}
$("tabLog").addEventListener("click", () => showTab("log"));
$("tabHistory").addEventListener("click", () => showTab("history"));

$("newRoundBtn").addEventListener("click", startNewRound);
$("undoBtn").addEventListener("click", undo);
$("hintBtn").addEventListener("click", hint);
$("replayBtn").addEventListener("click", replay);
$("clearLogBtn").addEventListener("click", () => (logBoxEl.innerHTML = ""));

$("resetBoardStatsBtn").addEventListener("click", () => {
  if (!confirm("Clear the all-time leaderboard? This cannot be undone.")) return;
  localDel(STORAGE_KEY);
  renderLeaderboard();
  addLog("Leaderboard storage cleared");
  toast("Leaderboard cleared");
});

$("toggleCodeBtn").addEventListener("click", () => {
  const open = $("codeDrawer").classList.toggle("open");
  $("toggleCodeBtn").textContent = open ? "Hide .c" : "View .c";
  if (open) $("codeDrawer").scrollIntoView({ behavior: "smooth", block: "start" });
});

const helpModal = $("helpModal");
const openHelp = () => helpModal.classList.add("open");
const closeHelp = () => helpModal.classList.remove("open");
$("helpBtn").addEventListener("click", openHelp);
$("closeHelp").addEventListener("click", closeHelp);
helpModal.addEventListener("click", (e) => { if (e.target === helpModal) closeHelp(); });

/* ================= Keyboard ================= */
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = document.activeElement.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  if (e.key === "Escape") return closeHelp();
  if (helpModal.classList.contains("open")) return;

  const k = e.key.toLowerCase();
  if (k >= "1" && k <= "9") {
    if (!busy && !isAiTurn()) handleMove(parseInt(k, 10));
  } else if (k === "n" || (k === "enter" && gameOver && !tag.match(/BUTTON/))) {
    startNewRound();
  } else if (k === "u") undo();
  else if (k === "h") hint();
  else if (k === "r") replay();
  else if (k === "t") toggleTheme();
  else if (k === "?") openHelp();
  else if (e.key.startsWith("Arrow") && document.activeElement.classList.contains("cell")) {
    e.preventDefault();
    const i = +document.activeElement.dataset.i;
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[e.key];
    const j = i + d;
    if (j >= 0 && j < 9 && !(d === -1 && i % 3 === 0) && !(d === 1 && i % 3 === 2)) cells[j].focus();
  }
});

window.addEventListener("resize", () => drawWinLine(gameOver ? winningIndices : []));

/* ================= C source drawer ================= */
const C_SOURCE = `#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

int flushLine(void);
int readPlayerName(char prompt[], char name[], int maxLen);
int resetGrid(char grid[9]);
int renderGrid(char grid[9]);
int promptSlot(char grid[9], char playerName[], char symbol);
int applySymbol(char grid[9], int slot, char symbol);
char evaluateBoard(char grid[9]);
int checkFull(char grid[9]);
int chooseAiSlot(char grid[9]);
int minimax(char grid[9], int depth, int isAiTurn);
int chooseHardSlot(char grid[9]);
char runRound(int vsAi, char nameX[], char nameO[]);

/* Medium AI: Win -> Block -> Center(5) -> Corners(1,3,7,9) -> Edges */
int chooseAiSlot(char grid[9]) {
    int priority[9] = {5, 1, 3, 7, 9, 2, 4, 6, 8};
    int i, slot;
    for (slot = 1; slot <= 9; slot++) {
        if (grid[slot - 1] == ' ') {
            grid[slot - 1] = 'O';
            if (evaluateBoard(grid) == 'O') { grid[slot - 1] = ' '; return slot; }
            grid[slot - 1] = ' ';
        }
    }
    for (slot = 1; slot <= 9; slot++) {
        if (grid[slot - 1] == ' ') {
            grid[slot - 1] = 'X';
            if (evaluateBoard(grid) == 'X') { grid[slot - 1] = ' '; return slot; }
            grid[slot - 1] = ' ';
        }
    }
    for (i = 0; i < 9; i++) {
        slot = priority[i];
        if (grid[slot - 1] == ' ') return slot;
    }
    return 1;
}

/* Impossible AI: recursive minimax over every remaining game.
   +score = good for O (AI), -score = good for X. Depth makes
   the AI prefer quicker wins and slower losses. */
int minimax(char grid[9], int depth, int isAiTurn) {
    char w = evaluateBoard(grid);
    int i, score, best;
    if (w == 'O') return 10 - depth;
    if (w == 'X') return depth - 10;
    if (checkFull(grid)) return 0;

    best = isAiTurn ? -100 : 100;
    for (i = 0; i < 9; i++) {
        if (grid[i] == ' ') {
            grid[i] = isAiTurn ? 'O' : 'X';
            score = minimax(grid, depth + 1, !isAiTurn);
            grid[i] = ' ';
            if (isAiTurn && score > best) best = score;
            if (!isAiTurn && score < best) best = score;
        }
    }
    return best;
}

int chooseHardSlot(char grid[9]) {
    int priority[9] = {5, 1, 3, 7, 9, 2, 4, 6, 8};
    int i, slot, score, bestScore = -100, bestSlot = 1;
    for (i = 0; i < 9; i++) {
        slot = priority[i];              /* ties broken by priority order */
        if (grid[slot - 1] == ' ') {
            grid[slot - 1] = 'O';
            score = minimax(grid, 1, 0);
            grid[slot - 1] = ' ';
            if (score > bestScore) { bestScore = score; bestSlot = slot; }
        }
    }
    return bestSlot;
}`;

$("cCodeBlock").textContent = C_SOURCE;
$("copyCodeBtn").addEventListener("click", () => {
  navigator.clipboard.writeText(C_SOURCE).then(
    () => { addLog("Copied C snippet to clipboard"); toast("C code copied ✓"); },
    () => toast("Clipboard blocked by browser")
  );
});

/* ================= Boot ================= */
nameXInput.value = settings.nameX;
nameOInput.value = settings.nameO;
buildBoard();
renderSettingsUI();
renderLeaderboard();
startNewRound();
