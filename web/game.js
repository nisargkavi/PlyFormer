const ui = Object.fromEntries(
  ["board", "status", "turn", "error", "opponent", "opponent-side", "your-side", "opponent-swatch", "you-swatch", "white", "black",
    "restart", "undo", "moves", "move-scroll", "empty-moves", "promotion", "promotion-options",
    "reply-chip", "reply-chip-value", "speed-last", "speed-sub", "trend", "trend-line", "trend-area", "speed-avg", "speed-min",
    "speed-count", "pace-natural", "pace-instant", "result", "result-kicker", "result-title",
    "result-note", "result-review", "result-new", "result-moves", "result-avg", "result-best"].map(id => [id, document.getElementById(id)])
);

const files = "abcdefgh";
const pieces = {p: ["♟", "pawn"], n: ["♞", "knight"], b: ["♝", "bishop"], r: ["♜", "rook"],
  q: ["♛", "queen"], k: ["♚", "king"]};
const other = side => side === "white" ? "black" : "white";
const sideName = side => side === "white" ? "White" : "Black";
const textSymbol = type => pieces[type][0] + "︎";
const isWhite = symbol => symbol === symbol.toUpperCase();

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
const BLINK_MS = 300;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

let game = null;        // Latest state from the server
let view = null;        // What the board shows right now (may lag `game` while a reply is paced)
let loading = false;    // A request is in flight
let pacing = false;     // The reply is known but held back so the player can follow it
let token = 0;          // Bumped by every request, so a stale pause never reveals an old reply
let selected = null;
let focusSquare = "e2";
let boardSide = null;
let squares = [];
let drag = null;
let suppressClick = false;
let dropCleanup = null;  // Removes the dragged copy once the real piece is drawn on its new square
let pace = readPace();
const timings = [];
let gameTimings = [];

function readPace() {
  try {
    return localStorage.getItem("plyformer-pace") === "instant" ? "instant" : "natural";
  } catch {
    return "natural";
  }
}

function setPace(value) {
  pace = value;
  try { localStorage.setItem("plyformer-pace", value); } catch { /* storage unavailable */ }
  ui["pace-natural"].setAttribute("aria-pressed", String(value === "natural"));
  ui["pace-instant"].setAttribute("aria-pressed", String(value === "instant"));
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const square = name => squares.find(entry => entry.name === name);
const interactive = () => !!game && !loading && !pacing && !game.outcome;

function pieceLabel(symbol) {
  return (isWhite(symbol) ? "White " : "Black ") + pieces[symbol.toLowerCase()][1];
}

function formatMs(ms) {
  const digits = ms < 10 ? 2 : ms < 100 ? 1 : 0;
  return ms.toFixed(digits);
}

/* ---------- Board ---------- */

function makeBoard(side) {
  squares = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const file = side === "white" ? files[col] : files[7 - col];
      const rank = side === "white" ? 8 - row : row + 1;
      const name = file + rank;
      const tile = document.createElement("button");
      const piece = document.createElement("span");
      tile.type = "button";
      tile.dataset.square = name;
      tile.className = (row + col) % 2 ? "square dark" : "square";
      piece.className = "piece";
      piece.setAttribute("aria-hidden", "true");
      tile.append(piece);
      for (const [show, kind, value] of [[col === 0, "rank", rank], [row === 7, "file", file]]) {
        if (!show) continue;
        const label = document.createElement("span");
        label.className = kind;
        label.textContent = value;
        label.setAttribute("aria-hidden", "true");
        tile.append(label);
      }
      tile.addEventListener("click", event => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        // detail is 0 when Enter or Space pressed the button: keyboard moves never animate.
        choose(name, event.detail === 0 ? "keyboard" : "click");
      });
      tile.addEventListener("pointerdown", event => startDrag(event, name));
      tile.addEventListener("focus", () => {
        focusSquare = name;
        updateTabStops();
      });
      tile.addEventListener("keydown", event => {
        const [dx, dy] = {ArrowLeft: [-1, 0], ArrowRight: [1, 0],
          ArrowUp: [0, -1], ArrowDown: [0, 1]}[event.key] ?? [0, 0];
        if (!dx && !dy) return;
        event.preventDefault();
        const nextRow = Math.max(0, Math.min(row + dy, 7));
        const nextCol = Math.max(0, Math.min(col + dx, 7));
        squares[nextRow * 8 + nextCol].tile.focus();
      });
      squares.push({name, tile, piece, row});
    }
  }
  ui.board.replaceChildren(...squares.map(entry => entry.tile));
}

