// Spielbericht (PDF) einlesen und mit den erfassten Ereignissen abgleichen, nach Lastenheft 6 bis 8.
// Aufruf (braucht pdftotext, Paket poppler-utils):
//   node 07_spielbericht.js einlesen spielbericht.pdf <Spiel-objectId>   -> schreibt berichte/<objectId>.json (OHNE Namen, siehe unten)
//   node 07_spielbericht.js pruefen berichte/<objectId>.json ereignisse.json   -> Abgleich, Ausgabe als JSON
// Es werden bewusst NUR Spielverlauf, Ergebnis und Spielnummer gelesen: keine Geburtsdaten, Passnummern, Mailadressen.
const { execFileSync } = require('child_process');
const mmss = (m, s) => +m * 60 + +s;

function parseBericht(text) {
  const ev = []; let last = null;
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const m = l.match(/^(Heim|Gast)?\s*(\d\d):(\d\d)\s+(?:(\d+):(\d+)\s+)?(Tor|7m mit Tor|7m ohne Tor|2 Minuten|Verwarnung|Auszeit \w+)\s*(?:(\d+)\s+(.+))?$/);
    if (m) {
      const typ = m[6]; last = { team: m[1] || (typ.startsWith('Auszeit') ? typ.split(' ')[1] : null), t: mmss(m[2], m[3]),
        stand: m[4] ? [+m[4], +m[5]] : null, typ, trikot: m[7] ? +m[7] : null, name: (m[8] || '').trim() };
      ev.push(last); continue;
    }
    if (last && last.name && /^[A-ZÄÖÜ][a-zäöüß]+$/.test(l)) last.name += ' ' + l;   // Namen, die über zwei Zeilen laufen
    else last = null;
  }
  const r = text.match(/Ergebnis\s+(\d+):(\d+)\s+\((\d+):(\d+)\)/);
  const nr = text.match(/Spielnummer\s+(\d+)/);
  const d = text.match(/Datum\s+(\d\d)\.(\d\d)\.(\d{4})/), heim = text.match(/Heimmannschaft\s+(.+)/), gast = text.match(/Gastmannschaft\s+(.+)/);
  return { ev, spielnummer: nr && nr[1], endstand: r && [+r[1], +r[2]], halbzeitstand: r && [+r[3], +r[4]],
           datum: d && `${d[3]}-${d[2]}-${d[1]}`, heim: heim && heim[1].trim(), gast: gast && gast[1].trim() };
}

// Welche Seite des Berichts ist die eigene Mannschaft? Vergleich des Mannschaftsnamens mit Heim- und Gastmannschaft im Bericht.
// Gibt 'Heim', 'Gast' oder null zurück (null, wenn der Name nicht eindeutig zu genau einer Seite passt).
const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9äöüß]/g, ''), trifft = (a, b) => !!a && !!b && (a.includes(b) || b.includes(a));
const mannschaftsseite = (bj, team) => { const t = normName(team), h = trifft(normName(bj.heim), t), g = trifft(normName(bj.gast), t); return h && !g ? 'Heim' : g && !h ? 'Gast' : null; };
const nk = n => { const [l, f = ''] = n.split(',').map(s => s.trim().toLowerCase()); return [l, f.split(' ')[0]]; };
const gl = (e, x) => (e.nr != null && x.trikot != null ? e.nr === x.trikot : gleich(e.spieler, x.name));   // Rückennummer vor Name
const gleich = (a, b) => { const [la, fa] = nk(a), [lb, fb] = nk(b); return la === lb && (fa.startsWith(fb) || fb.startsWith(fa)); };

