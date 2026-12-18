'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildDashboard } = require('../src');

// Local-time dates on purpose: "today" is the user's calendar day, and these must pass in any timezone.
const NOW = new Date(2026, 11, 6, 15, 30).getTime(); // Sun 6 Dec 2026 15:30 local
const at = (dayOffset, h, m = 0) => new Date(2026, 11, 6 + dayOffset, h, m).getTime();
let n = 0;
const req = (tsMs, o = {}) => ({ kind: 'request', id: 'r' + n++, tsMs, model: 'sonnet', inputTokens: 2, outputTokens: 10, cacheReadTokens: 900, cacheWriteTokens: 98, costUsd: 0.1, querySource: 'sdk', sessionId: 's1', ...o });
const err = (tsMs, code = 404) => ({ kind: 'error', id: 'e' + n++, tsMs, statusCode: code, model: 'sonnet' });
const tool = (tsMs, o = {}) => ({ kind: 'tool', id: 't' + n++, tsMs, tool: 'Glob', success: true, durationMs: 100, ...o });

test('today: hourly buckets, KPIs, and delta vs yesterday UP TO THIS TIME', () => {
  const ev = [
    req(at(0, 9)), req(at(0, 9, 30)), req(at(0, 15)),         // today: 3 requests, $0.30
    req(at(-1, 10)), req(at(-1, 14)),                         // yesterday before 15:30: counts
    req(at(-1, 20)),                                          // yesterday evening: must NOT count
    err(at(0, 9)),
  ];
  const d = buildDashboard(ev, { range: 'today', now: NOW });
  assert.equal(d.kpi.requests.value, 3);
  assert.ok(Math.abs(d.kpi.cost.value - 0.3) < 1e-9);
  assert.equal(d.kpi.requests.prev, 2);
  assert.equal(d.kpi.errors.value, 1);
  assert.equal(d.unit, 'hour');
  assert.equal(d.series.length, 16); // hours 0..15
  assert.equal(d.series[9].requests, 2);
  assert.equal(d.series[15].requests, 1);
  assert.equal(d.series[3].cacheHit, null); // an empty hour is a gap, not 0%
  assert.ok(Math.abs(d.kpi.cacheHit.value - 0.9) < 1e-9);
});

test('7d and 30d: daily buckets, previous period is the equal-length window before', () => {
  const ev = [req(at(0, 9)), req(at(-6, 9)), req(at(-7, 9)), req(at(-13, 9)), req(at(-14, 9)), req(at(-29, 9)), req(at(-30, 9))];
  const w = buildDashboard(ev, { range: '7d', now: NOW });
  assert.equal(w.series.length, 7);
  assert.equal(w.kpi.requests.value, 2);   // day 0 and day -6
  assert.equal(w.kpi.requests.prev, 2);    // days -7 and -13
  const m = buildDashboard(ev, { range: '30d', now: NOW });
  assert.equal(m.series.length, 30);
  assert.equal(m.kpi.requests.value, 6);   // everything except day -30
  assert.equal(m.kpi.requests.prev, 1);    // day -30
});

test('model colour order is stable across ranges (first appearance in ALL history)', () => {
  const ev = [req(at(-20, 9), { model: 'haiku' }), req(at(-10, 9), { model: 'opus' }), req(at(0, 9), { model: 'sonnet' })];
  assert.deepEqual(buildDashboard(ev, { range: 'today', now: NOW }).modelOrder, ['haiku', 'opus', 'sonnet']);
  assert.deepEqual(buildDashboard(ev, { range: '30d', now: NOW }).modelOrder, ['haiku', 'opus', 'sonnet']);
});

test('shares fold the tail into Other; sources and token mix', () => {
  const ev = [];
  for (let i = 0; i < 9; i++) ev.push(req(at(0, 9, i), { model: 'm' + i, costUsd: 1 + i }));
  const d = buildDashboard(ev, { range: 'today', now: NOW });
  assert.equal(d.modelShare.length, 6);
  assert.equal(d.modelShare[5].name, 'Other');
  assert.equal(d.modelShare.reduce((s, r) => s + r.cost, 0), 45);
  assert.deepEqual(d.tokenMix, { input: 18, output: 90, cacheRead: 8100, cacheWrite: 882 });
});

test('tools, error statuses, prompts and latency (new data only)', () => {
  const ev = [
    req(at(0, 9), { promptId: 'p1', ttftMs: 100, durationMs: 500 }), req(at(0, 9, 1), { promptId: 'p1', ttftMs: 300, durationMs: 400 }),
    req(at(0, 10), { ttftMs: 200 }), req(at(0, 11)),
    tool(at(0, 9), { promptId: 'p1' }), tool(at(0, 9, 1), { promptId: 'p1', success: false, durationMs: 300 }),
    err(at(0, 9), 429), err(at(0, 9, 2), 429), err(at(0, 9, 3), 404),
  ];
  const d = buildDashboard(ev, { range: 'today', now: NOW });
  assert.deepEqual(d.tools, [{ name: 'Glob', calls: 2, failures: 1, avgMs: 200 }]);
  assert.deepEqual(d.errorsByStatus, [{ code: 429, count: 2 }, { code: 404, count: 1 }]);
  assert.equal(d.prompts.length, 1);
  assert.equal(d.prompts[0].requests, 2); assert.equal(d.prompts[0].tools, 2);
  assert.ok(Math.abs(d.prompts[0].cost - 0.2) < 1e-9);
  assert.deepEqual(d.kpi.ttft, { median: 200, p95: 300, n: 3 });
  assert.equal(d.kpi.requests.value, 4); // tools and errors are not requests
});

