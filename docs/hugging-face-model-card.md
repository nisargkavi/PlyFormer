---
license: mit
library_name: mlx
tags:
- chess
- apple-silicon
- safetensors
---

<div align="center">

<img src="assets/plyformer-logo.svg" width="88" height="88" alt="" />

# PlyFormer

**A 3.66 MB chess transformer trained from scratch on Apple silicon.**

[Source on GitHub](https://github.com/nisargkavi/PlyFormer) · [Play locally](#play-locally) · [Watch the demo](https://github.com/nisargkavi/PlyFormer#head-to-head-demo)

Trained by [Nisarg Kavi](https://nisargkavi.in).

</div>

PlyFormer is my first model-training project. I started it out of curiosity about how a small model learns to play chess. I trained it from scratch to predict Stockfish's next move. One pass over **19,903,423 distinct positions** from the Lichess evaluation export took **45 minutes 30 seconds** on an Apple M5 Pro using MLX. [Lichess evaluation export](https://database.lichess.org/#evals)

| Specification | Value |
| --- | --- |
| Parameters | 913,545 |
| Architecture | 8 transformer layers, width 96, 4 attention heads |
| Input | 64 board-square tokens, castling rights, and en passant |
| Checkpoint | [3.66 MB Safetensors file](weights/plyformer.safetensors) |
| Checkpoint SHA-256 | `36e527e0d328b6c3d4a5ae6fda078c4da1a7783cb676b430d8260e33a9c4e4a8` |

## Play locally

Use Python 3.12 on an Apple silicon Mac with macOS 27. The Hugging Face CLI downloads the model, browser game, and validation file. [Hugging Face CLI installation](https://huggingface.co/docs/huggingface_hub/en/guides/cli)

```sh
hf download nisargkavi/PlyFormer --local-dir PlyFormer
cd PlyFormer
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python plyformer.py serve
```

This opens the game at [localhost:8765](http://127.0.0.1:8765). Choose White or Black, then select a piece and a highlighted square. The move list shows your moves and PlyFormer’s replies. Press **Ctrl+C** in the terminal to stop the server.

## Benchmark

PlyFormer matched the saved Stockfish move on **4,939 of 10,000 held-out positions (49.39%)**. It picks the highest-scoring legal move in one forward pass without looking ahead. The result measures exact move agreement.

```sh
.venv/bin/python plyformer.py benchmark
```

Try a single position in the terminal with `.venv/bin/python plyformer.py predict`. Add `--fen` followed by a quoted FEN to choose the position.

## License

The checkpoint and accompanying code are available under the [MIT License](LICENSE).