// events: [{id, t (Erfassungszeit, s), spieler, seite:'eigen'|'gegner', typ, zone, strafe}]
// Rückgabe: zeiten (id -> {zeit, methode, sicherheit}), abweichungen (müssen bestätigt werden), kontrolle
function matchEvents(events, bericht, { eigen = 'Heim', halbzeit = 1500, dauer = 3000, bestaetigt = new Set() } = {}) {
  const gast = eigen === 'Heim' ? 'Gast' : 'Heim';
  const ord = [...events].sort((a, b) => a.t - b.t || (a.erstellt || 0) - (b.erstellt || 0) || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
  const zeiten = new Map(), abw = [];
  const setze = (e, t, methode, s) => zeiten.set(e.id, { zeit: t, methode, sicherheit: s });
  const flag = (art, e, p, vorschlag) => { const id = `${art}:${e ? e.id : 'bericht-' + p.t}`;
    abw.push({ id, art, ereignis: e && e.id, bericht: p && { t: p.t, typ: p.typ, trikot: p.trikot, team: p.team, name: p.name || undefined }, vorschlag, status: bestaetigt.has(id) ? 'bestaetigt' : 'offen' }); };
  const tor = x => x.typ === 'Tor' || x.typ === '7m mit Tor';

  // Stufe 1 und 2: Tore (DIRECT bei genau einem Tor, SEQUENTIAL nach Reihenfolge)
  const pe = bericht.ev.filter(x => tor(x) && x.team === eigen);
  const pk = e => (e.nr != null ? 'n' + e.nr : 's' + e.spieler);
  for (const sp of new Set(events.filter(e => e.seite === 'eigen' && e.typ === 'tor').map(pk))) {
    const f = ord.filter(e => e.seite === 'eigen' && e.typ === 'tor' && pk(e) === sp), p = pe.filter(x => gl(f[0], x));
    f.forEach((e, i) => {
      if (!p[i]) { zeiten.set(e.id, { zeit: null, methode: 'UNMATCHED', sicherheit: 0 }); return flag('Tor nur in Erfassung', e, null); }
      p[i].frei = false; e.pdf = p[i];
      const direkt = f.length === 1 && p.length === 1; setze(e, p[i].t, direkt ? 'DIRECT' : 'SEQUENTIAL', direkt ? 1 : .95);
    });
    p.forEach((x, i) => { if (i < f.length) x.belegt = true; });
  }
  pe.filter(x => !x.belegt).forEach(x => flag('Tor nur im Bericht', null, x));
  const fg = ord.filter(e => e.seite === 'gegner' && e.typ === 'tor'), pg = bericht.ev.filter(x => tor(x) && x.team === gast), belegt = new Set();
  // gegnerische Tore mit erfasster Trikotnummer (opponentNumber): zuerst über die Nummer zuordnen
  for (const n of new Set(fg.filter(e => e.gn != null).map(e => e.gn))) {
    const f = fg.filter(e => e.gn === n), p = pg.filter(x => x.trikot === n);
    f.forEach(e => {                                           // je erfasstem Tor das zeitlich nächste freie Berichtstor dieser Nummer
      const c = p.filter(x => !belegt.has(x)).sort((a, b) => Math.abs(a.t - e.t) - Math.abs(b.t - e.t))[0];
      if (!c) return; e.pdf = c; belegt.add(c); const d = f.length === 1 && p.length === 1; setze(e, c.t, d ? 'DIRECT' : 'SEQUENTIAL', d ? 1 : .95);
    });
  }
  // übrige gegnerische Tore: nach Reihenfolge den übrigen Berichtstoren
  const rest = pg.filter(x => !belegt.has(x));
  fg.filter(e => !zeiten.has(e.id)).forEach((e, i) => { if (rest[i]) { e.pdf = rest[i]; belegt.add(rest[i]); setze(e, rest[i].t, 'SEQUENTIAL', .95); } else { zeiten.set(e.id, { zeit: null, methode: 'UNMATCHED', sicherheit: 0 }); flag('Tor nur in Erfassung', e, null); } });
  rest.slice(fg.filter(e => !(zeiten.get(e.id) && zeiten.get(e.id).zeit != null && e.gn != null && e.pdf && e.pdf.trikot === e.gn)).length).forEach(x => { if (!belegt.has(x)) flag('Tor nur im Bericht', null, x); });
  // Gegen-Prüfung: erfasste Nummer widerspricht dem Bericht
  fg.filter(e => e.gn != null && e.pdf && e.pdf.trikot !== e.gn).forEach(e => flag('Torschütze Gegner: andere Nummer im Bericht', e, e.pdf, { gegner_nummer: e.pdf.trikot }));
  // 7m-Plausibilität: Bericht sagt 7m-Tor, Erfassung hat eine andere Wurfzone (und umgekehrt)
  for (const e of events.filter(e => e.pdf)) {
    const sieben = e.pdf.typ === '7m mit Tor';
    if (sieben && e.zone !== '7-Meter') flag('7m-Tor nicht als 7-Meter erfasst', e, e.pdf, { wurfzone: '7-Meter' });
    if (!sieben && e.zone === '7-Meter') flag('7-Meter erfasst, im Bericht normales Tor', e, e.pdf, { wurfzone: null });
  }
  // 7m ohne Tor (Reihenfolge je Seite)
  for (const [seite, team] of [['eigen', eigen], ['gegner', gast]]) {
    const f = ord.filter(e => e.seite === seite && e.typ === 'kein_tor' && e.zone === '7-Meter'), p = bericht.ev.filter(x => x.typ === '7m ohne Tor' && x.team === team);
    f.forEach((e, i) => p[i] ? setze(e, p[i].t, 'SEQUENTIAL', .95) : flag('7m-Fehlwurf nur in Erfassung', e, null));
    p.slice(f.length).forEach(x => flag('7m-Fehlwurf nur im Bericht', null, x));
  }
  // Stufe 3: Strafen: nächstes passendes Berichtsereignis (höchstens 120 s Abstand)
  const regeln = [['2 Minuten', 'strafe_verursacht', '2-Minuten', eigen], ['Verwarnung', 'strafe_verursacht', 'Gelbe Karte', eigen],
                  ['2 Minuten', 'strafe_gegner_verursacht', '2-Minuten', gast]];
  const pen = new Set();
  for (const [pt, typ, art, team] of regeln) {
    const p = bericht.ev.filter(x => x.typ === pt && x.team === team);
    for (const e of ord.filter(e => e.typ === typ && e.strafe === art)) {
      const c = p.filter(x => !pen.has(x)).sort((a, b) => Math.abs(a.t - e.t) - Math.abs(b.t - e.t))[0];
      if (!c || Math.abs(c.t - e.t) > 120) { flag('Strafe nur in Erfassung', e, null); continue; }
      pen.add(c); setze(e, c.t, 'PENALTY', .9);
      if (team === eigen && !gl(e, c)) flag('Strafe: anderer Spieler im Bericht', e, c, { ...(c.name ? { spieler: c.name } : {}), nr: c.trikot });
    }
    p.filter(x => !pen.has(x)).forEach(x => flag('Strafe nur im Bericht', null, x));
  }
  // 7m als Strafe (Foul): Erfassung zählt je 7m einen Eintrag, der Bericht je 7m-Wurf
  for (const [typ, team] of [['strafe_gegner_verursacht', eigen], ['strafe_verursacht', gast]]) {
    const p = bericht.ev.filter(x => /^7m/.test(x.typ) && x.team === team), f = ord.filter(e => e.typ === typ && e.strafe === '7-Meter');
    f.forEach((e, i) => p[i] ? setze(e, p[i].t, 'PENALTY', .9) : flag('7m-Strafe nur in Erfassung', e, null));
    p.slice(f.length).forEach(x => flag('7m-Strafe fehlt in Erfassung', null, x));
  }
  // Stufe 4: Interpolation zwischen dem letzten und dem nächsten zugeordneten Ereignis, proportional zur Erfassungszeit
  const hat = e => zeiten.get(e.id) && zeiten.get(e.id).zeit != null;
  ord.forEach((e, i) => {
    if (hat(e) || (zeiten.get(e.id) && zeiten.get(e.id).methode === 'UNMATCHED')) return;
    let a = { f: 0, o: 0 }, b = { f: dauer, o: dauer };
    for (let j = i - 1; j >= 0; j--) if (hat(ord[j])) { a = { f: ord[j].t, o: zeiten.get(ord[j].id).zeit }; break; }
    for (let j = i + 1; j < ord.length; j++) if (hat(ord[j])) { b = { f: ord[j].t, o: zeiten.get(ord[j].id).zeit }; break; }
    let t = b.f === a.f ? (a.o + b.o) / 2 : a.o + (e.t - a.f) / (b.f - a.f) * (b.o - a.o);
    t = b.o < a.o ? a.o : Math.min(Math.max(t, a.o), b.o);
    if (e.t < halbzeit && t >= halbzeit) t = halbzeit - 1;            // K5: nie über die Halbzeit hinaus
    if (e.t >= halbzeit && t < halbzeit) t = halbzeit;
    zeiten.set(e.id, { zeit: Math.round(t), methode: 'INTERPOLATED', sicherheit: .7, f: e.t });
  });
  // Kontrolle: End- und Halbzeitstand aus den zugeordneten Toren
  const z = (seite, pred) => events.filter(e => e.seite === seite && e.typ === 'tor' && hat(e) && pred(zeiten.get(e.id).zeit)).length;
  const stand = { erfasst: [z('eigen', () => true), z('gegner', () => true)], halbzeit: [z('eigen', t => t < halbzeit), z('gegner', t => t < halbzeit)] };
  // Der Bericht nennt Heim zuerst. Für den Vergleich wird er aus Sicht der eigenen Mannschaft gelesen (eigene Tore zuerst).
  const sicht = a => (a ? (eigen === 'Heim' ? [a[0], a[1]] : [a[1], a[0]]) : null), gleich2 = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1], dreh = a => (a ? [a[1], a[0]] : null);
  const bE = sicht(bericht.endstand), bH = sicht(bericht.halbzeitstand), ok = gleich2(stand.erfasst, bE) && gleich2(stand.halbzeit, bH);
  return { zeiten, abweichungen: abw, kontrolle: { ...stand, bericht: bE, berichtHalbzeit: bH, ok,
    vertauscht: !ok && gleich2(stand.erfasst, dreh(bE)) && gleich2(stand.halbzeit, dreh(bH)) } };
}

