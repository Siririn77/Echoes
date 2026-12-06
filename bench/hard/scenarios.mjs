import crypto from 'node:crypto';

export const HARD_SEEDS = [1, 2, 3];
export const HARD_PROJECT = 'hard-project';
export const ANCHOR_SEED = 20261206;

const SERVICES = [
  ['billing', 'биллинг', '账单'],
  ['search', 'поиск', '搜索'],
  ['auth', 'авторизация', '认证'],
  ['uploads', 'загрузки', '上传'],
  ['analytics', 'аналитика', '分析'],
  ['notifications', 'уведомления', '通知'],
  ['payments', 'платежи', '支付'],
  ['reporting', 'отчёты', '报表'],
  ['inventory', 'склад', '库存'],
  ['profiles', 'профили', '资料'],
  ['messaging', 'сообщения', '消息'],
  ['scheduling', 'расписание', '排期'],
  ['gateway', 'шлюз', '网关'],
  ['ledger', 'реестр', '账本'],
  ['invoices', 'счета', '发票'],
  ['risk', 'риски', '风险'],
  ['fraud', 'мошенничество', '欺诈'],
  ['tax', 'налоги', '税务'],
  ['shipping', 'доставка', '物流'],
  ['catalog', 'каталог', '目录'],
  ['audit', 'аудит', '审计'],
  ['consent', 'согласия', '同意'],
  ['pricing', 'цены', '定价'],
  ['checkout', 'оплата', '结算'],
  ['returns', 'возвраты', '退货'],
  ['loyalty', 'лояльность', '忠诚度'],
  ['warehouse', 'хранилище', '仓储'],
  ['routing', 'маршрутизация', '路由'],
  ['compliance', 'комплаенс', '合规'],
  ['forecast', 'прогноз', '预测'],
];

const TEAMS = ['core', 'payments', 'growth', 'platform', 'identity', 'data', 'infra', 'support', 'risk', 'catalog'];
const ANCHOR_DATE = '2025-06-01T00:00:00.000Z';

