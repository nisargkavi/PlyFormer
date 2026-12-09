from functools import partial
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import time
import webbrowser

import chess

WEB = Path(__file__).resolve().with_name("web")
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/game.js": ("game.js", "text/javascript; charset=utf-8"),
    "/game.css": ("game.css", "text/css; charset=utf-8"),
}
MAX_BODY = 32 * 1024


def push(board, move, history):
    if not move:
        raise ValueError("Choose a legal chess move.")
    history.append({
        "uci": move.uci(),
        "san": board.san(move),
        "number": board.fullmove_number,
        "side": "white" if board.turn == chess.WHITE else "black",
    })
    board.push(move)


def position(board):
    return {
        "pieces": {chess.square_name(square): piece.symbol() for square, piece in board.piece_map().items()},
        "check": chess.square_name(board.king(board.turn)) if board.is_check() else None,
    }


def play_turn(player, data):
    if not isinstance(data, dict):
        raise ValueError("Expected a game request.")
    side = data.get("side")
    moves = data.get("history")
    if side not in ("white", "black") or not isinstance(moves, list):
        raise ValueError("Choose a side and supply the move history.")

    human = side == "white"
    board = chess.Board()
    history = []
    for uci in moves:
        if not isinstance(uci, str) or board.is_game_over():
            raise ValueError("The move history is invalid.")
        push(board, board.parse_uci(uci), history)

    uci = data.get("move")
    if uci is not None:
        if not isinstance(uci, str) or board.turn != human or board.is_game_over():
            raise ValueError("There is no human move available.")
        move = board.parse_uci(uci)
        push(board, move, history)

    reply = None
    if board.turn != human and not board.is_game_over():
        before = position(board)
        start = time.perf_counter()
        move = player.predict(board)
        elapsed = time.perf_counter() - start
        push(board, move, history)
        reply = {"uci": move.uci(), "ms": round(elapsed * 1000, 3), "before": before}

    outcome = board.outcome()
    return {
        "side": side,
        "turn": "white" if board.turn == chess.WHITE else "black",
        **position(board),
        "history": history,
        "legal": [] if outcome else [move.uci() for move in board.legal_moves],
        "reply": reply,
        "outcome": None if outcome is None else {
            "winner": None if outcome.winner is None else "white" if outcome.winner else "black",
            "reason": outcome.termination.name.lower().replace("_", " "),
        },
    }


class GameHandler(BaseHTTPRequestHandler):
    timeout = 10

    def __init__(self, *args, player, **kwargs):
        self.player = player
        super().__init__(*args, **kwargs)

    def send_content(self, status, content, mime):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        asset = FILES.get(self.path)
        if asset is None:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        filename, mime = asset
        self.send_content(HTTPStatus.OK, (WEB / filename).read_bytes(), mime)

    def do_POST(self):
        if self.path != "/api/game":
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        if self.headers.get_content_type() != "application/json":
            self.send_error(HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= MAX_BODY:
                raise ValueError("Invalid game request size.")
            data = json.loads(self.rfile.read(length))
            response = play_turn(self.player, data)
            status = HTTPStatus.OK
        except (ValueError, UnicodeError):
            status = HTTPStatus.BAD_REQUEST
            response = {"error": "The server rejected that move or game history."}
        except Exception:
            self.server.handle_error(self.request, self.client_address)
            status = HTTPStatus.INTERNAL_SERVER_ERROR
            response = {"error": "PlyFormer couldn't reply. Try the move again."}
        self.send_content(status, json.dumps(response).encode(), "application/json")


def serve(player, port, open_browser):
    # The first forward pass compiles the MLX graph. Do it before the first game so reply times are representative.
    player.predict(chess.Board())
    handler = partial(GameHandler, player=player)
    with HTTPServer(("127.0.0.1", port), handler) as server:
        url = f"http://127.0.0.1:{server.server_port}"
        print(f"PlyFormer is ready at {url}. Press Ctrl+C to stop.", flush=True)
        if open_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
