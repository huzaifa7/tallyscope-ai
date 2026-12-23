'use strict';
// Pure aggregation for the dashboard: events in, one plain-JSON payload out (no VS Code, no I/O).
// Every figure on the page comes from here, so the tiles always agree with each other.
// Days and hours are the machine's LOCAL calendar, because "today" means the user's today.
// One tool at a time: Claude Code spend is reported USD, GitHub Copilot spend is reported AI Credits.
// The two units are never added together, so every "cost" figure below is in the chosen tool's unit.
const { buildSuggestions } = require('./suggestions');

const isRequest = (e) => e.kind !== 'tool' && e.kind !== 'error'; // old lines have no kind: they are requests
const sourceOf = (e) => e.source ?? 'claude-code'; // lines from before Copilot support have no source
const SOURCES = ['claude-code', 'copilot'];
const SPEND = { 'claude-code': { unit: 'usd', of: (e) => e.costUsd ?? 0 }, copilot: { unit: 'credits', of: (e) => e.aiCredits ?? 0 } };
const promptOf = (e) => (e.inputTokens || 0) + (e.cacheReadTokens || 0) + (e.cacheWriteTokens || 0); // Claude input excludes cache

function dayStart(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function addDays(ms, n) { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); }
function addHours(ms, n) { const d = new Date(ms); d.setHours(d.getHours() + n); return d.getTime(); }

/** @returns {{start,end,prevStart,prevEnd,unit,title,prevLabel}} */
function windowFor(range, now) {
  const today = dayStart(now);
  if (range === '7d') {
    const start = addDays(today, -6);
    return { start, end: now, prevStart: addDays(start, -7), prevEnd: start, unit: 'day', title: 'Last 7 days', prevLabel: 'the previous 7 days' };
  }
  if (range === '30d') {
    const start = addDays(today, -29);
    return { start, end: now, prevStart: addDays(start, -30), prevEnd: start, unit: 'day', title: 'Last 30 days', prevLabel: 'the previous 30 days' };
  }
  // Today vs yesterday UP TO THIS TIME, so a morning reading isn't compared with a whole day.
  return { start: today, end: now, prevStart: addDays(today, -1), prevEnd: addDays(now, -1), unit: 'hour', title: 'Today', prevLabel: 'yesterday at this time' };
}

function bucketStarts(w) {
  const out = [];
  for (let t = w.start; t <= w.end; t = w.unit === 'hour' ? addHours(t, 1) : addDays(t, 1)) out.push(t);
  return out;
}

const within = (e, a, b) => e.tsMs !== undefined && e.tsMs >= a && e.tsMs < b;
const SKILLS_SHOWN = 5;
const top = (arr, n, key) => [...arr].sort((x, y) => y[key] - x[key]).slice(0, n);

