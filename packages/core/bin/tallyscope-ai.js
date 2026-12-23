#!/usr/bin/env node
'use strict';
const { Ledger, FileTailer, startReceiver, defaultDataFile, importFile, suggestReport } = require('../src');
const f = (n) => n.toLocaleString();
function print(ledger) {
  const s = ledger.summary();
  console.log(`Requests ${f(s.total.requests)}  in ${f(s.total.inputTokens)}  out ${f(s.total.outputTokens)}  cacheRead ${f(s.total.cacheReadTokens)} (${(s.total.cacheHitRatio * 100).toFixed(1)}% of prompt)`);
  if (s.total.errors) console.log(`Errors: ${f(s.total.errors)} failed attempts (not counted as requests)`);
  if (s.total.costReported) console.log(`Reported cost: ${s.total.costUsd.toFixed(4)} (${s.total.costReported}/${s.total.requests} requests reported)`);
  if (s.total.aiCreditsReported) console.log(`Reported AI Credits (Copilot): ${s.total.aiCredits.toFixed(2)} (${s.total.aiCreditsReported}/${s.total.requests} requests reported)`);
  if (Object.keys(s.bySource).length > 1) console.table(Object.fromEntries(Object.entries(s.bySource).map(([k, v]) => [k, { requests: v.requests, costUsd: +v.costUsd.toFixed(4), aiCredits: +v.aiCredits.toFixed(2) }])));
  console.table(Object.fromEntries(Object.entries(s.byModel).map(([k, v]) => [k, { requests: v.requests, input: v.inputTokens, output: v.outputTokens }])));
  const qs = Object.entries(s.byQuerySource).filter(([k]) => k !== 'unknown');
  if (qs.length) console.table(Object.fromEntries(qs.map(([k, v]) => [k, { requests: v.requests, input: v.inputTokens, output: v.outputTokens, cacheRead: v.cacheReadTokens, costUsd: +v.costUsd.toFixed(4) }])));
}
const [a, b] = process.argv.slice(2);
if (a === 'serve') {
  const ledger = new Ledger();
  const file = defaultDataFile();
  new FileTailer(file, ledger).poll(); // reload history so restarts neither lose nor duplicate events
  const port = b === undefined ? 4318 : Number(b);
  const copilotFile = process.env.TALLYSCOPE_COPILOT_FILE || ''; // optional: Copilot's file exporter output, copied into `file`
  startReceiver(ledger, { port, file, onEvents: () => print(ledger), version: process.env.TALLYSCOPE_VERSION || 'dev', copilotFile, onShutdown: () => process.exit(0) }).then((r) => {
    console.log(`OTLP/HTTP (json) receiver on http://127.0.0.1:${r.port} (/v1/logs, /v1/traces), storing to ${file} (${ledger.events.size} events loaded)`);
    if (copilotFile) { importFile(copilotFile, ledger, { file, onEvents: () => print(ledger) }); console.log(`following Copilot file ${copilotFile}`); }
  }, (e) => { console.error(e.code === 'EADDRINUSE' ? `port ${port} already in use (receiver already running?)` : e.message); process.exit(1); });
} else if (a === 'suggest') {
  // tallyscope-ai suggest [usage.jsonl] [today|7d|30d] [claude-code|copilot]: every suggestion rule's measurements, for tuning
  const rest = process.argv.slice(3), range = rest.find((x) => ['today', '7d', '30d'].includes(x)), source = rest.find((x) => ['claude-code', 'copilot'].includes(x));
  const file = rest.find((x) => x !== range && x !== source) || defaultDataFile();
  const ledger = new Ledger();
  new FileTailer(file, ledger).poll();
  console.log(suggestReport([...ledger.events.values()], { range, source }));
} else if (a) {
  const ledger = new Ledger();
  new FileTailer(a, ledger).poll();
  print(ledger);
} else {
  console.error('usage: tallyscope-ai <usage.jsonl|otel-logs.jsonl|copilot-otel.jsonl> | tallyscope-ai serve [port] | tallyscope-ai suggest [usage.jsonl] [today|7d|30d] [claude-code|copilot]');
  process.exit(1);
}
