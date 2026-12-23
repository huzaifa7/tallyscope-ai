'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { extractUsageEvents, Ledger, FileTailer, startReceiver, buildDashboard } = require('../src');

// Fixtures are real captures (2026-12-07), anonymised: ids replaced consistently, free text replaced,
// identity/repo values replaced by *-LEAK markers so the tests can prove they never reach an event.
//   copilot-agent-host.otlp.json  VS Code Agent Host (runtime 1.0.116) POST /v1/traces body: 3 prompts, 5 chat calls, 9 tool calls
//   copilot-cli.file.jsonl        Copilot CLI 1.0.122 file exporter: 1 prompt, 1 chat call, plus non-usage spans and metrics
const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8');
const otlp = fx('copilot-agent-host.otlp.json');
const fileLines = fx('copilot-cli.file.jsonl').split('\n').filter(Boolean);
const LEAKS = /LEAK/;

test('Copilot OTLP traces: chat spans -> requests, execute_tool -> tools, other spans ignored', () => {
  const ev = extractUsageEvents(otlp);
  const reqs = ev.filter((e) => e.kind === 'request'), tools = ev.filter((e) => e.kind === 'tool');
  assert.equal(reqs.length, 5);
  assert.equal(tools.length, 9);
  assert.equal(ev.length, 14); // invoke_agent, permission and VS Code timing spans yield nothing
  assert.ok(ev.every((e) => e.source === 'copilot' && e.id.startsWith('copilot:')));
  assert.deepEqual([...new Set(tools.map((t) => t.tool))].sort(), ['glob', 'rg', 'view']);
  assert.ok(tools.every((t) => t.success && typeof t.durationMs === 'number'));
});

test('Copilot request: input stored WITHOUT cache (Claude convention), AI Credits as reported, ttft in ms', () => {
  const first = extractUsageEvents(otlp).filter((e) => e.kind === 'request').sort((a, b) => a.tsMs - b.tsMs)[0];
  // reported: input_tokens 86624 (includes cache), cache_read 3584, output 260, nano_aiu 4225960000
  assert.equal(first.inputTokens, 86624 - 3584);
  assert.equal(first.cacheReadTokens, 3584);
  assert.equal(first.outputTokens, 260);
  assert.equal(first.aiCredits, 4.22596);
  assert.equal(first.costUsd, undefined); // Copilot reports no USD; never estimated
  assert.equal(first.model, 'mai-code-2');
  assert.equal(first.querySource, 'user');
  assert.ok(first.ttftMs > 1000 && first.ttftMs < 60000); // reported in seconds, stored in ms
});

test('Copilot: AI Credits not double counted (invoke_agent repeats the sum of its chat calls)', () => {
  const l = new Ledger();
  for (const e of extractUsageEvents(otlp)) l.add(e);
  const s = l.summary();
  assert.ok(Math.abs(s.total.aiCredits - 5.80606) < 1e-9); // 3 prompts: 5.03153 + 0.50742 + 0.26711
  assert.equal(s.total.requests, 5);
  assert.equal(s.total.costUsd, 0);
  assert.equal(s.bySource.copilot.requests, 5);
});

test('Copilot: prompts group by the invoke_agent span (all turns share one trace id)', () => {
  const ev = extractUsageEvents(otlp);
  const reqs = ev.filter((e) => e.kind === 'request');
  const byPrompt = {};
  for (const e of reqs) byPrompt[e.promptId] = (byPrompt[e.promptId] ?? 0) + 1;
  assert.deepEqual(Object.values(byPrompt).sort(), [1, 1, 3]);
  const toolPrompts = new Set(ev.filter((e) => e.kind === 'tool').map((e) => e.promptId));
  assert.equal(toolPrompts.size, 1); // all 9 tool calls belong to the first prompt
  assert.equal(byPrompt[[...toolPrompts][0]], 3);
});

test('Copilot: identity and repository fields never reach an event', () => {
  assert.ok(LEAKS.test(otlp) && fileLines.some((l) => LEAKS.test(l))); // the fixtures do carry them
  const all = [...extractUsageEvents(otlp), ...fileLines.flatMap(extractUsageEvents)];
  assert.equal(LEAKS.test(JSON.stringify(all)), false);
});

