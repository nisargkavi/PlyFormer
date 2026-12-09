import argparse
import hashlib
import json
from functools import partial
from pathlib import Path

import chess
import mlx.core as mx
import numpy as np

from model import BoardTransformer, Config

ROOT = Path(__file__).resolve().parent
HOLDOUT_SHA256 = "abb3cd965279cddbf2a7fa6a73a817ae039c216792dc76c230414ba47b87dba3"
CASTLING_SQUARES = (chess.H1, chess.A1, chess.H8, chess.A8)
CASTLING_BITS = np.array([1, 2, 4, 8], dtype=np.int32)
PIECE_VIEW = np.array([np.arange(13), [0, *range(7, 13), *range(1, 7)]], dtype=np.int32)
UNDERPROMOTIONS = (chess.KNIGHT, chess.BISHOP, chess.ROOK)
MOVE_CHANNELS = 73


def encoded_board(board):
    pieces = np.zeros(64, dtype=np.uint8)
    for square, piece in board.piece_map().items():
        pieces[square] = piece.piece_type + (0 if piece.color else 6)
    flags = np.array([
        board.turn,
        board.has_kingside_castling_rights(chess.WHITE), board.has_queenside_castling_rights(chess.WHITE),
        board.has_kingside_castling_rights(chess.BLACK), board.has_queenside_castling_rights(chess.BLACK),
        64 if board.ep_square is None else board.ep_square,
    ], dtype=np.uint8)
    return pieces, flags


def board_from_codes(pieces, flags):
    board = chess.Board(None)
    board.set_piece_map({sq: chess.Piece((int(value) - 1) % 6 + 1, bool(value <= 6))
                         for sq, value in enumerate(pieces) if value})
    board.turn = bool(flags[0])
    board.castling_rights = sum(chess.BB_SQUARES[sq] for sq, right in zip(CASTLING_SQUARES, flags[1:5]) if right)
    board.ep_square = None if flags[5] == 64 else int(flags[5])
    return board


def action_index(move):
    channel = move.to_square
    if move.promotion in UNDERPROMOTIONS:
        file_delta = chess.square_file(move.to_square) - chess.square_file(move.from_square)
        channel = 64 + 3 * UNDERPROMOTIONS.index(move.promotion) + file_delta + 1
    return MOVE_CHANNELS * move.from_square + channel


def orient_inputs(squares, flags, candidates):
    black = flags[:, 0] == 0
    pieces = PIECE_VIEW[black.astype(np.intp)[:, None], squares]
    pieces[black] = pieces[black].reshape(-1, 8, 8)[:, ::-1, :].reshape(-1, 64)
    castling = flags[:, 1:5].copy()
    castling[black] = castling[black][:, [2, 3, 0, 1]]
    ep = np.where(flags[:, 5] == 64, 0, flags[:, 5] % 8 + 1)
    auxiliary = np.column_stack((castling @ CASTLING_BITS, ep)).astype(np.int32)
    starts, destinations = np.divmod(candidates, MOVE_CHANNELS)
    flip = np.where(black, 56, 0)[:, None]
    destinations = np.where(destinations < 64, destinations ^ flip, destinations)
    actions = ((starts ^ flip) * MOVE_CHANNELS + destinations).astype(np.int32)
    return pieces, auxiliary, actions


class Player:
    def __init__(self):
        config = Config(**json.loads((ROOT / "weights/model-config.json").read_text()))
        model = BoardTransformer(config)
        model.load_weights(str(ROOT / "weights/plyformer.safetensors"))
        model.eval()

        @partial(mx.compile, inputs=model.state)
        def select(pieces, aux, legal, valid):
            logits = mx.take_along_axis(model(pieces, aux), legal, axis=1)
            return mx.argmax(mx.where(valid, logits, -mx.inf), axis=1)

        self.select = select

    def indices(self, squares, flags, candidates):
        slots = max(map(len, candidates))
        if any(not legal for legal in candidates):
            raise ValueError("Every position must have a legal move.")
        padded = np.zeros((len(candidates), slots), dtype=np.int32)
        valid = np.zeros_like(padded, dtype=bool)
        for row, choices in enumerate(candidates):
            padded[row, :len(choices)] = choices
            valid[row, :len(choices)] = True
        pieces, aux, actions = orient_inputs(squares, flags, padded)
        return np.asarray(self.select(*(mx.array(array) for array in (pieces, aux, actions, valid))))

    def predict(self, board):
        moves = list(board.legal_moves)
        squares, flags = encoded_board(board)
        choice = self.indices(squares[None], flags[None], [[action_index(move) for move in moves]])
        return moves[int(choice[0])]


def benchmark(player, path):
    if hashlib.sha256(path.read_bytes()).hexdigest() != HOLDOUT_SHA256:
        raise ValueError("Unexpected validation file. Use the saved 10,000-position fixture.")
    with np.load(path, allow_pickle=False) as data:
        squares, flags, labels = (data[key] for key in ("squares", "flags", "stockfish_move"))
    candidates = [[action_index(move) for move in board_from_codes(row, state).legal_moves]
                  for row, state in zip(squares, flags, strict=True)]
    matches = 0
    for start in range(0, len(labels), 512):
        batch = slice(start, start + 512)
        choices = candidates[batch]
        selections = player.indices(squares[batch], flags[batch], choices)
        selected = [moves[int(index)] for moves, index in zip(choices, selections, strict=True)]
        matches += int(np.count_nonzero(selected == labels[batch]))
    return matches, len(labels)


def main():
    parser = argparse.ArgumentParser(description="Run PlyFormer on Apple silicon.")
    commands = parser.add_subparsers(dest="command", required=True)
    predict = commands.add_parser("predict", help="Choose a move for a position.")
    predict.add_argument("--fen", default=chess.STARTING_FEN, help="Standard chess position in FEN.")
    commands.add_parser("benchmark", help="Score the saved 10,000-position validation set.")
    server = commands.add_parser("serve", help="Play against PlyFormer in a local browser.")
    server.add_argument("--port", type=int, default=8765, help="Local port (default: 8765).")
    server.add_argument("--no-browser", action="store_true", help="Print the URL without opening a tab.")
    args = parser.parse_args()
    if args.command == "serve":
        from play import serve

        if not 0 <= args.port <= 65535:
            parser.error("The port must be between 0 and 65535.")
        try:
            serve(Player(), args.port, not args.no_browser)
        except OSError as error:
            parser.error(str(error))
        return

    player = Player()
    if args.command == "predict":
        try:
            board = chess.Board(args.fen)
            if not board.is_valid():
                raise ValueError("The FEN does not describe a valid standard chess position.")
            move = player.predict(board)
        except ValueError as error:
            parser.error(str(error))
        print(f"PlyFormer chooses {board.san(move)} ({move.uci()})")
    else:
        matches, count = benchmark(player, ROOT / "benchmark/validation-10k.npz")
        print(f"Stockfish move agreement: {matches:,}/{count:,} ({matches / count:.2%})")


if __name__ == "__main__":
    main()
