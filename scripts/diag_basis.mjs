// Basistest: koop elke aankoop van een Congreslid op de meldingsdatum, houd vast 1/3/6/12 maanden,
// vergelijk met SPY over dezelfde dagen. Ook: politicus (vanaf transactiedatum) en per signaal. Alleen lezen.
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
  const spy = await H('SPY');
  const res = {spy_gevonden: !!(spy && spy.length), spy_van_tot: spy && spy.length ? spy[0].d + ' – ' + spy[spy.length - 1].d : null};
  if (!spy || !spy.length) return res;
  const lastSpy = spy[spy.length - 1].d;
  const HZ = [['1m', 30], ['3m', 91], ['6m', 182], ['12m', 365]];
  const bad = new Set(D.trades.filter(t => [t.pT, t.pM, t.pN].some(v => v && v > 1e6)).map(t => t.ticker));
  const buys = D.trades.filter(t => t.type === 'koop' && t.soort === 'Aandeel' && t.mel && t.tx && !bad.has(t.ticker));
  res.aankopen_aandelen = buys.length;
  // per aankoop: rendement volger (melding) en politicus (transactie), plus SPY over dezelfde dagen
  const tks = [...new Set(buys.map(t => t.ticker))];
  for (const tk of tks) await H(tk);
  const rec = buys.map(t => {
    const h = hist[t.ticker]; const o = {t};
    HZ.forEach(([k, d]) => {
      const endF = add(t.mel, d), endP = add(t.tx, d);
      const last = h && h.length ? h[h.length - 1].d : null;
      if (last && endF <= last && endF <= lastSpy) {
        const a = close(h, t.mel), b = close(h, endF), sa = close(spy, t.mel), sb = close(spy, endF);
        if (a && b && sa && sb) { o['f' + k] = (b / a - 1) * 100; o['fs' + k] = (sb / sa - 1) * 100; }
      }
      if (last && endP <= last && endP <= lastSpy) {
        const a = close(h, t.tx), b = close(h, endP), sa = close(spy, t.tx), sb = close(spy, endP);
        if (a && b && sa && sb) { o['p' + k] = (b / a - 1) * 100; o['ps' + k] = (sb / sa - 1) * 100; }
      }
    });
    return o;
  });
  const stat = (list, pre) => {
    const o = {};
    HZ.forEach(([k]) => {
      const v = list.filter(x => x[pre + k] != null);
      if (!v.length) { o[k] = null; return; }
      const ex = v.map(x => x[pre + k] - x[pre + 's' + k]);
      o[k] = {n: v.length, gem: r1(mean(v.map(x => x[pre + k]))), spy_gem: r1(mean(v.map(x => x[pre + 's' + k]))),
              gem_boven_spy: r1(mean(ex)), med_boven_spy: r1(median(ex)), pct_beter_dan_spy: Math.round(ex.filter(x => x > 0).length / ex.length * 100)};
    });
    return o;
  };
  const sigOf = x => x.t.sigHist || [];
  res.VOLGER_alle_aankopen = stat(rec, 'f');
  res.POLITICUS_alle_aankopen = stat(rec, 'p');
  res.VOLGER_met_signaal = stat(rec.filter(x => sigOf(x).length), 'f');
  res.VOLGER_zonder_signaal = stat(rec.filter(x => !sigOf(x).length), 'f');
  res.VOLGER_sterk = stat(rec.filter(x => x.t.strongHist), 'f');
  const SIGS = ['commissie-match', 'insider koopt ook', 'eerste insider', 'overheidsopdracht', 'wetgeving', 'koop vlak voor cijfers', 'cluster kopen', 'cluster gemengd', 'klein bedrijf', 'groot bedrag'];
  res.VOLGER_per_signaal_3m = {}; res.VOLGER_per_signaal_6m = {};
  SIGS.forEach(sg => { const s = stat(rec.filter(x => sigOf(x).some(y => y.startsWith(sg))), 'f'); res.VOLGER_per_signaal_3m[sg] = s['3m']; res.VOLGER_per_signaal_6m[sg] = s['6m']; });
  // per kamer en partij (3 mnd), ter oriëntatie
  res.VOLGER_per_kamer_3m = {}; ['House', 'Senate'].forEach(k => { res.VOLGER_per_kamer_3m[k] = stat(rec.filter(x => x.t.kamer === k), 'f')['3m']; });
  res.VOLGER_per_partij_3m = {}; ['D', 'R'].forEach(k => { res.VOLGER_per_partij_3m[k] = stat(rec.filter(x => x.t.partij === k), 'f')['3m']; });
  return res;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
