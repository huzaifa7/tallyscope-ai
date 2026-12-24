'use strict';
// GitHub Copilot (VS Code Agent Host and Copilot CLI share one runtime) -> UsageEvents.
// Copilot sends OpenTelemetry TRACES. Shape verified against captures from runtime 1.0.116 (VS Code Agent Host)
// and Copilot CLI 1.0.122, 2026-12-07 (skill calls: CLI 1.0.129, 2026-12-23):
//   invoke_agent            one user prompt (its tokens and nano_aiu are the SUM of its chat children: never counted)
//   ├─ chat <model>         one model call -> kind 'request'
//   └─ execute_tool <name>  one tool call  -> kind 'tool'
// All turns of a session share one trace id, so a prompt is the chat/tool span's PARENT (the invoke_agent span).
// Only whitelisted usage fields are copied. Identity and repo fields (enduser.pseudo.id, github.copilot.git.*,
// github.copilot.github.org, user.name, host.name) and any captured content are never read.
const { attrsToObject, toMs } = require('./parse');

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const optNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v) => (typeof v === 'string' && v ? v : undefined);

/** A span is Copilot's when its runtime, scope or provider says so (spans from other tools are left alone). */
function isCopilotSpan(attrs, resource, scope) {
  return resource['service.name'] === 'github-copilot' || scope === 'github.copilot' || attrs['gen_ai.provider.name'] === 'github';
}

/**
 * One span, already normalised to { traceId, spanId, parentSpanId, name, startMs, endMs, attrs, resource, scope, statusCode }
 * @returns {object|null} UsageEvent
 */
function spanToUsageEvent(s) {
  const a = s.attrs;
  if (!s.spanId || !isCopilotSpan(a, s.resource, s.scope)) return null;
  const op = a['gen_ai.operation.name'];
  const base = {
    source: 'copilot',
    id: `copilot:${s.traceId}:${s.spanId}`,
    tsMs: s.endMs ?? s.startMs,
    durationMs: s.endMs !== undefined && s.startMs !== undefined ? Math.max(0, s.endMs - s.startMs) : undefined,
    sessionId: str(a['gen_ai.conversation.id']),
    promptId: s.parentSpanId ? `copilot:${s.traceId}:${s.parentSpanId}` : undefined,
  };
  const failed = s.statusCode === 2 || a['error.type'] !== undefined; // OTel status ERROR = 2

  if (op === 'execute_tool') {
    // The skill's name (bounded plain string). Copilot CLI 1.0.129 sends gen_ai.skill.name (real capture); the VS Code
    // monitoring docs list github.copilot.tool.parameters.skill_name, so that is read too. Neither needs content capture.
    const skill = str(a['gen_ai.skill.name']) ?? str(a['github.copilot.tool.parameters.skill_name']);
    return { ...base, kind: 'tool', tool: str(a['gen_ai.tool.name']), success: !failed, ...(skill ? { skill: skill.trim().slice(0, 80) } : {}) };
  }
  if (op !== 'chat') return null;

  const model = str(a['gen_ai.response.model']) ?? str(a['gen_ai.request.model']);
  if (failed) {
    return { ...base, kind: 'error', model, error: str(a['error.type']) ?? 'error', querySource: str(a['github.copilot.initiator']) };
  }
  const cacheReadTokens = num(a['gen_ai.usage.cache_read.input_tokens']);
  const cacheWriteTokens = num(a['gen_ai.usage.cache_write.input_tokens'] ?? a['gen_ai.usage.cache_creation.input_tokens']);
  const ttftSec = optNum(a['gen_ai.response.time_to_first_chunk']);
  const nanoAiu = optNum(a['github.copilot.nano_aiu']);
  return {
    ...base,
    kind: 'request',
    model,
    requestedModel: str(a['gen_ai.request.model']),
    // Copilot's input_tokens INCLUDE cache reads and writes; store Claude's convention (uncached input only).
    inputTokens: Math.max(0, num(a['gen_ai.usage.input_tokens']) - cacheReadTokens - cacheWriteTokens),
    outputTokens: num(a['gen_ai.usage.output_tokens']),
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: num(a['gen_ai.usage.reasoning.output_tokens']), // informational: part of outputTokens
    // AI Credits as reported by Copilot (nano_aiu / 1e9 is what the CLI prints as "AI Credits"). Never estimated.
    aiCredits: nanoAiu !== undefined ? nanoAiu / 1e9 : undefined,
    costMultiplier: optNum(a['github.copilot.cost']),
    querySource: str(a['github.copilot.initiator']), // user (first call of a prompt) | agent (follow-up calls in a tool loop)
    ttftMs: ttftSec !== undefined ? ttftSec * 1000 : undefined,
    effort: str(a['gen_ai.request.reasoning.level']),
  };
}

/** OTLP-JSON `resourceSpans` (what Copilot POSTs to /v1/traces) -> UsageEvents. */
function eventsFromResourceSpans(resourceSpans) {
  const out = [];
  for (const rs of resourceSpans || []) {
    const resource = attrsToObject(rs.resource?.attributes);
    for (const ss of rs.scopeSpans || [])
      for (const sp of ss.spans || []) {
        const e = spanToUsageEvent({
          traceId: sp.traceId, spanId: sp.spanId, parentSpanId: sp.parentSpanId || undefined, name: sp.name,
          startMs: toMs(sp.startTimeUnixNano), endMs: toMs(sp.endTimeUnixNano),
          attrs: attrsToObject(sp.attributes), resource, scope: ss.scope?.name, statusCode: sp.status?.code,
        });
        if (e) out.push(e);
      }
  }
  return out;
}

/** One line of Copilot's file exporter (COPILOT_OTEL_FILE_EXPORTER_PATH): a flat span, attributes as a plain object, times as [sec, ns]. */
function eventFromFileSpan(o) {
  const t = (v) => (Array.isArray(v) ? v[0] * 1000 + v[1] / 1e6 : toMs(v));
  const plain = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
  return spanToUsageEvent({
    traceId: o.traceId, spanId: o.spanId, parentSpanId: o.parentSpanId || undefined, name: o.name,
    startMs: t(o.startTime), endMs: t(o.endTime),
    attrs: plain(o.attributes), resource: plain(o.resource?.attributes), scope: o.instrumentationScope?.name, statusCode: o.status?.code,
  });
}

module.exports = { eventsFromResourceSpans, eventFromFileSpan };
