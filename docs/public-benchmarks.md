# Public memory benchmarks: LongMemEval and LoCoMo

> **Historical document.** It describes the pre-rewrite Node implementation and its measurements. The current code is Rust (`crates/`); do not cite these numbers as results of the Rust port.


Two established datasets, run locally on the same documents, scored without an LLM judge. The question
is narrow on purpose: **given a question, does the system rank the session that holds the evidence?**

This is the retrieval track, not the answer track. It is the part of a memory layer that can be measured
deterministically, and the part that decides whether an agent ever sees the right fact.

## Datasets

| Dataset | Source | Size as used | Unit of retrieval |
| --- | --- | --- | --- |
| LongMemEval (`longmemeval_s_cleaned`) | Wu et al., ICLR 2025 · `huggingface.co/datasets/xiaowu0162/longmemeval-cleaned` | 500 questions, 23 867 sessions | session |
| LoCoMo (`locomo10.json`) | Maharana et al., ACL 2024 · `github.com/snap-research/locomo` | 1 977 questions, 10 conversations | session |

Both ship gold evidence: `answer_session_ids` in LongMemEval, `evidence` dialogue ids in LoCoMo, mapped
to their session. Nothing is hand-labelled here, and no judge model decides whether a hit counts.

## Arms

| Arm | What it is |
| --- | --- |
| `fts` | SQLite FTS5, BM25 over the OR of the query terms — the floor any memory layer starts from |
| `echoes` | `searchMemories` on the same sessions, default config, graph boost on |

Both arms receive identical documents, built from the same session text; sessions are imported through
`importMemory`, the bulk path, so write-time dedupe does not distort the corpus.

## Results

### LongMemEval, 500 questions, 23 867 sessions

| System | R@5 | R@10 | NDCG@5 |
| --- | --- | --- | --- |
| FTS5 BM25 | 0.917 | 0.954 | 0.895 |
| Echoes | 0.919 | 0.955 | 0.895 |

By question type (R@5):

| Type | n | FTS5 | Echoes |
| --- | --- | --- | --- |
| knowledge-update | 78 | 0.981 | 0.981 |
| multi-session | 133 | 0.852 | 0.855 |
| single-session-assistant | 56 | 1.000 | 1.000 |
| single-session-preference | 30 | 0.867 | 0.867 |
| single-session-user | 70 | 1.000 | 1.000 |
| temporal-reasoning | 133 | 0.878 | 0.880 |

**Verdict: a tie.** Hit@5 (at least one gold session in the top five) is 0.970 for FTS5 and 0.974 for
Echoes; the discordant pairs are 3 (Echoes only) against 1 (FTS5 only), McNemar exact p = 0.63. There is
no evidence of an advantage on this dataset in lexical mode.

### LoCoMo, 1 977 questions

| System | R@5 | R@10 | NDCG@5 |
| --- | --- | --- | --- |
| FTS5 BM25 | 0.844 | 0.912 | 0.755 |
| Echoes | **0.864** | **0.925** | **0.768** |

Hit@5: 0.893 vs 0.912; discordant pairs 57 (Echoes only) against 20 (FTS5 only), McNemar exact
**p < 0.0001**. The gain is not spread evenly:

| Category | n | FTS5 R@5 | Echoes R@5 | Echoes-only / FTS5-only | p |
| --- | --- | --- | --- | --- | --- |
| 1 multi-hop | 281 | 0.535 | 0.551 | 6 / 3 | 0.51 |
| 2 temporal | 320 | 0.835 | **0.883** | 18 / 3 | **0.001** |
| 3 open-domain | 89 | 0.545 | 0.562 | 3 / 3 | 1.00 |
| 4 single-hop | 841 | 0.937 | **0.951** | 21 / 9 | **0.043** |
| 5 adversarial | 446 | 0.928 | 0.944 | 9 / 2 | 0.065 |

The temporal gap is the interesting one: Echoes' recency term and its identifier tier pull
time-stamped sessions up, which is exactly where plain BM25 loses to a memory layer.

## Limits, stated plainly

- **Lexical only.** The embedding path is disabled on this host: no GPU, and the embedding server is not
  running. The hybrid mode — chunk embeddings, cosine rerank, cross-lingual recall — is **not measured
  here**, and it is the mode where a memory layer is supposed to separate from BM25.
