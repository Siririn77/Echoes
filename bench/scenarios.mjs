const TOPICS = [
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
];

function memory(index, role, title, body, importance) {
  return { key: `${index}:${role}`, title, body, importance };
}

export function buildCorpus() {
  const memories = [];
  const queries = [];

  TOPICS.forEach(([en, ru, zh], index) => {
    const prefix = `${index + 1}`;
    memories.push(
      memory(index, 'exact', `${en} deployment`, `${en} deployment runs through Helm chart ${prefix}.`, 0.7),
      memory(index, 'paraphrase', `${en} release path`, `We ship ${en} with a Kubernetes rollout.`, 0.7),
      memory(index, 'russian', `${en} настройка`, `Настройка сервиса ${ru} использует Docker Compose.`, 0.7),
      memory(index, 'chinese', `${zh}配置`, `${zh}部署使用 Docker Compose 配置文件。`, 0.7),
      memory(index, 'duplicate-a', `${en} notes A`, `${en} uses pnpm and Node.`, 0.5),
      memory(index, 'duplicate-b', `${en} notes B`, `${en} uses pnpm and Node.`, 0.5),
      memory(index, 'stale', `${en} legacy deploy`, `${en} deployment used rsync scripts.`, 0.4),
    );

    queries.push(
      {
        text: `Where does ${en} deployment run?`,
        category: 'exact',
        expected: [`${index}:exact`],
        duplicateGroup: null,
        stale: null,
      },
      {
        text: `How do we ship ${en}?`,
        category: 'paraphrase',
        expected: [`${index}:paraphrase`],
        duplicateGroup: null,
        stale: null,
      },
      {
        text: `Где настраивается сервис ${ru}?`,
        category: 'russian',
        expected: [`${index}:russian`],
        duplicateGroup: null,
        stale: null,
      },
      {
        text: `${zh}部署使用什么配置？`,
        category: 'chinese',
        expected: [`${index}:chinese`],
        duplicateGroup: null,
        stale: null,
      },
      {
        text: `What does ${en} use?`,
        category: 'duplicate',
        expected: [`${index}:duplicate-a`, `${index}:duplicate-b`],
        duplicateGroup: en,
        stale: null,
      },
      {
        text: `How do we deploy ${en}?`,
        category: 'stale',
        expected: [`${index}:exact`],
        duplicateGroup: null,
        stale: [`${index}:stale`],
      },
    );
  });

  return { memories, queries };
}
