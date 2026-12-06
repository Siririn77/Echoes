import { semanticStats } from './embeddings.mjs';

const CHARS_PER_TOKEN = 3.6;
const GIST_LONG_BODY = 200;

function estimateTokens(chars) {
  return Math.round(Number(chars || 0) / CHARS_PER_TOKEN);
}

function lengthFn(dialect) {
  return dialect === 'mysql' || dialect === 'mariadb' ? 'CHAR_LENGTH' : 'LENGTH';
}

function number(value) {
  return Number(value || 0);
}

export async function efficiencyReport(db, { days = 0, limit = 5 } = {}) {
  const windowDays = Math.max(0, Number(days) || 0);
  const since = windowDays > 0 ? new Date(Date.now() - windowDays * 86400000).toISOString() : null;
  const where = since ? 'WHERE ts >= ?' : '';
  const params = since ? [since] : [];

  const reasonRows = await db.prepare(`SELECT reason,
      COUNT(*) AS injections,
      COALESCE(SUM(bytes), 0) AS bytes,
      COUNT(DISTINCT session_id) AS sessions
    FROM injections ${where}
    GROUP BY reason
    ORDER BY bytes DESC`).all(...params);

  const byReason = {};
  let totalBytes = 0;
  for (const row of reasonRows) {
    const bytes = number(row.bytes);
    totalBytes += bytes;
    byReason[row.reason] = {
      injections: number(row.injections),
      sessions: number(row.sessions),
      bytes,
      tokens: estimateTokens(bytes),
    };
  }

  const sessions = number((await db.prepare(
    `SELECT COUNT(DISTINCT session_id) AS n FROM injections ${where}`,
  ).get(...params)).n);

  const counters = await db.prepare(`SELECT
      COALESCE(SUM(injected_count), 0) AS injected,
      COALESCE(SUM(expanded_count), 0) AS expanded,
      COALESCE(SUM(use_count), 0) AS used,
      COALESCE(SUM(success_count), 0) AS success,
      COALESCE(SUM(failure_count), 0) AS failure
    FROM memories`).get();

  const deadRow = await db.prepare(`SELECT COUNT(*) AS n FROM memories
    WHERE status = 'active' AND injected_count >= 3 AND expanded_count = 0 AND use_count = 0`).get();
  const deadSamples = await db.prepare(`SELECT id, title, injected_count FROM memories
    WHERE status = 'active' AND injected_count >= 3 AND expanded_count = 0 AND use_count = 0
    ORDER BY injected_count DESC LIMIT ?`).all(Math.max(1, Math.min(20, Number(limit) || 5)));

  const len = lengthFn(db.dialect);
  const gistRow = await db.prepare(`SELECT
      COUNT(*) AS active,
      COALESCE(SUM(CASE WHEN gist IS NOT NULL AND gist != '' THEN 1 ELSE 0 END), 0) AS with_gist,
      COALESCE(SUM(CASE WHEN protected = 0 AND gist IS NOT NULL AND gist != ''
        AND ${len}(body) > ${len}(gist)
        THEN ${len}(body) - ${len}(gist) ELSE 0 END), 0) AS saved_chars
    FROM memories WHERE status = 'active'`).get();
  const pendingGistRow = await db.prepare(`SELECT COUNT(*) AS n FROM memories
    WHERE status != 'deleted' AND (gist IS NULL OR gist = '') AND ${len}(body) > ?`)
    .get(GIST_LONG_BODY);
  const linkRow = await db.prepare('SELECT COUNT(*) AS n FROM links').get();

  const injected = number(counters.injected);
  const expanded = number(counters.expanded);
  let success = number(counters.success);
  let failure = number(counters.failure);
  if (since) {
    const outcomeRows = await db.prepare(`SELECT action, COUNT(*) AS n FROM events
      WHERE ts >= ? AND action IN ('outcome_success', 'outcome_failure')
      GROUP BY action`).all(since);
    for (const row of outcomeRows) {
      if (row.action === 'outcome_success') success = number(row.n);
      if (row.action === 'outcome_failure') failure = number(row.n);
    }
  }
  const active = number(gistRow.active);
  const withGist = number(gistRow.with_gist);
  const savedChars = number(gistRow.saved_chars);

  return {
    windowDays: windowDays || null,
    since,
    sessions,
    tokens: {
      total: estimateTokens(totalBytes),
      chars: totalBytes,
      perSession: sessions > 0 ? Math.round(estimateTokens(totalBytes) / sessions) : 0,
      byReason,
    },
    recall: {
      injected,
      expanded,
      used: number(counters.used),
      expansionsPerInjection: injected > 0 ? Number((expanded / injected).toFixed(3)) : 0,
      deadWeight: number(deadRow.n),
      deadSamples,
    },
    outcomes: {
      success,
      failure,
      windowed: Boolean(since),
      tokensPerSuccess: success > 0 ? Math.round(estimateTokens(totalBytes) / success) : null,
    },
    gist: {
      active,
      withGist,
      coverage: active > 0 ? Number((withGist / active).toFixed(3)) : 0,
      pendingBackfill: number(pendingGistRow.n),
      estimatedSavedChars: savedChars,
      estimatedSavedTokens: estimateTokens(savedChars),
    },
    links: number(linkRow.n),
    semantic: await semanticStats(db),
  };
}

export function formatEfficiency(report) {
  const lines = [];
  const window = report.windowDays ? `last ${report.windowDays} days` : 'all time';
  lines.push(`window: ${window}`);
  lines.push(`sessions: ${report.sessions}`);
  lines.push(`tokens: ${report.tokens.total} (${report.tokens.chars} chars), ${report.tokens.perSession} per session`);
  for (const [reason, value] of Object.entries(report.tokens.byReason)) {
    lines.push(`  ${reason.padEnd(16)} ${String(value.tokens).padStart(8)} tok  ${String(value.bytes).padStart(9)} B  ${value.injections} injections  ${value.sessions} sessions`);
  }
  lines.push(`recall: ${report.recall.injected} injected, ${report.recall.expanded} expanded (${report.recall.expansionsPerInjection} per injection), dead weight ${report.recall.deadWeight}`);
  lines.push(`outcomes: ${report.outcomes.success} success, ${report.outcomes.failure} failure${report.outcomes.tokensPerSuccess != null ? `, ${report.outcomes.tokensPerSuccess} tok per success` : ''}`);
  lines.push(`gist: ${report.gist.withGist}/${report.gist.active} active (${Math.round(report.gist.coverage * 100)}%), backfill pending ${report.gist.pendingBackfill}, saves ~${report.gist.estimatedSavedChars} chars (~${report.gist.estimatedSavedTokens} tok)`);
  lines.push(`links: ${report.links}`);
  lines.push(`semantic: ${report.semantic.embedded}/${report.semantic.active} active embedded (${Math.round(report.semantic.coverage * 100)}%)${report.semantic.model ? `, model ${report.semantic.model}` : ''}`);
  if (report.recall.deadSamples.length > 0) {
    lines.push('dead weight samples:');
    for (const sample of report.recall.deadSamples) {
      lines.push(`  ${sample.id}  injected ${sample.injected_count}x  ${sample.title}`);
    }
  }
  return lines.join('\n');
}
