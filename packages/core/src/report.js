'use strict';
// Text report behind `tallyscope-ai suggest`: runs the suggestion rules over a window of usage and prints every
// measurement next to its threshold (including rules that stayed silent), so thresholds can be tuned on real usage.
const { buildSuggestions, SUGGESTION_THRESHOLDS: T } = require('./suggestions');
const { windowFor } = require('./dashboard');

const SOURCES = ['claude-code', 'copilot'];
const sourceOf = (e) => e.source ?? 'claude-code';
const SPEND = { 'claude-code': { label: 'USD', of: (e) => e.costUsd ?? 0, has: (e) => e.costUsd !== undefined }, copilot: { label: 'AI Credits', of: (e) => e.aiCredits ?? 0, has: (e) => e.aiCredits !== undefined } };
const RANGES = ['today', '7d', '30d'];

function fmt(v, kind) {
  if (!Number.isFinite(v)) return '-';
  if (kind === 'pct') return (v * 100).toFixed(1) + '%';
  if (kind === 'x') return v.toFixed(2) + 'x';
  return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/**
 * @param {object[]} allEvents ledger events
 * @param {{range?:string, source?:string, now?:number}} [opts] range defaults to 30d; source defaults like the dashboard
 * @returns {string} the report, ready to print
 */
function suggestReport(allEvents, { range = '30d', source = null, now = Date.now() } = {}) {
  if (!RANGES.includes(range)) throw new Error(`range must be one of ${RANGES.join(', ')}`);
  const present = SOURCES.filter((s) => allEvents.some((e) => sourceOf(e) === s));
  if (!SPEND[source]) source = present.includes('claude-code') || !present.length ? 'claude-code' : present[0];
  const w = windowFor(range, now);
  const events = allEvents.filter((e) => sourceOf(e) === source && e.tsMs !== undefined && e.tsMs >= w.start && e.tsMs < w.end + 1);
  const reqs = events.filter((e) => e.kind !== 'tool' && e.kind !== 'error');
  const errors = events.filter((e) => e.kind === 'error').length;
  const sp = SPEND[source];
  const out = [];
  const total = reqs.reduce((a, e) => a + sp.of(e), 0);
  out.push(`Tallyscope suggestions: ${source}, ${w.title.toLowerCase()}`);
  out.push(`${reqs.length} requests, ${errors} failed attempts, ${new Set(reqs.map((e) => e.sessionId ?? 'unknown')).size} sessions, spend ${fmt(total)} ${sp.label}`);
  const cnt = (f) => reqs.filter(f).length;
  out.push(`Data available: spend on ${cnt(sp.has)}/${reqs.length}, effort on ${cnt((e) => e.effort)}/${reqs.length}, prompt id on ${cnt((e) => e.promptId)}/${reqs.length}, cache tokens on ${cnt((e) => e.cacheReadTokens || e.cacheWriteTokens)}/${reqs.length}`);
  if (reqs.length < T.MIN_REQUESTS) {
    out.push('', `Fewer than ${T.MIN_REQUESTS} requests in this window: suggestions stay silent. Try a longer range (7d, 30d).`);
    return out.join('\n');
  }
  const trace = [];
  const fired = buildSuggestions({ reqs, errors, source, costOf: sp.of, trace });
  const rows = [['rule', 'measurement', 'value', 'threshold', 'met']].concat(trace.map((t) => [t.rule, t.metric, fmt(t.value, t.fmt), fmt(t.threshold, t.fmt), t.fires ? 'YES' : 'no']));
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  out.push('', ...rows.map((r) => r.map((c, i) => (i === 2 || i === 3 ? c.padStart(width[i]) : c.padEnd(width[i]))).join('  ').trimEnd()));
  out.push('', fired.length ? `Would show ${fired.length} suggestion${fired.length > 1 ? 's' : ''}:` : 'Would show no suggestions.');
  for (const s of fired) out.push(`  [${s.severity}] ${s.title}`, `      ${s.evidence}`, ...(s.estSaving != null ? [`      up to ${fmt(s.estSaving)} ${sp.label} saved`] : []));
  return out.join('\n');
}

module.exports = { suggestReport };
