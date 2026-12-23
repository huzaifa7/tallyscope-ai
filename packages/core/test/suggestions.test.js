'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildSuggestions, buildDashboard } = require('../src');

let n = 0;
const usd = (e) => e.costUsd ?? 0;
const req = (o = {}) => ({ kind: 'request', id: 'r' + n++, tsMs: 1000 + n, model: 'sonnet', inputTokens: 100, outputTokens: 1000, cacheReadTokens: 9000, cacheWriteTokens: 100, costUsd: 0.1, sessionId: 's1', ...o });
const many = (k, o) => Array.from({ length: k }, () => req(typeof o === 'function' ? o() : o));
const ids = (r) => r.map((x) => x.id);
const run = (reqs, extra = {}) => buildSuggestions({ reqs, source: 'claude-code', costOf: usd, ...extra });

test('too little data: no suggestions at all', () => {
  assert.deepEqual(run(many(19, { cacheReadTokens: 0 })), []);
});

test('healthy usage produces nothing', () => {
  assert.deepEqual(run(many(40)), []);
});

test('low cache hit rate, with tool-specific advice', () => {
  const reqs = many(30, { cacheReadTokens: 1000, inputTokens: 9000, cacheWriteTokens: 0 });
  const c = run(reqs).find((x) => x.id === 'low-cache-hit');
  assert.ok(c); assert.match(c.evidence, /10%/); assert.match(c.detail, /CLAUDE\.md/);
  assert.match(buildSuggestions({ reqs, source: 'copilot', costOf: usd }).find((x) => x.id === 'low-cache-hit').detail, /new chat|one conversation/);
});

test('small prompts are not flagged for cache', () => {
  assert.ok(!ids(run(many(30, { cacheReadTokens: 0, inputTokens: 500, cacheWriteTokens: 0 }))).includes('low-cache-hit'));
});

test('context growth within one session', () => {
  const reqs = Array.from({ length: 24 }, (_, i) => req({ tsMs: 1000 + i, cacheReadTokens: 20000 + i * 8000, inputTokens: 0, cacheWriteTokens: 0 }));
  const c = run(reqs).find((x) => x.id === 'context-growth');
  assert.ok(c); assert.match(c.detail, /\/compact/);
  // same prompts spread over many short sessions: not growth
  assert.ok(!ids(run(reqs.map((e, i) => ({ ...e, sessionId: 's' + i })))).includes('context-growth'));
});

test('model mismatch: pricey model on short answers, with an upper-bound saving', () => {
  const big = many(20, { model: 'opus', outputTokens: 50, costUsd: 0.5, cacheReadTokens: 9000 });
  const small = many(20, { model: 'haiku', costUsd: 0.05 });
  const m = run([...big, ...small]).find((x) => x.id === 'model-mismatch');
  assert.ok(m); assert.match(m.evidence, /opus/);
  assert.ok(Math.abs(m.estSaving - 20 * (0.5 - 0.05)) < 1e-9);
  // the pricey model doing heavy work is fine
  assert.ok(!ids(run([...many(20, { model: 'opus', outputTokens: 5000, costUsd: 0.5 }), ...small])).includes('model-mismatch'));
});

test('high effort, cache-write churn (Claude only), retries, loops, aux share, dominant prompt', () => {
  assert.ok(ids(run(many(25, { effort: 'high' }))).includes('high-effort'));
  assert.ok(!ids(run(many(25, { effort: 'medium' }))).includes('high-effort'));

  const churn = many(25, { cacheReadTokens: 1000, cacheWriteTokens: 5000, inputTokens: 100 });
  assert.ok(ids(run(churn)).includes('cache-write-churn'));
  assert.ok(!ids(buildSuggestions({ reqs: churn, source: 'copilot', costOf: usd })).includes('cache-write-churn'));

  assert.ok(ids(run(many(30), { errors: 10 })).includes('retries'));
  assert.ok(!ids(run(many(30), { errors: 1 })).includes('retries'));

  let i = 0;
  assert.ok(ids(run(many(80, () => ({ promptId: 'p' + Math.floor(i++ / 16) })))).includes('long-loops'));

  const aux = [...many(25), ...many(10, { querySource: 'auxiliary' })];
  assert.ok(ids(run(aux)).includes('auxiliary-share'));

  const one = [...many(10, { promptId: 'big', costUsd: 1 }), ...many(20, { promptId: undefined })];
  assert.ok(ids(run(one)).includes('top-prompt'));
});

test('ordered by severity and capped', () => {
  const reqs = many(40, { cacheReadTokens: 100, inputTokens: 9000, cacheWriteTokens: 8000, effort: 'high', querySource: 'auxiliary' });
  const r = run(reqs, { errors: 20 });
  assert.ok(r.length <= 5);
  const rank = { high: 0, medium: 1, low: 2 };
  for (let i = 1; i < r.length; i++) assert.ok(rank[r[i - 1].severity] <= rank[r[i].severity]);
});

test('dashboard payload carries suggestions for the shown tool only', () => {
  const now = new Date(2026, 11, 6, 15).getTime();
  const cc = many(30, { tsMs: now - 3600e3, cacheReadTokens: 0, inputTokens: 9000, cacheWriteTokens: 0 });
  const cp = many(30, { tsMs: now - 3600e3, source: 'copilot', aiCredits: 1, costUsd: undefined, cacheReadTokens: 9000 });
  const d = buildDashboard([...cc, ...cp], { range: 'today', now, source: 'claude-code' });
  assert.ok(ids(d.suggestions).includes('low-cache-hit'));
  assert.deepEqual(buildDashboard([...cc, ...cp], { range: 'today', now, source: 'copilot' }).suggestions, []);
});

test('suggestReport: shows every measurement with its threshold, fired or not; says so when data is thin', () => {
  const { suggestReport } = require('../src');
  const now = new Date(2026, 11, 6, 15).getTime();
  const evs = many(30, { tsMs: now - 3600e3, cacheReadTokens: 100, inputTokens: 9000, cacheWriteTokens: 0 });
  const r = suggestReport(evs, { range: 'today', now });
  assert.match(r, /claude-code, today/);
  assert.match(r, /low-cache-hit\s+cache hit rate \(fires below\)\s+1\.1%\s+60\.0%\s+YES/);
  assert.match(r, /cache-write-churn\s.*\bno$/m); // a silent rule still shows its number
  assert.match(r, /Would show \d+ suggestion/);
  assert.match(suggestReport(evs.slice(0, 5), { range: 'today', now }), /Fewer than 20 requests/);
  assert.throws(() => suggestReport(evs, { range: 'year' }), /range must be/);
  assert.match(suggestReport([], { now }), /0 requests/);
});