function random(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(next, list) {
  return list[Math.floor(next() * list.length)];
}

function memory(key, title, body, extra = {}) {
  return { key, title, body, kind: 'fact', scope: 'global', createdAt: ANCHOR_DATE, ...extra };
}

function query(id, category, text, expected, extra = {}) {
  return { id, category, text, expected, stale: [], group: null, scope: null, ...extra };
}

function serviceAt(index) {
  return SERVICES[index % SERVICES.length][0];
}

function longBody(next, needle, size = 2000) {
  const fillers = [
    'The service keeps its runbook in the operations repository.',
    'Dashboards are owned by the platform team and reviewed monthly.',
    'Alerts page the on-call engineer through the shared rotation.',
    'Backups run nightly and are verified every Friday.',
    'Feature flags are rolled out gradually to internal accounts first.',
    'The API contract is versioned and changes require a deprecation window.',
    'Load tests run against a staging copy with anonymized data.',
    'Incident reviews are written within two business days.',
    'Access is granted through the identity provider, never shared.',
    'Cost reports are reviewed at the start of each quarter.',
  ];
  const parts = [];
  let length = 0;
  while (length < size - needle.length - 80) {
    const sentence = `${pick(next, fillers)} ${pick(next, fillers)} `;
    parts.push(sentence);
    length += sentence.length;
  }
  parts.splice(Math.floor(parts.length / 2), 0, `${needle} `);
  let body = parts.join('');
  while (body.length < size) body += 'Operational notes are archived after ninety days. ';
  return body.slice(0, size);
}

function buildAnchors(next) {
  const anchors = [];
  const queries = [];
  const specs = [];

  for (let index = 0; index < 30; index += 1) {
    const en = serviceAt(index);
    const key = `exact:${index}`;
    anchors.push(memory(key, `${en} deployment`, `The ${en} deployment runs in namespace ${en}-prod on the shared-eu cluster.`));
    queries.push(query(key, 'exact', `Which namespace does the ${en} deployment run in?`, [key]));
    specs.push(['exact', en]);
  }

  for (let index = 0; index < 13; index += 1) {
    const en = serviceAt(index + 3);
    const key = `paraphrase-ru:${index}`;
    anchors.push(memory(key, `${en} version rollout`, `New ${en} versions are shipped through a Kubernetes rollout.`));
    queries.push(query(key, 'paraphrase-ru-en', `Как выходят новые версии сервиса ${en}?`, [key]));
  }

  for (let index = 0; index < 12; index += 1) {
    const en = serviceAt(index + 8);
    const key = `paraphrase-zh:${index}`;
    anchors.push(memory(key, `${en} local setup`, `Сервис ${en} запускается локально через Docker Compose.`));
    queries.push(query(key, 'paraphrase-zh-ru', `${en}服务本地如何启动？`, [key]));
  }

  for (let index = 0; index < 25; index += 1) {
    const en = serviceAt(index + 5);
    const team = TEAMS[index % TEAMS.length];
    const days = 7 * (1 + (index % 5));
    const ownerKey = `multihop-owner:${index}`;
    const cadenceKey = `multihop-cadence:${index}`;
    anchors.push(memory(ownerKey, `${en} error budget`, `The ${en} error budget is owned by team ${team}.`));
    anchors.push(memory(cadenceKey, `${en} error budget review`, `The ${en} error budget is reviewed every ${days} days.`));
    queries.push(query(
      `multihop:${index}`,
      'multi-hop',
      `Who owns the ${en} error budget and how often is it reviewed?`,
      [ownerKey, cadenceKey],
    ));
    specs.push(['multi-hop', en]);
  }

  for (let index = 0; index < 9; index += 1) {
    const en = serviceAt(index + 11);
    const key = `trap-pm:${index}`;
    const group = `trap-pm:${index}`;
    anchors.push(memory(key, `${en} mobile client`, `${en} uses pnpm for its mobile client.`, { group }));
    anchors.push(memory(`trap-pm-wrong:${index}`, `${en} web client`, `${en} uses npm for its web client.`, { group }));
    queries.push(query(key, 'near-duplicate-trap', `Which package manager does ${en} use for its mobile client?`, [key], { group }));
    specs.push(['trap-pm', en]);
  }

  for (let index = 0; index < 8; index += 1) {
    const en = serviceAt(index + 2);
    const chart = 300 + index;
    const key = `trap-chart:${index}`;
    const group = `trap-chart:${index}`;
    anchors.push(memory(key, `${en} production chart`, `${en} deploys with Helm chart ${chart} in production.`, { group }));
    anchors.push(memory(`trap-chart-wrong:${index}`, `${en} staging chart`, `${en} deploys with Helm chart ${chart + 1} in staging.`, { group }));
    queries.push(query(key, 'near-duplicate-trap', `Which Helm chart does ${en} use in production?`, [key], { group }));
    specs.push(['trap-chart', en]);
  }

  for (let index = 0; index < 8; index += 1) {
    const en = serviceAt(index + 14);
    const port = 8080 + index;
    const key = `trap-port:${index}`;
    const group = `trap-port:${index}`;
    anchors.push(memory(key, `${en} health endpoint`, `The ${en} health endpoint listens on port ${port}.`, { group }));
    anchors.push(memory(`trap-port-wrong:${index}`, `${en} metrics endpoint`, `The ${en} metrics endpoint listens on port ${port + 1}.`, { group }));
    queries.push(query(key, 'near-duplicate-trap', `Which port serves the ${en} health endpoint?`, [key], { group }));
    specs.push(['trap-port', en]);
  }

  for (let index = 0; index < 20; index += 1) {
    const en = serviceAt(index + 6);
    const tech = index % 2 === 0 ? 'pnpm' : 'Redis';
    const key = `negation:${index}`;
    anchors.push(memory(key, `${en} uses ${tech}`, `${en} uses ${tech} in production.`));
    anchors.push(memory(`negation-wrong:${index}`, `${en} does not use ${tech}`, `${en} does not use ${tech} in production.`));
    queries.push(query(key, 'negation', `Does ${en} use ${tech} in production?`, [key]));
  }

  for (let index = 0; index < 20; index += 1) {
    const en = serviceAt(index + 9);
    const key = `stale-new:${index}`;
    const old = `stale-old:${index}`;
    anchors.push(memory(old, `${en} legacy deploy`, `${en} was deployed by copying files with rsync.`, {
      createdAt: '2024-03-01T00:00:00.000Z',
    }));
    anchors.push(memory(key, `${en} deploy`, `${en} is deployed through a GitOps sync in the CI pipeline.`, {
      createdAt: '2026-06-01T00:00:00.000Z',
      supersedes: old,
    }));
    queries.push(query(`stale:${index}`, 'temporal-stale', `How is ${en} deployed today?`, [key], { stale: [old] }));
    specs.push(['temporal-stale', en]);
  }

  for (let index = 0; index < 15; index += 1) {
    const en = serviceAt(index + 15);
    const key = `scoped-project:${index}`;
    const projectSlo = (99.5 + index * 0.01).toFixed(2);
    const globalSlo = (99.4 + index * 0.01).toFixed(2);
    anchors.push(memory(key, `${en} project SLO`, `In this project, the ${en} SLO target is ${projectSlo}%.`, {
      scope: 'project',
      projectId: HARD_PROJECT,
    }));
    anchors.push(memory(`scoped-global:${index}`, `${en} default SLO`, `By default, the ${en} SLO target is ${globalSlo}%.`, {
      createdAt: '2025-01-01T00:00:00.000Z',
    }));
    queries.push(query(`scoped:${index}`, 'scoped', `What is the ${en} SLO target in this project?`, [key], { scope: 'project' }));
    specs.push(['scoped', en]);
  }

  for (let index = 0; index < 15; index += 1) {
    const en = serviceAt(index + 1);
    const timeout = 40 + index;
    const key = `longbody:${index}`;
    const needle = `The ${en} migration timeout is ${timeout} seconds.`;
    anchors.push(memory(key, `${en} operations handbook`, longBody(next, needle)));
    anchors.push(memory(
      `longbody-wrong:${index}`,
      `${en} migration note`,
      `The ${en} migration timeout was revised last quarter; the current value is recorded in the operations handbook.`,
    ));
    queries.push(query(`longbody:${index}`, 'long-body-needle', `What is the ${en} migration timeout?`, [key]));
  }

  for (let index = 0; index < 15; index += 1) {
    const en = serviceAt(index + 4);
    const constant = `ERR_${en.toUpperCase()}_WINDOW`;
    const path = `src/${en}/retry.mjs`;
    const key = `code:${index}`;
    anchors.push(memory(key, `${en} retry module`, `The retry helper lives in ${path} and exports ${constant}. It calls withRetry with three attempts.`));
    queries.push(query(key, 'code-identifiers', `Where is ${constant} defined?`, [key]));
    specs.push(['code-identifiers', en]);
  }

  for (let index = 0; index < 10; index += 1) {
    const en = serviceAt(index + 17);
    const key = `adversarial:${index}`;
    anchors.push(memory(key, `${en} release mechanism`, `${en} releases through a Kubernetes rollout.`));
    anchors.push(memory(`adversarial-wrong:${index}`, `${en} release notes`, `The ${en} release notes mention a Docker Compose migration for a different service.`));
    queries.push(query(key, 'adversarial-distractor', `What release mechanism does ${en} use?`, [key]));
  }

  return { anchors, queries, specs };
}

const HARD_NEGATIVES = {
  exact: (en) => [
    [`${en} cluster note`, `${en} deployment moved to a new namespace after the cluster migration.`],
    [`${en} cluster access`, `${en} deployment namespace is managed by the platform team.`],
  ],
  'multi-hop': (en) => [
    [`${en} error budget policy`, `${en} error budget policy is linked from the team handbook.`],
    [`${en} error budget alert`, `${en} error budget alert pages the on-call engineer when the burn rate spikes.`],
  ],
  'trap-chart': (en) => [
    [`${en} production chart note`, `${en} production chart is pinned in the platform repository.`],
    [`${en} staging chart note`, `${en} staging chart is promoted manually after the release review.`],
  ],
  'trap-port': (en) => [
    [`${en} health probe`, `${en} health endpoint is probed every ten seconds.`],
    [`${en} metrics scrape`, `${en} metrics endpoint is scraped by the shared Prometheus instance.`],
  ],
  'trap-pm': (en) => [
    [`${en} mobile client build`, `${en} mobile client build was flaky last week.`],
    [`${en} web client build`, `${en} web client build runs on every pull request.`],
  ],
  'temporal-stale': (en) => [
    [`${en} deploy pipeline`, `${en} deploy pipeline is owned by the platform team.`],
    [`${en} deploy window`, `${en} deploy window is Tuesday morning.`],
  ],
  scoped: (en) => [
    [`${en} SLO review`, `${en} SLO target is reviewed every quarter.`],
    [`${en} SLO dashboard`, `${en} SLO target is plotted on the shared dashboard.`],
  ],
  'code-identifiers': (en) => [
    [`${en} retry tests`, `${en} retry tests reference ${`ERR_${en.toUpperCase()}_WINDOW`} without calling it.`],
    [`${en} retry notes`, `${en} retry notes describe ${`ERR_${en.toUpperCase()}_WINDOW`} as a legacy code.`],
  ],
};

const DISTRACTOR_TEMPLATES = [
  (en, n) => [`${en} release notes`, `${en} release notes mention Helm chart ${n} for the shared platform.`],
  (en, n) => [`${en} dashboard`, `${en} dashboard tracks latency of the ${n}th percentile request path.`],
  (en, n) => [`${en} meeting notes`, `${en} meeting notes mention pnpm, npm and yarn in the same discussion.`],
  (en, n) => [`${en} config`, `${en} config exposes the admin endpoint on port ${n}.`],
  (en, n) => [`${en} migration log`, `${en} migration log references chart ${n} and namespace ${en}-staging.`],
  (en, n) => [`${en} security note`, `${en} never stores shared credentials; access goes through the identity provider.`],
  (en, n) => [`${en} retry note`, `${en} retry note mentions withRetry and ${`ERR_${en.toUpperCase()}_TIMEOUT`}.`],
  (en, n) => [`${en} cost report`, `${en} cost report covers ${n} requests per minute at peak.`],
  (en, n) => [`${en} runbook`, `${en} runbook points to src/${en}/index.mjs and src/${en}/config.mjs.`],
  (en, n) => [`${en} on-call note`, `${en} on-call rotation changes every week.`],
];

const DISTRACTOR_FILLERS = [
  'Reviewed during the weekly platform sync.',
  'Owned by the on-call rotation.',
  'Tracked in the shared operations backlog.',
  'Updated after the last incident review.',
  'Kept for ninety days before archival.',
];

function buildDistractors(seed, specs, count) {
  const next = random(seed * 7919 + ANCHOR_SEED);
  const distractors = [];
  let hardIndex = 0;
  for (const [aspect, en] of specs) {
    for (const [title, body] of HARD_NEGATIVES[aspect](en)) {
      distractors.push(memory(`distractor:hard:${hardIndex}`, `${title} ${hardIndex}`, body, {
        createdAt: '2025-06-01T00:00:00.000Z',
      }));
      hardIndex += 1;
    }
  }
  for (let index = 0; index < count - hardIndex; index += 1) {
    const service = pick(next, SERVICES)[0];
    const n = 600 + Math.floor(next() * 400);
    const [title, body] = DISTRACTOR_TEMPLATES[index % DISTRACTOR_TEMPLATES.length](service, n);
    const month = 1 + Math.floor(next() * 18);
    const year = month > 12 ? 2026 : 2025;
    distractors.push(memory(
      `distractor:${seed}:${index}`,
      `${title} ${index}`,
      `${body} ${pick(next, DISTRACTOR_FILLERS)}`,
      { createdAt: `${year}-${String(((month - 1) % 12) + 1).padStart(2, '0')}-${String(1 + (index % 27)).padStart(2, '0')}T00:00:00.000Z` },
    ));
  }
  return distractors;
}

export function buildHardCorpus(seed) {
  const { anchors, queries, specs } = buildAnchors(random(ANCHOR_SEED));
  const distractors = buildDistractors(seed, specs, 1000 - anchors.length);
  return {
    seed,
    projectId: HARD_PROJECT,
    memories: [...anchors, ...distractors],
    queries,
  };
}

export function anchorsOf(corpus) {
  return corpus.memories.filter((entry) => !entry.key.startsWith('distractor:'));
}

export function anchorsHash(corpus) {
  return crypto.createHash('sha256').update(JSON.stringify(anchorsOf(corpus))).digest('hex');
}

export function queriesHash(corpus) {
  return crypto.createHash('sha256').update(JSON.stringify(corpus.queries)).digest('hex');
}

export function corpusHash(corpus) {
  const payload = JSON.stringify({
    seed: corpus.seed,
    memories: corpus.memories.map((entry) => [entry.key, entry.title, entry.body, entry.scope, entry.group || null]),
    queries: corpus.queries,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export const HARD_CATEGORIES = [
  'exact',
  'paraphrase-ru-en',
  'paraphrase-zh-ru',
  'multi-hop',
  'near-duplicate-trap',
  'negation',
  'temporal-stale',
  'scoped',
  'long-body-needle',
  'code-identifiers',
  'adversarial-distractor',
];
