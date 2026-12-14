#!/usr/bin/env node
// Holt die Spiele aus dem Parse Server (nur lesend), bildet die Ereignisse auf das Statistikmodell ab,
// gleicht sie mit dem Spielbericht (berichte/<objectId>.json) ab und schreibt docs/daten.json für das Dashboard.
// Nach dem Login (legt eine Session an) werden ausschließlich GET-Anfragen gesendet.
//
// Umgebungsvariablen: PARSE_URL, PARSE_APP_ID, PARSE_CLIENT_KEY, PARSE_USER, PARSE_PASS
// Optional: NAMEN=initialen (Standard, "M. T."), vornamen ("Marc T.") oder nummern ("#7"); NUR_ABGESCHLOSSEN=0 (auch laufende Spiele)
//           PARSE_EXPORT=datei.json (statt Server: einen mit 08_parse_export.js erzeugten Export lesen, zum Testen)
const fs = require('fs'), path = require('path');
const { mapEreignis } = require('../lib/abbildung.js');
const { matchEvents, ausJson } = require('./bericht.js');

const { PARSE_URL: BASE, PARSE_APP_ID: APP, PARSE_CLIENT_KEY: CK, PARSE_USER: USER, PARSE_PASS: PASS } = process.env;
const NAMEN = process.env.NAMEN || 'initialen', NUR_ABGESCHLOSSEN = process.env.NUR_ABGESCHLOSSEN !== '0';
const ROOT = path.join(__dirname, '..');
const lies = (f, std) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')); } catch { return std; } };
const BESTAETIGT = lies('bestaetigt.json', {});

// ---------- Zugriff auf Parse (nur GET) ----------
let token = null;
async function api(p, { method = 'GET', body } = {}) {
  const h = { 'X-Parse-Application-Id': APP, 'Content-Type': 'application/json' };
  if (CK) h['X-Parse-Client-Key'] = CK; if (token) h['X-Parse-Session-Token'] = token;
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`${method} ${p.split('?')[0]} -> ${r.status} ${j.error || j.raw || ''}`.trim());
  return j;
}
const ptr = (c, id) => ({ __type: 'Pointer', className: c, objectId: id }), q = o => encodeURIComponent(JSON.stringify(o));
async function all(cls, where) {
  const out = []; for (let skip = 0; ; skip += 1000) {
    const r = await api(`/classes/${cls}?where=${q(where)}&limit=1000&skip=${skip}&order=createdAt`);
    out.push(...r.results); if (r.results.length < 1000) return out;
  }
}
async function ladeAusParse() {
  if (!BASE || !APP || !USER || !PASS) throw new Error('PARSE_URL, PARSE_APP_ID, PARSE_USER und PARSE_PASS müssen gesetzt sein.');
  token = (await api('/login', { method: 'POST', body: { username: USER, password: PASS } })).sessionToken;
  const where = NUR_ABGESCHLOSSEN ? `&where=${q({ isCompleted: true })}` : '';
  const spiele = (await api(`/classes/Game?limit=1000&order=date${where}`)).results, out = [];
  for (const g of spiele) {
    const team = g.team ? await api(`/classes/Team/${g.team.objectId}`) : null;
    const gp = await all('GameParticipant', { game: ptr('Game', g.objectId) });
    const events = await all('GameEvent', { game: ptr('Game', g.objectId) });
    const ids = [...new Set([...gp.map(x => x.player.objectId), ...events.map(e => e.player && e.player.objectId).filter(Boolean)])];
    const players = ids.length ? (await api(`/classes/Player?where=${q({ objectId: { $in: ids } })}&limit=1000`)).results : [];
    out.push({ game: g, team, participants: gp, players, events });
  }
  return out;
}
function ladeAusExport(f) { const e = JSON.parse(fs.readFileSync(f, 'utf8')); return [{ game: e.game, team: e.team, participants: e.participants, players: e.players, events: e.events }]; }

