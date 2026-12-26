"""Writes the two graphs in src/integrations/sound-analysis/clap2-small from LAION's CLAP2-S.

The graphs hold no weights. Each names its weights by their place in LAION's own file, which Moondog downloads
from LAION and cuts in two: the sound part and the words part (models.mjs has the byte ranges). A graph has to be
written again only for another model or another revision of this one.

  pip install "open_clip_torch==4.3.0" onnx onnxscript onnxruntime
  python scripts/export-sound-model.py <output folder>
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import open_clip
import timm.models.naflexvit as naflex
import torch
from huggingface_hub import hf_hub_download
from onnx import TensorProto, helper, numpy_helper

REPOSITORY = "laion/clap2-small-audioxl-s1B"
REVISION = "c36ea6e8f98edc0e2ae847c6cf534f72655337d0"
RATE, SECONDS = 32000, 10
digest = lambda data: hashlib.sha256(data).digest()


class Sound(torch.nn.Module):
    """Ten seconds of sound. Its patches always lie in the same grid, so only they go in."""

    def __init__(self, model, coord, valid):
        super().__init__()
        self.model = model
        self.register_buffer("coord", coord)
        self.register_buffer("valid", valid)

    def forward(self, patches):
        return self.model.encode_audio({"patches": patches, "patch_coord": self.coord, "patch_valid": self.valid}, normalize=True)


class Words(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, tokens):
        return self.model.encode_text(tokens, normalize=True)


def without_weights(graph_file, weights_name, tensors, start):
    """Points every weight at its place in LAION's file, transposed where the exporter had transposed it."""
    model = onnx.load(graph_file)
    graph = model.graph
    known = {}
    for offset, tensor in tensors:
        known[digest(tensor.tobytes())] = (offset - start, tensor, False)
        if tensor.ndim == 2:
            known.setdefault(digest(tensor.T.tobytes()), (offset - start, tensor, True))
    initializers, first = [], []

    def outside(name, offset, tensor):
        proto = TensorProto(name=name, data_type=TensorProto.FLOAT, dims=tensor.shape, data_location=TensorProto.EXTERNAL)
        for key, value in (("location", weights_name), ("offset", offset), ("length", tensor.nbytes)):
            entry = proto.external_data.add()
            entry.key, entry.value = key, str(value)
        return proto

    for each in graph.initializer:
        value = numpy_helper.to_array(each)
        data = value.tobytes()
        found = known.get(digest(data)) if len(data) > 1024 else None
        if found:
            offset, tensor, turned = found
            initializers.append(outside(f"{each.name}.turned" if turned else each.name, offset, tensor))
            if turned:
                first.append(helper.make_node("Transpose", [f"{each.name}.turned"], [each.name], perm=[1, 0]))
        elif len(data) > 1024 and (value == value[..., :1]).all():
            # Large constants that repeat one column are spelled out when the graph is loaded.
            initializers.append(numpy_helper.from_array(value[..., :1].copy() if not (value == value.flat[0]).all() else value.reshape(-1)[:1].copy(), f"{each.name}.one"))
            initializers.append(numpy_helper.from_array(np.array(value.shape, "<i8"), f"{each.name}.shape"))
            first.append(helper.make_node("Expand", [f"{each.name}.one", f"{each.name}.shape"], [each.name]))
        else:
            assert len(data) < 100_000, f"{each.name} {value.shape} is not in LAION's file"
            initializers.append(each)
    nodes = first + list(graph.node)
    # The exporter's notes name folders of the machine.
    for each in [*nodes, *initializers, *graph.input, *graph.output, graph, model]:
        each.doc_string = ""
        if hasattr(each, "metadata_props"):
            del each.metadata_props[:]
    del graph.node[:], graph.initializer[:], graph.value_info[:]
    graph.node.extend(nodes)
    graph.initializer.extend(initializers)
    return model.SerializeToString()


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    source = hf_hub_download(REPOSITORY, "open_clip_model.safetensors", revision=REVISION)
    raw = Path(source).read_bytes()
    head = 8 + struct.unpack("<Q", raw[:8])[0]
    header = json.loads(raw[8:head])
    header.pop("__metadata__", None)
    parts = {}
    for part in ("audio", "text"):
        tensors = []
        for name, info in header.items():
            begin, end = info["data_offsets"]
            if name.startswith(f"{part}."):
                tensors.append((head + begin, np.frombuffer(raw[head + begin:head + end], "<f4").reshape(info["shape"])))
        parts[part] = (min(at for at, _ in tensors), max(at + each.nbytes for at, each in tensors), tensors)
        assert parts[part][1] - parts[part][0] == sum(each.nbytes for _, each in tensors), "the part is not one piece"

    model, factory = open_clip.create_model_from_pretrained(f"hf-hub:{REPOSITORY}")
    tokenizer = open_clip.get_tokenizer(f"hf-hub:{REPOSITORY}")
    model.eval()
    wave = torch.sin(torch.arange(RATE * SECONDS) * 0.05)[None] * 0.3
    sound = {key: value[None] for key, value in factory()((wave, RATE)).items()}
    coord = sound["patch_coord"]
    grid = (int(coord[..., 0].max()) + 1, int(coord[..., 1].max()) + 1)
    words = tokenizer(["calm piano music"])
    sizes = naflex.calculate_naflex_grid_sizes
    # The exporter cannot follow a grid read from its input.
    naflex.calculate_naflex_grid_sizes = lambda _: [grid]
    torch.onnx.export(Sound(model, coord, sound["patch_valid"]), (sound["patches"],), out / "audio.full", input_names=["patches"],
                      output_names=["vector"], dynamo=True, external_data=False)
    naflex.calculate_naflex_grid_sizes = sizes
    torch.onnx.export(Words(model), (words,), out / "text.full", input_names=["tokens"], output_names=["vector"], dynamo=True,
                      external_data=False, dynamic_shapes=({1: torch.export.Dim("length", min=2, max=256)},))
    used = words[:, :int((words[0] != 50258).sum())]
    with torch.no_grad():
        wanted = {"audio": ({"patches": sound["patches"].numpy()}, model.encode_audio(sound, normalize=True).numpy()),
                  "text": ({"tokens": used.numpy()}, model.encode_text(words, normalize=True).numpy())}
    for part, (begin, end, tensors) in parts.items():
        full = out / f"{part}.full"
        (out / f"{part}.onnx").write_bytes(without_weights(full, f"{part}.weights", tensors, begin))
        full.unlink()
        (out / f"{part}.weights").write_bytes(raw[begin:end])
        feeds, vector = wanted[part]
        same = float((onnxruntime.InferenceSession(out / f"{part}.onnx").run(None, feeds)[0] * vector).sum())
        print(f"{part}: bytes {begin} to {end}, cosine with the original {same:.6f}")
        assert same > 0.99999


main()
