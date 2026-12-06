# Competitor harness

Optional, not part of CI. Runs the Echoes benchmark corpus against other memory systems so the numbers in [`docs/comparison.md`](../../docs/comparison.md) can be reproduced.

Everything here needs an OpenAPI-compatible embedding endpoint. Two options are included: a CPU server built on `fastembed`, and a GPU setup that runs the same ONNX weights on NVIDIA cards.

## What runs

- `run-echoes.mjs` — seeds the corpus into an in-memory SQLite database through `addMemory`, embeds every memory, then issues the 72 queries through `searchMemories` (lexical + vector rerank). Writes `bench/results/echoes-semantic.json`.
- `run-mem0.mjs` — same corpus into `mem0ai/oss` with an in-memory vector store and top-k 5. With `MEM0_INFER=0` it stores verbatim (`infer: false`); with `MEM0_INFER=1` it uses mem0's default LLM extraction. Writes `bench/results/mem0.json` or `bench/results/mem0-infer.json`.
- `local-embed-server.mjs` — CPU embedding server (`fastembed`, `fast-multilingual-e5-large`, FP32).
- `gpu-worker.py` + `gpu-proxy.mjs` — the same model through `onnxruntime-gpu`, one worker per GPU, round-robin proxy in front.

Both runners expect the same embedder on both sides. Do not compare runs made with different models.

## CPU

```bash
cd bench/competitors
npm install

FASTEMBED_CACHE=./local_cache node local-embed-server.mjs &
curl http://127.0.0.1:18081/health

BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 node run-echoes.mjs
BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 node run-mem0.mjs
```

The first start downloads the ~2.2 GB ONNX model into `local_cache/`.

## GPU (Linux + NVIDIA)

The worker uses the model files already downloaded by fastembed, so no second copy is needed.

```bash
uv venv --python 3.12 venv
VIRTUAL_ENV=$PWD/venv uv pip install "onnxruntime-gpu==1.21.0" tokenizers "transformers<5" numpy
```

`onnxruntime-gpu` 1.21 targets CUDA 12.x and cuDNN 9. If those are not installed system-wide, point the loader at the copies bundled with an existing PyTorch install (ComfyUI works):

```bash
export LD_LIBRARY_PATH=$(ls -d /path/to/torch/site-packages/nvidia/*/lib | tr '\n' ':')
```

Start one worker per card, then the proxy:

```bash
CUDA_VISIBLE_DEVICES=0 PORT=18091 ./venv/bin/python gpu-worker.py &
CUDA_VISIBLE_DEVICES=1 PORT=18092 ./venv/bin/python gpu-worker.py &
node gpu-proxy.mjs &          # listens on 18081

curl http://127.0.0.1:18081/health
```

Then run the same two commands with `BENCH_EMBED_BASE=http://127.0.0.1:18081/v1`.

The proxy splits each batch across workers and keeps result order. Single-text requests alternate between cards; both GPUs help only when requests overlap.

## mem0 default mode

`run-mem0.mjs` switches to mem0's LLM write path with `MEM0_INFER=1` and an OpenAI-compatible LLM:

```bash
MEM0_INFER=1 \
MEM0_LLM_BASE=https://ollama.com/v1 \
MEM0_LLM_KEY=... \
MEM0_LLM_MODEL=deepseek-v4.1-flash:1017 \
BENCH_EMBED_BASE=http://127.0.0.1:18081/v1 \
node run-mem0.mjs
```

Optional instrumentation:

- `MEM0_STATS_URL` — an OpenAI-compatible proxy that exposes `/stats`; the runner resets it before seeding and records calls and token usage.
- `MEM0_LOG=/path.jsonl` — one line per `add` with timing and the memory events mem0 returned.
- `MEM0_DUMP=/path.json` — every stored memory with its `benchKey`, useful to audit what extraction actually wrote.

`llm-stats-proxy.mjs` forwards chat completions to an upstream and exposes `/stats`, so the runner can record calls and tokens:

```bash
LLM_UPSTREAM=https://ollama.com PROXY_PORT=18100 node llm-stats-proxy.mjs
# then point MEM0_LLM_BASE at http://127.0.0.1:18100/v1
```

Default-mode numbers depend on the LLM, so record the model name with the result.

## OpenViking

`openviking-bench.py` seeds the same corpus as 84 memory files in a running OpenViking server and queries it with semantic `find`.

```bash
OPENVIKING_URL=http://127.0.0.1:1933 \
OPENVIKING_KEY=<user-key> \
OPENVIKING_BASE=viking://user/bench-admin/memories/bench \
python openviking-bench.py --write
```

The server needs an embedding model (the measured run used the same local E5 endpoint) and a VLM for summaries (the run used `deepseek-v4.1-flash:1017` on Ollama Cloud). The measured setup used OpenViking v0.5.7 in Docker with a local workspace, root API key, and one account created through the admin API.

## Caveats

- `fast-multilingual-e5-large` is embedded without `query:` / `passage:` prefixes, exactly as `fastembed` does. Both systems get the same treatment.
- mem0 runs with `infer: false` so it does not need an LLM. Its default mode would consolidate memories at write time and change the duplicate/stale numbers.
- Latency is sequential, single-process. This is not a throughput benchmark.
- The corpus is synthetic. Read [`docs/comparison.md`](../../docs/comparison.md) before quoting a number.
