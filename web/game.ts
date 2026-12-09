/* ---------- Types ---------- */

type Side = "white" | "black";
type PieceType = "p" | "n" | "b" | "r" | "q" | "k";
type PieceMap = Record<string, string>;
type Pace = "natural" | "instant";
type InputMethod = "click" | "keyboard" | "drag";

interface Position {
  pieces: PieceMap;
  check: string | null;
}

interface View extends Position {
  last: string | null;
}

interface HistoryItem {
  uci: string;
  san: string;
  number: number;
  side: Side;
}

interface Outcome {
  winner: Side | null;
  reason: string;
}

interface Reply {
  uci: string;
  ms: number;
  before: Position;
}

interface GameState extends Position {
  side: Side;
  turn: Side;
  history: HistoryItem[];
  legal: string[];
  reply?: Reply | null;  // Missing when the server predates reply timing
  outcome: Outcome | null;
}

interface Square {
  name: string;
  tile: HTMLButtonElement;
  piece: HTMLSpanElement;
  row: number;
}

interface Drag {
  from: string;
  entry: Square;
  pointerId: number;
  x: number;
  y: number;
  ghost: HTMLElement | null;
  half: {x: number; y: number};
  over: string | null;
}

interface MotionOptions {
  slides?: boolean;
  duration?: number;
  easing?: string;
}

/* ---------- Elements ---------- */