test('Copilot file exporter lines: flat spans with [sec, ns] times; metric lines ignored', () => {
  const ev = fileLines.flatMap(extractUsageEvents);
  assert.equal(ev.length, 1);
  const [e] = ev;
  // reported: input 27824 = 4 uncached + 18125 cache read + 9695 cache write; nano_aiu 2609800000 (CLI printed "AI Credits 2.61")
  assert.equal(e.inputTokens, 4);
  assert.equal(e.cacheReadTokens, 18125);
  assert.equal(e.cacheWriteTokens, 9695);
  assert.equal(e.aiCredits, 2.6098);
  assert.equal(e.model, 'claude-sonnet-5-5');
  assert.equal(e.requestedModel, 'claude-sonnet-5.5');
  assert.equal(e.tsMs, 1796669000544);
  assert.equal(e.durationMs, 990);
  assert.ok(Math.abs(e.ttftMs - 979.4365) < 1e-6);
  const l = new Ledger(); l.add(e);
  assert.ok(Math.abs(l.summary().total.cacheHitRatio - 18125 / 27824) < 1e-12);
});

test('Copilot file is tailed like any other usage file', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')), 'copilot-otel.jsonl');
  fs.writeFileSync(f, fileLines.join('\n') + '\n');
  const l = new Ledger();
  new FileTailer(f, l).poll();
  assert.equal(l.summary().total.requests, 1);
});

test('spans from other tools (e.g. Claude Code traces) are not counted', () => {
  const span = { traceId: 't', spanId: 's', name: 'chat claude', startTimeUnixNano: '1', endTimeUnixNano: '2',
    attributes: [{ key: 'gen_ai.operation.name', value: { stringValue: 'chat' } }, { key: 'gen_ai.usage.input_tokens', value: { intValue: '5' } }] };
  const body = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'claude-code' } }] },
    scopeSpans: [{ scope: { name: 'com.anthropic.claude_code' }, spans: [span] }] }] };
  assert.deepEqual(extractUsageEvents(JSON.stringify(body)), []);
});

test('failed Copilot prompt (REAL capture: connection cut mid-request) -> one error per attempt, no requests, no credits', () => {
  // Copilot CLI 1.0.122, 2026-12-07: the first model call was cut mid-stream, then 5 retries failed; the CLI printed "AI Credits 0".
  const body = fx('copilot-cli-failure.otlp.json');
  const ev = extractUsageEvents(body);
  assert.equal(ev.length, 6);
  assert.ok(ev.every((e) => e.kind === 'error' && e.error === 'ModelCallError' && e.model === 'claude-sonnet-5.5'));
  assert.equal(new Set(ev.map((e) => e.id)).size, 6); // retries stay distinct attempts
  assert.equal(new Set(ev.map((e) => e.promptId)).size, 1); // all belong to the one failed prompt
  assert.equal(LEAKS.test(JSON.stringify(ev)), false);
  const l = new Ledger(); ev.forEach((e) => l.add(e));
  const t = l.summary().total;
  assert.equal(t.requests, 0); assert.equal(t.errors, 6); assert.equal(t.aiCredits, 0);
  const now = Math.max(...ev.map((e) => e.tsMs)) + 1000;
  const d = buildDashboard(ev, { range: 'today', now, source: 'copilot' });
  assert.equal(d.kpi.errors.value, 6);
  assert.deepEqual(d.errorsByStatus, [{ code: 'ModelCallError', count: 6 }]); // Copilot errors carry a type, not an HTTP status
});

test('receiver: Copilot POST /v1/traces ingested, de-duped, persisted without identity', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cpr-')), 'usage.jsonl');
  const l = new Ledger(), r = await startReceiver(l, { port: 0, file });
  try {
    const post = () => fetch(`http://127.0.0.1:${r.port}/v1/traces`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: otlp });
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 200); // exporter retry
    assert.equal(l.summary().total.requests, 5);
    const stored = fs.readFileSync(file, 'utf8');
    assert.equal(stored.trim().split('\n').length, 14);
    assert.equal(LEAKS.test(stored), false);
    const reloaded = new Ledger(); new FileTailer(file, reloaded).poll();
    assert.ok(Math.abs(reloaded.summary().total.aiCredits - 5.80606) < 1e-9);
  } finally { await r.close(); }
});

test('dashboard still builds from a mixed Claude Code + Copilot ledger', () => {
  const ev = extractUsageEvents(otlp);
  const now = Math.max(...ev.map((e) => e.tsMs)) + 1000;
  const d = buildDashboard(ev, { range: 'today', now });
  assert.equal(d.kpi.requests.value, 5);
  assert.ok(d.tools.some((t) => t.name === 'view'));
});