// ---------- Hilfen ----------
const anzeige = (name, nr) => {
  if (NAMEN === 'nummern' || !name) return `#${nr}`;
  if (/^Spieler \d+$/.test(name.trim())) return name.trim();                 // bereits anonymisiert (Testexport)
  let v, n;                                                                    // Vorname, Nachname aus "Nachname, Vorname" oder "Vorname Nachname"
  if (name.includes(',')) { [n, v] = name.split(',').map(x => x.trim()); } else { const t = name.trim().split(/\s+/); v = t[0]; n = t.length > 1 ? t[t.length - 1] : ''; }
  const A = x => (x ? [...x][0].toUpperCase() : '');
  if (NAMEN === 'vornamen') return n ? `${v} ${A(n)}.` : v;
  return n ? `${A(v)}. ${A(n)}.` : `${A(v)}.`;
};
const wrap = e => ({ id: e.objectId, get: k => { const v = e[k]; return v && v.objectId ? { id: v.objectId } : v; } });
const mmss = s => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

// ---------- Ein Spiel verarbeiten ----------
function verarbeite(d) {
  const g = d.game, id = g.objectId, halbzeit = Math.round((g.duration || 25) * 60), halbzeiten = g.halfs || 2, dauer = halbzeit * halbzeiten;
  const eigen = g.isHomeGame === false ? 'Gast' : 'Heim';
  // Kader mit eindeutigen Anzeigenamen
  const pl = Object.fromEntries(d.players.map(p => [p.objectId, p]));
  let kader = d.participants.map(x => ({ id: x.player.objectId, nr: x.number, torwart: !!(pl[x.player.objectId] || {}).isGoalkeeper, basis: anzeige((pl[x.player.objectId] || {}).name, x.number), name: anzeige((pl[x.player.objectId] || {}).name, x.number) }));
  const cnt = {}; kader.forEach(k => cnt[k.name] = (cnt[k.name] || 0) + 1);
  kader = kader.map(k => cnt[k.name] > 1 ? { ...k, name: `${k.name} (${k.nr})` } : k).sort((a, b) => a.nr - b.nr);
  const byId = Object.fromEntries(kader.map(k => [k.id, k])), byNr = Object.fromEntries(kader.map(k => [k.nr, k]));

  // Ereignisse abbilden
  const mapped = d.events.map(e => ({ ...mapEreignis(wrap(e)), objectId: e.objectId, erstellt: Date.parse(e.createdAt) || 0, nr: (byId[e.player && e.player.objectId] || {}).nr ?? null }))
                         .filter(m => m.typ);
  const ins = mapped.map(m => ({ id: m.objectId, t: m.spielzeit_sek, spieler: '#' + m.nr, nr: m.nr, gn: m.gegner_nummer ?? null, seite: m.seite, typ: m.typ, zone: m.wurfzone, strafe: m.strafe_art, erstellt: m.erstellt }));

  // Spielbericht abgleichen
  const bf = path.join(ROOT, 'berichte', id + '.json'); let bericht = null, hinweise = [];
  if (fs.existsSync(bf)) {
    const bj = JSON.parse(fs.readFileSync(bf, 'utf8')); bericht = ausJson(bj);
    const datum = (g.date && g.date.iso || g.date || '').slice(0, 10);
    if (bj.datum && datum && bj.datum !== datum) hinweise.push(`Datum im Bericht (${bj.datum}) weicht vom Spiel (${datum}) ab.`);
  }
  let zeiten = new Map(), abw = [], kontrolle = null;
  const bestaetigt = new Set(BESTAETIGT[id] || []);
  if (bericht) {
    const r = matchEvents(ins, bericht, { eigen, halbzeit, dauer, bestaetigt }); zeiten = r.zeiten; abw = r.abweichungen; kontrolle = r.kontrolle;
    for (const a of abw.filter(x => x.status === 'bestaetigt')) {            // bestätigte Korrekturen anwenden
      const m = mapped.find(x => x.objectId === a.ereignis);
      if (a.art === 'Strafe: anderer Spieler im Bericht' && m && a.vorschlag && a.vorschlag.nr != null) m.nr = a.vorschlag.nr;
      if (a.art === '7m-Tor nicht als 7-Meter erfasst' && m) { m.wurfzone = '7-Meter'; m.wurfposition = 'Mitte'; }
      if (a.art === '7m-Strafe fehlt in Erfassung' && a.bericht) {
        const unser = a.bericht.team === eigen;
        mapped.push({ objectId: 'bericht-' + a.bericht.t, seite: 'eigen', typ: unser ? 'strafe_gegner_verursacht' : 'strafe_verursacht', strafe_art: '7-Meter', spielzeit_sek: a.bericht.t, nr: null });
        zeiten.set('bericht-' + a.bericht.t, { zeit: a.bericht.t, methode: 'PENALTY', sicherheit: 1 });
      }
    }
  }
  const zeitVon = m => { const z = zeiten.get(m.objectId); return z && z.zeit != null ? z.zeit : m.spielzeit_sek; };

  // Ereignisse im Format des Dashboards
  const tw = kader.find(k => k.torwart), pOf = Object.fromEntries(d.events.map(e => [e.objectId, e.player && e.player.objectId]));
  const ev = mapped.map(m => ({ id: m.objectId, t: zeitVon(m), t0: m.spielzeit_sek, m: (zeiten.get(m.objectId) || {}).methode || null,
    spieler: m.seite === 'eigen' ? (byNr[m.nr] ? byNr[m.nr].name : '') : ((byId[pOf[m.objectId]] || tw || {}).name || ''),
    seite: m.seite, typ: m.typ, zone: m.wurfzone || null, pos: m.wurfposition || null, hoehe: m.ziel_hoehe || null, ziel: m.ziel_seite || null,
    bv: m.ballverlust_grund || null, strafe: m.strafe_art || null, gn: m.gegner_nummer ?? null, nr: m.nr })).sort((a, b) => a.t - b.t);

  // Spielverlauf (Bericht oder, ohne Bericht, aus Parse abgeleitet)
  const ber = bericht ? berAusBericht(bericht, eigen, byNr) : berAusParse(ev, byNr);
  const evt = evtAus(ev, byNr);
  const feld = kader.filter(k => !k.torwart);
  const datum = (g.date && (g.date.iso || g.date)) || null;
  const datumDe = datum ? new Date(datum).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  const meth = {}; Object.values(Object.fromEntries(zeiten)).forEach(v => meth[v.methode] = (meth[v.methode] || 0) + 1);
  return {
    spiel: { id, datum, gegner: g.opponent, ort: g.venue || null, heim: g.isHomeGame !== false, halbzeit, halbzeiten, abgeschlossen: !!g.isCompleted,
             team: (d.team && d.team.name) || 'Eigene Mannschaft',
             teamId: (g.team && g.team.objectId) || null,
             meta: `${(d.team && d.team.name) || 'Eigene Mannschaft'} gegen ${g.opponent}${datumDe ? ', ' + datumDe : ''}` },
    kader, roster: feld.map(k => k.name), tr: Object.fromEntries(kader.map(k => [k.name, k.nr])), torwart: [...new Set(ev.filter(e => e.seite === 'gegner').map(e => e.spieler))].filter(Boolean),
    ev, ber, evt, bericht: !!bericht, kontrolle, zeitMethoden: meth,
    abweichungen: abw.map(a => ({ id: a.id, art: a.art, status: a.status, bericht: a.bericht, vorschlag: a.vorschlag })), hinweise
  };
}

