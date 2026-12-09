from dataclasses import dataclass

import mlx.core as mx
import mlx.nn as nn
import numpy as np


@dataclass(frozen=True)
class Config:
    width: int = 96
    layers: int = 8
    heads: int = 4
    hidden_width: int = 256
    policy_width: int = 48


def relative_indices():
    square = np.arange(64, dtype=np.int32)
    rank, file = np.divmod(square, 8)
    rank_delta = rank[:, None] - rank[None, :] + 7
    file_delta = file[:, None] - file[None, :] + 7
    return mx.array(15 * rank_delta + file_delta)


RELATIVE_INDICES = relative_indices()


class Projection(nn.Linear):
    def __init__(self, input_width, output_width):
        super().__init__(input_width, output_width, bias=False)

    def __call__(self, inputs):
        return inputs @ self.weight.astype(inputs.dtype).T


class RMS(nn.RMSNorm):
    def __call__(self, inputs):
        return mx.fast.rms_norm(inputs, self.weight.astype(inputs.dtype), self.eps)


class BoardAttention(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.heads = config.heads
        self.head_width = config.width // config.heads
        self.qkv = Projection(config.width, 3 * config.width)
        self.mix = Projection(config.width, config.width)
        self.displacement_bias = mx.zeros((225, config.heads))

    def __call__(self, inputs):
        count, squares, width = inputs.shape
        projected = self.qkv(inputs).reshape(count, squares, 3, self.heads, self.head_width)
        queries, keys, values = projected.transpose(2, 0, 3, 1, 4)
        queries = mx.fast.rms_norm(queries, None, 1e-5)
        keys = mx.fast.rms_norm(keys, None, 1e-5)
        bias = self.displacement_bias[RELATIVE_INDICES].transpose(2, 0, 1).astype(inputs.dtype)
        attended = mx.fast.scaled_dot_product_attention(queries, keys, values,
                                                        scale=self.head_width**-0.5, mask=bias)
        return self.mix(attended.transpose(0, 2, 1, 3).reshape(count, squares, width))


class TransformerLayer(nn.Module):
    def __init__(self, config):
        super().__init__()
        self.attention_norm = RMS(config.width)
        self.attention = BoardAttention(config)
        self.feed_norm = RMS(config.width)
        self.expand = Projection(config.width, 2 * config.hidden_width)
        self.reduce = Projection(config.hidden_width, config.width)
        scale = (2 * config.layers) ** -0.5
        self.attention.mix.weight = self.attention.mix.weight * scale
        self.reduce.weight = self.reduce.weight * scale

    def __call__(self, inputs):
        squares = inputs + self.attention(self.attention_norm(inputs))
        gate, value = mx.split(self.expand(self.feed_norm(squares)), 2, axis=-1)
        return squares + self.reduce(nn.silu(gate) * value)


class BoardTransformer(nn.Module):
    def __init__(self, config):
        super().__init__()
        if config.width % config.heads:
            raise ValueError("Model width must be divisible by the number of heads.")
        self.embed_piece = nn.Embedding(13, config.width)
        self.embed_castle = nn.Embedding(16, config.width)
        self.embed_ep_file = nn.Embedding(9, config.width)
        self.square_embedding = 0.02 * mx.random.normal((64, config.width))
        self.layers = [TransformerLayer(config) for _ in range(config.layers)]
        self.output_norm = nn.RMSNorm(config.width)
        self.start_projection = nn.Linear(config.width, config.policy_width)
        self.end_projection = nn.Linear(config.width, config.policy_width)
        self.underpromotions = nn.Linear(config.width, 9)
        self.policy_scale = config.policy_width**-0.5

    def __call__(self, pieces, aux):
        board_features = self.embed_castle(aux[:, 0]) + self.embed_ep_file(aux[:, 1])
        x = self.embed_piece(pieces) + self.square_embedding + board_features[:, None, :]
        x = x.astype(mx.bfloat16)
        for layer in self.layers:
            x = layer(x)
        x = self.output_norm(x.astype(mx.float32))
        starts, ends = self.start_projection(x), self.end_projection(x)
        destinations = (starts @ ends.transpose(0, 2, 1)) * self.policy_scale
        return mx.concatenate((destinations, self.underpromotions(x)), axis=-1).reshape(len(pieces), 64 * 73)
