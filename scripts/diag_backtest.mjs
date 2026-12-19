// Analyse van de backtest op echte data. Laadt de site lokaal in een headless browser,
// leest de berekende data via window.KR_DEBUG en print een samenvatting. Verandert niets.
import { chromium } from 'playwright';
const url = process.argv[2] || 'http://localhost:8765/index.html';
const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', e => console.log('PAGINAFOUT', e.message));
await page.goto(url);
await page.waitForFunction(() => window.KR_DEBUG && window.KR_DEBUG.D && window.KR_DEBUG.D.rounds, null, {timeout: 120000});
const out = await page.evaluate(async () => {
  const {D, btData, koopGroepen} = window.KR_DEBUG;
  const pct = (a, b) => (a && b) ? (b / a - 1) * 100 : null;
  const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  const median = a => { if (!a.length) return null; const x = a.slice().sort((p, q) => p - q), m = x.length >> 1; return x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2; };
  const r1 = v => v == null ? null : Math.round(v * 10) / 10;
  const upper = s => { const n = String(s || '').match(/\d[\d.,]*/g); return n && n.length > 1 ? parseInt(n[1].replace(/[.,]/g, ''), 10) : null; };
  const rows = btData().rows.filter(x => x.sig.length);
  const res = {};
  res.sample = !!D.sample;
  res.trades = D.trades.length;
  res.backtest_rijen = rows.length;
  const rs = rows.map(x => x.r);
  res.groen = rs.filter(v => v > 0).length; res.rood = rs.filter(v => v < 0).length;
  res.gemiddeld = r1(mean(rs)); res.mediaan = r1(median(rs));
  // 1. Koopt en verkoopt dezelfde politicus / hetzelfde aandeel?
  res.andere_politicus = rows.filter(x => x.exit.pid !== x.t.pid).length;
  res.ander_aandeel = rows.filter(x => x.exit.ticker !== x.t.ticker).length;
  // 2. Hoe vaak sluit één verkoop meerdere aankopen af?
  const byExit = new Map(); rows.forEach(x => byExit.set(x.exit.id, (byExit.get(x.exit.id) || 0) + 1));
  res.verkopen_gebruikt = byExit.size;
  res.verkopen_die_meerdere_aankopen_sluiten = [...byExit.values()].filter(n => n > 1).length;
  res.max_aankopen_per_verkoop = Math.max(0, ...byExit.values());
  // 3. Deelverkoop vs volledige verkoop
  const part = rows.filter(x => x.partial), full = rows.filter(x => !x.partial);
  res.deelverkoop = {n: part.length, gem: r1(mean(part.map(x => x.r))), med: r1(median(part.map(x => x.r)))};
  res.volledig = {n: full.length, gem: r1(mean(full.map(x => x.r))), med: r1(median(full.map(x => x.r)))};
  // 4. Laat uitstappen: tot verkoopdatum vs tot verkoopmelding
  const rTx = rows.map(x => pct(x.t.pM, x.exit.pT)).filter(v => v != null);
  res.tot_verkoopDATUM = {gem: r1(mean(rTx)), med: r1(median(rTx)), groen: rTx.filter(v => v > 0).length, rood: rTx.filter(v => v < 0).length};
  const rPol = rows.map(x => pct(x.t.pT, x.exit.pT)).filter(v => v != null);
  res.politicus_zelf = {gem: r1(mean(rPol)), med: r1(median(rPol))};
  // 5. Verkoop groter dan aankoop: waarschijnlijk oude aandelen verkocht
  res.verkoop_groter_dan_aankoop = rows.filter(x => { const u = upper(x.t.rangeFull); return u && x.exit.rangeV && x.exit.rangeV > u; }).length;
  // 6. Houdduur
  const d = rows.map(x => x.days);
  res.houdduur = {med: median(d), kort_lt30: d.filter(v => v < 30).length, lt90: d.filter(v => v < 90).length};
  // 7. Splitsingen: dagelijkse koerssprongen in de periode
  const tks = [...new Set(rows.map(x => x.t.ticker))];
  const hist = {};
  for (const tk of tks) {
    if (D.hist[tk]) { hist[tk] = D.hist[tk]; continue; }
    if (!D.histDir) continue;
    try { const f = tk.toUpperCase().replace(/[^A-Z0-9.\-]/g, '_'); const r = await fetch(D.histDir + encodeURIComponent(f) + '.json'); if (r.ok) { const a = await r.json(); hist[tk] = a.map(x => Array.isArray(x) ? {d:String(x[0]).slice(0, 10), c:+x[1]} : {d:String(x.datum).slice(0, 10), c:+x.slotkoers}).filter(x => x.d && x.c).sort((p, q) => p.d < q.d ? -1 : 1); } } catch (e) {}
  }
  const jumps = (tk, from, to) => { const H = hist[tk] || []; const j = []; for (let i = 1; i < H.length; i++) { if (H[i].d <= from || H[i].d > to) continue; const ch = H[i].c / H[i - 1].c - 1; if (ch <= -0.4 || ch >= 0.8) j.push(H[i].d + ' ' + (ch * 100).toFixed(0) + '%'); } return j; };
  const withJump = rows.filter(x => jumps(x.t.ticker, x.t.mel, x.exit.mel).length);
  res.rijen_met_koerssprong = withJump.length;
  res.koershistorie_gevonden = Object.keys(hist).length + ' van ' + tks.length + ' aandelen';
  const noJump = rows.filter(x => !jumps(x.t.ticker, x.t.mel, x.exit.mel).length).map(x => x.r);
  res.zonder_koerssprong = {n: noJump.length, gem: r1(mean(noJump)), med: r1(median(noJump)), groen: noJump.filter(v => v > 0).length, rood: noJump.filter(v => v < 0).length};
  // 8. Grootste verliezers en winnaars
  const fmt = x => ({tk: x.t.ticker, koper: x.t.polName, verkoper: x.exit.polName, eig_koop: x.t.owner, eig_verk: x.exit.owner,
    gemeld_koop: x.t.mel, verkocht: x.exit.tx, gemeld_verk: x.exit.mel, koop: x.t.rangeFull, verk: x.exit.rangeFull, deel: x.partial,
    koers_in: x.t.pM, koers_uit: x.exit.pM, r: r1(x.r), sprongen: jumps(x.t.ticker, x.t.mel, x.exit.mel).slice(0, 3)});
  const sorted = rows.slice().sort((a, b) => a.r - b.r);
  res.grootste_verliezers = sorted.slice(0, 15).map(fmt);
  res.grootste_winnaars = sorted.slice(-5).reverse().map(fmt);
  // 9. Ter vergelijking: actieve koopsignalen (Signalen-pagina)
  const act = D.trades.filter(t => t.type === 'koop' && t.active && t.sig.length).map(t => t.rM).filter(v => v != null);
  res.actieve_koopsignalen = {n: act.length, groen: act.filter(v => v > 0).length, rood: act.filter(v => v < 0).length, gem: r1(mean(act)), med: r1(median(act))};
  // 10. Na de correcties (één regel per verkoop, kapotte koersdata eruit), zoals de pagina het toont
  if (window.KR_DEBUG.btRows) {
    const b = window.KR_DEBUG.btRows(); const v = b.rows.map(x => x.r);
    res.NA_CORRECTIES = {regels: v.length, groen: v.filter(x => x > 0).length, rood: v.filter(x => x < 0).length, gem: r1(mean(v)), med: r1(median(v)), samengevoegd: b.merged, kapotte_koersdata: b.bad};
  }
  return res;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