test('importFile: copies new Copilot events into the usage file once, across restarts and rollover', () => {
  const { importFile } = require('../src');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpi-'));
  const src = path.join(dir, 'copilot-otel.jsonl'), usage = path.join(dir, 'usage.jsonl');
  const l = new Ledger();
  const imp = importFile(src, l, { file: usage, intervalMs: 0 }); // source does not exist yet: no error
  assert.equal(imp.poll(), 0);
  fs.writeFileSync(src, fileLines.join('\n') + '\n');
  assert.equal(imp.poll(), 1);
  assert.equal(imp.poll(), 0);
  // restart: ledger reloaded from the usage file, source re-read from the start -> nothing duplicated
  const l2 = new Ledger(); new FileTailer(usage, l2).poll();
  assert.equal(importFile(src, l2, { file: usage, intervalMs: 0 }).poll(), 0);
  // rollover: Copilot moves the file aside and starts a smaller one
  fs.writeFileSync(src, fileLines[0] + '\n');
  assert.equal(imp.poll(), 0);
  assert.equal(fs.readFileSync(usage, 'utf8').trim().split('\n').length, 1);
  assert.equal(LEAKS.test(fs.readFileSync(usage, 'utf8')), false);
});

test('receiver /health reports the Copilot file it follows', async () => {
  const r = await startReceiver(new Ledger(), { port: 0, version: '9.9.9', copilotFile: 'C:/x/copilot.jsonl' });
  try {
    assert.deepEqual(await (await fetch(`http://127.0.0.1:${r.port}/health`)).json(), { ok: true, version: '9.9.9', copilotFile: 'C:/x/copilot.jsonl' });
  } finally { await r.close(); }
});

// Shape from the VS Code monitoring docs: execute_tool spans carry github.copilot.tool.parameters.skill_name for skill calls.
const span = (id, parent, op, endS, attrs = {}) => JSON.stringify({ type: 'span', traceId: 't1', spanId: id, parentSpanId: parent, name: op, startTime: [endS - 1, 0], endTime: [endS, 0],
  attributes: { 'gen_ai.operation.name': op, 'gen_ai.provider.name': 'github', 'gen_ai.conversation.id': 'c1', ...attrs }, status: { code: 0 }, resource: { attributes: { 'service.name': 'github-copilot' } }, instrumentationScope: { name: 'github.copilot' } });
const chat = (id, parent, endS, aiu) => span(id, parent, 'chat', endS, { 'gen_ai.request.model': 'm', 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 10, 'github.copilot.nano_aiu': aiu * 1e9 });
const skillCall = (id, parent, endS, name) => span(id, parent, 'execute_tool', endS, { 'gen_ai.tool.name': 'skill', 'github.copilot.tool.parameters.skill_name': name });

test('Copilot skill calls: name kept on the tool event; cost estimated from the requests that follow it in the same prompt', () => {
  const now = new Date(2026, 11, 6, 15).getTime(), base = Math.floor(now / 1000) - 3600;
  const lines = [
    chat('c1', 'P1', base + 1, 1),                 // before any skill: not attributed
    skillCall('s1', 'P1', base + 2, 'pdf'),
    chat('c2', 'P1', base + 3, 2), chat('c3', 'P1', base + 4, 3),   // after pdf: 5 credits
    skillCall('s2', 'P1', base + 5, 'docx'),
    chat('c4', 'P1', base + 6, 10),                // after docx: 10 credits
    skillCall('s3', 'P2', base + 20, 'pdf'), chat('c5', 'P2', base + 21, 4), // second use of pdf: +4
    span('x', 'P3', 'execute_tool', base + 30, { 'gen_ai.tool.name': 'view' }), chat('c6', 'P3', base + 31, 7), // not a skill
  ];
  const ev = lines.flatMap((l) => extractUsageEvents(l));
  assert.deepEqual(ev.filter((e) => e.skill).map((e) => e.skill), ['pdf', 'docx', 'pdf']);
  const d = buildDashboard(ev, { range: 'today', now, source: 'copilot' });
  assert.equal(d.skillsEstimated, true);
  assert.deepEqual(d.skills.map((s) => [s.name, s.uses, s.requests, s.cost]), [['pdf', 2, 3, 9], ['docx', 1, 1, 10]]);
});

test('Copilot skill call (REAL capture, CLI 1.0.129): gen_ai.skill.name is read and reaches the skills chart', () => {
  const ev = fx('copilot-cli-skill.file.jsonl').split('\n').filter(Boolean).flatMap((l) => extractUsageEvents(l));
  assert.deepEqual(ev.filter((e) => e.kind === 'tool').map((e) => [e.tool, e.skill]), [['skill', 'tally-demo']]);
  assert.equal(ev.filter((e) => e.kind === 'request').length, 2);
  assert.doesNotMatch(JSON.stringify(ev), LEAKS);
  const d = buildDashboard(ev, { range: 'today', now: Math.max(...ev.map((e) => e.tsMs)) + 1000, source: 'copilot' });
  assert.deepEqual(d.skills.map((s) => [s.name, s.uses, s.requests]), [['tally-demo', 1, 1]]); // only the call that followed the skill
});
