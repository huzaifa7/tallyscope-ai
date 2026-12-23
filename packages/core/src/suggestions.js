'use strict';
// Cost suggestions: pure rules over the usage events already in the dashboard window (no I/O, no content).
// Each rule looks only at fields Tallyscope already stores, says what it saw (evidence) and stays silent
// when there is too little data to say anything fairly. Nothing here is estimated unless it is labelled:
// `estSaving` is "up to", in the tool's own spend unit (USD or AI Credits), and only set where observed spend allows it.
// Wording is tool-specific because the remedy differs (/compact in Claude Code, a new chat in Copilot).

const T = {
  MIN_REQUESTS: 20,            // below this, rates are noise: no suggestions at all
  CACHE_HIT_LOW: 0.6,          // cache reads as a share of the whole prompt
  CACHE_MIN_PROMPT: 5000,      // tiny prompts are not worth caching
  MIN_SESSION_REQUESTS: 12,
  CONTEXT_GROWTH: 2,           // last quarter of a session's prompts vs the first quarter
  CONTEXT_LARGE: 60000,        // tokens: growth alone is fine while the context is still small
  MODEL_COST_RATIO: 3,         // a model costing this many times more per request than the cheapest one used
  MODEL_MIN_REQUESTS: 10,
  LIGHT_OUTPUT: 300,           // a "light" request: short answer ...
  LIGHT_PROMPT: 30000,         // ... on a modest prompt
  LIGHT_SHARE: 0.5,
  HIGH_EFFORT_SHARE: 0.5,
  CACHE_WRITE_SHARE: 0.35,     // cache writes as a share of cache reads + writes (Claude Code)
  ERROR_RATE: 0.05,
  MIN_ERRORS: 5,
  LOOP_REQUESTS_PER_PROMPT: 15,
  MIN_PROMPTS: 5,
  AUX_COST_SHARE: 0.15,
  TOP_PROMPT_SHARE: 0.25,
  MAX_SUGGESTIONS: 5,
};
const HIGH_EFFORT = new Set(['high', 'xhigh', 'max']);
const SEVERITY_RANK = { high: 0, medium: 1, low: 2 };

const promptOf = (e) => (e.inputTokens || 0) + (e.cacheReadTokens || 0) + (e.cacheWriteTokens || 0); // Claude input excludes cache
const median = (arr) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
const pct = (v) => Math.round(v * 100) + '%';
const tok = (v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : String(Math.round(v)));
const short = (m) => String(m ?? 'unknown');

/**
 * @param {{reqs:object[], errors:number, source:'claude-code'|'copilot', costOf:(e:object)=>number}} input
 *   reqs = request events in the window (already filtered to one tool); errors = failed attempts in the window
 *   trace (optional) is filled with one { rule, metric, value, threshold, fires } row per measurement, even for rules
 *   that stay silent, so thresholds can be tuned against real usage (see `tallyscope-ai suggest`).
 * @returns {{id:string,severity:'high'|'medium'|'low',title:string,detail:string,evidence:string,estSaving?:number}[]}
 */
