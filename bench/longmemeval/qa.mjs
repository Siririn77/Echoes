#!/usr/bin/env node
// LongMemEval — answer track: retrieval, generation, judge.
//
// Prompts are copied verbatim from the benchmark repository
// (xiaowu0162/LongMemEval: src/generation/run_generation.py and
// src/evaluation/evaluate_qa.py), so the only differences from a published run
// are the answer model, the judge model and the retriever.
//
//   ECHOES_EMBED_BASE=... ECHOES_EMBED_KEY=... ECHOES_CHAT_KEY=... \
//   node bench/longmemeval/qa.mjs --data /root/lme/lme_s.json --limit 150 \
//        --home /root/lme-home --k 5 --model openai/gpt-4o --judge openai/gpt-4o

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
};

const dataPath = arg('data', '/root/lme/lme_s.json');
const limit = Number(arg('limit', 150));
const offset = Number(arg('offset', 0));
const types = (arg('types', '') || '').split(',').map((value) => value.trim()).filter(Boolean);
const promptStyle = arg('prompt', 'plain');
const home = arg('home', '');
const topK = Number(arg('k', 5));
const model = arg('model', 'openai/gpt-4o');
const judgeModel = arg('judge', 'openai/gpt-4o');
const outPath = arg('out', path.join(HERE, 'results-lme-qa.json'));
const concurrency = Number(arg('concurrency', 3));
const dumpPath = arg('from', '');
const dumpOut = arg('dump', '');
const checkpoint = arg('checkpoint', '');
const candidates = Number(arg('candidates', '10'));
const useRerank = process.argv.includes('--rerank');

if (!home) throw new Error('--home is required: point it at the DB built by run.mjs --embed');
const base = (process.env.ECHOES_CHAT_BASE || process.env.ECHOES_EMBED_BASE || '').trim();
const key = (process.env.ECHOES_CHAT_KEY || process.env.ECHOES_EMBED_KEY || '').trim();
if (!base || !key) throw new Error('set ECHOES_CHAT_BASE and ECHOES_CHAT_KEY (or the EMBED_ equivalents)');

process.env.ECHOES_HOME = home;

const { openDatabase } = await import(path.join(ROOT, 'lib/db/index.mjs'));
const { searchMemories } = await import(path.join(ROOT, 'lib/search.mjs'));

let data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
if (types.length) data = data.filter((instance) => types.includes(instance.question_type));
data = data.slice(offset, offset + limit);
const db = await openDatabase(path.join(home, 'lme.db'));

let fatal = null;

async function chat(messages, { maxTokens = 200, temperature = 0 } = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: messages.model || model, messages: messages.messages, max_tokens: maxTokens, temperature }),
      signal: AbortSignal.timeout(120000),
    });
    if (response.ok) {
      const payload = await response.json();
      return payload.choices?.[0]?.message?.content?.trim() || '';
    }
    // A quota or billing failure will not fix itself by retrying: stop the run
    // instead of producing hundreds of empty answers that all judge as wrong.
    if (response.status === 402) {
      fatal = 'insufficient balance on the provider key';
      return '';
    }
    const text = await response.text().catch(() => '');
    if (response.status === 429 && /daily_limit_exceeded/.test(text)) {
      fatal = 'daily spend limit reached on the provider key';
      return '';
    }
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  return '';
}

const ANSWER_TEMPLATE = 'I will give you several history chats between you and a user. Please answer the question based on the relevant chat history.\n\n\nHistory Chats:\n\n{history}\n\nCurrent Date: {date}\nQuestion: {question}\nAnswer:';