function berAusBericht(b, eigen, byNr) {
  return b.ev.map(x => {
    const h = (x.team === eigen) ? 'H' : 'G', typ = x.typ.startsWith('Auszeit') ? 'Auszeit' : x.typ;
    let st = null; if (x.stand) st = (eigen === 'Heim' ? [x.stand[0], x.stand[1]] : [x.stand[1], x.stand[0]]).join(':');
    return { t: x.t, h, typ, st, nr: x.trikot, n: h === 'H' && x.trikot != null && byNr[x.trikot] ? byNr[x.trikot].name : '' };
  });
}
function berAusParse(ev, byNr) {                                  // Ersatz ohne Spielbericht: Tore, Strafen und Verwarnung aus den Parse-Daten
  const out = []; let a = 0, c = 0;
  for (const e of ev) {
    const h = e.seite === 'eigen' ? 'H' : 'G';
    if (e.typ === 'tor') { if (h === 'H') a++; else c++; out.push({ t: e.t, h, typ: e.zone === '7-Meter' ? '7m mit Tor' : 'Tor', st: `${a}:${c}`, nr: h === 'H' ? e.nr : e.gn, n: h === 'H' ? e.spieler : '' }); }
    else if (e.typ === 'kein_tor' && e.zone === '7-Meter') out.push({ t: e.t, h, typ: '7m ohne Tor', st: null, nr: h === 'H' ? e.nr : e.gn, n: h === 'H' ? e.spieler : '' });
    else if (e.typ === 'strafe_verursacht' && e.strafe === '2-Minuten') out.push({ t: e.t, h: 'H', typ: '2 Minuten', st: null, nr: e.nr, n: e.spieler });
    else if (e.typ === 'strafe_gegner_verursacht' && e.strafe === '2-Minuten') out.push({ t: e.t, h: 'G', typ: '2 Minuten', st: null, nr: null, n: '' });
    else if (e.typ === 'strafe_verursacht' && e.strafe === 'Gelbe Karte') out.push({ t: e.t, h: 'H', typ: 'Verwarnung', st: null, nr: e.nr, n: e.spieler });
  }
  return out.sort((x, y) => x.t - y.t);
}
function evtAus(ev) {                                              // Ballgewinn, Ballverlust, 7m-Foul, Abwehr, Würfe ohne Tor
  const out = [];
  for (const e of ev) {
    const s = e.seite === 'eigen' ? 'E' : 'G', p = e.seite === 'eigen' ? e.spieler : '', base = { t: e.t, s, p };
    if (e.typ === 'kein_tor') { if (e.zone === '7-Meter') continue; const h = e.hoehe && e.hoehe !== 'Drüber'; out.push({ ...base, k: s === 'E' ? 'wE' : 'wG', v: h ? 'h' : 'v', gn: e.gn, l: h ? 'Wurf gehalten' : 'Wurf vorbei' }); }
    else if (e.typ === 'ballgewinn') out.push({ ...base, k: 'bg', l: 'Ballgewinn' });
    else if (e.typ === 'ballverlust') out.push({ ...base, k: 'bv', l: 'Ballverlust' + (e.bv ? ` (${e.bv})` : '') });
    else if (e.typ === 'strafe_gegner_verursacht' && e.strafe === '7-Meter') out.push({ ...base, k: 'f7', f: 'gew', l: '7m-Foul gewonnen' });
    else if (e.typ === 'strafe_verursacht' && e.strafe === '7-Meter') out.push({ ...base, k: 'f7', f: 'ver', l: '7m-Foul verursacht' });
    else if (e.typ === 'abwehr_plus' || e.typ === 'abwehr_minus') out.push({ ...base, k: 'ab', f: e.typ === 'abwehr_plus' ? '+' : '-', l: 'Abwehr ' + (e.typ === 'abwehr_plus' ? '+' : '-') });
  }
  return out.sort((a, b) => a.t - b.t);
}

