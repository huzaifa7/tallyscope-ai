'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { extractUsageEvents, Ledger, FileTailer, startReceiver } = require('../src');

// Shape captured from a real Claude Code 2.1.337 session (2026-12-06); identity fields removed, ids made up.
const cc = (o = {}) => ({ resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: [{
  timeUnixNano: '1796578375652000000', body: { stringValue: 'claude_code.api_request' },
  attributes: Object.entries({ 'event.name': 'api_request', 'session.id': 'sess-1', 'user.email': 'a@b.c', model: 'claude-sonnet-5-5', input_tokens: 2, output_tokens: 743,
    cache_read_tokens: 62088, cache_creation_tokens: 1176, cost_usd: 0.0183468, duration_ms: 7363, request_id: 'req_1', query_source: 'sdk', ...o })
    .map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } })) }] }] }] });
const title = { request_id: 'req_2', model: 'claude-haiku-5-5', input_tokens: 1182, output_tokens: 16, cache_read_tokens: 0, cache_creation_tokens: 0, cost_usd: 0.0001262, query_source: 'generate_session_title' };

test('api_request log -> usage event (int64 as string, ns timestamp)', () => {
  const [e] = extractUsageEvents(JSON.stringify(cc()));
  assert.equal(e.id, 'req_1'); assert.equal(e.model, 'claude-sonnet-5-5'); assert.equal(e.inputTokens, 2); assert.equal(e.outputTokens, 743);
  assert.equal(e.cacheReadTokens, 62088); assert.equal(e.cacheWriteTokens, 1176); assert.equal(e.costUsd, 0.0183468);
  assert.equal(e.querySource, 'sdk'); assert.equal(e.sessionId, 'sess-1'); assert.equal(e.durationMs, 7363);
  assert.equal(e.tsMs, 1796578375652);
});
test('other events, garbage, spans and metrics yield nothing', () => {
  assert.deepEqual(extractUsageEvents(JSON.stringify(cc({ 'event.name': 'user_prompt' }))), []);
  assert.deepEqual(extractUsageEvents('not json'), []);
  assert.deepEqual(extractUsageEvents(''), []);
  assert.deepEqual(extractUsageEvents('{"resourceSpans":[]}'), []);
  assert.deepEqual(extractUsageEvents('{"resourceMetrics":[]}'), []);
});
test('ledger: de-dupes by request_id, tags by query_source, cache ratio over whole prompt, no identity leaks', () => {
  const l = new Ledger();
  for (const b of [cc(), cc(), cc(title)]) for (const e of extractUsageEvents(JSON.stringify(b))) l.add(e);
  const s = l.summary();
  assert.equal(s.total.requests, 2);
  assert.equal(s.byQuerySource.sdk.cacheReadTokens, 62088);
  assert.equal(s.byQuerySource.generate_session_title.inputTokens, 1182);
  assert.ok(Math.abs(s.total.costUsd - 0.018473) < 1e-9);
  assert.ok(Math.abs(s.byQuerySource.sdk.cacheHitRatio - 62088 / (2 + 62088 + 1176)) < 1e-9);
  assert.equal(JSON.stringify([...l.events.values()]).includes('@'), false);
  assert.equal(l.summary((e) => e.querySource === 'sdk').total.requests, 1); // helper calls can be filtered out
});
test('tailer is incremental, tolerates partial lines, and de-dupes', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'o.jsonl');
  const line = JSON.stringify(cc());
  fs.writeFileSync(f, line + '\n' + line.slice(0, 20));
  const l = new Ledger(), t = new FileTailer(f, l);
  assert.equal(t.poll(), 1);
  fs.appendFileSync(f, line.slice(20) + '\n');
  assert.equal(t.poll(), 1);
  assert.equal(l.summary().total.requests, 1);
});
test('receiver: /v1/logs ingests, de-dupes; traces/metrics accepted and ignored; protobuf/bad JSON/unknown rejected', async () => {
  const l = new Ledger(), r = await startReceiver(l, { port: 0 });
  const base = `http://127.0.0.1:${r.port}`;
  const post = (p, b, type = 'application/json') => fetch(base + p, { method: 'POST', headers: { 'content-type': type }, body: typeof b === 'string' ? b : JSON.stringify(b) });
  try {
    assert.equal((await post('/v1/logs', cc())).status, 200);
    assert.equal((await post('/v1/logs', cc())).status, 200);
    assert.equal((await post('/v1/logs', cc({ 'event.name': 'user_prompt', request_id: 'x' }))).status, 200);
    assert.equal((await post('/v1/metrics', { resourceMetrics: [] })).status, 200);
    assert.equal((await post('/v1/traces', { resourceSpans: [] })).status, 200);
    assert.equal(l.summary().total.requests, 1);
    assert.equal((await post('/v1/logs', 'x', 'application/x-protobuf')).status, 415);
    assert.equal((await post('/v1/logs', '{bad')).status, 400);
    assert.equal((await fetch(base + '/nope')).status, 404);
    assert.equal((await fetch(base + '/health')).status, 200);
  } finally { await r.close(); }
});
test('receiver: gzip body', async () => {
  const l = new Ledger(), r = await startReceiver(l, { port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${r.port}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: require('zlib').gzipSync(JSON.stringify(cc())) });
    assert.equal(res.status, 200); assert.equal(l.summary().total.requests, 1);
  } finally { await r.close(); }
});
test('persistence: receiver appends once, restart reloads without duplicates, file holds no identity', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tl-')), 'sub', 'usage.jsonl');
  const post = (r, b) => fetch(`http://127.0.0.1:${r.port}/v1/logs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  let l = new Ledger(), r = await startReceiver(l, { port: 0, file });
  try { await post(r, cc()); await post(r, cc()); await post(r, cc(title)); } finally { await r.close(); }
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2);
  assert.equal(fs.readFileSync(file, 'utf8').includes('@'), false);
  l = new Ledger(); new FileTailer(file, l).poll(); // what `serve` does on startup
  assert.equal(l.summary().total.requests, 2);
  r = await startReceiver(l, { port: 0, file });
  try { await post(r, cc()); await post(r, cc({ request_id: 'req_3' })); } finally { await r.close(); }
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 3); // req_1 not re-appended
  const l2 = new Ledger(); new FileTailer(file, l2).poll();
  assert.equal(l2.summary().total.requests, 3);
  assert.equal(l2.summary().total.costUsd, l.summary().total.costUsd);
});

// Failed attempt shape captured from a real Claude Code 2.1.337 run (unknown model -> HTTP 404).
const apiError = (o = {}) => ({ resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: [{
  timeUnixNano: '1796578375652000000', body: { stringValue: 'claude_code.api_error' },
  attributes: Object.entries({ 'event.name': 'api_error', 'session.id': 'sess-1', model: 'not-a-real-model', error: 'model: not-a-real-model', status_code: 404, duration_ms: 493, attempt: 1, request_id: 'req_err', query_source: 'sdk', ...o })
    .map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } })) }] }] }] });

test('api_error: counted as errors, not requests; retries of one request stay distinct', () => {
  const l = new Ledger();
  for (const b of [cc(), apiError(), apiError({ attempt: 2 }), apiError({ attempt: 2 })]) for (const e of extractUsageEvents(JSON.stringify(b))) l.add(e);
  const s = l.summary();
  assert.equal(s.total.requests, 1);
  assert.equal(s.total.errors, 2);
  assert.equal(s.total.costUsd, 0.0183468);
  assert.equal(s.byQuerySource.sdk.errors, 2);
});

// Real shape: tool_result log (duration arrives as a numeric string; no tool input/output is ever stored).
const toolResult = (o = {}) => ({ resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: [{
  timeUnixNano: '1796578375652000000', body: { stringValue: 'claude_code.tool_result' },
  attributes: Object.entries({ 'event.name': 'tool_result', 'session.id': 'sess-1', 'prompt.id': 'p1', tool_name: 'Glob', tool_use_id: 'toolu_1', success: 'true', duration_ms: '96', tool_input_size_bytes: 40, tool_result_size_bytes: 900, ...o })
    .map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : { intValue: String(v) } })) }] }] }] });

test('dashboard fields: promptId, ttft, effort, speed, cache-write split are stored on requests', () => {
  const [e] = extractUsageEvents(JSON.stringify(cc({ 'prompt.id': 'p1', ttft_ms: 1262, effort: 'medium', speed: 'normal', cache_creation_5m_tokens: 100, cache_creation_1h_tokens: 1076 })));
  assert.equal(e.promptId, 'p1'); assert.equal(e.ttftMs, 1262); assert.equal(e.effort, 'medium'); assert.equal(e.speed, 'normal');
  assert.equal(e.cacheWrite5mTokens, 100); assert.equal(e.cacheWrite1hTokens, 1076);
  const [h] = extractUsageEvents(JSON.stringify(cc(title))); // helper calls carry no prompt.id
  assert.equal(h.promptId, undefined);
});
test('tool_result: stored as kind=tool (name, outcome, timing only), never counted as a request', () => {
  const l = new Ledger();
  for (const b of [cc({ 'prompt.id': 'p1' }), toolResult(), toolResult(), toolResult({ tool_use_id: 'toolu_2', success: 'false', duration_ms: '4' })])
    for (const e of extractUsageEvents(JSON.stringify(b))) l.add(e);
  const s = l.summary();
  assert.equal(s.total.requests, 1);
  assert.deepEqual(s.byTool, { Glob: { calls: 2, failures: 1, durationMs: 100 } });
  const tool = [...l.events.values()].find((e) => e.kind === 'tool');
  assert.deepEqual(Object.keys(tool).sort(), ['durationMs', 'id', 'kind', 'promptId', 'sessionId', 'source', 'success', 'tool', 'tsMs']); // no sizes, no inputs
  assert.equal(Object.keys(s.byModel).includes('unknown'), false); // tool events don't create a phantom model bucket
});

test('store lines ({"tallyscope-ai":1,"event":...}) are read back', () => {
  const ev = { id: 'x1', kind: 'request', model: 'm', tsMs: 1, inputTokens: 1, outputTokens: 1 };
  assert.equal(extractUsageEvents(JSON.stringify({ 'tallyscope-ai': 1, event: ev })).length, 1);
});

test('receiver: /health reports its version; /shutdown is guarded and closes the server', async () => {
  const l = new Ledger();
  let down = false;
  const r = await startReceiver(l, { port: 0, version: '9.9.9', onShutdown: () => { down = true; } });
  const base = `http://127.0.0.1:${r.port}`;
  try {
    assert.deepEqual(await (await fetch(base + '/health')).json(), { ok: true, version: '9.9.9', copilotFile: '' });
    // A web page cannot do this: no custom header, or an Origin, or a GET, is refused.
    assert.equal((await fetch(base + '/shutdown', { method: 'POST' })).status, 403);
    assert.equal((await fetch(base + '/shutdown', { method: 'POST', headers: { 'x-tallyscope-shutdown': '1', origin: 'https://evil.example' } })).status, 403);
    assert.equal((await fetch(base + '/shutdown', { headers: { 'x-tallyscope-shutdown': '1' } })).status, 403);
    assert.equal((await fetch(base + '/health')).status, 200); // still up
    assert.equal((await fetch(base + '/shutdown', { method: 'POST', headers: { 'x-tallyscope-shutdown': '1' } })).status, 200);
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(down, true);
    await assert.rejects(fetch(base + '/health'));
  } finally { await r.close(); }
});

test('api_request carries the active skill (bounded string), absent when none', () => {
  assert.equal(extractUsageEvents(JSON.stringify(cc({ 'skill.name': 'pdf' })))[0].skill, 'pdf');
  assert.equal(extractUsageEvents(JSON.stringify(cc({ 'skill.name': 'third-party' })))[0].skill, 'third-party');
  assert.equal(extractUsageEvents(JSON.stringify(cc({ 'skill.name': 'x'.repeat(200) })))[0].skill.length, 80);
  assert.equal(extractUsageEvents(JSON.stringify(cc()))[0].skill, undefined);
  assert.equal(extractUsageEvents(JSON.stringify(cc({ 'skill.name': '  ' })))[0].skill, undefined);
});
