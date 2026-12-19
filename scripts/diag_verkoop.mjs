// Verkooptest: doet een aandeel het slechter dan SPY nadat een Congreslid het verkocht?
// Gemeten vanaf de meldingsdatum (wat jij kon zien) en vanaf de transactiedatum (politicus). Alleen lezen.
import { chromium } from 'playwright';
const url = process.argv[2] || 'http://localhost:8765/index.html';
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', e => console.log('PAGINAFOUT', e.message));
await page.goto(url);
await page.waitForFunction(() => window.KR_DEBUG && window.KR_DEBUG.D && window.KR_DEBUG.D.rounds, null, {timeout: 120000});
const out = await page.evaluate(async () => {
  const {D} = window.KR_DEBUG;
  const DAY = 864e5, toD = s => new Date(s + 'T00:00:00Z'), iso = d => d.toISOString().slice(0, 10), add = (s, n) => iso(new Date(toD(s).getTime() + n * DAY));
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const median = a => { if (!a.length) return null; const x = a.slice().sort((p, q) => p - q), m = x.length >> 1; return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; };
  const r1 = v => v == null ? null : Math.round(v * 10) / 10;
  const norm = a => a.map(x => Array.isArray(x) ? {d:String(x[0]).slice(0, 10), c:+x[1]} : {d:String(x.datum).slice(0, 10), c:+x.slotkoers}).filter(x => x.d && x.c > 0).sort((p, q) => p.d < q.d ? -1 : 1);
  const hist = {};
  async function H(tk){
    if (hist[tk] !== undefined) return hist[tk];
    if (D.hist[tk] && D.hist[tk].length) return (hist[tk] = D.hist[tk]);
    try { const f = tk.toUpperCase().replace(/[^A-Z0-9.\-]/g, '_'); const r = await fetch(D.histDir + encodeURIComponent(f) + '.json'); hist[tk] = r.ok ? norm(await r.json()) : null; } catch (e) { hist[tk] = null; }
    return hist[tk];
  }
  const close = (h, d) => { if (!h || !h.length || d < h[0].d) return null; let lo = 0, hi = h.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (h[m].d <= d) lo = m; else hi = m - 1; } return h[lo].c; };
  const spy = await H('SPY'); if (!spy) return {fout: 'geen SPY'};
  const lastSpy = spy[spy.length - 1].d;
  const bad = new Set(D.trades.filter(t => [t.pT, t.pM, t.pN].some(v => v && v > 1e6)).map(t => t.ticker));
  const sells = D.trades.filter(t => t.type === 'verkoop' && t.soort === 'Aandeel' && t.mel && t.tx && !bad.has(t.ticker) && t.tx >= spy[0].d);
  for (const tk of new Set(sells.map(t => t.ticker))) await H(tk);
  // cluster: andere politicus verkocht hetzelfde aandeel binnen 14 dagen
  const byTk = {}; sells.forEach(t => (byTk[t.ticker] = byTk[t.ticker] || []).push(t));
  sells.forEach(t => { t._cluster = byTk[t.ticker].some(o => o !== t && o.pid !== t.pid && Math.abs((toD(o.tx) - toD(t.tx)) / DAY) <= 14); });
  // verkoop die een aankoop met signaal afsluit
  const sigSale = new Set(D.rounds.filter(r => r.hadSig).map(r => r.sale));
  const HZ = [['1m', 30], ['3m', 91], ['6m', 182], ['12m', 365]];
  const rec = sells.map(t => {
    const h = hist[t.ticker], o = {t}, last = h && h.length ? h[h.length - 1].d : null;
    HZ.forEach(([k, d]) => {
      for (const [pre, start] of [['f', t.mel], ['p', t.tx]]) {
        const end = add(start, d);
        if (!last || end > last || end > lastSpy) continue;
        const a = close(h, start), b = close(h, end), sa = close(spy, start), sb = close(spy, end);
        if (a && b && sa && sb) { o[pre + k] = (b / a - 1) * 100; o[pre + 's' + k] = (sb / sa - 1) * 100; }
      }
    });
    return o;
  });
  // Voor een verkoopsignaal is 'goed' als het aandeel het SLECHTER doet dan SPY: dan had je het beter niet (meer) kunnen hebben.
  const stat = (list, pre) => {
    const o = {};
    HZ.forEach(([k]) => {
      const v = list.filter(x => x[pre + k] != null);
      if (!v.length) { o[k] = null; return; }
      const ex = v.map(x => x[pre + k] - x[pre + 's' + k]);
      o[k] = {n: v.length, aandeel_gem: r1(mean(v.map(x => x[pre + k]))), spy_gem: r1(mean(v.map(x => x[pre + 's' + k]))),
              verschil_gem: r1(mean(ex)), verschil_med: r1(median(ex)), slechter_dan_spy_pct: Math.round(ex.filter(x => x < 0).length / ex.length * 100)};
    });
    return o;
  };
  const res = {verkopen: sells.length, periode_vanaf: spy[0].d};
  res.VOLGER_alle_verkopen = stat(rec, 'f');
  res.POLITICUS_alle_verkopen = stat(rec, 'p');
  res.VOLGER_volledig = stat(rec.filter(x => x.t.saleKind === 'volledig'), 'f');
  res.VOLGER_deelverkoop = stat(rec.filter(x => x.t.saleKind === 'gedeeltelijk'), 'f');
  res.VOLGER_groot_bedrag = stat(rec.filter(x => x.t.rangeV && x.t.rangeV >= 250001), 'f');
  res.VOLGER_cluster_verkopen = stat(rec.filter(x => x.t._cluster), 'f');
  res.VOLGER_sluit_koopsignaal_af = stat(rec.filter(x => sigSale.has(x.t)), 'f');
  res.VOLGER_senaat = stat(rec.filter(x => x.t.kamer === 'Senate'), 'f');
  res.VOLGER_huis = stat(rec.filter(x => x.t.kamer === 'House'), 'f');
  return res;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