function buildSuggestions({ reqs, errors = 0, source, costOf, trace = [] }) {
  if (reqs.length < T.MIN_REQUESTS) return [];
  const copilot = source === 'copilot';
  const out = [];
  const totalCost = reqs.reduce((a, e) => a + costOf(e), 0);
  const measure = (rule, metric, value, threshold, fires, fmt = 'n') => trace.push({ rule, metric, value, threshold, fires, fmt });

  // 1. Low cache hit rate
  {
    const prompt = reqs.reduce((a, e) => a + promptOf(e), 0), read = reqs.reduce((a, e) => a + (e.cacheReadTokens || 0), 0);
    const avgPrompt = prompt / reqs.length, hit = prompt ? read / prompt : 0;
    measure('low-cache-hit', 'average prompt tokens (rule needs at least)', avgPrompt, T.CACHE_MIN_PROMPT, avgPrompt >= T.CACHE_MIN_PROMPT);
    measure('low-cache-hit', 'cache hit rate (fires below)', hit, T.CACHE_HIT_LOW, avgPrompt >= T.CACHE_MIN_PROMPT && hit < T.CACHE_HIT_LOW, 'pct');
    if (avgPrompt >= T.CACHE_MIN_PROMPT && hit < T.CACHE_HIT_LOW) {
      out.push({
        id: 'low-cache-hit', severity: 'high', title: 'Few prompt tokens are served from cache',
        evidence: `Cache reads were ${pct(read / prompt)} of prompt tokens across ${reqs.length} requests (healthy sessions are usually above ${pct(T.CACHE_HIT_LOW)}).`,
        detail: copilot
          ? 'Keep one conversation going instead of starting many short ones, and avoid switching models mid-chat: both reset the cached prefix.'
          : 'Avoid editing CLAUDE.md, switching models or toggling MCP servers mid-session, and keep sessions going rather than restarting: each change rebuilds the cached prefix.',
      });
    }
  }

  // 2. Context growth inside a session
  {
    const bySession = new Map();
    for (const e of reqs) { const k = e.sessionId ?? 'unknown'; if (!bySession.has(k)) bySession.set(k, []); bySession.get(k).push(e); }
    const grown = [];
    let maxRatio = 0, maxLast = 0, eligible = 0;
    for (const list of bySession.values()) {
      if (list.length < T.MIN_SESSION_REQUESTS) continue;
      eligible++;
      list.sort((a, b) => (a.tsMs ?? 0) - (b.tsMs ?? 0));
      const q = Math.max(3, Math.floor(list.length / 4));
      const first = median(list.slice(0, q).map(promptOf)), last = median(list.slice(-q).map(promptOf));
      if (first > 0) { maxRatio = Math.max(maxRatio, last / first); }
      maxLast = Math.max(maxLast, last);
      if (first > 0 && last >= first * T.CONTEXT_GROWTH && last >= T.CONTEXT_LARGE) grown.push({ first, last, n: list.length });
    }
    measure('context-growth', `sessions with at least ${T.MIN_SESSION_REQUESTS} requests`, eligible, 1, eligible > 0);
    measure('context-growth', 'largest growth, last vs first quarter of a session (fires at)', maxRatio, T.CONTEXT_GROWTH, maxRatio >= T.CONTEXT_GROWTH, 'x');
    measure('context-growth', 'largest end-of-session prompt tokens (needs at least)', maxLast, T.CONTEXT_LARGE, maxLast >= T.CONTEXT_LARGE);
    measure('context-growth', 'sessions flagged', grown.length, 1, grown.length > 0);
    if (grown.length) {
      const w = grown.reduce((a, g) => (g.last > a.last ? g : a));
      out.push({
        id: 'context-growth', severity: 'high', title: 'Context keeps growing within long sessions',
        evidence: `${grown.length} session${grown.length > 1 ? 's' : ''} grew at least ${T.CONTEXT_GROWTH}x; the largest went from about ${tok(w.first)} to ${tok(w.last)} tokens per request over ${w.n} requests.`,
        detail: copilot
          ? 'Start a new chat when you change task. Every follow-up call re-sends the whole conversation.'
          : 'Run /compact when a task is done, and /clear between unrelated tasks. Every request re-sends the whole conversation.',
      });
    }
  }

  // 3. Expensive model on light requests
  {
    const byModel = new Map();
    for (const e of reqs) {
      const m = short(e.model), x = byModel.get(m) ?? { m, n: 0, cost: 0, light: 0, lightCost: 0 };
      x.n++; x.cost += costOf(e);
      if ((e.outputTokens || 0) < T.LIGHT_OUTPUT && promptOf(e) < T.LIGHT_PROMPT) { x.light++; x.lightCost += costOf(e); }
      byModel.set(m, x);
    }
    const models = [...byModel.values()].filter((x) => x.n >= T.MODEL_MIN_REQUESTS && x.cost > 0);
    const cheap = models.reduce((a, x) => (!a || x.cost / x.n < a.cost / a.n ? x : a), null);
    if (!cheap || models.length < 2) measure('model-mismatch', 'models with cost data and enough requests (needs 2)', models.length, 2, false);
    if (cheap && models.length > 1) {
      const cheapAvg = cheap.cost / cheap.n;
      const others = models.filter((x) => x !== cheap);
      const top = others.sort((a, b) => b.cost / b.n - a.cost / a.n)[0];
      if (top) {
        measure('model-mismatch', `cost per request of ${top.m} vs ${cheap.m} (fires at)`, top.cost / top.n / cheapAvg, T.MODEL_COST_RATIO, top.cost / top.n >= cheapAvg * T.MODEL_COST_RATIO, 'x');
        measure('model-mismatch', `light requests on ${top.m} (fires at)`, top.light / top.n, T.LIGHT_SHARE, top.light >= T.MODEL_MIN_REQUESTS && top.light / top.n >= T.LIGHT_SHARE, 'pct');
      }
      const hit = models
        .filter((x) => x !== cheap && x.cost / x.n >= cheapAvg * T.MODEL_COST_RATIO && x.light >= T.MODEL_MIN_REQUESTS && x.light / x.n >= T.LIGHT_SHARE)
        .sort((a, b) => b.lightCost - a.lightCost)[0];
      if (hit) {
        const saving = hit.lightCost - hit.light * cheapAvg;
        out.push({
          id: 'model-mismatch', severity: 'medium', title: 'A pricier model is handling light requests',
          evidence: `${short(hit.m)} costs ${(hit.cost / hit.n / cheapAvg).toFixed(1)}x more per request than ${short(cheap.m)}, and ${pct(hit.light / hit.n)} of its ${hit.n} requests were short answers (under ${T.LIGHT_OUTPUT} output tokens) on small prompts.`,
          detail: copilot
            ? 'Choose a lighter model for quick questions and edits, and keep the larger one for hard problems.'
            : 'Use a smaller model (/model) for quick questions and edits, and keep the larger one for hard problems.',
          ...(saving > 0 ? { estSaving: saving } : {}),
        });
      }
    }
  }

  // 4. High reasoning effort
  {
    const known = reqs.filter((e) => e.effort);
    const high = known.filter((e) => HIGH_EFFORT.has(String(e.effort).toLowerCase()));
    measure('high-effort', `requests with an effort level (needs ${T.MIN_REQUESTS})`, known.length, T.MIN_REQUESTS, known.length >= T.MIN_REQUESTS);
    if (known.length) measure('high-effort', 'share at high effort (fires at)', high.length / known.length, T.HIGH_EFFORT_SHARE, known.length >= T.MIN_REQUESTS && high.length / known.length >= T.HIGH_EFFORT_SHARE, 'pct');
    if (known.length >= T.MIN_REQUESTS && high.length / known.length >= T.HIGH_EFFORT_SHARE) {
      out.push({
        id: 'high-effort', severity: 'low', title: 'Most requests run at high reasoning effort',
        evidence: `${pct(high.length / known.length)} of ${known.length} requests with a recorded effort level used high effort.`,
        detail: 'Lower the effort level for routine edits and lookups; reasoning tokens are billed as output.',
      });
    }
  }

  // 5. Cache-write churn (Claude Code reports cache writes; Copilot's are usually zero)
  if (!copilot) {
    const read = reqs.reduce((a, e) => a + (e.cacheReadTokens || 0), 0), write = reqs.reduce((a, e) => a + (e.cacheWriteTokens || 0), 0);
    if (read + write > 0) measure('cache-write-churn', 'cache writes as share of cached tokens (fires above)', write / (read + write), T.CACHE_WRITE_SHARE, write / (read + write) > T.CACHE_WRITE_SHARE, 'pct');
    if (read + write > 0 && write / (read + write) > T.CACHE_WRITE_SHARE) {
      out.push({
        id: 'cache-write-churn', severity: 'medium', title: 'A lot of tokens are being written to cache',
        evidence: `Cache writes were ${pct(write / (read + write))} of all cached tokens. Writes cost more than reads, so this usually means the cache is being rebuilt.`,
        detail: 'Pauses longer than the cache lifetime and changes early in the prompt both force a rewrite. Work in bursts, and keep CLAUDE.md and MCP servers stable during a session.',
      });
    }
  }

  // 6. Failed attempts
  measure('retries', `failed attempts (needs ${T.MIN_ERRORS})`, errors, T.MIN_ERRORS, errors >= T.MIN_ERRORS);
  measure('retries', 'failed share of all attempts (fires at)', errors / (errors + reqs.length), T.ERROR_RATE, errors >= T.MIN_ERRORS && errors / (errors + reqs.length) >= T.ERROR_RATE, 'pct');
  if (errors >= T.MIN_ERRORS && errors / (errors + reqs.length) >= T.ERROR_RATE) {
    out.push({
      id: 'retries', severity: 'medium', title: 'Failed attempts are adding retries',
      evidence: `${errors} failed attempts against ${reqs.length} successful requests (${pct(errors / (errors + reqs.length))}).`,
      detail: 'See "Failed attempts" below. Rate limits and overloaded errors are worth waiting out; repeated invalid-request errors point at a configuration problem.',
    });
  }

  // 7. Long tool loops per prompt
  {
    const per = new Map();
    for (const e of reqs) if (e.promptId) per.set(e.promptId, (per.get(e.promptId) ?? 0) + 1);
    measure('long-loops', `prompts with a prompt id (needs ${T.MIN_PROMPTS})`, per.size, T.MIN_PROMPTS, per.size >= T.MIN_PROMPTS);
    if (per.size >= T.MIN_PROMPTS) {
      const avg = reqs.filter((e) => e.promptId).length / per.size;
      measure('long-loops', 'average model calls per prompt (fires at)', avg, T.LOOP_REQUESTS_PER_PROMPT, avg >= T.LOOP_REQUESTS_PER_PROMPT);
      if (avg >= T.LOOP_REQUESTS_PER_PROMPT) {
        out.push({
          id: 'long-loops', severity: 'medium', title: 'Each prompt triggers many model calls',
          evidence: `${per.size} prompts averaged ${avg.toFixed(1)} model calls each.`,
          detail: copilot
            ? 'Narrow the request, point at specific files, or break the task up: agent mode re-sends the context on every follow-up call.'
            : 'Narrow the request, name the files involved, or break the task up: each tool round-trip re-sends the context.',
        });
      }
    }
  }

  // 8. Helper calls (Claude Code only: 'auxiliary' marks background helper requests)
  if (!copilot && totalCost <= 0) measure('auxiliary-share', 'spend in the period (needs more than 0)', totalCost, 0, false);
  if (!copilot && totalCost > 0) {
    const aux = reqs.filter((e) => e.querySource === 'auxiliary');
    const auxCost = aux.reduce((a, e) => a + costOf(e), 0);
    measure('auxiliary-share', 'auxiliary share of spend (fires at)', auxCost / totalCost, T.AUX_COST_SHARE, aux.length >= T.MIN_PROMPTS && auxCost / totalCost >= T.AUX_COST_SHARE, 'pct');
    if (aux.length >= T.MIN_PROMPTS && auxCost / totalCost >= T.AUX_COST_SHARE) {
      out.push({
        id: 'auxiliary-share', severity: 'low', title: 'Helper calls account for a noticeable share of spend',
        evidence: `${aux.length} auxiliary requests made up ${pct(auxCost / totalCost)} of spend.`,
        detail: 'Hooks, summaries and other background features make these calls. Review which are enabled if you do not use them.',
      });
    }
  }

  // 9. One prompt dominates
  if (totalCost <= 0) measure('top-prompt', 'spend in the period (needs more than 0)', totalCost, 0, false);
  if (totalCost > 0) {
    const per = new Map();
    for (const e of reqs) if (e.promptId) { const x = per.get(e.promptId) ?? { cost: 0, n: 0 }; x.cost += costOf(e); x.n++; per.set(e.promptId, x); }
    const top = [...per.values()].sort((a, b) => b.cost - a.cost)[0];
    if (top) measure('top-prompt', 'most expensive prompt share of spend (fires at)', top.cost / totalCost, T.TOP_PROMPT_SHARE, top.n >= T.MIN_PROMPTS && top.cost / totalCost >= T.TOP_PROMPT_SHARE, 'pct');
    if (top && top.n >= T.MIN_PROMPTS && top.cost / totalCost >= T.TOP_PROMPT_SHARE) {
      out.push({
        id: 'top-prompt', severity: 'low', title: 'One prompt drove a large share of spend',
        evidence: `The most expensive prompt made ${top.n} model calls and accounted for ${pct(top.cost / totalCost)} of spend.`,
        detail: 'See "Most expensive prompts" below. Breaking up large tasks, or giving the agent narrower instructions, keeps single prompts from running away.',
      });
    }
  }

  return out.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]).slice(0, T.MAX_SUGGESTIONS);
}

module.exports = { buildSuggestions, SUGGESTION_THRESHOLDS: T };
