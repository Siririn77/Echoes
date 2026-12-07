/**
 * Сборка контекста слоями: сначала по строке на каждую находку,
 * потом подробности только у тех, кому хватило бюджета.
 * Так читатель видит весь набор до того, как утонет в первой записи.
 */
export function buildLayeredContext({
  results = [],
  budgetChars = 1200,
  summaryChars = 160,
  detailCount = 2,
  idOf = (item) => item.memory?.id ?? item.id ?? null,
  memoryOf = (item) => item.memory ?? item,
  labelOf = null,
} = {}) {
  const rows = results.filter((item) => idOf(item) && memoryOf(item));
  if (rows.length === 0) return { text: '', ids: [], layers: { summaries: 0, details: 0 } };

  const lines = [];
  const ids = [];
  let used = 0;
  let details = 0;

  rows.forEach((item, index) => {
    if (used >= budgetChars) return;
    const memory = memoryOf(item);
    const title = clip(oneLine(memory.title || memory.body), 80);
    const gist = clip(oneLine(memory.gist || '') || oneLine(memory.body), summaryChars);
    const label = labelOf ? labelOf(item) : `${idOf(item)} — ${title}`;
    const line = `${label}${gist ? `: ${gist}` : ''}`;
    const room = budgetChars - used;
    if (line.length + 1 > room) return;

    lines.push(line);
    ids.push(idOf(item));
    used += line.length + 1;

    if (index >= detailCount) return;
    const remaining = budgetChars - used;
    if (remaining < 120) return;
    const excerpt = clip(oneLine(memory.body), Math.min(remaining - 20, 600));
    if (!excerpt) return;
    lines.push(`  ${idOf(item)}: ${excerpt}`);
    used += excerpt.length + 20;
    details += 1;
  });

  return {
    text: lines.join('\n'),
    ids,
    layers: { summaries: ids.length, details },
  };
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function clip(value, limit) {
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}