function judgePrompt(task, question, answer, response) {
  const base = 'I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no.';
  if (task === 'temporal-reasoning') {
    return `${base} If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
  }
  if (task === 'knowledge-update') {
    return `I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
  }
  if (task === 'single-session-preference') {
    return `I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: ${question}\n\nRubric: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
  }
  return `${base} If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: ${question}\n\nCorrect Answer: ${answer}\n\nModel Response: ${response}\n\nIs the model response correct? Answer yes or no only.`;
}

// Retrieval is the expensive half (one embedding call per question). Dumping the
// hits lets a sweep over k, prompt style and judge reuse the same ranking instead
// of paying for it again.
let dump = null;
if (dumpPath) dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8'));
const dumpRows = [];

// results are collected by answerOne into a pre-sized array below
const started = Date.now();

async function answerOne(instance) {
  const cached = dump ? dump.find((entry) => entry.id === instance.question_id) : null;
  let hits = cached ? cached.hits : null;
  if (!hits) {
    const found = await searchMemories(db, {
      query: instance.question,
      projectId: instance.question_id,
      limit: candidates,
      graphBoost: true,
    });
    hits = found.map((hit) => ({ title: String(hit.memory.title), body: hit.memory.body }));
    dumpRows.push({ id: instance.question_id, hits });
  }

  if (useRerank && hits.length > topK) {
    const { rerank } = await import(path.join(ROOT, 'bench/lib/rerank.mjs'));
    const scores = await rerank(instance.question, hits.map((hit) => `${hit.title}\n${hit.body}`));
    if (scores) {
      hits = hits.map((hit, index) => ({ hit, score: scores[index] }))
        .sort((left, right) => right.score - left.score)
        .map((entry) => entry.hit);
    }
  }

  const history = hits.slice(0, topK).map((hit) => `### Session ${hit.title.replace(/^session\s*/, '')}\n${hit.body}`).join('\n\n');
  const template = promptStyle === 'cot'
    ? 'I will give you several history chats between you and a user. Please answer the question based on the relevant chat history. Answer the question step by step: first extract all the relevant information, and then reason over the information to get the answer.\n\n\nHistory Chats:\n\n{history}\n\nCurrent Date: {date}\nQuestion: {question}\nAnswer (step by step):'
    : ANSWER_TEMPLATE;
  const prompt = template
    .replace('{history}', history || '(no relevant history found)')
    .replace('{date}', instance.question_date || '')
    .replace('{question}', instance.question);

  const answer = await chat({ messages: [{ role: 'user', content: prompt }] }, { maxTokens: promptStyle === 'cot' ? 300 : 160 });
  const verdict = await chat({
    model: judgeModel,
    messages: [{ role: 'user', content: judgePrompt(instance.question_type, instance.question, instance.answer, answer) }],
  }, { maxTokens: 5 });

  return {
    id: instance.question_id,
    type: instance.question_type,
    gold: instance.answer,
    answer,
    verdict,
    correct: /^\s*yes/i.test(verdict),
  };
}

// Three questions in flight: retrieval is local and fast, the two model calls are
// not, and the gateway is the same one the rest of the run shares.
const rows = new Array(data.length);
let cursor = 0;
let finished = 0;
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, async () => {
  for (;;) {
    const index = cursor;
    cursor += 1;
    if (index >= data.length || fatal) return;
    rows[index] = await answerOne(data[index]);
    finished += 1;
    if (checkpoint) {
      fs.appendFileSync(checkpoint, JSON.stringify(rows[index]) + '\n');
    }
    if (finished % 10 === 0) {
      const correct = rows.filter((row) => row && row.correct).length;
      console.log(`${finished}/${data.length} correct=${correct} (${Math.round((Date.now() - started) / 1000)} s)`);
    }
  }
}));

const answered = rows.filter(Boolean);
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
const byType = {};
for (const type of [...new Set(answered.map((row) => row.type))].sort()) {
  const subset = answered.filter((row) => row.type === type);
  byType[type] = { n: subset.length, accuracy: mean(subset.map((row) => (row.correct ? 1 : 0))) };
}

const result = {
  dataset: 'xiaowu0162/longmemeval-cleaned:longmemeval_s_cleaned.json',
  questions: answered.length,
  topk: topK,
  answerModel: model,
  judgeModel,
  accuracy: mean(answered.map((row) => (row.correct ? 1 : 0))),
  byType,
  rows: answered,
};
if (dumpOut && dumpRows.length) {
  fs.mkdirSync(path.dirname(dumpOut), { recursive: true });
  fs.writeFileSync(dumpOut, JSON.stringify(dumpRows, null, 2) + '\n');
}
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');

if (fatal) console.log(`\nrun aborted: ${fatal}`);
console.log(`\nLongMemEval QA, ${answered.length} questions, top-${topK}, answer=${model}, judge=${judgeModel}`);
console.log(`overall accuracy: ${(result.accuracy * 100).toFixed(1)}%`);
for (const [type, value] of Object.entries(byType)) {
  console.log(`  ${type.padEnd(28)} n=${String(value.n).padStart(3)}  ${(value.accuracy * 100).toFixed(1)}%`);
}
await db.close();
