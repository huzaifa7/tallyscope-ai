'use strict';
// One entry point for every OTLP-JSON / JSONL payload: Claude Code log records, GitHub Copilot spans
// (OTLP traces or Copilot's file-exporter lines) and lines written by store.js.
// Only whitelisted usage fields are copied out; identity and prompt/response content are never kept.
const { attrsToObject, toMs } = require('./parse');
const { eventsFromResourceSpans, eventFromFileSpan } = require('./copilot');

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const numish = (v) => { const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? n : undefined; };
const str = (v) => (typeof v === 'string' && v ? v : undefined);
// Skill names come from the telemetry as free text: keep a bounded plain string only.
const skillName = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);

/**
 * `api_request` (success, carries tokens) and `api_error` (failed attempt, no tokens) -> UsageEvent.
 * Input EXCLUDES cache tokens. Errors are keyed per attempt so retries of one request stay distinct.
 */
function logToUsageEvent(a, resource, tsNano) {
  const name = String(a['event.name'] ?? '').replace(/^claude_code\./, '');
  if (name === 'api_error') {
    if (!a['request_id']) return null;
    return {
      kind: 'error',
      source: 'claude-code',
      id: `${a['request_id']}#${a['attempt'] ?? 0}`,
      tsMs: toMs(tsNano) ?? Date.parse(a['event.timestamp']) ?? undefined,
      durationMs: typeof a['duration_ms'] === 'number' ? a['duration_ms'] : undefined,
      sessionId: a['session.id'],
      model: a['model'],
      statusCode: typeof a['status_code'] === 'number' ? a['status_code'] : undefined,
      error: a['error'],
      querySource: a['query_source'],
      promptId: str(a['prompt.id']),
    };
  }
  if (name === 'tool_result') {
    // Tool name, outcome and timing only. Tool input/output content is never copied.
    const id = a['tool_use_id'];
    if (!id) return null;
    return {
      kind: 'tool',
      source: 'claude-code',
      id,
      tsMs: toMs(tsNano) ?? Date.parse(a['event.timestamp']) ?? undefined,
      sessionId: a['session.id'],
      promptId: str(a['prompt.id']),
      tool: str(a['tool_name']),
      success: a['success'] === true || a['success'] === 'true',
      durationMs: numish(a['duration_ms']),
    };
  }
  if (name !== 'api_request') return null;
  const id = a['request_id'] ?? a['client_request_id'];
  return {
    kind: 'request',
    source: 'claude-code',
    id,
    tsMs: toMs(tsNano) ?? Date.parse(a['event.timestamp']) ?? undefined,
    durationMs: typeof a['duration_ms'] === 'number' ? a['duration_ms'] : undefined,
    sessionId: a['session.id'],
    model: a['model'],
    requestedModel: a['model'],
    inputTokens: num(a['input_tokens']),
    outputTokens: num(a['output_tokens']),
    cacheReadTokens: num(a['cache_read_tokens']),
    cacheWriteTokens: num(a['cache_creation_tokens']),
    costUsd: typeof a['cost_usd'] === 'number' ? a['cost_usd'] : undefined,
    querySource: a['query_source'], // main | sdk | auxiliary | generate_session_title ...
    promptId: str(a['prompt.id']), // groups every request made for one user prompt
    ttftMs: typeof a['ttft_ms'] === 'number' ? a['ttft_ms'] : undefined,
    effort: str(a['effort']),
    speed: str(a['speed']),
    cacheWrite5mTokens: num(a['cache_creation_5m_tokens']),
    cacheWrite1hTokens: num(a['cache_creation_1h_tokens']),
    // Skill active for this request (Skill tool or a / command, inherited by subagents). Third-party plugin skills
    // can arrive as "third-party" unless the user set OTEL_LOG_TOOL_DETAILS=1; that is shown as-is, never guessed.
    skill: skillName(a['skill.name']),
  };
}

/** @returns {object[]} UsageEvents found in one JSON document (a JSONL line or an OTLP logs/traces request body). */
function extractUsageEvents(text) {
  const t = text.trim();
  if (!t) return [];
  let obj;
  try { obj = JSON.parse(t); } catch { return []; }
  if (obj['tallyscope-ai'] === 1 && obj.event && obj.event.id) return [obj.event]; // line written by store.js
  const out = [];
  if (Array.isArray(obj.resourceLogs)) {
    for (const rl of obj.resourceLogs) {
      const resource = attrsToObject(rl.resource?.attributes);
      for (const sl of rl.scopeLogs || [])
        for (const r of sl.logRecords || []) {
          const a = attrsToObject(r.attributes);
          if (a['event.name'] === undefined && r.body?.stringValue) a['event.name'] = r.body.stringValue;
          const e = logToUsageEvent(a, resource, r.timeUnixNano);
          if (e && e.id !== undefined) out.push(e); // no id = cannot de-dupe, so skip
        }
    }
    return out;
  }
  if (Array.isArray(obj.resourceSpans)) return eventsFromResourceSpans(obj.resourceSpans); // Copilot over OTLP/HTTP
  if (obj.type === 'span') { const e = eventFromFileSpan(obj); return e ? [e] : []; } // Copilot file exporter line
  return out;
}

module.exports = { extractUsageEvents, logToUsageEvent };