// ---------- Hauptprogramm ----------
(async () => {
  const roh = process.env.PARSE_EXPORT ? ladeAusExport(process.env.PARSE_EXPORT) : await ladeAusParse();
  const spiele = roh.map(verarbeite).sort((a, b) => String(b.spiel.datum).localeCompare(String(a.spiel.datum)));
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'daten.json'), JSON.stringify({ erzeugt: new Date().toISOString(), namen: NAMEN, spiele }));
  const offen = {}; spiele.forEach(s => { const o = s.abweichungen.filter(a => a.status === 'offen'); if (o.length) offen[s.spiel.id] = o; });
  fs.writeFileSync(path.join(ROOT, 'abweichungen.json'), JSON.stringify(offen, null, 1));
  const zeilen = spiele.map(s => `${s.spiel.meta} [Kennung ${s.spiel.id}]: ${s.ev.length} Ereignisse, Bericht ${s.bericht ? (s.kontrolle && s.kontrolle.ok ? 'ok' : 'ABWEICHUNG bei Ergebnis') : 'fehlt'}, ${s.abweichungen.filter(a => a.status === 'offen').length} offene Abweichungen`);
  console.log(zeilen.join('\n')); (spiele.flatMap(s => s.hinweise.map(h => `Hinweis ${s.spiel.id}: ${h}`))).forEach(h => console.log(h));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Auswertung\n' + zeilen.map(z => '- ' + z).join('\n') + '\n' +
    (Object.keys(offen).length ? '\n### Offene Abweichungen (zum Bestätigen die Kennung in bestaetigt.json eintragen)\n```json\n' + JSON.stringify(offen, null, 1) + '\n```\n' : ''));
})().catch(e => { console.error('Fehler:', e.message); process.exit(1); });
