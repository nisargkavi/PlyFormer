<div align="center">

<img src="assets/plyformer-logo.svg" width="88" height="88" alt="" />

# PlyFormer

**A 3.66 MB chess transformer trained from scratch on Apple silicon.**

<a href="https://huggingface.co/nisargkavi/PlyFormer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://huggingface.co/datasets/huggingface/badges/resolve/main/model-on-hf-md-dark.svg" />
    <img alt="Model on Hugging Face" src="https://huggingface.co/datasets/huggingface/badges/resolve/main/model-on-hf-md.svg" height="24" />
  </picture>
</a>

[Play locally](#play-in-your-browser) · [Watch the demo](#head-to-head-demo)

Trained by [Nisarg Kavi](https://nisargkavi.in).

</div>

PlyFormer is my first model-training project. I started it out of curiosity about how a small model learns to play chess.

I trained this **913,545-parameter transformer** from scratch on **19,903,423 Lichess positions**. One training pass took **45 minutes 30 seconds** on my Apple M5 Pro with 24 GB of unified memory.

## Head-to-head demo

[![Watch PlyFormer play the original 10M CNN](assets/demo-cover.png)](assets/demo.mp4)

[Watch the 33-second replay (MP4)](assets/demo.mp4)

In the featured game, PlyFormer plays White against my original CNN trained from scratch on 10 million Lichess positions. The replay starts after the two preset opening moves per side and ends with **23. Qxd8#**.

PlyFormer won **6 of 6** games in this local matchup. The models swapped colors in each of three preset openings. On each turn, a model picked its highest-scoring legal move in one forward pass, without search. [All six games (PGN)](benchmark/head-to-head.pgn) · [Match settings and results](benchmark/head-to-head.json)

## Play in your browser

PlyFormer runs locally on an Apple silicon Mac. The pinned MLX build requires macOS 27. Use Python 3.12.

1. Open a terminal in the repository and set up the environment once.

   ```sh
   python3.12 -m venv .venv
   .venv/bin/python -m pip install -r requirements.txt
   ```

2. Start the saved model and open the game.

   ```sh
   .venv/bin/python plyformer.py serve
   ```

   The command opens [localhost:8765](http://127.0.0.1:8765) in your default browser. Choose White or Black, then click a piece and one of its highlighted squares. You can also use the arrow keys and Enter on the board.

3. Press **Ctrl+C** in the terminal to stop the game server. On the next run, use the same start command.

Use `--no-browser` to print the local URL without opening a tab, or `--port 8766` if 8765 is already in use.

### Run from the terminal

```sh
.venv/bin/python plyformer.py predict
.venv/bin/python plyformer.py benchmark
```

The first command prints `PlyFormer chooses e4 (e2e4)` for the starting position. Pass `--fen` to try another board.

### Edit the web UI

The browser game is written in TypeScript in `web/game.ts`. Playing needs no Node.js setup because the compiled `web/game.js` is committed. After you change `web/game.ts`, rebuild it with Node.js 20 or later:

```sh
npm install
npm run build
```

## Model and training

I started with a small CNN in Google Colab to learn how to encode boards, train a model, and reload a checkpoint. I then built PlyFormer and trained it from random weights on my Mac using Apple MLX.

<details>
<summary>Earlier CNN training in Colab</summary>

The 10K, 100K, and 1M CNN runs matched 5.20%, 11.80%, and 20.93% of the saved moves on the shared 10,000-position validation set.

![Colab output for the earlier 1M-position CNN and the three CNN validation results](evidence/colab-cnn-1m.png)

</details>

| Specification | Value |
| --- | --- |
| Architecture | 8 transformer blocks, width 96, 4 attention heads |
| Board input | 64 square tokens plus castling and en passant features |
| Move output | Scores for origin and destination squares, including underpromotions |
| Training target | One saved Stockfish recommendation per position |
| Training | AdamW, batch size 512, 38,874 updates |
| Precision | BF16 transformer computation with FP32 weights and move scores |
| Checkpoint | [3.66 MB Safetensors file](weights/plyformer.safetensors) |

Each position is encoded from the side to move. The transformer uses learned attention biases for rank and file offsets. During inference, one forward pass scores moves and the program selects the highest-scoring legal move.

The training run used the December 2, 2026 Lichess evaluation export. I removed duplicate model inputs and excluded the validation boards after applying the same side-to-move encoding used during training. The reported time covers training. [Lichess evaluation export](https://database.lichess.org/#evals) · [Training report](evidence/training-report.json) · [Training log](evidence/training.log)

## Benchmark

On the fixed **10,000-position** validation set, PlyFormer’s top legal move matched the saved Stockfish move on **4,939 boards (49.39%)**. This metric measures move agreement on individual positions. The `benchmark` command checks the saved file’s SHA-256 before scoring it. [Validation set](benchmark/validation-10k.npz) · [Benchmark result](benchmark/results.json)