- **Retrieval, not answers.** Both papers also score answer quality with an LLM judge. That track needs a
  judge model and is out of scope for this run; a retrieval hit is necessary but not sufficient.
- **Session granularity.** LongMemEval and LoCoMo both annotate evidence at session/dialogue level. A
  system that returns the right paragraph inside the wrong session scores zero here.
- **LoCoMo is small in conversations, large in questions.** Ten conversations, 1 977 questions: the
  per-category numbers rest on 89–841 questions, and category 3 (89) cannot support a claim either way.
- **Published numbers are not comparable.** Those tables score answers with GPT-4-class judges on
  different splits. This file compares two systems on identical documents and says nothing about how
  either would place against the papers' own baselines.

## Reproducing

The embedding arm needs an OpenAI-compatible endpoint:

```bash
export ECHOES_EMBED_BASE=https://your-gateway/v1
export ECHOES_EMBED_KEY=...       # never committed
```

```bash
# data (not vendored; 265 MB and 2.8 MB)
curl -L -o /root/lme/lme_s.json \
  https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json
curl -L -o /root/locomo/locomo10.json \
  https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json

node bench/longmemeval/run.mjs --data /root/lme/lme_s.json --limit 500
node bench/locomo/run.mjs --data /root/locomo/locomo10.json
node bench/locomo/run.mjs --data /root/locomo/locomo10.json --embed --min-sim 0.65
```

Each writes `results.json` next to itself with per-question rows, so every aggregate can be re-derived.

## Отдельный замер: что даёт графовая рука (dev, 2026-12-07)

Разбиение: dev, 343 вопроса, 16 371 сессия. Метрика — R@5 по золотым сессиям, без судьи.

| Рёбра | Вес руки | R@5 | R@10 | NDCG@5 |
| --- | --- | --- | --- | --- |
| нет (поиск без графа) | — | 0.920 | 0.959 | 0.891 |
| словарные, 46 380 штук | 1.0 | 0.111 | 0.154 | 0.094 |
| словарные, 2 388 штук (≥4 общих слова) | 0.5 | 0.834 | 0.965 | 0.568 |
| словарные, 2 388 штук | 0.3, глубина 1 | 0.836 | 0.961 | 0.518 |
| ручные, 12 штук, 2 вопроса | 1.0 | 0.625 → 0.875 | 0.750 → 1.000 | 0.584 → 0.783 |

Что это значит:

1. **Рёбра, построенные по общим словам, вредят.** Сессии, связанные редким словом
   («Sarah», «deploy», имя файла), не связаны по смыслу; обход втягивает их в верхушку и
   вытесняет настоящие находки. Чем плотнее граф, тем хуже: 46 тыс. рёбер обрушили R@5 до 0.111.
2. **Ручные рёбра работают.** На двух вопросах, где я прочитала все 91 сессию и связала
   кластеры по смыслу, R@5 выросла с 0.625 до 0.875, R@10 — до 1.000. Это потолок руки,
   а не замер: n = 2.
3. **Дело в качестве рёбер, а не в весе.** Вес 0.3 и вес 1.0 со словарными рёбрами дают
   одинаково плохой NDCG; никакая настройка веса не спасает шумные связи.

Поэтому `graphSearch` по умолчанию **выключен**: рука включается вместе с рёбрами, осмысленность
которых кто-то проверил — то есть вместе с извлечением фактов и сущностей, а не вместо него.

## Разница с BM25 после исправления ранжирования

| Рука | R@5 | R@10 | NDCG@5 |
| --- | --- | --- | --- |
| fts (BM25) | 0.919 | 0.959 | 0.896 |
| echoes | 0.920 | 0.959 | 0.891 |

McNemar на парных исходах: расходятся 2 вопроса из 343 (2 в пользу echoes, 0 в пользу fts),
p = 0.500. Это **ничья**, а не «+0.03%».

> Прогоны до коммита `2d7e016` сняты на ранжировании, которое пересортировывало выдачу по
> отдельным сигналам и игнорировало итоговый балл слияния. Их числа (в том числе
> `results-lme-dev-graph.json`) годятся только как история дефекта, не как сравнение.