const byId = <T extends Element>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id} in index.html`);
  return element as unknown as T;
};

const ui = {
  board: byId<HTMLDivElement>("board"),
  status: byId<HTMLSpanElement>("status"),
  turn: byId<HTMLDivElement>("turn"),
  error: byId<HTMLParagraphElement>("error"),
  opponent: byId<HTMLDivElement>("opponent"),
  opponentSide: byId<HTMLSpanElement>("opponent-side"),
  yourSide: byId<HTMLSpanElement>("your-side"),
  opponentSwatch: byId<HTMLSpanElement>("opponent-swatch"),
  youSwatch: byId<HTMLSpanElement>("you-swatch"),
  white: byId<HTMLButtonElement>("white"),
  black: byId<HTMLButtonElement>("black"),
  restart: byId<HTMLButtonElement>("restart"),
  undo: byId<HTMLButtonElement>("undo"),
  moves: byId<HTMLTableSectionElement>("moves"),
  moveScroll: byId<HTMLDivElement>("move-scroll"),
  emptyMoves: byId<HTMLParagraphElement>("empty-moves"),
  promotion: byId<HTMLDialogElement>("promotion"),
  promotionOptions: byId<HTMLDivElement>("promotion-options"),
  replyChip: byId<HTMLSpanElement>("reply-chip"),
  replyChipValue: byId<HTMLSpanElement>("reply-chip-value"),
  speedLast: byId<HTMLSpanElement>("speed-last"),
  speedSub: byId<HTMLParagraphElement>("speed-sub"),
  trend: byId<SVGSVGElement>("trend"),
  trendLine: byId<SVGPathElement>("trend-line"),
  trendArea: byId<SVGPathElement>("trend-area"),
  speedAvg: byId<HTMLElement>("speed-avg"),
  speedMin: byId<HTMLElement>("speed-min"),
  speedCount: byId<HTMLElement>("speed-count"),
  paceNatural: byId<HTMLButtonElement>("pace-natural"),
  paceInstant: byId<HTMLButtonElement>("pace-instant"),
  result: byId<HTMLDivElement>("result"),
  resultKicker: byId<HTMLParagraphElement>("result-kicker"),
  resultTitle: byId<HTMLHeadingElement>("result-title"),
  resultNote: byId<HTMLParagraphElement>("result-note"),
  resultReview: byId<HTMLButtonElement>("result-review"),
  resultNew: byId<HTMLButtonElement>("result-new"),
  resultMoves: byId<HTMLElement>("result-moves"),
  resultAvg: byId<HTMLElement>("result-avg"),
  resultBest: byId<HTMLElement>("result-best"),
};

const files = "abcdefgh";
const pieces: Record<PieceType, [symbol: string, name: string]> = {p: ["♟", "pawn"], n: ["♞", "knight"],
  b: ["♝", "bishop"], r: ["♜", "rook"], q: ["♛", "queen"], k: ["♚", "king"]};
const other = (side: Side): Side => side === "white" ? "black" : "white";
const sideName = (side: Side): string => side === "white" ? "White" : "Black";
const pieceType = (symbol: string): PieceType => symbol.toLowerCase() as PieceType;
const textSymbol = (type: PieceType): string => pieces[type][0] + "︎";
const isWhite = (symbol: string): boolean => symbol === symbol.toUpperCase();

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
const BLINK_MS = 300;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

let game: GameState | null = null;  // Latest state from the server
let view: View | null = null;       // What the board shows right now (may lag `game` while a reply is paced)
let loading = false;                // A request is in flight
let pacing = false;                 // The reply is known but held back so the player can follow it
let token = 0;                      // Bumped by every request, so a stale pause never reveals an old reply
let selected: string | null = null;
let focusSquare = "e2";
let boardSide: Side | null = null;
let squares: Square[] = [];
let drag: Drag | null = null;
let suppressClick = false;
let dropCleanup: (() => void) | null = null;  // Removes the dragged copy once the real piece is drawn on its new square
let pace: Pace = readPace();
const timings: number[] = [];
let gameTimings: number[] = [];

function readPace(): Pace {
  try {
    return localStorage.getItem("plyformer-pace") === "instant" ? "instant" : "natural";
  } catch {
    return "natural";
  }
}

function setPace(value: Pace): void {
  pace = value;
  try { localStorage.setItem("plyformer-pace", value); } catch { /* storage unavailable */ }
  ui.paceNatural.setAttribute("aria-pressed", String(value === "natural"));
  ui.paceInstant.setAttribute("aria-pressed", String(value === "instant"));
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const square = (name: string): Square | undefined => squares.find(entry => entry.name === name);
const interactive = (): boolean => !!game && !loading && !pacing && !game.outcome;

function pieceLabel(symbol: string): string {
  return (isWhite(symbol) ? "White " : "Black ") + pieces[pieceType(symbol)][1];
}

function formatMs(ms: number): string {
  const digits = ms < 10 ? 2 : ms < 100 ? 1 : 0;
  return ms.toFixed(digits);
}

/* ---------- Board ---------- */

const ARROWS: Record<string, [number, number]> = {ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1]};

function makeBoard(side: Side): void {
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
      const labels: [boolean, string, string][] = [[col === 0, "rank", String(rank)], [row === 7, "file", file]];
      for (const [show, kind, value] of labels) {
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
        const [dx, dy] = ARROWS[event.key] ?? [0, 0];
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

function updateTabStops(): void {
  for (const entry of squares) entry.tile.tabIndex = entry.name === focusSquare ? 0 : -1;
}

function renderBoard(): void {
  if (!view) return;
  const legal = interactive() && game ? game.legal : [];
  const destinations = new Set(legal.filter(move => move.slice(0, 2) === selected).map(move => move.slice(2, 4)));
  const movable = new Set(legal.map(move => move.slice(0, 2)));
  const {last, check} = view;
  for (const {name, tile, piece} of squares) {
    const symbol = view.pieces[name];
    const isSelected = selected === name;
    const target = destinations.has(name);
    tile.classList.toggle("selected", isSelected);
    tile.classList.toggle("movable", movable.has(name));
    tile.classList.toggle("last", !!last && (name === last.slice(0, 2) || name === last.slice(2, 4)));
    tile.classList.toggle("checked", name === check);
    tile.classList.toggle("legal", target && !symbol);
    tile.classList.toggle("capture", target && !!symbol);
    tile.setAttribute("aria-label", [name, symbol ? pieceLabel(symbol) : "empty", target ? "legal destination" : "",
      name === check ? "in check" : ""].filter(Boolean).join(", "));
    tile.setAttribute("aria-pressed", String(isSelected));
    piece.textContent = symbol ? textSymbol(pieceType(symbol)) : "";
    piece.classList.toggle("white", !!symbol && isWhite(symbol));
  }
  updateTabStops();
}

/* ---------- Motion ---------- */

function settle(animation: Animation, done?: () => void): Promise<void> {
  return new Promise(resolve => {
    const finish = () => {
      done?.();
      resolve();
    };
    animation.onfinish = finish;
    animation.oncancel = finish;
  });
}

function slide(from: string, to: string, duration: number, easing: string): Promise<void> {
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

function fadeOut(name: string, symbol: string, delay: number): void {
  const entry = square(name);
  if (!entry) return;
  const ghost = document.createElement("span");
  ghost.className = "piece ghost" + (isWhite(symbol) ? " white" : "");
  ghost.textContent = textSymbol(pieceType(symbol));
  ghost.setAttribute("aria-hidden", "true");
  entry.tile.append(ghost);
  const frames: Keyframe[] = reducedMotion.matches
    ? [{opacity: 1}, {opacity: 0}]
    : [{opacity: 1, transform: "scale(1)"}, {opacity: 0, transform: "scale(0.85)"}];
  void settle(ghost.animate(frames, {duration: 180, delay, easing: EASE_OUT, fill: "forwards"}), () => ghost.remove());
}

// Animate the board from `before` (a piece map) to the position currently in `view`.
function animateMove(before: PieceMap, uci: string,
  {slides = true, duration = 220, easing = EASE_OUT}: MotionOptions = {}): Promise<unknown> {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const moves: [string, string][] = [[from, to]];
  if (before[from]?.toLowerCase() === "k" && Math.abs(files.indexOf(from[0]) - files.indexOf(to[0])) === 2) {
    const rank = from[1];
    moves.push(to[0] === "g" ? ["h" + rank, "f" + rank] : ["a" + rank, "d" + rank]);
  }
  const origins = new Set(moves.map(([start]) => start));
  for (const [name, symbol] of Object.entries(before)) {
    if (!origins.has(name) && view?.pieces[name] !== symbol) fadeOut(name, symbol, slides ? duration * 0.45 : 0);
  }
  if (!slides) return Promise.resolve();
  return Promise.all(moves.map(([start, end]) => slide(start, end, duration, easing)));
}

function enterPieces(): void {
  if (reducedMotion.matches) return;
  for (const {piece, row} of squares) {
    if (!piece.textContent) continue;
    // Pieces settle from the edges toward the middle; delays are short so play is never blocked.
    const distance = Math.min(row, 7 - row);
    piece.animate([{opacity: 0, transform: "translateY(-6px) scale(0.96)"}, {opacity: 1, transform: "none"}],
      {duration: 320, delay: distance * 30 + Math.random() * 30, easing: EASE_OUT, fill: "backwards"});
  }
}

function reveal(element: HTMLElement): void {
  if (reducedMotion.matches) {
    element.animate([{opacity: 0.4}, {opacity: 1}], {duration: 200, easing: "ease"});
  } else {
    element.animate([{opacity: 0, filter: "blur(4px)", transform: "translateY(4px)"},
      {opacity: 1, filter: "blur(0)", transform: "none"}], {duration: 260, easing: EASE_OUT});
  }
}

/* ---------- Panel ---------- */

function renderMoves(history: HistoryItem[], previousLength: number): void {
  const rows: HTMLTableRowElement[] = [];
  for (let index = 0; index < history.length; index += 2) {
    const white = history[index];
    const black: HistoryItem | undefined = history[index + 1];
    const row = document.createElement("tr");
    for (const text of [String(white.number), white.san, black?.san ?? ""]) row.insertCell().textContent = text;
    rows.push(row);
  }
  ui.moves.replaceChildren(...rows);
  ui.moveScroll.hidden = rows.length === 0;
  ui.emptyMoves.hidden = rows.length > 0;
  if (history.length) {
    const index = history.length - 1;
    const cell = rows[Math.floor(index / 2)].cells[1 + index % 2];
    cell.classList.add("latest");
    if (history.length === previousLength + 1) {
      cell.animate([{opacity: 0, transform: "translateY(3px)"}, {opacity: 1, transform: "none"}],
        {duration: 200, easing: EASE_OUT});
    }
  }
  ui.moveScroll.scrollTop = ui.moveScroll.scrollHeight;
}

function recordTiming(ms: number): void {
  timings.push(ms);
  gameTimings.push(ms);
  const average = timings.reduce((sum, value) => sum + value, 0) / timings.length;
  ui.speedLast.textContent = formatMs(ms);
  ui.speedAvg.textContent = formatMs(average) + " ms";
  ui.speedMin.textContent = formatMs(Math.min(...timings)) + " ms";
  ui.speedCount.textContent = timings.length.toLocaleString();
  ui.replyChipValue.textContent = formatMs(ms) + " ms";
  ui.replyChip.hidden = false;
  const times = Math.round(BLINK_MS / ms);
  ui.speedSub.textContent = times >= 2
    ? `Last reply took ${formatMs(ms)} ms, about ${times.toLocaleString()}× quicker than a blink.`
    : `Last reply took ${formatMs(ms)} ms.`;
  reveal(ui.speedLast);
  reveal(ui.replyChip);
  drawTrend();
}

function drawTrend(): void {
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
  ui.trendLine.setAttribute("d", "M" + points.join("L"));
  ui.trendArea.setAttribute("d", "M" + points.join("L") + "L100,32L0,32Z");
}

function resultTitle(state: GameState, outcome: Outcome): string {
  return outcome.winner === null ? "Draw" : outcome.winner === state.side ? "You win" : "PlyFormer wins";
}

function updateStatus(): void {
  const controlsLocked = loading || !game;
  ui.board.setAttribute("aria-busy", String(loading || pacing));
  ui.white.disabled = controlsLocked;
  ui.black.disabled = controlsLocked;
  ui.restart.disabled = controlsLocked;
  ui.undo.disabled = controlsLocked || !game?.history.some(move => move.side === game?.side);
  ui.opponent.classList.toggle("is-moving", pacing);

  let text: string;
  let tone = "go";
  if (!game) {
    text = loading ? "Loading PlyFormer…" : "Game unavailable";
    tone = "wait";
  } else if (pacing) {
    text = "PlyFormer is moving…";
    tone = "wait";
  } else if (game.outcome) {
    text = `${resultTitle(game, game.outcome)} · ${game.outcome.reason}`;
    tone = "done";
  } else if (loading) {
    return;
  } else {
    text = game.check ? "Your turn · check" : "Your turn";
  }
  ui.status.textContent = text;
  ui.turn.dataset.tone = tone;
}

function showResult(): void {
  if (!game?.outcome) return;
  const {reason} = game.outcome;
  ui.resultKicker.textContent = reason.charAt(0).toUpperCase() + reason.slice(1);
  ui.resultTitle.textContent = resultTitle(game, game.outcome);
  const fullMoves = Math.ceil(game.history.length / 2);
  ui.resultMoves.textContent = String(fullMoves);
  if (gameTimings.length) {
    const average = gameTimings.reduce((sum, value) => sum + value, 0) / gameTimings.length;
    ui.resultAvg.textContent = formatMs(average) + " ms";
    ui.resultBest.textContent = formatMs(Math.min(...gameTimings)) + " ms";
    const blinks = Math.round(BLINK_MS / average);
    ui.resultNote.textContent = blinks >= 2 ? `On average, PlyFormer answered ${blinks}× faster than a blink.` : "";
  } else {
    ui.resultAvg.textContent = "—";
    ui.resultBest.textContent = "—";
    ui.resultNote.textContent = "";
  }
  ui.result.hidden = false;
  ui.resultNew.focus({preventScroll: true});
}

function hideResult(): void {
  ui.result.hidden = true;
}

/* ---------- Game flow ---------- */

function clearDrop(): void {
  const cleanup = dropCleanup;
  dropCleanup = null;
  cleanup?.();
}

function show(position: View, history: HistoryItem[], previousLength: number): void {
  view = position;
  renderMoves(history, previousLength);
  renderBoard();
}

interface RequestOptions {
  focus?: string | null;
  how?: InputMethod;
}

async function request(side: Side, history: HistoryItem[] = [], move: string | null = null,
  {focus = null, how = "click"}: RequestOptions = {}): Promise<void> {
  if (loading) return;
  const id = ++token;
  loading = true;
  pacing = false;
  selected = null;
  ui.error.hidden = true;
  hideResult();
  updateStatus();
  if (view) renderBoard();

  let result: GameState;
  try {
    const response = await fetch("/api/game", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({side, history: history.map(item => item.uci), move}),
    });
    const body: unknown = await response.json();
    if (!response.ok) throw new Error((body as {error?: string}).error);
    result = body as GameState;
  } catch (failure) {
    ui.error.textContent = failure instanceof TypeError ? "The local server could not be reached."
      : failure instanceof Error ? failure.message : String(failure);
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
  renderPlayers(result);

  const reply = result.reply;
  if (reply) recordTiming(reply.ms);
  else if (!("reply" in result)) {
    // A server started before reply timing existed answers without this field.
    ui.speedSub.textContent = "This server is running older code. Restart it with “plyformer.py serve” to time replies.";
  }

  // Stage one: your move lands (or the opening position appears) without the model's reply yet.
  const userMotion: MotionOptions = {slides: how === "click", duration: 200, easing: EASE_OUT};
  const stageOne: View = reply
    ? {pieces: reply.before.pieces, check: reply.before.check, last: move}
    : {pieces: result.pieces, check: result.check, last: result.history.at(-1)?.uci ?? null};
  show(stageOne, reply ? result.history.slice(0, -1) : result.history, previousLength);
  clearDrop();
  let landed: Promise<unknown> = Promise.resolve();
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
  if (result.outcome) {
    await Promise.all([landed, wait(250)]);
    if (id === token) showResult();
  }
}

function renderPlayers(state: GameState): void {
  ui.yourSide.textContent = sideName(state.side);
  ui.opponentSide.textContent = sideName(other(state.side));
  ui.youSwatch.classList.toggle("is-black", state.side === "black");
  ui.opponentSwatch.classList.toggle("is-black", state.side === "white");
  ui.white.setAttribute("aria-pressed", String(state.side === "white"));
  ui.black.setAttribute("aria-pressed", String(state.side === "black"));
}

function choose(name: string, how: InputMethod): void {
  if (!interactive() || !game) return;
  const state = game;
  const matches = state.legal.filter(move => move.slice(0, 4) === selected + name);
  if (matches.length > 1) {
    ui.promotionOptions.replaceChildren(...matches.map(move => {
      const kind = move[4] as PieceType;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", pieces[kind][1]);
      button.textContent = textSymbol(kind);
      button.addEventListener("click", () => {
        ui.promotion.close();
        void request(state.side, state.history, move, {focus: name, how});
      });
      return button;
    }));
    ui.promotion.showModal();
  } else if (matches.length === 1) {
    void request(state.side, state.history, matches[0], {focus: name, how});
  } else {
    const canSelect = state.legal.some(move => move.startsWith(name));
    selected = canSelect && selected !== name ? name : null;
    renderBoard();
  }
}

/* ---------- Drag and drop ---------- */

function squareAt(x: number, y: number): string | null {
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>(".square");
  return element?.dataset.square ?? null;
}

function startDrag(event: PointerEvent, name: string): void {
  if (event.button !== 0 || !event.isPrimary || drag || !interactive() || !game) return;
  if (!game.legal.some(move => move.startsWith(name))) return;
  const entry = square(name);
  if (!entry) return;
  drag = {from: name, entry, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
    ghost: null, half: {x: 0, y: 0}, over: null};
  entry.tile.setPointerCapture(event.pointerId);
}

function placeGhost(ghost: HTMLElement, half: Drag["half"], x: number, y: number): void {
  ghost.style.transform = `translate(${x - half.x}px, ${y - half.y}px) scale(1.08)`;
}

function moveDrag(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const current = drag;
  if (!current.ghost) {
    if (Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) return;
    const {piece, tile} = current.entry;
    const ghost = piece.cloneNode(true) as HTMLElement;
    ghost.className = piece.className + " drag-piece";
    ghost.style.fontSize = getComputedStyle(piece).fontSize;
    document.body.append(ghost);
    const rect = ghost.getBoundingClientRect();
    current.ghost = ghost;
    current.half = {x: rect.width / 2, y: rect.height / 2};
    tile.classList.add("dragging");
    selected = current.from;
    renderBoard();
  }
  placeGhost(current.ghost, current.half, event.clientX, event.clientY);
  const over = squareAt(event.clientX, event.clientY);
  if (over !== current.over) {
    if (current.over) square(current.over)?.tile.classList.remove("drop-target");
    const legal = !!over && !!game?.legal.some(move => move.slice(0, 4) === current.from + over);
    current.over = legal ? over : null;
    if (current.over) square(current.over)?.tile.classList.add("drop-target");
  }
}

function endDrag(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const current = drag;
  drag = null;
  const ghost = current.ghost;
  if (!ghost) return; // A plain press: the click handler takes it from here.
  suppressClick = event.type === "pointerup";
  requestAnimationFrame(() => { suppressClick = false; });
  if (current.over) square(current.over)?.tile.classList.remove("drop-target");
  const target = event.type === "pointerup" ? squareAt(event.clientX, event.clientY) : null;
  const candidates = target && game ? game.legal.filter(move => move.slice(0, 4) === current.from + target) : [];
  const restore = () => {
    ghost.remove();
    current.entry.tile.classList.remove("dragging");
  };
  const targetSquare = target ? square(target) : undefined;
  if (target && targetSquare && candidates.length) {
    if (candidates.length === 1) {
      // Settle the dragged copy onto the target square and keep it there until the server answers.
      const rect = targetSquare.tile.getBoundingClientRect();
      const x = rect.left + rect.width / 2 - current.half.x;
      const y = rect.top + rect.height / 2 - current.half.y;
      const snapped = settle(ghost.animate(
        [{transform: ghost.style.transform}, {transform: `translate(${x}px, ${y}px)`}],
        {duration: reducedMotion.matches ? 0 : 120, easing: EASE_OUT, fill: "forwards"}));
      dropCleanup = () => { void snapped.then(restore); };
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
  const back = ghost.animate([{transform: ghost.style.transform}, {transform: `translate(${x}px, ${y}px)`}],
    {duration: reducedMotion.matches ? 0 : 200, easing: EASE_OUT, fill: "forwards"});
  void settle(back, restore);
}

ui.board.addEventListener("pointermove", moveDrag);
ui.board.addEventListener("pointerup", endDrag);
ui.board.addEventListener("pointercancel", endDrag);

/* ---------- Controls ---------- */

for (const side of ["white", "black"] as const) {
  ui[side].addEventListener("click", () => {
    if (game?.side !== side) void request(side);
  });
}
ui.restart.addEventListener("click", () => void request(game?.side ?? "white"));
ui.resultNew.addEventListener("click", () => void request(game?.side ?? "white"));
ui.resultReview.addEventListener("click", () => {
  hideResult();
  square(focusSquare)?.tile.focus({preventScroll: true});
});
ui.undo.addEventListener("click", () => {
  if (!game) return;
  const state = game;
  const last = state.history.findLastIndex(move => move.side === state.side);
  if (last >= 0) void request(state.side, state.history.slice(0, last), null);
});
ui.paceNatural.addEventListener("click", () => setPace("natural"));
ui.paceInstant.addEventListener("click", () => setPace("instant"));
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !ui.result.hidden) hideResult();
});

setPace(pace);
void request("white");
