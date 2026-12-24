/* Tallyscope AI dashboard page. Renders the payload built by core/src/dashboard.js.
   Strings from the data (model names, tool names, ...) are untrusted: only textContent / append(string) is used. */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const NS = 'http://www.w3.org/2000/svg';
  const SLOTS = 6; // validated categorical slots; anything beyond folds into "Other"
  const saved = vscode.getState() || {};
  let range = saved.range || 'today';
  let source = saved.source || null; // 'claude-code' | 'copilot'; null = let the extension pick
  let tableView = !!saved.table;
  const save = () => vscode.setState({ range, source, table: tableView });
  let data = null, lastKey = '', lastWidth = 0;
  const app = document.getElementById('app');
  const tip = document.getElementById('tip');

  // ---------- tiny DOM helpers ----------
  function props(e, p) {
    if (!p) return;
    for (const k in p) {
      const v = p[k];
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
    }
  }
  function add(e, kids) { for (const k of kids.flat()) if (k != null && k !== false) e.append(k); }
  const h = (tag, p, ...kids) => { const e = document.createElement(tag); props(e, p); add(e, kids); return e; };
  const s = (tag, p, ...kids) => { const e = document.createElementNS(NS, tag); props(e, p); add(e, kids); return e; };

  // ---------- formatting ----------
  const nf = new Intl.NumberFormat();
  function money(v) {
    if (v == null) return '—';
    if (v >= 1000) return '$' + nf.format(Math.round(v));
    if (v >= 0.995 || v === 0) return '$' + v.toFixed(2);
    return v >= 0.01 ? '$' + v.toFixed(2) : '$' + v.toFixed(4);
  }
  // GitHub Copilot reports spend in AI Credits, not dollars: shown as a plain number, never converted.
  function credits(v) {
    if (v == null) return '—';
    if (v >= 1000) return nf.format(Math.round(v));
    return v >= 0.01 || v === 0 ? v.toFixed(2) : v.toFixed(3);
  }
  const isCredits = () => data.spendUnit === 'credits';
  const spend = (v) => (isCredits() ? credits(v) : money(v));
  // Wording that depends on which tool is shown. Titles for Claude Code are unchanged.
  const L = () => (isCredits()
    ? { tool: 'GitHub Copilot', cost: 'AI Credits', lower: 'AI Credits', share: 'AI Credits share by model', none: 'No AI Credits recorded in this period.',
      unit: 'Spend is in AI Credits, exactly as GitHub Copilot reports them. Never converted to dollars.',
      note: 'As reported by GitHub Copilot', errTitle: 'Failed attempts by error type', bySub: 'First call of each prompt (user) versus follow-up calls in a tool loop (agent). Both are included in every total.' }
    : { tool: 'Claude Code', cost: 'Reported cost', lower: 'reported cost', share: 'Cost share by model', none: 'No cost recorded in this period.',
      unit: 'Spend is the cost Claude Code reports, in US dollars (API-equivalent, not your bill).',
      note: 'As reported by Claude Code', errTitle: 'Failed attempts by HTTP status', bySub: 'Main conversation versus helper calls. Both are included in every total.' });
  function compact(v) {
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e4) return (v / 1e3).toFixed(1) + 'K';
    return nf.format(Math.round(v));
  }
  const pct = (v, d = 1) => (v == null ? '—' : (v * 100).toFixed(d) + '%');
  const dur = (v) => {
    if (v == null) return '—';
    if (v < 1000) return Math.round(v) + ' ms';
    if (v < 60000) return (v / 1000).toFixed(2) + ' s';
    const m = Math.floor(v / 60000), sec = Math.round((v % 60000) / 1000);
    return m < 60 ? m + 'm ' + sec + 's' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  };
  const short = (m) => String(m).replace(/^claude-/, '');
  const sid = (id) => String(id).replace(/^copilot:[^:]*:/, '').slice(0, 8); // Copilot prompt ids are copilot:<trace>:<span>
  const hhmm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dayLabel = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const fullLabel = (t, unit) => unit === 'hour'
    ? dayLabel(t) + ', ' + hhmm(t)
    : new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const bucketLabel = (t, unit) => (unit === 'hour' ? new Date(t).getHours() + ':00' : dayLabel(t));
  const when = (t) => (data.unit === 'hour' ? hhmm(t) : dayLabel(t) + ' ' + hhmm(t));

  function niceStep(max, n = 4) {
    const raw = max / n, exp = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / exp;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * exp;
  }
  const slotOf = (model) => { const i = data.modelOrder.indexOf(model); return i >= 0 && i < SLOTS ? String(i + 1) : 'o'; };
  const slotName = (name) => (name === 'Other' ? 'o' : slotOf(name));

  // ---------- tooltip (values lead, labels follow; also shown on keyboard focus) ----------
  function showTip(x, y, title, rows) {
    tip.replaceChildren();
    if (title) tip.append(h('div', { class: 't', text: title }));
    for (const r of rows) tip.append(h('div', { class: 'r' }, r.k ? h('span', { class: 'key k' + r.k }) : null, h('span', { class: 'n', text: r.label }), h('span', { class: 'v', text: r.value })));
    tip.style.display = 'block';
    const w = tip.offsetWidth, hh = tip.offsetHeight;
    let l = x + 14, t = y + 14;
    if (l + w > window.innerWidth - 8) l = x - w - 14;
    if (t + hh > window.innerHeight - 8) t = y - hh - 14;
    tip.style.left = Math.max(4, l) + 'px';
    tip.style.top = Math.max(4, t) + 'px';
  }
  const hideTip = () => { tip.style.display = 'none'; };
  const tipText = (c) => [c.title, ...c.rows.map((r) => r.label + ' ' + r.value)].filter(Boolean).join(', ');
  function bindTip(node, fn, hot = node) {
    node.setAttribute('tabindex', '0');
    node.setAttribute('class', ((node.getAttribute('class') || '') + ' mark').trim());
    node.setAttribute('aria-label', tipText(fn()));
    node.addEventListener('pointermove', (ev) => { const c = fn(); showTip(ev.clientX, ev.clientY, c.title, c.rows); hot.classList.add('hot'); });
    node.addEventListener('pointerleave', () => { hideTip(); hot.classList.remove('hot'); });
    node.addEventListener('focus', () => { const r = node.getBoundingClientRect(), c = fn(); showTip(r.left + r.width / 2, r.top, c.title, c.rows); hot.classList.add('hot'); });
    node.addEventListener('blur', () => { hideTip(); hot.classList.remove('hot'); });
  }

  // ---------- shapes ----------
  // vertical bar: square at the baseline, rounded data-end (top)
  function barV(x, y, w, hgt, r) {
    r = Math.max(0, Math.min(r, hgt / 2, w / 2));
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  }
  // horizontal bar: square at the baseline (left), rounded data-end (right)
  function barH(x, y, w, hgt, r) {
    r = Math.max(0, Math.min(r, w / 2, hgt / 2));
    return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt - r}Q${x + w},${y + hgt} ${x + w - r},${y + hgt}H${x}Z`;
  }
  function arc(cx, cy, R, r, a0, a1) {
    const big = a1 - a0 > Math.PI ? 1 : 0, p = (rad, a) => [cx + rad * Math.cos(a), cy + rad * Math.sin(a)];
    const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1), [x2, y2] = p(r, a1), [x3, y3] = p(r, a0);
    return `M${x0},${y0}A${R},${R} 0 ${big} 1 ${x1},${y1}L${x2},${y2}A${r},${r} 0 ${big} 0 ${x3},${y3}Z`;
  }
  const empty = (body, msg) => body.append(h('div', { class: 'empty', text: msg }));
  const legend = (items) => h('div', { class: 'legend' }, items.map((i) => h('span', { class: 'item' }, h('span', { class: 'sw sw' + i.slot }), i.name)));

  // ---------- stat tiles ----------
  function sparkline(vals) {
    const pts = vals.map((v, i) => [i, v]).filter((p) => p[1] != null);
    if (pts.length < 2) return null;
    const W = 132, H = 28, lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), span = hi - lo || 1;
    const X = (i) => 4 + (i / (vals.length - 1)) * (W - 8), Y = (v) => H - 5 - ((v - lo) / span) * (H - 10);
    const last = pts[pts.length - 1];
    return s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Trend over the selected period' },
      s('path', { class: 'spark', d: 'M' + pts.map((p) => X(p[0]) + ',' + Y(p[1])).join('L') }),
      s('circle', { class: 'ring f1', cx: X(last[0]), cy: Y(last[1]), r: 4 }));
  }
  function tile(o) {
    return h('div', { class: 'tile' + (o.hero ? ' hero' : '') + (o.accent ? ' a-' + o.accent : ''), role: 'group', 'aria-label': o.label },
      h('div', { class: 'label', text: o.label }),
      h('div', { class: 'value' + (o.warn ? ' crit' : ''), text: o.value }),
      o.delta ? h('div', { class: 'delta ' + (o.delta.cls || ''), text: o.delta.text }) : null,
      o.note ? h('div', { class: 'note' + (o.warn ? ' crit' : ''), text: o.note }) : null,
      o.spark ? sparkline(o.spark) : null);
  }
  // upIs: whether an increase is 'good', 'bad' or 'neutral'. Direction is always an arrow, never colour alone.
  function delta(cur, prev, label, upIs, kind) {
    if (cur == null || prev == null) return { text: 'No earlier data to compare', cls: '' };
    if (kind === 'pts') { const d = (cur - prev) * 100; return mk(d, `${Math.abs(d).toFixed(1)} pts`); }
    if (kind === 'count') return mk(cur - prev, String(Math.abs(cur - prev)));
    if (!prev) return cur ? { text: 'No earlier usage to compare', cls: '' } : null;
    const ch = (cur - prev) / prev;
    return mk(ch, `${Math.abs(ch * 100).toFixed(0)}%`);
    function mk(d, txt) {
      if (Math.abs(d) < 1e-9 || txt === '0' || txt === '0%' || txt === '0.0 pts') return { text: `■ No change vs ${label}`, cls: '' };
      const up = d > 0;
      return { text: `${up ? '▲' : '▼'} ${txt} vs ${label}`, cls: upIs === 'neutral' ? '' : (up === (upIs === 'good') ? 'good' : 'bad') };
    }
  }
  function tiles() {
    const d = data, k = d.kpi, sr = d.series, pl = d.prevLabel;
    return h('div', { class: 'tiles' },
      tile({ accent: 'orange', hero: true, label: L().cost, value: spend(k.cost.value), delta: delta(k.cost.value, k.cost.prev, pl, 'neutral'), note: L().note, spark: sr.map((x) => x.cost) }),
      tile({ accent: 'blue', label: 'Requests', value: nf.format(k.requests.value), delta: delta(k.requests.value, k.requests.prev, pl, 'neutral'), spark: sr.map((x) => x.requests) }),
      tile({ accent: 'magenta', label: 'Cache hit rate', value: pct(k.cacheHit.value), note: 'Cache reads as a share of the whole prompt', delta: delta(k.cacheHit.value, k.cacheHit.prev, pl, 'good', 'pts'), spark: sr.map((x) => x.cacheHit) }),
      tile({ accent: 'red', label: 'Failed attempts', value: nf.format(k.errors.value), warn: k.errors.value > 0, note: k.errors.value > 0 ? '⚠ Not counted as requests' : 'None in this period', delta: k.errors.value || k.errors.prev ? delta(k.errors.value, k.errors.prev, pl, 'bad', 'count') : null, spark: sr.map((x) => x.errors) }),
      tile({ accent: 'green', label: 'Time to first token, median', value: dur(k.ttft.median), note: k.ttft.n ? `From ${nf.format(k.ttft.n)} requests` : 'Recorded from this version on' }),
      tile({ accent: 'cyan', label: 'Time to first token, p95', value: dur(k.ttft.p95), note: k.ttft.n ? '95% of requests were faster' : 'Recorded from this version on' }));
  }

  // ---------- tables (also the table view of every chart) ----------
  function table(spec) {
    if (!spec.rows.length) return h('div', { class: 'empty', text: spec.empty || 'Nothing to show for this period.' });
    return h('div', { class: 'tablewrap' }, h('table', null,
      h('thead', null, h('tr', null, spec.head.map((c) => h('th', { scope: 'col', class: c.r ? 'r' : '', text: c.t })))),
      h('tbody', null, spec.rows.map((row) => h('tr', null, row.map((cell, i) => {
        const r = spec.head[i].r ? 'r' : '';
        if (cell && cell.bar !== undefined) {
          const fill = h('div', { class: 'fill' });
          fill.style.setProperty('--w', String(Math.max(2, cell.bar)));
          return h('td', { class: 'bar' }, h('div', { class: 'cell-bar' }, h('div', { class: 'track' }, fill), h('span', { class: 'amt', text: cell.text })));
        }
        return h('td', { class: r + (cell && cell.mono ? ' mono' : '') + (cell && cell.crit ? ' crit' : '') }, cell && cell.text !== undefined ? cell.text : cell);
      }))))));
  }
  const barPct = (v, max) => (max ? (v / max) * 100 : 0);

  // ---------- charts ----------
  function costOverTime(body) {
    const d = data, sr = d.series;
    const max0 = Math.max(...sr.map((x) => x.cost));
    if (!(max0 > 0)) return empty(body, L().none);
    const step = niceStep(max0), top = Math.ceil(max0 / step - 1e-9) * step;
    const W = Math.max(320, body.clientWidth), H = 232, m = { l: 52, r: 8, t: 10, b: 28 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
    const Y = (v) => m.t + ph - (v / top) * ph, slot = pw / sr.length, bw = Math.min(24, Math.max(3, slot - 4));
    const dec = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${L().cost} over time by model, ${d.title.toLowerCase()}. Use table view for values.` });
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg.append(s('line', { class: v === 0 ? 'axis-line' : 'grid-line', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }));
      svg.append(s('text', { x: m.l - 8, y: Y(v) + 4, 'text-anchor': 'end', text: (isCredits() ? '' : '$') + v.toFixed(dec) }));
    }
    const every = Math.max(1, Math.ceil(46 / slot));
    const order = [...d.modelOrder, 'unknown'];
    const present = new Set();
    sr.forEach((b, i) => {
      const cx = m.l + slot * i + slot / 2, g = s('g', null);
      if (i % every === 0) svg.append(s('text', { x: cx, y: H - 8, 'text-anchor': 'middle', text: bucketLabel(b.t, d.unit) }));
      const segs = Object.entries(b.byModel).filter(([, c]) => c > 0).sort((a, c) => order.indexOf(a[0]) - order.indexOf(c[0]));
      let cum = 0;
      segs.forEach(([model, c], j) => {
        const px = (c / top) * ph, y = m.t + ph - cum - px, last = j === segs.length - 1;
        const hgt = Math.max(1, px - (j > 0 ? 2 : 0)), slotc = slotOf(model);
        present.add(model);
        g.append(s('path', { class: 'seg-fill f' + (slotc === 'o' ? 'o' : slotc), d: barV(cx - bw / 2, y, bw, hgt, last ? 4 : 0) }));
        cum += px;
      });
      const hit = s('rect', { class: 'hit', x: m.l + slot * i, y: m.t, width: slot, height: ph });
      g.append(hit);
      svg.append(g);
      bindTip(hit, () => ({
        title: fullLabel(b.t, d.unit),
        rows: [...segs.slice().reverse().map(([model, c]) => ({ k: slotOf(model), label: short(model), value: spend(c) })), { label: 'Total', value: spend(b.cost) }],
      }), g);
    });
    body.append(svg);
    const items = d.modelOrder.filter((mo) => present.has(mo)).slice(0, SLOTS).map((mo) => ({ name: short(mo), slot: slotOf(mo) }));
    if ([...present].some((mo) => slotOf(mo) === 'o')) items.push({ name: 'Other', slot: 'o' });
    if (items.length >= 1) body.append(legend(items));
  }
  function costTable() {
    const d = data, models = d.modelOrder.filter((mo) => d.series.some((b) => b.byModel[mo] > 0));
    return { head: [{ t: 'Period' }, ...models.map((mo) => ({ t: short(mo), r: true })), { t: 'Total', r: true }],
      rows: d.series.map((b) => [fullLabel(b.t, d.unit), ...models.map((mo) => spend(b.byModel[mo] || 0)), spend(b.cost)]) };
  }

  function cacheLine(body) {
    const d = data, sr = d.series, pts = sr.map((b, i) => [i, b.cacheHit]).filter((p) => p[1] != null);
    if (!pts.length) return empty(body, 'No requests in this period.');
    const W = Math.max(320, body.clientWidth), H = 220, m = { l: 44, r: 16, t: 18, b: 28 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
    const slot = pw / sr.length, X = (i) => m.l + slot * i + slot / 2, Y = (v) => m.t + ph - v * ph;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Cache hit rate over time, ${d.title.toLowerCase()}. Use table view for values.` });
    [0, 0.25, 0.5, 0.75, 1].forEach((v) => {
      svg.append(s('line', { class: v === 0 ? 'axis-line' : 'grid-line', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }));
      svg.append(s('text', { x: m.l - 8, y: Y(v) + 4, 'text-anchor': 'end', text: Math.round(v * 100) + '%' }));
    });
    const every = Math.max(1, Math.ceil(46 / slot));
    sr.forEach((b, i) => { if (i % every === 0) svg.append(s('text', { x: X(i), y: H - 8, 'text-anchor': 'middle', text: bucketLabel(b.t, d.unit) })); });
    // one polyline per run of consecutive buckets; an empty bucket is a gap, never 0%
    let run = [];
    const flush = () => { if (run.length > 1) svg.append(s('path', { class: 'line k1', d: 'M' + run.map((p) => X(p[0]) + ',' + Y(p[1])).join('L') })); run = []; };
    sr.forEach((b, i) => { if (b.cacheHit == null) flush(); else run.push([i, b.cacheHit]); });
    flush();
    const lastP = pts[pts.length - 1];
    svg.append(s('circle', { class: 'ring f1', cx: X(lastP[0]), cy: Y(lastP[1]), r: 4 }));
    svg.append(s('text', { class: 'strong', x: Math.min(W - m.r, X(lastP[0]) + 6), y: Y(lastP[1]) - 10, 'text-anchor': 'end', text: pct(lastP[1]) }));
    // crosshair snaps to the nearest bucket that has data
    const cross = s('line', { class: 'cross', y1: m.t, y2: m.t + ph, opacity: 0 }), dot = s('circle', { class: 'ring f1', r: 4, opacity: 0 });
    svg.append(cross, dot);
    const hit = s('rect', { class: 'hit', x: m.l, y: m.t, width: pw, height: ph, tabindex: 0, role: 'group', 'aria-label': 'Cache hit rate by period. Arrow keys move between periods.' });
    svg.append(hit);
    let cur = pts.length - 1;
    const at = (n, x, y) => {
      cur = Math.max(0, Math.min(pts.length - 1, n));
      const [i, v] = pts[cur];
      cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('opacity', 1);
      dot.setAttribute('cx', X(i)); dot.setAttribute('cy', Y(v)); dot.setAttribute('opacity', 1);
      const b = sr[i], rect = hit.getBoundingClientRect();
      showTip(x ?? rect.left + X(i) - m.l, y ?? rect.top + Y(v), fullLabel(b.t, d.unit), [{ k: '1', label: 'Cache hit rate', value: pct(v) }, { label: 'Requests', value: nf.format(b.requests) }]);
    };
    const off = () => { cross.setAttribute('opacity', 0); dot.setAttribute('opacity', 0); hideTip(); };
    hit.addEventListener('pointermove', (ev) => {
      const r = hit.getBoundingClientRect(), px = ev.clientX - r.left + m.l;
      let best = 0; pts.forEach((p, n) => { if (Math.abs(X(p[0]) - px) < Math.abs(X(pts[best][0]) - px)) best = n; });
      at(best, ev.clientX, ev.clientY);
    });
    hit.addEventListener('pointerleave', off);
    hit.addEventListener('focus', () => at(cur));
    hit.addEventListener('blur', off);
    hit.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowLeft') { ev.preventDefault(); at(cur - 1); } else if (ev.key === 'ArrowRight') { ev.preventDefault(); at(cur + 1); } });
    body.append(svg);
  }
  const cacheTable = () => ({ head: [{ t: 'Period' }, { t: 'Cache hit rate', r: true }, { t: 'Requests', r: true }],
    rows: data.series.map((b) => [fullLabel(b.t, data.unit), pct(b.cacheHit), nf.format(b.requests)]) });

  function donut(body) {
    const rows = data.modelShare.filter((r) => r.cost > 0), total = rows.reduce((a, r) => a + r.cost, 0);
    if (!total) return empty(body, L().none);
    const S = 176, c = S / 2, R = 82, r = 54, pad = rows.length > 1 ? 0.025 : 0;
    const svg = s('svg', { width: S, height: S, viewBox: `0 0 ${S} ${S}`, role: 'img', 'aria-label': `Share of ${L().lower} by model. Use table view for values.` });
    let a = -Math.PI / 2;
    rows.forEach((row) => {
      const span = (row.cost / total) * Math.PI * 2, a0 = a + pad / 2, a1 = Math.max(a0 + 0.001, a + span - pad / 2);
      const k = slotName(row.name), full = rows.length === 1;
      const node = s('path', { class: 'seg-fill f' + k, d: full ? arc(c, c, R, r, -Math.PI / 2, Math.PI * 1.5 - 0.0001) : arc(c, c, R, r, a0, a1) });
      svg.append(node);
      bindTip(node, () => ({ title: short(row.name), rows: [{ k, label: L().cost, value: spend(row.cost) }, { label: 'Share', value: pct(row.cost / total) }, { label: 'Requests', value: nf.format(row.requests) }] }));
      a += span;
    });
    svg.append(s('text', { class: 'strong', x: c, y: c + 2, 'text-anchor': 'middle', 'font-size': 18, 'font-weight': 600, text: spend(total) }));
    svg.append(s('text', { x: c, y: c + 18, 'text-anchor': 'middle', text: L().lower }));
    const lg = h('div', { class: 'legend col' }, rows.map((row) => h('div', { class: 'item' },
      h('span', { class: 'sw sw' + slotName(row.name) }), h('span', { text: short(row.name) }), h('span', { class: 'num', text: pct(row.cost / total) }), h('span', { class: 'num', text: spend(row.cost) }))));
    body.append(h('div', { class: 'donut' }, svg, lg));
  }
  const shareTable = () => { const t = data.modelShare.reduce((a, r) => a + r.cost, 0); return { head: [{ t: 'Model' }, { t: L().cost, r: true }, { t: 'Share', r: true }, { t: 'Requests', r: true }],
    rows: data.modelShare.map((r) => [short(r.name), spend(r.cost), pct(t ? r.cost / t : 0), nf.format(r.requests)]) }; };

  // horizontal bars on a shared category axis: one small column of bars per measure (never a second y-scale)
  function hbars(body, rows, columns, opt = {}) {
    if (!rows.length) return empty(body, opt.empty || 'Nothing to show for this period.');
    const W = Math.max(320, body.clientWidth), RH = 28, head = columns.length > 1 ? 18 : 0, badgeW = rows.some((r) => r.badge) ? 76 : 0;
    const maxName = Math.max(...rows.map((r) => r.name.length)), labelW = Math.min(170, Math.max(84, maxName * 6.4)), maxChars = Math.floor(labelW / 6.4);
    const gap = 16, colW = (W - labelW - badgeW - gap * columns.length) / columns.length, barMax = Math.max(40, colW - 58);
    const H = head + rows.length * RH + 4;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': (opt.label || 'Bar chart') + '. Use table view for values.' });
    const maxes = columns.map((c, ci) => Math.max(...rows.map((r) => r.vals[ci])) || 1);
    columns.forEach((c, ci) => { if (head) svg.append(s('text', { x: labelW + gap + ci * (colW + gap), y: 11, text: c.head })); });
    rows.forEach((row, i) => {
      const y = head + i * RH, g = s('g', null);
      const name = row.name.length > maxChars ? row.name.slice(0, maxChars - 1) + '…' : row.name;
      g.append(s('text', { class: 'strong', x: 0, y: y + RH / 2 + 4, text: name }, s('title', { text: row.name })));
      columns.forEach((c, ci) => {
        const x = labelW + gap + ci * (colW + gap), w = Math.max(2, (row.vals[ci] / maxes[ci]) * barMax);
        g.append(s('path', { class: 'seg-fill ' + c.cls, d: barH(x, y + (RH - 14) / 2, w, 14, 4) }));
        g.append(s('text', { class: 'strong', x: x + w + 6, y: y + RH / 2 + 4, text: c.fmt(row.vals[ci]) }));
      });
      if (row.badge) g.append(s('text', { class: 'bad-text', x: W, y: y + RH / 2 + 4, 'text-anchor': 'end', text: row.badge }));
      const hit = s('rect', { class: 'hit', x: 0, y, width: W, height: RH });
      g.append(hit); svg.append(g);
      bindTip(hit, () => row.tip, g);
    });
    body.append(svg);
  }

  function bySource(body) {
    const rows = data.bySource.filter((r) => r.requests > 0 || r.cost > 0);
    hbars(body, rows.map((r) => ({ name: r.name, vals: [r.cost, r.requests], tip: { title: r.name, rows: [{ k: '1', label: L().cost, value: spend(r.cost) }, { k: '1', label: 'Requests', value: nf.format(r.requests) }] } })),
      [{ head: L().cost, fmt: spend, cls: 'f1' }, { head: 'Requests', fmt: (v) => nf.format(v), cls: 'f1' }], { label: `${L().cost} and requests by query source`, empty: 'No requests in this period.' });
  }
  const sourceTable = () => ({ head: [{ t: 'Query source' }, { t: L().cost, r: true }, { t: 'Requests', r: true }], rows: data.bySource.map((r) => [r.name, spend(r.cost), nf.format(r.requests)]) });

  function tokenMix(body) {
    const m = data.tokenMix, parts = [
      { name: 'Fresh input', v: m.input, k: '1' }, { name: 'Output', v: m.output, k: '2' },
      { name: 'Cache read', v: m.cacheRead, k: '3' }, { name: 'Cache write', v: m.cacheWrite, k: '4' }];
    const total = parts.reduce((a, p) => a + p.v, 0);
    if (!total) return empty(body, 'No tokens in this period.');
    const W = Math.max(240, body.clientWidth), H = 28;
    const svg = s('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Token mix: ' + parts.map((p) => `${p.name} ${pct(p.v / total)}`).join(', ') });
    let x = 0;
    const live = parts.filter((p) => p.v > 0);
    live.forEach((p, i) => {
      const w = (p.v / total) * W, dw = Math.max(0.5, w - (i < live.length - 1 ? 2 : 0));
      const g = s('g', null), share = p.v / total, txt = share < 0.01 ? '<1%' : Math.round(share * 100) + '%';
      g.append(s('rect', { class: 'seg-fill f' + p.k, x, y: 0, width: dw, height: H, rx: 4, ry: 4 }));
      if (dw >= txt.length * 7 + 20) g.append(s('text', { class: p.k === '4' ? 'on-s4' : 'on-fill', x: x + 8, y: H / 2 + 4, 'font-weight': 600, text: txt })); // only when it fits
      svg.append(g);
      bindTip(g, () => ({ title: p.name, rows: [{ k: p.k, label: 'Tokens', value: nf.format(p.v) }, { label: 'Share', value: pct(share, 2) }] }));
      x += w;
    });
    body.append(svg, legend(live.map((p) => ({ name: p.name, slot: p.k }))));
  }
  const mixTable = () => { const m = data.tokenMix, t = m.input + m.output + m.cacheRead + m.cacheWrite;
    return { head: [{ t: 'Token type' }, { t: 'Tokens', r: true }, { t: 'Share', r: true }],
      rows: [['Fresh input', m.input], ['Output', m.output], ['Cache read', m.cacheRead], ['Cache write', m.cacheWrite]].map(([n, v]) => [n, nf.format(v), pct(t ? v / t : 0, 2)]) }; };

  function toolsChart(body) {
    hbars(body, data.tools.map((t) => ({
      name: t.name, vals: [t.calls], badge: t.failures ? `⚠ ${t.failures} failed` : null,
      tip: { title: t.name, rows: [{ k: '1', label: 'Calls', value: nf.format(t.calls) }, { label: 'Failures', value: `${t.failures} (${pct(t.calls ? t.failures / t.calls : 0, 0)})` }, { label: 'Average duration', value: dur(t.avgMs) }] } })),
      [{ head: 'Calls', fmt: (v) => nf.format(v), cls: 'f1' }], { label: 'Tool calls', empty: 'No tool calls in this period. Tool usage is recorded from this version on.' });
  }
  const toolTable = () => ({ head: [{ t: 'Tool' }, { t: 'Calls', r: true }, { t: 'Failures', r: true }, { t: 'Failure rate', r: true }, { t: 'Avg duration', r: true }],
    rows: data.tools.map((t) => [t.name, nf.format(t.calls), nf.format(t.failures), pct(t.calls ? t.failures / t.calls : 0, 0), dur(t.avgMs)]), empty: 'No tool calls in this period. Tool usage is recorded from this version on.' });

  // ---------- skills ----------
  const SKILL_EMPTY = () => 'No skill usage in this period. Skill usage is recorded from this version on.';
  const skillCost = () => (data.skillsEstimated ? 'Est. ' + L().lower : L().cost);
  const skillSub = () => (data.skillsEstimated
    ? 'Most used first. A use is one skill called within one prompt. Copilot does not tag requests with a skill, so the cost is an estimate: the AI Credits of the requests that followed the skill call in that prompt.'
    : 'Most used first. A use is one skill active within one prompt; cost is what Claude Code reported for requests made while it was active.');
  function skillsChart(body) {
    hbars(body, data.skills.map((x) => ({
      name: x.name, vals: [x.uses, x.cost],
      tip: { title: x.name, rows: [{ k: '1', label: 'Uses', value: nf.format(x.uses) }, { k: '1', label: skillCost(), value: spend(x.cost) }, { label: 'Requests', value: nf.format(x.requests) }] } })),
      [{ head: 'Uses', fmt: (v) => nf.format(v), cls: 'f1' }, { head: skillCost(), fmt: spend, cls: 'f2' }], { label: 'Top 5 skills by use, with cost', empty: SKILL_EMPTY() });
  }
  const skillsTable = () => ({ head: [{ t: 'Skill' }, { t: 'Uses', r: true }, { t: skillCost(), r: true }, { t: 'Requests', r: true }],
    rows: data.skills.map((x) => [x.name, nf.format(x.uses), spend(x.cost), nf.format(x.requests)]), empty: SKILL_EMPTY() });

  // Claude Code failures are keyed by HTTP status (a number), Copilot's by error type (a string such as ModelCallError).
  const errName = (code) => (code === 'unknown' ? (isCredits() ? 'Unknown error' : 'No status') : typeof code === 'number' ? 'HTTP ' + code : String(code));
  function errorsChart(body) {
    hbars(body, data.errorsByStatus.map((e) => ({ name: errName(e.code), vals: [e.count], tip: { title: errName(e.code), rows: [{ label: 'Failed attempts', value: nf.format(e.count) }] } })),
      [{ head: 'Failed attempts', fmt: (v) => nf.format(v), cls: 'fbad' }], { label: L().errTitle });
  }
  const errTable = () => ({ head: [{ t: isCredits() ? 'Error type' : 'HTTP status' }, { t: 'Failed attempts', r: true }], rows: data.errorsByStatus.map((e) => [errName(e.code), nf.format(e.count)]) });

  // ---------- tables that are the chart ----------
  function sessionsSpec() {
    const max = Math.max(0, ...data.sessions.map((x) => x.cost));
    return { head: [{ t: 'Session' }, { t: L().cost }, { t: 'Requests', r: true }, { t: 'Models' }, { t: 'Last active' }],
      rows: data.sessions.map((x) => [{ text: sid(x.id), mono: true }, { bar: barPct(x.cost, max), text: spend(x.cost) }, nf.format(x.requests), x.models.map(short).join(', '), when(x.lastMs)]), empty: 'No sessions in this period.' };
  }
  function promptsSpec() {
    const max = Math.max(0, ...data.prompts.map((x) => x.cost));
    return { head: [{ t: 'Prompt' }, { t: L().cost }, { t: 'Requests', r: true }, { t: 'Tool calls', r: true }, { t: 'Duration', r: true }, { t: 'Started' }],
      rows: data.prompts.map((x) => [{ text: sid(x.id), mono: true }, { bar: barPct(x.cost, max), text: spend(x.cost) }, nf.format(x.requests), nf.format(x.tools), dur(x.durationMs), when(x.startMs)]),
      empty: 'No prompts in this period yet. Prompt IDs are recorded from this version on, so older usage cannot be grouped by prompt.' };
  }
  function recentSpec() {
    return { head: [{ t: 'Time' }, { t: 'Model' }, { t: 'Source' }, { t: 'Input', r: true }, { t: 'Output', r: true }, { t: 'Cache read', r: true }, { t: 'First token', r: true }, { t: isCredits() ? 'AI Credits' : 'Cost', r: true }],
      rows: data.recent.map((e) => [when(e.tsMs), short(e.model ?? 'unknown'), e.source ?? '—', nf.format(e.input), nf.format(e.output), nf.format(e.cacheRead), dur(e.ttftMs), e.cost == null ? '—' : spend(e.cost)]), empty: 'No requests in this period.' };
  }

  // ---------- suggestions ----------
  function suggestionsCard(body) {
    const list = data.suggestions || [];
    if (!list.length) return body.append(h('p', { class: 'muted', text: 'Nothing to flag for this period. Suggestions need at least 20 requests to be meaningful.' }));
    body.append(h('ul', { class: 'sugg' }, list.map((x) => h('li', { class: 'sev-' + x.severity },
      h('div', { class: 'st' }, h('span', { class: 'badge', text: x.severity }), h('strong', { text: x.title }),
        x.estSaving != null ? h('span', { class: 'save', text: 'up to ' + spend(x.estSaving) + (isCredits() ? ' AI Credits' : '') + ' saved' }) : null),
      h('div', { text: x.evidence }), h('div', { class: 'muted', text: x.detail })))));
  }
  const suggestionsTable = () => ({ head: [{ t: 'Severity' }, { t: 'Suggestion' }, { t: 'Evidence' }, { t: 'What to do' }, { t: 'Est. saving', r: true }],
    rows: (data.suggestions || []).map((x) => [x.severity, x.title, x.evidence, x.detail, x.estSaving != null ? spend(x.estSaving) : '—']), empty: 'Nothing to flag for this period.' });

  // ---------- page ----------
  const ACCENT = { 'Reported cost over time, by model': 'orange', 'AI Credits over time, by model': 'orange', 'Cost share by model': 'magenta', 'AI Credits share by model': 'magenta', 'AI Credits and requests by query source': 'green', 'Cache hit rate over time': 'cyan', 'Token mix': 'blue', 'Cost and requests by query source': 'green', 'Tool usage': 'yellow', 'Top 5 skills': 'yellow', 'Failed attempts by HTTP status': 'red', 'Failed attempts by error type': 'red', 'Most expensive sessions': 'orange', 'Most expensive prompts': 'magenta', 'Last 20 requests': 'cyan', 'Ways to reduce cost': 'green' };
  function card(cls, title, sub, draw, spec) {
    cls = cls + ' a-' + (ACCENT[title] || 'blue'); // grid class plus the heading accent colour
    const body = h('div', { class: 'body' });
    return { el: h('section', { class: 'card ' + cls }, h('h2', { text: title }), sub ? h('div', { class: 'sub', text: sub }) : h('div', { class: 'sub' }), body), body, draw, spec };
  }
  function filters() {
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Time range' }, [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days']].map(([v, t]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(range === v), text: t });
      b.addEventListener('click', () => { if (range === v) return; range = v; save(); app.classList.add('loading'); vscode.postMessage({ type: 'range', value: v }); });
      return b;
    }));
    const tv = h('button', { type: 'button', class: 'toggle', 'aria-pressed': String(tableView), text: 'Table view' });
    tv.addEventListener('click', () => { tableView = !tableView; save(); render(); });
    return h('div', { class: 'filters' }, seg, tv, h('span', { class: 'updated muted', id: 'updated', text: updated(data.now) }));
  }
  const updated = (t) => 'Updated ' + new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // Page-level tabs: the tool decides the data AND the unit of every spend figure, so it is not just another filter.
  const TOOLS = [['claude-code', 'Claude Code'], ['copilot', 'GitHub Copilot']];
  function tabs() {
    const pick = (v) => { if (source === v) return; source = v; save(); app.classList.add('loading'); vscode.postMessage({ type: 'source', value: v }); };
    const btns = TOOLS.map(([v, t]) => {
      const on = data.source === v;
      const b = h('button', { type: 'button', role: 'tab', id: 'tab-' + v, 'aria-selected': String(on), tabindex: on ? '0' : '-1', text: t });
      b.addEventListener('click', () => pick(v));
      b.addEventListener('keydown', (ev) => { // arrow keys move between tabs (WAI-ARIA tabs pattern)
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const i = TOOLS.findIndex(([x]) => x === v), next = TOOLS[(i + (ev.key === 'ArrowRight' ? 1 : TOOLS.length - 1)) % TOOLS.length][0];
        pick(next);
      });
      return b;
    });
    return h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Tool' }, btns);
  }
  // A tool with no usage yet: say how to connect it instead of a page of zeros.
  function setup() {
    const body = isCredits()
      ? [h('p', { text: 'No GitHub Copilot usage recorded yet. Point Copilot at the Tallyscope receiver to start collecting.' }),
        (() => { const b = h('button', { type: 'button', class: 'toggle', text: 'Configure GitHub Copilot' }); b.addEventListener('click', () => vscode.postMessage({ type: 'configureCopilot' })); return b; })(),
        h('p', { class: 'muted', text: 'Sets the Copilot telemetry settings in VS Code (takes effect after you quit and reopen VS Code). For the Copilot CLI, set COPILOT_OTEL_ENABLED=true and OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318.' })]
      : [h('p', { text: 'No Claude Code usage recorded yet. Set these for Claude Code, for example in the env block of ~/.claude/settings.json:' }),
        h('pre', { class: 'code', text: 'CLAUDE_CODE_ENABLE_TELEMETRY=1\nOTEL_LOGS_EXPORTER=otlp\nOTEL_EXPORTER_OTLP_PROTOCOL=http/json\nOTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318' })];
    return h('div', { class: 'grid' }, h('section', { class: 'card c12 a-blue setup', role: 'tabpanel', 'aria-labelledby': 'tab-' + data.source }, h('h2', { text: 'Get started' }), h('div', { class: 'body' }, body)));
  }

  function render() {
    hideTip();
    app.replaceChildren();
    lastWidth = document.body.clientWidth;
    const d = data;
    app.append(h('div', { class: 'head' }, h('h1', { text: 'Tallyscope AI' })), tabs(), h('p', { class: 'unit muted', text: L().unit }));
    if (!d.sources.includes(d.source)) { app.append(setup()); return; }
    app.append(filters(), tiles());
    const cards = [
      card('c12', 'Ways to reduce cost', 'Based on your own usage in this period. Savings are upper estimates from observed spend, never guarantees.', suggestionsCard, suggestionsTable()),
      card('c8', L().cost + ' over time, by model', d.unit === 'hour' ? 'Per hour, today' : 'Per day', costOverTime, costTable()),
      card('c4', L().share, null, donut, shareTable()),
      card('c8', 'Cache hit rate over time', 'Cache reads as a share of the whole prompt. A period with no requests is left blank.', cacheLine, cacheTable()),
      card('c4', 'Token mix', 'Where the tokens went. Cache reads are usually most of them.', tokenMix, mixTable()),
      card('c6', (isCredits() ? 'AI Credits' : 'Cost') + ' and requests by query source', L().bySub, bySource, sourceTable()),
      card('c6', 'Top 5 skills', skillSub(), skillsChart, skillsTable()),
      card('c6', 'Tool usage', 'Calls per tool. Failures are flagged beside the tool.', toolsChart, toolTable()),
    ];
    if (d.errorsByStatus.length) cards.push(card('c6', L().errTitle, isCredits() ? 'Model calls that failed, retries included. Not counted as requests, and no AI Credits are reported for them.' : 'Attempts that returned an error. Not counted as requests.', errorsChart, errTable()));
    cards.push(
      card('c6', 'Most expensive sessions', 'Top 8 by ' + L().lower, (b) => b.append(table(sessionsSpec())), null),
      card('c12', 'Most expensive prompts', 'Everything one prompt triggered, grouped by prompt ID. Top 8 by ' + L().lower + '.', (b) => b.append(table(promptsSpec())), null),
      card('c12', 'Last 20 requests', 'Newest first', (b) => b.append(table(recentSpec())), null));
    const grid = h('div', { class: 'grid' }, cards.map((c) => c.el));
    app.append(grid);
    for (const c of cards) { // after attach, so charts can measure their width
      if (tableView && c.spec) c.body.append(table(c.spec)); else c.draw(c.body);
    }
  }

  window.addEventListener('message', (ev) => {
    if (ev.origin !== window.origin) return; // VS Code delivers the extension host's messages with the page's own origin
    const m = ev.data;
    if (!m || m.type !== 'data' || m.data.range !== range) return; // ignore a stale reply to an earlier range click
    if (source && m.data.source !== source) return; // ... or to an earlier tool click
    if (!source) { source = m.data.source; save(); }
    app.classList.remove('loading');
    const { now, ...rest } = m.data;
    const key = JSON.stringify(rest);
    data = m.data;
    if (key === lastKey && app.firstChild) { const u = document.getElementById('updated'); if (u) u.textContent = updated(now); return; }
    lastKey = key;
    render();
  });
  let rz;
  new ResizeObserver(() => { clearTimeout(rz); rz = setTimeout(() => { if (data && Math.abs(document.body.clientWidth - lastWidth) > 4) render(); }, 120); }).observe(document.body);
  app.append(h('div', { class: 'muted', text: 'Waiting for data…' }));
  vscode.postMessage({ type: 'ready', range, source });
})();