test('empty ledger: nothing throws, nothing is NaN', () => {
  const d = buildDashboard([], { range: 'today', now: NOW });
  assert.equal(d.kpi.cost.value, 0); assert.equal(d.kpi.cacheHit.value, null); assert.equal(d.kpi.ttft.median, null);
  assert.deepEqual(d.recent, []); assert.equal(JSON.stringify(d).includes('NaN'), false);
});

test('payload is plain JSON and carries no identity or content', () => {
  const ev = [req(at(0, 9), { sessionId: 'sess-1' })];
  const d = buildDashboard(ev, { range: '7d', now: NOW });
  assert.deepEqual(JSON.parse(JSON.stringify(d)), JSON.parse(JSON.stringify(d)));
  assert.equal(JSON.stringify(d).includes('@'), false);
});

test('one tool at a time: Claude Code in USD, Copilot in AI Credits, never mixed', () => {
  const cp = (tsMs, o = {}) => req(tsMs, { source: 'copilot', costUsd: undefined, aiCredits: 4.2, model: 'mai-code-2', querySource: 'user', ...o });
  const ev = [req(at(0, 9)), req(at(0, 10), { source: 'claude-code' }), cp(at(0, 11)), cp(at(0, 12), { aiCredits: 0.3, querySource: 'agent' }),
    tool(at(0, 11), { source: 'copilot', tool: 'view' }), err(at(0, 9))];
  const c = buildDashboard(ev, { range: 'today', now: NOW }); // default: Claude Code (old lines without source count as Claude Code)
  assert.equal(c.source, 'claude-code'); assert.equal(c.spendUnit, 'usd');
  assert.deepEqual(c.sources, ['claude-code', 'copilot']);
  assert.equal(c.kpi.requests.value, 2);
  assert.ok(Math.abs(c.kpi.cost.value - 0.2) < 1e-9);
  assert.equal(c.kpi.errors.value, 1);
  assert.deepEqual(c.modelOrder, ['sonnet']);
  const p = buildDashboard(ev, { range: 'today', now: NOW, source: 'copilot' });
  assert.equal(p.source, 'copilot'); assert.equal(p.spendUnit, 'credits');
  assert.equal(p.kpi.requests.value, 2);
  assert.ok(Math.abs(p.kpi.cost.value - 4.5) < 1e-9); // AI Credits, not dollars
  assert.equal(p.kpi.errors.value, 0);
  assert.deepEqual(p.tools.map((t) => t.name), ['view']);
  assert.deepEqual(p.bySource.map((r) => r.name).sort(), ['agent', 'user']);
  assert.equal(p.recent[0].cost, 0.3);
});

test('no Claude Code data: the dashboard opens on Copilot; unknown source falls back', () => {
  const ev = [req(at(0, 9), { source: 'copilot', aiCredits: 1, costUsd: undefined })];
  assert.equal(buildDashboard(ev, { now: NOW }).source, 'copilot');
  assert.equal(buildDashboard(ev, { now: NOW, source: 'nope' }).source, 'copilot');
  assert.equal(buildDashboard([], { now: NOW }).source, 'claude-code');
});

test('skills: top 5 by uses (most first), uses = skill active per prompt, cost from the requests themselves', () => {
  const sk = (name, prompt, cost = 0.1) => req(at(0, 10), { skill: name, promptId: prompt, costUsd: cost });
  const ev = [
    sk('pdf', 'p1'), sk('pdf', 'p1'), sk('pdf', 'p1'), sk('pdf', 'p2', 0.5),   // 2 uses, 4 requests, 0.8
    sk('docx', 'p3'), sk('docx', 'p4'), sk('docx', 'p5'),                       // 3 uses
    sk('a', 'p6'), sk('b', 'p7'), sk('c', 'p8'), sk('d', 'p9'),                 // 1 use each (4 skills)
    req(at(0, 11)),                                                             // no skill: not counted
  ];
  const d = buildDashboard(ev, { range: 'today', now: NOW });
  assert.equal(d.skills.length, 5);
  assert.deepEqual(d.skills.map((s) => s.name).slice(0, 2), ['docx', 'pdf']);
  const pdf = d.skills.find((s) => s.name === 'pdf');
  assert.equal(pdf.uses, 2); assert.equal(pdf.requests, 4); assert.ok(Math.abs(pdf.cost - 0.8) < 1e-9);
  for (let i = 1; i < d.skills.length; i++) assert.ok(d.skills[i - 1].uses >= d.skills[i].uses);
});

test('skills: none recorded -> empty list; other tool is not mixed in', () => {
  assert.deepEqual(buildDashboard([req(at(0, 10))], { range: 'today', now: NOW }).skills, []);
  const mixed = [req(at(0, 10), { skill: 'pdf', promptId: 'p' }), { ...req(at(0, 10), { skill: 'x', promptId: 'q' }), source: 'copilot', aiCredits: 1 }];
  assert.deepEqual(buildDashboard(mixed, { range: 'today', now: NOW, source: 'claude-code' }).skills.map((s) => s.name), ['pdf']);
});
