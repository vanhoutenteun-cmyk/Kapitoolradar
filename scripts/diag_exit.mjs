// Uitstapregels: koop elke aandelenaankoop van een Congreslid op de meldingsdatum en verkoop bij
// +TP% (winstgrens), -SL% (verliesgrens) of uiterlijk na 365 dagen. Vergelijk met SPY over dezelfde dagen.
// Op slotkoersen (geen intraday); geen kosten/belasting. Alleen lezen.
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
  const days = (a, b) => Math.round((toD(b) - toD(a)) / DAY);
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
  const idxOn = (h, d) => { if (!h || !h.length || d < h[0].d) return -1; let lo = 0, hi = h.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (h[m].d <= d) lo = m; else hi = m - 1; } return lo; };
  const close = (h, d) => { const i = idxOn(h, d); return i < 0 ? null : h[i].c; };
  const spy = await H('SPY'); if (!spy) return {fout: 'geen SPY'};
  const lastSpy = spy[spy.length - 1].d;
  const bad = new Set(D.trades.filter(t => [t.pT, t.pM, t.pN].some(v => v && v > 1e6)).map(t => t.ticker));
  const buys = D.trades.filter(t => t.type === 'koop' && t.soort === 'Aandeel' && t.mel && !bad.has(t.ticker) && t.mel >= spy[0].d);
  for (const tk of new Set(buys.map(t => t.ticker))) await H(tk);
  const MAXD = 365;
  // Alleen aankopen waarvan de volledige 365 dagen al voorbij zijn: anders bevoordeel je snelle uitstappen.
  const elig = buys.filter(t => { const h = hist[t.ticker]; return h && h.length && add(t.mel, MAXD) <= h[h.length - 1].d && add(t.mel, MAXD) <= lastSpy && idxOn(h, t.mel) >= 0; });
  const mid = elig.map(t => t.mel).sort()[Math.floor(elig.length / 2)];
  function run(tp, sl, list){
    const R = list.map(t => {
      const h = hist[t.ticker]; const i0 = idxOn(h, t.mel); const p0 = h[i0].c; const end = add(t.mel, MAXD);
      let exitD = null, p1 = null, why = 'tijd';
      for (let i = i0 + 1; i < h.length && h[i].d <= end; i++) {
        const r = h[i].c / p0 - 1;
        if (tp != null && r >= tp / 100) { exitD = h[i].d; p1 = h[i].c; why = 'winst'; break; }
        if (sl != null && r <= -sl / 100) { exitD = h[i].d; p1 = h[i].c; why = 'verlies'; break; }
      }
      if (!exitD) { exitD = end; p1 = close(h, end); }
      const r = (p1 / p0 - 1) * 100, s = (close(spy, exitD) / close(spy, t.mel) - 1) * 100, d = Math.max(1, days(t.mel, exitD));
      return {r, s, d, why};
    });
    const ex = R.map(x => x.r - x.s);
    // Rendement per jaar inzet: som rendement / som jaren in de markt (eenvoudige maat voor tijd-efficiëntie)
    const perJaar = R.reduce((a, x) => a + x.r, 0) / (R.reduce((a, x) => a + x.d, 0) / 365);
    const spyPerJaar = R.reduce((a, x) => a + x.s, 0) / (R.reduce((a, x) => a + x.d, 0) / 365);
    return {n: R.length, winst_pct: Math.round(R.filter(x => x.r > 0).length / R.length * 100), gem: r1(mean(R.map(x => x.r))), med: r1(median(R.map(x => x.r))),
      dagen_med: median(R.map(x => x.d)), spy_gem: r1(mean(R.map(x => x.s))), boven_spy: r1(mean(ex)), beter_dan_spy_pct: Math.round(ex.filter(x => x > 0).length / ex.length * 100),
      per_jaar: r1(perJaar), spy_per_jaar: r1(spyPerJaar)};
  }
  const res = {aankopen: elig.length, periode: elig.length ? elig.map(t => t.mel).sort()[0] + ' – ' + elig.map(t => t.mel).sort().slice(-1)[0] : null, splitsing: mid, regels: []};
  const TPs = [null, 5, 10, 20, 30], SLs = [null, 10, 20];
  for (const tp of TPs) for (const sl of SLs) {
    const a = run(tp, sl, elig), h1 = run(tp, sl, elig.filter(t => t.mel < mid)), h2 = run(tp, sl, elig.filter(t => t.mel >= mid));
    res.regels.push({winst: tp == null ? '-' : tp + '%', verlies: sl == null ? '-' : sl + '%', alles: a, helft1_boven_spy: h1.boven_spy, helft2_boven_spy: h2.boven_spy, helft1_per_jaar_vs_spy: r1(h1.per_jaar - h1.spy_per_jaar), helft2_per_jaar_vs_spy: r1(h2.per_jaar - h2.spy_per_jaar)});
  }
  return res;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
