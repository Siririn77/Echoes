import { extractCandidates } from './extract.mjs';
import { addMemory } from './store.mjs';
import { listEpisodes, markEpisodesDistilled } from './episodes.mjs';
import { runMaintenance } from './maintenance.mjs';
import { suggestLinksFromEntities, writeSuggestions } from './link-suggest.mjs';
import { countProposed, edgeCoverage } from './links.mjs';
import { applyUpdate, updateStatus } from './update.mjs';

/**
 * Полный цикл консолидации: дистилляция сессионного опыта, графизация,
 * обслуживание. Каждый этап можно выключить, но по умолчанию идут все —
 * иначе «консолидация» превращается в одно из действий под другим именем.
 */
export async function runMemoryCycle(db, {
  config,
  projectId = null,
  sessionId = null,
  distill = true,
  graphify = true,
  maintain = true,
  dryRun = false,
  now = Date.now(),
  distiller = null,
  actor = 'agent',
} = {}) {
  const started = Date.now();
  const report = {
    projectId,
    dryRun: Boolean(dryRun),
    distilled: { episodes: 0, memories: 0, skipped: 0 },
    graph: { entities: 0, proposed: 0, skippedGroups: 0, coverage: null },
    maintenance: null,
    seconds: 0,
  };

  if (distill) {
    report.distilled = await distilEpisodes(db, {
      config, projectId, sessionId, distiller, actor, dryRun,
    });
  }

  const before = graphify ? await edgeCoverage(db, { projectId }) : null;
  if (graphify) {
    const suggestions = await suggestLinksFromEntities(db, { projectId, limit: Number(config.links?.suggestLimit) || 200 });
    const written = dryRun ? 0 : await writeSuggestions(db, suggestions, { actor });
    report.graph = {
      entities: suggestions.entities,
      proposed: dryRun ? suggestions.proposed : written,
      skippedGroups: suggestions.skipped,
      coverage: before,
      pending: await countProposed(db, { projectId }),
    };
  }

  if (maintain && !dryRun) {
    report.maintenance = await runMaintenance(db, { config, now, full: true });
  }

  // Раз в сутки проверяем, не появился ли новый коммит. Применяем только если
  // в конфиге явно включено: молча подменять работающий код нельзя.
  try {
    report.update = await updateStatus(db, { config, now });
    if (report.update?.available && config.update?.autoApply) {
      report.update.applied = await applyUpdate(db, { config });
    }
  } catch (error) {
    report.update = { error: String(error.message || error) };
  }

  report.seconds = Math.round((Date.now() - started) / 100) / 10;
  return report;
}

/**
 * Дистиллятор на модели: те же факты, что пишет путь записи, но по тексту эпизода.
 * Правила ловят полтора процента эпизодов, поэтому без модели стадия почти пустая.
 */
export function llmDistiller(config, { fetchImpl = globalThis.fetch, max = 3 } = {}) {
  return async (text) => {
    const { chatFromConfig, extractFacts } = await import('./facts.mjs');
    const chat = chatFromConfig(config, { fetchImpl });
    const facts = await extractFacts(text, { chat, max });
    return facts.map((fact) => ({
      body: fact.text,
      title: fact.text.slice(0, 120),
      kind: 'fact',
      importance: 0.6,
      confidence: 0.7,
      entities: fact.entities,
      eventDate: fact.eventDate,
    }));
  };
}

async function distilEpisodes(db, { config, projectId, sessionId, distiller, actor, dryRun }) {
  const episodes = await listEpisodes(db, { status: 'raw', limit: Number(config.distillBatchLimit) || 50, sessionId });
  const outcome = { episodes: episodes.length, memories: 0, skipped: 0, ids: [] };
  if (episodes.length === 0 || dryRun) return outcome;

  for (const episode of episodes) {
    const text = [episode.userPrompt, episode.responseText].filter(Boolean).join('\n');
    const candidates = text.trim()
      ? (distiller ? await distiller(text) : extractCandidates(episode.userPrompt || '', { max: 3 }))
      : [];
    if (candidates.length === 0) {
      outcome.skipped += 1;
      outcome.ids.push(episode.id);
      continue;
    }
    for (const candidate of candidates) {
      // Сущности из дистилляции становятся тегами: именно они потом дают
      // предложения связей, поэтому терять их здесь нельзя.
      const tags = (candidate.entities || []).map((name) => `entity:${name}`);
      await addMemory(db, {
        body: candidate.body,
        title: candidate.title,
        kind: candidate.kind,
        scope: 'project',
        projectId: projectId || episode.projectId,
        sessionId: sessionId || episode.sessionId,
        importance: candidate.importance ?? 0.55,
        confidence: candidate.confidence ?? 0.6,
        tags,
        validFrom: candidate.eventDate || undefined,
        source: { session: episode.sessionId, agent: actor },
        actor,
      });
      outcome.memories += 1;
    }
    outcome.ids.push(episode.id);
  }

  await markEpisodesDistilled(db, outcome.ids);
  return outcome;
}
