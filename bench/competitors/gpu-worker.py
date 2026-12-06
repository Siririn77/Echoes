import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import onnxruntime as ort
from transformers import AutoTokenizer

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.environ.get(
    "EMBED_MODEL_DIR", os.path.join(HERE, "local_cache", "Qdrant_multilingual-e5-large-onnx")
)
PORT = int(os.environ.get("PORT", "18091"))
MAX_LENGTH = int(os.environ.get("EMBED_MAX_LENGTH", "512"))

tokenizer = AutoTokenizer.from_pretrained(MODEL_DIR, use_fast=True)
if tokenizer.pad_token_id is None:
    tokenizer.pad_token = tokenizer.eos_token

options = ort.SessionOptions()
options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
session = ort.InferenceSession(
    os.path.join(MODEL_DIR, "model.onnx"),
    sess_options=options,
    providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
)
PROVIDERS = session.get_providers()
INPUT_NAMES = {item.name for item in session.get_inputs()}
OUTPUT_NAME = session.get_outputs()[0].name
lock = threading.Lock()
cache = {}


def embed(texts):
    encoded = tokenizer(
        [str(text) for text in texts],
        padding=True,
        truncation=True,
        max_length=MAX_LENGTH,
        return_tensors="np",
    )
    feeds = {"input_ids": encoded["input_ids"].astype(np.int64)}
    if "attention_mask" in INPUT_NAMES:
        feeds["attention_mask"] = encoded["attention_mask"].astype(np.int64)
    if "token_type_ids" in INPUT_NAMES:
        feeds["token_type_ids"] = np.zeros_like(feeds["input_ids"])
    with lock:
        hidden = session.run([OUTPUT_NAME], feeds)[0]
    mask = encoded["attention_mask"].astype(np.float32)[..., None]
    summed = (hidden * mask).sum(axis=1)
    counts = np.maximum(mask.sum(axis=1), 1e-9)
    vectors = summed / counts
    norms = np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)
    return (vectors / norms).astype(np.float32).tolist()


def embed_one(text):
    if text in cache:
        return cache[text]
    vector = embed([text])[0]
    cache[text] = vector
    return vector


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"ok": True, "providers": PROVIDERS, "pid": os.getpid()})
            return
        if self.path == "/api/tags":
            self.send_json(200, {"models": [{"name": "fast-multilingual-e5-large:latest"}]})
            return
        self.send_json(404, {"error": "not found"})

    def do_POST(self):
        try:
            length = int(self.headers.get("content-length") or 0)
            body = json.loads(self.rfile.read(length) or b"{}")
            inputs = body.get("input")
            if not isinstance(inputs, list):
                inputs = [inputs]
            if self.path == "/v1/embeddings":
                data = [
                    {"object": "embedding", "index": index, "embedding": embed_one(text)}
                    for index, text in enumerate(inputs)
                ]
                self.send_json(200, {"object": "list", "model": "fast-multilingual-e5-large", "data": data})
                return
            if self.path == "/api/embed":
                self.send_json(
                    200,
                    {
                        "model": "fast-multilingual-e5-large",
                        "embeddings": [embed_one(text) for text in inputs],
                    },
                )
                return
            self.send_json(404, {"error": "not found"})
        except Exception as error:  # noqa: BLE001
            self.send_json(500, {"error": repr(error)})


if __name__ == "__main__":
    embed(["warmup"])
    sys.stdout.write(
        f"gpu worker pid={os.getpid()} port={PORT} providers={PROVIDERS} model={MODEL_DIR}\n"
    )
    sys.stdout.flush()
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
