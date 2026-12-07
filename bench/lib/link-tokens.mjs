// Дешёвые связи между сессиями без языковой модели: общие редкие слова.
// Это проверка гипотезы «графовая рука полезна, когда рёбра вообще есть»;
// если гипотеза не подтвердится, файл остаётся в bench и в lib не переезжает.

const STOP = new Set([
  'that', 'this', 'with', 'have', 'from', 'they', 'them', 'then', 'than', 'there', 'their',
  'what', 'when', 'where', 'which', 'would', 'could', 'should', 'about', 'because', 'after',
  'before', 'still', 'just', 'like', 'really', 'think', 'know', 'want', 'going', 'gonna',
  'yeah', 'okay', 'well', 'some', 'more', 'much', 'very', 'also', 'into', 'over', 'your',
]);

export function tokenise(text) {
  const words = String(text ?? '').toLowerCase().match(/[\p{L}\p{N}_/.-]{4,}/gu) || [];
  const tokens = new Set();
  for (const word of words) {
    if (STOP.has(word)) continue;
    tokens.add(word);
  }
  return tokens;
}

/**
 * Возвращает рёбра `{src, dst, score}` по общим редким словам.
 * Степень узла ограничена: иначе частые термины соединят всё со всем и обход
 * вернёт случайные сессии вместо соседей по смыслу.
 */
export function linkRows(rows, { topK = 3, minShared = 2, maxDfShare = 0.05 } = {}) {
  const tokensById = new Map(rows.map((row) => [row.id, tokenise(`${row.title}\n${row.body}`)]));
  const df = new Map();
  for (const tokens of tokensById.values()) {
    for (const token of tokens) df.set(token, (df.get(token) || 0) + 1);
  }
  const ceiling = Math.max(2, Math.floor(rows.length * maxDfShare));

  const index = new Map();
  for (const [id, tokens] of tokensById) {
    for (const token of tokens) {
      if (df.get(token) > ceiling) continue;
      if (!index.has(token)) index.set(token, []);
      index.get(token).push(id);
    }
  }

  const overlaps = new Map();
  for (const ids of index.values()) {
    if (ids.length < 2 || ids.length > ceiling) continue;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = ids[i] < ids[j] ? `${ids[i]}|${ids[j]}` : `${ids[j]}|${ids[i]}`;
        overlaps.set(key, (overlaps.get(key) || 0) + 1);
      }
    }
  }

  const best = new Map();
  for (const [key, shared] of overlaps) {
    if (shared < minShared) continue;
    const [left, right] = key.split('|');
    push(best, left, { id: right, shared });
    push(best, right, { id: left, shared });
  }

  const edges = [];
  for (const [src, neighbours] of best) {
    neighbours
      .sort((a, b) => b.shared - a.shared)
      .slice(0, topK)
      .forEach((neighbour) => edges.push({ src, dst: neighbour.id, score: neighbour.shared }));
  }
  return edges;
}

function push(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}