// Datensparsame Fassung für das Repository: nur Spielverlauf, Ergebnis, Spielnummer und Trikotnummern.
// Bewusst NICHT enthalten: Namen, Geburtsdaten, Passnummern, Schiedsrichter, Mailadressen.
const berichtJson = (b, spielId) => ({ spielId, spielnummer: b.spielnummer, datum: b.datum, heim: b.heim, gast: b.gast, endstand: b.endstand, halbzeitstand: b.halbzeitstand,
  ereignisse: b.ev.map(x => ({ team: x.team, t: x.t, stand: x.stand, typ: x.typ, trikot: x.trikot })) });
const ausJson = j => ({ ev: j.ereignisse.map(x => ({ ...x, name: '' })), spielnummer: j.spielnummer, datum: j.datum, heim: j.heim, gast: j.gast, endstand: j.endstand, halbzeitstand: j.halbzeitstand });

module.exports = { parseBericht, matchEvents, berichtJson, ausJson, mannschaftsseite };
if (require.main === module) {
  const fs = require('fs'), [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'einlesen' && a && b) {
    const bericht = parseBericht(execFileSync('pdftotext', ['-raw', a, '-'], { encoding: 'utf8' }));
    if (!bericht.endstand || !bericht.ev.length) { console.error('Der Spielbericht konnte nicht gelesen werden (kein Text-PDF?).'); process.exit(1); }
    fs.mkdirSync('berichte', { recursive: true });
    const f = `berichte/${b}.json`; fs.writeFileSync(f, JSON.stringify(berichtJson(bericht, b), null, 1));
    console.log(`${f}: ${bericht.heim} (Heim) gegen ${bericht.gast} (Gast), ${bericht.datum}. Ergebnis Heim:Gast ${bericht.endstand.join(':')}, Halbzeit ${bericht.halbzeitstand.join(':')}, ${bericht.ev.length} Einträge im Spielverlauf.`);
  } else if (cmd === 'pruefen' && a && b) {
    const r = matchEvents(JSON.parse(fs.readFileSync(b, 'utf8')), ausJson(JSON.parse(fs.readFileSync(a, 'utf8'))));
    console.log(JSON.stringify({ kontrolle: r.kontrolle, abweichungen: r.abweichungen, zeiten: Object.fromEntries(r.zeiten) }, null, 1));
  } else { console.error('Aufruf:\n  node 07_spielbericht.js einlesen <spielbericht.pdf> <Spiel-objectId>\n  node 07_spielbericht.js pruefen <berichte/objectId.json> <ereignisse.json>'); process.exit(1); }
}