function percentile(sorted, p) { // nearest-rank
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

function totals(events, a, b, costOf) {
  const t = { cost: 0, requests: 0, errors: 0, cacheRead: 0, prompt: 0 };
  for (const e of events) {
    if (!within(e, a, b)) continue;
    if (e.kind === 'error') { t.errors++; continue; }
    if (e.kind === 'tool') continue;
    t.cost += costOf(e); t.requests++; t.cacheRead += e.cacheReadTokens || 0; t.prompt += promptOf(e);
  }
  t.cacheHit = t.prompt ? t.cacheRead / t.prompt : null;
  return t;
}

/** Fold everything past the top `n` rows (by `key`) into one "Other" row, summing `sums`. */
function foldOther(rows, n, key, sums) {
  const sorted = [...rows].sort((x, y) => y[key] - x[key]);
  if (sorted.length <= n) return sorted;
  const head = sorted.slice(0, n - 1), rest = sorted.slice(n - 1);
  const other = { name: 'Other' };
  for (const s of sums) other[s] = rest.reduce((acc, r) => acc + r[s], 0);
  return [...head, other];
}

/**
 * @param {object[]} allEvents ledger events (requests, errors, tools) from every tool
 * @param {{range?:'today'|'7d'|'30d', now?:number, source?:'claude-code'|'copilot'|null}} [opts]
 *   source null/omitted = Claude Code if it has data, else the first tool that does
 */
function buildDashboard(allEvents, { range = 'today', now = Date.now(), source = null } = {}) {
  const sources = SOURCES.filter((s) => allEvents.some((e) => sourceOf(e) === s));
  if (!SPEND[source]) source = sources.includes('claude-code') || !sources.length ? 'claude-code' : sources[0];
  const events = allEvents.filter((e) => sourceOf(e) === source);
  const costOf = SPEND[source].of;
  const w = windowFor(range, now);
  const inRange = events.filter((e) => within(e, w.start, w.end + 1));
  const reqs = inRange.filter(isRequest);

  // Stable model order across ALL history, so a model keeps its colour whatever range is shown.
  const modelOrder = [];
  for (const e of [...events].filter(isRequest).sort((x, y) => (x.tsMs ?? 0) - (y.tsMs ?? 0)))
    if (e.model && !modelOrder.includes(e.model)) modelOrder.push(e.model);

  const cur = totals(events, w.start, w.end + 1, costOf), prev = totals(events, w.prevStart, w.prevEnd, costOf);

  // time buckets
  const starts = bucketStarts(w);
  const idx = (ts) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= ts) i++; return i; };
  const buckets = starts.map((t) => ({ t, cost: 0, requests: 0, errors: 0, byModel: {}, cacheRead: 0, prompt: 0 }));
  for (const e of inRange) if (e.kind === 'error') buckets[idx(e.tsMs)].errors++;
  for (const e of reqs) {
    const b = buckets[idx(e.tsMs)];
    b.cost += costOf(e); b.requests++; b.cacheRead += e.cacheReadTokens || 0; b.prompt += promptOf(e);
    const m = e.model ?? 'unknown';
    b.byModel[m] = (b.byModel[m] ?? 0) + costOf(e);
  }
  const series = buckets.map((b) => ({ t: b.t, cost: b.cost, requests: b.requests, errors: b.errors, byModel: b.byModel, cacheHit: b.prompt ? b.cacheRead / b.prompt : null }));

  // latency (time to first token): only requests recorded after ttft started being stored
  const ttfts = reqs.map((e) => e.ttftMs).filter((v) => typeof v === 'number').sort((x, y) => x - y);

  // breakdowns
  const model = new Map(), bySrc = new Map(), session = new Map(), prompt = new Map(), tool = new Map(), status = new Map();
  const mix = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const e of reqs) {
    const m = model.get(e.model ?? 'unknown') ?? { name: e.model ?? 'unknown', cost: 0, requests: 0 }; m.cost += costOf(e); m.requests++; model.set(m.name, m);
    const s = bySrc.get(e.querySource ?? 'unknown') ?? { name: e.querySource ?? 'unknown', cost: 0, requests: 0 }; s.cost += costOf(e); s.requests++; bySrc.set(s.name, s);
    mix.input += e.inputTokens || 0; mix.output += e.outputTokens || 0; mix.cacheRead += e.cacheReadTokens || 0; mix.cacheWrite += e.cacheWriteTokens || 0;
    const sid = e.sessionId ?? 'unknown';
    const x = session.get(sid) ?? { id: sid, cost: 0, requests: 0, firstMs: e.tsMs, lastMs: e.tsMs, models: new Set() };
    x.cost += costOf(e); x.requests++; x.firstMs = Math.min(x.firstMs, e.tsMs); x.lastMs = Math.max(x.lastMs, e.tsMs); x.models.add(e.model ?? 'unknown'); session.set(sid, x);
    if (e.promptId) {
      const p = prompt.get(e.promptId) ?? { id: e.promptId, cost: 0, requests: 0, tools: 0, startMs: Infinity, endMs: 0 };
      p.cost += costOf(e); p.requests++; p.startMs = Math.min(p.startMs, e.tsMs - (e.durationMs || 0)); p.endMs = Math.max(p.endMs, e.tsMs); prompt.set(e.promptId, p);
    }
  }
  for (const e of inRange) {
    if (e.kind === 'tool') {
      const t = tool.get(e.tool ?? 'unknown') ?? { name: e.tool ?? 'unknown', calls: 0, failures: 0, ms: 0, timed: 0 };
      t.calls++; if (!e.success) t.failures++; if (typeof e.durationMs === 'number') { t.ms += e.durationMs; t.timed++; } tool.set(t.name, t);
      if (e.promptId && prompt.has(e.promptId)) prompt.get(e.promptId).tools++;
    } else if (e.kind === 'error') {
      // Claude Code errors carry an HTTP status; Copilot's carry an error type (e.g. ModelCallError) and no status.
      const k = (source === 'copilot' ? e.error : e.statusCode) ?? 'unknown'; status.set(k, (status.get(k) ?? 0) + 1);
    }
  }

  // Skills. A "use" is one skill active within one prompt, so a skill that runs many requests is still one use.
  // Claude Code tags every request with the active skill, so its cost and requests are the tool's own figures.
  // Copilot only records the skill TOOL CALL, so each request is attributed to the latest skill called earlier in
  // the same prompt: an estimate (skillsEstimated), because the skill's effect on later calls cannot be isolated.
  const skill = new Map();
  const credit = (name, promptKey, e) => {
    const x = skill.get(name) ?? { name, uses: new Set(), requests: 0, cost: 0 };
    x.uses.add(promptKey); if (e) { x.requests++; x.cost += costOf(e); } skill.set(name, x);
  };
  if (source === 'copilot') {
    const calls = new Map();
    for (const e of inRange) if (e.kind === 'tool' && e.skill && e.promptId) (calls.get(e.promptId) ?? calls.set(e.promptId, []).get(e.promptId)).push(e);
    for (const [pid, list] of calls) {
      list.sort((a, b) => a.tsMs - b.tsMs);
      for (const c of list) credit(c.skill, pid, null);
      for (const e of reqs) {
        if (e.promptId !== pid) continue;
        const latest = [...list].reverse().find((c) => c.tsMs < e.tsMs);
        if (latest) credit(latest.skill, pid, e);
      }
    }
  } else {
    for (const e of reqs) if (e.skill) credit(e.skill, e.promptId ?? `${e.sessionId ?? 'unknown'}@${e.tsMs}`, e);
  }
  const skills = [...skill.values()].map((x) => ({ name: x.name, uses: x.uses.size, requests: x.requests, cost: x.cost }))
    .sort((a, b) => b.uses - a.uses || b.cost - a.cost || a.name.localeCompare(b.name)).slice(0, SKILLS_SHOWN);

  return {
    range, title: w.title, prevLabel: w.prevLabel, unit: w.unit, now, start: w.start,
    source, sources, spendUnit: SPEND[source].unit, // 'usd' | 'credits': how every cost figure is to be read
    modelOrder,
    kpi: {
      cost: { value: cur.cost, prev: prev.cost },
      requests: { value: cur.requests, prev: prev.requests },
      cacheHit: { value: cur.cacheHit, prev: prev.cacheHit },
      errors: { value: cur.errors, prev: prev.errors },
      ttft: { median: percentile(ttfts, 0.5), p95: percentile(ttfts, 0.95), n: ttfts.length },
    },
    series,
    modelShare: foldOther([...model.values()], 6, 'cost', ['cost', 'requests']),
    bySource: foldOther([...bySrc.values()], 7, 'cost', ['cost', 'requests']),
    tokenMix: mix,
    sessions: top([...session.values()].map((s) => ({ ...s, models: [...s.models] })), 8, 'cost'),
    tools: top([...tool.values()].map((t) => ({ name: t.name, calls: t.calls, failures: t.failures, avgMs: t.timed ? t.ms / t.timed : null })), 8, 'calls'),
    skills, skillsEstimated: source === 'copilot',
    suggestions: buildSuggestions({ reqs, errors: cur.errors, source, costOf }),
    errorsByStatus: [...status.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count),
    prompts: top([...prompt.values()].map((p) => ({ id: p.id, cost: p.cost, requests: p.requests, tools: p.tools, startMs: p.startMs, durationMs: p.endMs - p.startMs })), 8, 'cost'),
    recent: [...reqs].sort((a, b) => b.tsMs - a.tsMs).slice(0, 20).map((e) => ({
      tsMs: e.tsMs, model: e.model, source: e.querySource, input: e.inputTokens || 0, output: e.outputTokens || 0,
      cacheRead: e.cacheReadTokens || 0, cost: source === 'copilot' ? e.aiCredits : e.costUsd, ttftMs: e.ttftMs,
    })),
  };
}

module.exports = { buildDashboard, windowFor };