function updateTabStops() {
  for (const entry of squares) entry.tile.tabIndex = entry.name === focusSquare ? 0 : -1;
}

function renderBoard() {
  const legal = interactive() ? game.legal : [];
  const destinations = new Set(legal.filter(move => move.slice(0, 2) === selected).map(move => move.slice(2, 4)));
  const movable = new Set(legal.map(move => move.slice(0, 2)));
  const last = view.last;
  for (const {name, tile, piece} of squares) {
    const symbol = view.pieces[name];
    const isSelected = selected === name;
    const target = destinations.has(name);
    tile.classList.toggle("selected", isSelected);
    tile.classList.toggle("movable", movable.has(name));
    tile.classList.toggle("last", !!last && (name === last.slice(0, 2) || name === last.slice(2, 4)));
    tile.classList.toggle("checked", name === view.check);
    tile.classList.toggle("legal", target && !symbol);
    tile.classList.toggle("capture", target && !!symbol);
    tile.setAttribute("aria-label", [name, symbol ? pieceLabel(symbol) : "empty", target ? "legal destination" : "",
      name === view.check ? "in check" : ""].filter(Boolean).join(", "));
    tile.setAttribute("aria-pressed", String(isSelected));
    piece.textContent = symbol ? textSymbol(symbol.toLowerCase()) : "";
    piece.classList.toggle("white", !!symbol && isWhite(symbol));
  }
  updateTabStops();
}

/* ---------- Motion ---------- */

function settle(animation, done) {
  return new Promise(resolve => {
    const finish = () => {
      done?.();
      resolve();
    };
    animation.onfinish = finish;
    animation.oncancel = finish;
  });
}

function slide(from, to, duration, easing) {
  const start = square(from);
  const end = square(to);
  if (!start || !end) return Promise.resolve();
  if (reducedMotion.matches) {
    return settle(end.piece.animate([{opacity: 0}, {opacity: 1}], {duration: 180, easing: "ease"}));
  }
  const a = start.tile.getBoundingClientRect();
  const b = end.tile.getBoundingClientRect();
  end.tile.classList.add("lifting");
  const animation = end.piece.animate([
    {transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)`},
    {transform: "translate(0, 0)"},
  ], {duration, easing});
  return settle(animation, () => end.tile.classList.remove("lifting"));
}

function fadeOut(name, symbol, delay) {
  const entry = square(name);
  if (!entry) return;
  const ghost = document.createElement("span");
  ghost.className = "piece ghost" + (isWhite(symbol) ? " white" : "");
  ghost.textContent = textSymbol(symbol.toLowerCase());
  ghost.setAttribute("aria-hidden", "true");
  entry.tile.append(ghost);
  const frames = reducedMotion.matches
    ? [{opacity: 1}, {opacity: 0}]
    : [{opacity: 1, transform: "scale(1)"}, {opacity: 0, transform: "scale(0.85)"}];
  settle(ghost.animate(frames, {duration: 180, delay, easing: EASE_OUT, fill: "forwards"}), () => ghost.remove());
}

// Animate the board from `before` (a piece map) to the position currently in `view`.
function animateMove(before, uci, {slides = true, duration = 220, easing = EASE_OUT} = {}) {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const moves = [[from, to]];
  if (before[from]?.toLowerCase() === "k" && Math.abs(files.indexOf(from[0]) - files.indexOf(to[0])) === 2) {
    const rank = from[1];
    moves.push(to[0] === "g" ? ["h" + rank, "f" + rank] : ["a" + rank, "d" + rank]);
  }
  const origins = new Set(moves.map(([start]) => start));
  for (const [name, symbol] of Object.entries(before)) {
    if (!origins.has(name) && view.pieces[name] !== symbol) fadeOut(name, symbol, slides ? duration * 0.45 : 0);
  }
  if (!slides) return Promise.resolve();
  return Promise.all(moves.map(([start, end]) => slide(start, end, duration, easing)));
}

function enterPieces() {
  if (reducedMotion.matches) return;
  for (const {piece, row} of squares) {
    if (!piece.textContent) continue;
    // Pieces settle from the edges toward the middle; delays are short so play is never blocked.
    const distance = Math.min(row, 7 - row);
    piece.animate([{opacity: 0, transform: "translateY(-6px) scale(0.96)"}, {opacity: 1, transform: "none"}],
      {duration: 320, delay: distance * 30 + Math.random() * 30, easing: EASE_OUT, fill: "backwards"});
  }
}

function reveal(element) {
  if (reducedMotion.matches) {
    element.animate([{opacity: 0.4}, {opacity: 1}], {duration: 200, easing: "ease"});
  } else {
    element.animate([{opacity: 0, filter: "blur(4px)", transform: "translateY(4px)"},
      {opacity: 1, filter: "blur(0)", transform: "none"}], {duration: 260, easing: EASE_OUT});
  }
}

/* ---------- Panel ---------- */

function renderMoves(history, previousLength) {
  const rows = [];
  for (let index = 0; index < history.length; index += 2) {
    const white = history[index];
    const black = history[index + 1];
    const row = document.createElement("tr");
    for (const text of [white.number, white.san, black?.san ?? ""]) row.insertCell().textContent = text;
    rows.push(row);
  }
  ui.moves.replaceChildren(...rows);
  ui["move-scroll"].hidden = rows.length === 0;
  ui["empty-moves"].hidden = rows.length > 0;
  if (history.length) {
    const index = history.length - 1;
    const cell = rows[Math.floor(index / 2)].cells[1 + index % 2];
    cell.classList.add("latest");
    if (history.length === previousLength + 1) {
      cell.animate([{opacity: 0, transform: "translateY(3px)"}, {opacity: 1, transform: "none"}],
        {duration: 200, easing: EASE_OUT});
    }
  }
  ui["move-scroll"].scrollTop = ui["move-scroll"].scrollHeight;
}

function recordTiming(ms) {
  timings.push(ms);
  gameTimings.push(ms);
  const average = timings.reduce((sum, value) => sum + value, 0) / timings.length;
  ui["speed-last"].textContent = formatMs(ms);
  ui["speed-avg"].textContent = formatMs(average) + " ms";
  ui["speed-min"].textContent = formatMs(Math.min(...timings)) + " ms";
  ui["speed-count"].textContent = timings.length.toLocaleString();
  ui["reply-chip-value"].textContent = formatMs(ms) + " ms";
  ui["reply-chip"].hidden = false;
  const times = Math.round(BLINK_MS / ms);
  ui["speed-sub"].textContent = times >= 2
    ? `Last reply took ${formatMs(ms)} ms, about ${times.toLocaleString()}× quicker than a blink.`
    : `Last reply took ${formatMs(ms)} ms.`;
  reveal(ui["speed-last"]);
  reveal(ui["reply-chip"]);
  drawTrend();
}

function drawTrend() {
  const recent = timings.slice(-24);
  ui.trend.toggleAttribute("hidden", recent.length < 2); // SVG elements have no `hidden` property
  if (recent.length < 2) return;
  const low = Math.min(...recent);
  const high = Math.max(...recent);
  const span = high - low || 1;
  const points = recent.map((value, index) => {
    const x = (index / (recent.length - 1)) * 100;
    const y = 29 - ((value - low) / span) * 26;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  ui["trend-line"].setAttribute("d", "M" + points.join("L"));
  ui["trend-area"].setAttribute("d", "M" + points.join("L") + "L100,32L0,32Z");
}

function updateStatus() {
  const controlsLocked = loading || !game;
  ui.board.setAttribute("aria-busy", String(loading || pacing));
  ui.white.disabled = controlsLocked;
  ui.black.disabled = controlsLocked;
  ui.restart.disabled = controlsLocked;
  ui.undo.disabled = controlsLocked || !game.history.some(move => move.side === game.side);
  ui.opponent.classList.toggle("is-moving", pacing);

  let text;
  let tone = "go";
  if (!game) {
    text = loading ? "Loading PlyFormer…" : "Game unavailable";
    tone = "wait";
  } else if (pacing) {
    text = "PlyFormer is moving…";
    tone = "wait";
  } else if (game.outcome) {
    const {winner, reason} = game.outcome;
    const result = winner === null ? "Draw" : winner === game.side ? "You win" : "PlyFormer wins";
    text = `${result} · ${reason}`;
    tone = "done";
  } else if (loading) {
    return;
  } else {
    text = game.check ? "Your turn · check" : "Your turn";
  }
  ui.status.textContent = text;
  ui.turn.dataset.tone = tone;
}

function showResult() {
  const {winner, reason} = game.outcome;
  ui["result-kicker"].textContent = reason.charAt(0).toUpperCase() + reason.slice(1);
  ui["result-title"].textContent = winner === null ? "Draw" : winner === game.side ? "You win" : "PlyFormer wins";
  const fullMoves = Math.ceil(game.history.length / 2);
  ui["result-moves"].textContent = String(fullMoves);
  if (gameTimings.length) {
    const average = gameTimings.reduce((sum, value) => sum + value, 0) / gameTimings.length;
    ui["result-avg"].textContent = formatMs(average) + " ms";
    ui["result-best"].textContent = formatMs(Math.min(...gameTimings)) + " ms";
    const blinks = Math.round(BLINK_MS / average);
    ui["result-note"].textContent = blinks >= 2 ? `On average, PlyFormer answered ${blinks}× faster than a blink.` : "";
  } else {
    ui["result-avg"].textContent = "—";
    ui["result-best"].textContent = "—";
    ui["result-note"].textContent = "";
  }
  ui.result.hidden = false;
  ui["result-new"].focus({preventScroll: true});
}

function hideResult() {
  ui.result.hidden = true;
}

/* ---------- Game flow ---------- */

function clearDrop() {
  const cleanup = dropCleanup;
  dropCleanup = null;
  cleanup?.();
}

function show(position, history, previousLength) {
  view = position;
  renderMoves(history, previousLength);
  renderBoard();
}

async function request(side, history = [], move = null, {focus = null, how = "click"} = {}) {
  if (loading) return;
  const id = ++token;
  loading = true;
  pacing = false;
  selected = null;
  ui.error.hidden = true;
  hideResult();
  updateStatus();
  if (view) renderBoard();

  let result;
  try {
    const response = await fetch("/api/game", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({side, history: history.map(item => item.uci), move}),
    });
    result = await response.json();
    if (!response.ok) throw new Error(result.error);
  } catch (failure) {
    ui.error.textContent = failure instanceof TypeError ? "The local server could not be reached." : failure.message;
    ui.error.hidden = false;
    loading = false;
    clearDrop();
    updateStatus();
    if (view) renderBoard();
    return;
  }

  loading = false;
  const before = view;
  const previousLength = before ? (game?.history.length ?? 0) : 0;
  const fresh = !move;
  const newGame = fresh && history.length === 0;
  if (newGame) gameTimings = [];
  game = result;
  if (boardSide !== result.side) {
    boardSide = result.side;
    focusSquare = result.side === "white" ? "e2" : "e7";
    makeBoard(result.side);
  } else if (focus) {
    focusSquare = focus;
  }
  renderPlayers();

  const reply = result.reply;
  if (reply) recordTiming(reply.ms);
  else if (!("reply" in result)) {
    // A server started before reply timing existed answers without this field.
    ui["speed-sub"].textContent = "This server is running older code. Restart it with “plyformer.py serve” to time replies.";
  }

  // Stage one: your move lands (or the opening position appears) without the model's reply yet.
  const userMotion = {slides: how === "click", duration: 200, easing: EASE_OUT};
  const stageOne = reply
    ? {pieces: reply.before.pieces, check: reply.before.check, last: move}
    : {pieces: result.pieces, check: result.check, last: result.history.at(-1)?.uci ?? null};
  show(stageOne, reply ? result.history.slice(0, -1) : result.history, previousLength);
  clearDrop();
  let landed = Promise.resolve();
  if (move && before && how !== "keyboard") landed = animateMove(before.pieces, move, userMotion);
  else if (newGame) enterPieces();
  if (move && focus && how === "keyboard") square(focus)?.tile.focus();

  if (reply) {
    pacing = true;
    updateStatus();
    renderBoard();
    const pause = pace === "natural" ? 650 + Math.random() * 350 : 0;
    await Promise.all([landed, wait(pause)]);
    if (id !== token) return;
    pacing = false;

    // Stage two: the model's move, which it chose a few milliseconds after yours arrived.
    show({pieces: result.pieces, check: result.check, last: reply.uci}, result.history, result.history.length - 1);
    landed = animateMove(reply.before.pieces, reply.uci, {duration: 280, easing: EASE_IN_OUT});
  }

  updateStatus();
  if (game.outcome) {
    await Promise.all([landed, wait(250)]);
    if (id === token) showResult();
  }
}

function renderPlayers() {
  ui["your-side"].textContent = sideName(game.side);
  ui["opponent-side"].textContent = sideName(other(game.side));
  ui["you-swatch"].classList.toggle("is-black", game.side === "black");
  ui["opponent-swatch"].classList.toggle("is-black", game.side === "white");
  ui.white.setAttribute("aria-pressed", String(game.side === "white"));
  ui.black.setAttribute("aria-pressed", String(game.side === "black"));
}

function choose(name, how) {
  if (!interactive()) return;
  const matches = game.legal.filter(move => move.slice(0, 4) === selected + name);
  if (matches.length > 1) {
    ui["promotion-options"].replaceChildren(...matches.map(move => {
      const kind = move[4];
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", pieces[kind][1]);
      button.textContent = textSymbol(kind);
      button.addEventListener("click", () => {
        ui.promotion.close();
        request(game.side, game.history, move, {focus: name, how});
      });
      return button;
    }));
    ui.promotion.showModal();
  } else if (matches.length === 1) {
    request(game.side, game.history, matches[0], {focus: name, how});
  } else {
    const canSelect = game.legal.some(move => move.startsWith(name));
    selected = canSelect && selected !== name ? name : null;
    renderBoard();
  }
}

/* ---------- Drag and drop ---------- */

function squareAt(x, y) {
  return document.elementFromPoint(x, y)?.closest?.(".square")?.dataset.square ?? null;
}

function startDrag(event, name) {
  if (event.button !== 0 || !event.isPrimary || drag || !interactive()) return;
  if (!game.legal.some(move => move.startsWith(name))) return;
  const entry = square(name);
  drag = {from: name, entry, pointerId: event.pointerId, x: event.clientX, y: event.clientY, ghost: null, over: null};
  entry.tile.setPointerCapture(event.pointerId);
}

function placeGhost(x, y) {
  const {ghost, half} = drag;
  ghost.style.transform = `translate(${x - half.x}px, ${y - half.y}px) scale(1.08)`;
}

function moveDrag(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.ghost) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
    const {piece, tile} = drag.entry;
    const ghost = piece.cloneNode(true);
    ghost.className = piece.className + " drag-piece";
    ghost.style.fontSize = getComputedStyle(piece).fontSize;
    document.body.append(ghost);
    const rect = ghost.getBoundingClientRect();
    drag.ghost = ghost;
    drag.half = {x: rect.width / 2, y: rect.height / 2};
    tile.classList.add("dragging");
    selected = drag.from;
    renderBoard();
  }
  placeGhost(event.clientX, event.clientY);
  const over = squareAt(event.clientX, event.clientY);
  if (over !== drag.over) {
    if (drag.over) square(drag.over)?.tile.classList.remove("drop-target");
    const legal = over && game.legal.some(move => move.slice(0, 4) === drag.from + over);
    drag.over = legal ? over : null;
    if (drag.over) square(drag.over).tile.classList.add("drop-target");
  }
}

function endDrag(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const current = drag;
  drag = null;
  if (!current.ghost) return; // A plain press: the click handler takes it from here.
  suppressClick = event.type === "pointerup";
  requestAnimationFrame(() => { suppressClick = false; });
  if (current.over) square(current.over)?.tile.classList.remove("drop-target");
  const target = event.type === "pointerup" ? squareAt(event.clientX, event.clientY) : null;
  const legal = target && game.legal.some(move => move.slice(0, 4) === current.from + target);
  const restore = () => {
    current.ghost.remove();
    current.entry.tile.classList.remove("dragging");
  };
  if (legal) {
    const single = game.legal.filter(move => move.slice(0, 4) === current.from + target).length === 1;
    if (single) {
      // Settle the dragged copy onto the target square and keep it there until the server answers.
      const rect = square(target).tile.getBoundingClientRect();
      const x = rect.left + rect.width / 2 - current.half.x;
      const y = rect.top + rect.height / 2 - current.half.y;
      const snapped = settle(current.ghost.animate(
        [{transform: current.ghost.style.transform}, {transform: `translate(${x}px, ${y}px)`}],
        {duration: reducedMotion.matches ? 0 : 120, easing: EASE_OUT, fill: "forwards"}));
      dropCleanup = () => snapped.then(restore);
    } else {
      restore();
    }
    selected = current.from;
    choose(target, "drag");
    return;
  }
  // Not a legal square: glide back to where it came from, quickly.
  const home = current.entry.tile.getBoundingClientRect();
  const x = home.left + home.width / 2 - current.half.x;
  const y = home.top + home.height / 2 - current.half.y;
  const back = current.ghost.animate([{transform: current.ghost.style.transform}, {transform: `translate(${x}px, ${y}px)`}],
    {duration: reducedMotion.matches ? 0 : 200, easing: EASE_OUT, fill: "forwards"});
  settle(back, restore);
}

ui.board.addEventListener("pointermove", moveDrag);
ui.board.addEventListener("pointerup", endDrag);
ui.board.addEventListener("pointercancel", endDrag);

/* ---------- Controls ---------- */

for (const side of ["white", "black"]) {
  ui[side].addEventListener("click", () => {
    if (game?.side !== side) request(side);
  });
}
ui.restart.addEventListener("click", () => request(game?.side ?? "white"));
ui["result-new"].addEventListener("click", () => request(game?.side ?? "white"));
ui["result-review"].addEventListener("click", () => {
  hideResult();
  square(focusSquare)?.tile.focus({preventScroll: true});
});
ui.undo.addEventListener("click", () => {
  const last = game.history.findLastIndex(move => move.side === game.side);
  if (last >= 0) request(game.side, game.history.slice(0, last), null);
});
ui["pace-natural"].addEventListener("click", () => setPace("natural"));
ui["pace-instant"].addEventListener("click", () => setPace("instant"));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !ui.result.hidden) hideResult();
});

setPace(pace);
request("white");
