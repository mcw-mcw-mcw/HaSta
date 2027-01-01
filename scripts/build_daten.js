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
const { matchEvents, ausJson, mannschaftsseite } = require('./bericht.js');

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

// ---------- Klartexte für den Abgleich mit dem Spielbericht ----------
const KORR = new Set(['7m-Tor nicht als 7-Meter erfasst', 'Strafe: anderer Spieler im Bericht', '7m-Strafe fehlt in Erfassung']);   // Arten, die beim Bestätigen automatisch korrigiert werden
function kText(k) {
  const f = a => `${a[0]}:${a[1]}`, kopf = `Ergebnis laut App ${f(k.erfasst)} (Halbzeit ${f(k.halbzeit)}), laut Spielbericht ${f(k.bericht)} (Halbzeit ${f(k.berichtHalbzeit)})`;
  if (k.ok) return kopf + ': stimmt.';
  if (k.vertauscht) return kopf + ': stimmt nur, wenn die Mannschaften vertauscht sind. Bitte das Feld "Heimspiel" in der App prüfen.';
  const d = []; if (k.erfasst[0] !== k.bericht[0]) d.push(`eigene Tore: App ${k.erfasst[0]}, Bericht ${k.bericht[0]}`); if (k.erfasst[1] !== k.bericht[1]) d.push(`Gegentore: App ${k.erfasst[1]}, Bericht ${k.bericht[1]}`);
  return kopf + ': weicht ab (' + (d.join('; ') || 'nur der Halbzeitstand') + ').';
}
function zeitText(m) {
  const ue = (m.DIRECT || 0) + (m.SEQUENTIAL || 0) + (m.PENALTY || 0) + (m.MANUAL || 0), ge = m.INTERPOLATED || 0, nz = m.UNMATCHED || 0;
  return `${ue} Zeiten aus dem Spielbericht übernommen, ${ge} geschätzt (zwischen zwei Berichtseinträgen)${nz ? `, ${nz} nicht zuordenbar` : ''}.`;
}
function erklaere(a, ev, c) {                       // ev: das betroffene Ereignis aus der App (oder undefined), c: { eigen, byNr }
  const b = a.bericht || {}, wer = b.team === c.eigen ? 'eure Mannschaft' : 'der Gegner', bz = b.t != null ? mmss(b.t) : '', az = ev ? mmss(ev.t) : '';
  const nr = n => (n == null ? 'ohne Nummer' : `Nr. ${n}${c.byNr[n] && (b.team === c.eigen || (ev && ev.seite === 'eigen')) ? ' (' + c.byNr[n].name + ')' : ''}`);
  const bn = nr(b.trikot), an = ev ? (ev.seite === 'eigen' ? nr(ev.nr) : (ev.gn != null ? `Gegner Nr. ${ev.gn}` : 'ein Gegner')) : '';
  const sn = b.typ === 'Verwarnung' ? 'Verwarnung (Gelbe Karte)' : b.typ === '2 Minuten' ? 'Zeitstrafe (2 Minuten)' : 'Strafe';
  const nichts = 'Bestätigen heißt nur "gesehen", es wird nichts geändert. Am besten in der App korrigieren, dann verschwindet die Meldung beim nächsten Lauf.';
  let text, folge = nichts;
  switch (a.art) {
    case '7m-Tor nicht als 7-Meter erfasst': text = `Laut Spielbericht ist das Tor um ${bz} (${wer}, ${bn}) ein Siebenmeter-Tor. In der App steht es (${an}, ${az}) als normaler Wurf.`; folge = 'Das Tor wird als Siebenmeter gewertet (Wurfart 7-Meter).'; break;
    case '7-Meter erfasst, im Bericht normales Tor': text = `In der App ist das Tor um ${az} (${an}) ein Siebenmeter, im Spielbericht um ${bz} ein normales Tor.`; break;
    case 'Strafe: anderer Spieler im Bericht': text = `${sn} um ${bz}: In der App bei ${an}, im Spielbericht bei ${bn}.`; folge = `Die Strafe wird ${bn} zugeordnet.`; break;
    case '7m-Strafe fehlt in Erfassung': text = `Im Spielbericht gibt es um ${bz} einen Siebenmeter ${b.team === c.eigen ? 'für euch' : 'gegen euch'}, zu dem in der App kein 7-Meter-Foul erfasst ist.`; folge = `Es wird ein 7-Meter-Foul (${b.team === c.eigen ? 'für euch' : 'gegen euch'}) um ${bz} ergänzt, ohne Spielerzuordnung.`; break;
    case '7m-Strafe nur in Erfassung': text = `In der App ist um ${az} ein 7-Meter-Foul erfasst (${an}), im Spielbericht gibt es dazu keinen Siebenmeter.`; break;
    case 'Tor nur in Erfassung': text = `In der App gibt es ein Tor um ${az} (${an}), das im Spielbericht fehlt.`; break;
    case 'Tor nur im Bericht': text = `Im Spielbericht steht um ${bz} ein Tor (${wer}, ${bn}), das in der App fehlt.`; break;
    case '7m-Fehlwurf nur in Erfassung': text = `In der App ist um ${az} ein verworfener Siebenmeter erfasst (${an}), im Spielbericht nicht.`; break;
    case '7m-Fehlwurf nur im Bericht': text = `Im Spielbericht steht um ${bz} ein verworfener Siebenmeter (${wer}, ${bn}), in der App nicht.`; break;
    case 'Strafe nur in Erfassung': text = `In der App ist um ${az} eine Strafe erfasst (${an}), im Spielbericht steht dazu nichts.`; break;
    case 'Strafe nur im Bericht': text = `Im Spielbericht steht um ${bz} eine ${sn} (${wer}, ${bn}), die in der App fehlt.`; break;
    case 'Torschütze Gegner: andere Nummer im Bericht': text = `Das gegnerische Tor um ${bz} steht in der App bei Gegner Nr. ${ev ? ev.gn : '?'}, im Spielbericht bei Nr. ${b.trikot}.`; break;
    default: text = a.art;
  }
  return { text, folge, korrigierbar: KORR.has(a.art) };
}

// ---------- Ein Spiel verarbeiten ----------
function verarbeite(d) {
  const g = d.game, id = g.objectId, halbzeit = Math.round((g.duration || 25) * 60), halbzeiten = g.halfs || 2, dauer = halbzeit * halbzeiten;
  const eigenApp = g.isHomeGame === false ? 'Gast' : 'Heim', teamName = (d.team && d.team.name) || 'Eigene Mannschaft';
  let eigen = eigenApp;                                      // mit Spielbericht wird die Seite aus dem Bericht bestimmt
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
    const seite = mannschaftsseite(bj, teamName);               // steht der Name unserer Mannschaft bei Heim oder bei Gast?
    if (seite && seite !== eigenApp) { hinweise.push(`In der App steht ${eigenApp === 'Heim' ? 'Heimspiel' : 'Auswärtsspiel'}, laut Spielbericht ist ${teamName} aber die ${seite === 'Heim' ? 'Heim' : 'Gast'}mannschaft. Für den Abgleich gilt der Spielbericht. Bitte das Feld "Heimspiel" in der App korrigieren.`); eigen = seite; }
    const datum = (g.date && g.date.iso || g.date || '').slice(0, 10);
    if (bj.datum && datum && bj.datum !== datum) hinweise.push(`Datum im Bericht (${bj.datum}) weicht vom Spiel (${datum}) ab.`);
  }
  let zeiten = new Map(), abw = [], kontrolle = null;
  const bestaetigt = new Set(BESTAETIGT[id] || []);
  if (bericht) {
    const r = matchEvents(ins, bericht, { eigen, halbzeit, dauer, bestaetigt }); zeiten = r.zeiten; abw = r.abweichungen; kontrolle = r.kontrolle; kontrolle.text = kText(kontrolle);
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
  const evById = Object.fromEntries(ins.map(e => [e.id, e]));
  const abwText = abw.map(a => ({ id: a.id, art: a.art, status: a.status, bericht: a.bericht, vorschlag: a.vorschlag, ...erklaere(a, evById[a.ereignis], { eigen, byNr }) }));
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
    spiel: { id, datum, gegner: g.opponent, ort: g.venue || null, heim: eigen === 'Heim', halbzeit, halbzeiten, abgeschlossen: !!g.isCompleted,
             team: (d.team && d.team.name) || 'Eigene Mannschaft',
             teamId: (g.team && g.team.objectId) || null,
             meta: `${(d.team && d.team.name) || 'Eigene Mannschaft'} gegen ${g.opponent}${datumDe ? ', ' + datumDe : ''}` },
    kader, roster: feld.map(k => k.name), tr: Object.fromEntries(kader.map(k => [k.name, k.nr])), torwart: [...new Set(ev.filter(e => e.seite === 'gegner').map(e => e.spieler))].filter(Boolean),
    ev, ber, evt, bericht: !!bericht, kontrolle, zeitMethoden: meth,
    abweichungen: abwText, hinweise, zeitText: zeitText(meth)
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
  const bloecke = spiele.map(s => {
    const o = s.abweichungen.filter(a => a.status === 'offen'), kopf = `${s.spiel.meta} (${s.spiel.heim ? 'Heimspiel' : 'Auswärtsspiel'}) [Kennung ${s.spiel.id}]`;
    const kopfzeilen = [`Spielbericht: ${s.bericht ? 'vorhanden' : 'fehlt, der Spielablauf wird aus den App-Daten aufgebaut'}`];
    if (s.bericht) kopfzeilen.push(`Ergebnis: ${s.kontrolle.text}`, `Zeiten: ${s.zeitText}`);
    s.hinweise.forEach(h => kopfzeilen.push(`Hinweis: ${h}`));
    if (s.bericht) kopfzeilen.push(o.length ? `${o.length} Abweichung${o.length > 1 ? 'en' : ''} zu prüfen:` : 'Keine offenen Abweichungen.');
    const korr = o.filter(a => a.korrigierbar).map(a => a.id), rest = o.filter(a => !a.korrigierbar).map(a => a.id);
    return { id: s.spiel.id, kopf, kopfzeilen, o, korr, rest };
  });
  const snip = (id, ids) => JSON.stringify({ [id]: ids }, null, 2);
  const text = bloecke.map(b => ['== ' + b.kopf, ...b.kopfzeilen.map(z => '   ' + z), ...b.o.flatMap((a, i) => [`   ${i + 1}) ${a.text}`, `      Wenn bestätigt: ${a.folge}`, `      Kennung: ${a.id}`]),
    ...(b.korr.length ? ['   Zum Bestätigen der automatisch korrigierbaren Abweichungen in bestaetigt.json eintragen (bestehende Einträge ergänzen):', ...snip(b.id, b.korr).split('\n').map(z => '   ' + z)] : [])].join('\n')).join('\n\n');
  console.log(text);
  const md = bloecke.map(b => [`### ${b.kopf}`, ...b.kopfzeilen.map(z => '- ' + z), ...b.o.map((a, i) => `\n**${i + 1}) ${a.text}**\n\n- Wenn bestätigt: ${a.folge}\n- Kennung: \`${a.id}\``),
    ...(b.korr.length ? ['\nZum Bestätigen der automatisch korrigierbaren Abweichungen in `bestaetigt.json` eintragen (bestehende Einträge ergänzen):\n\n```json\n' + snip(b.id, b.korr) + '\n```'] : []),
    ...(b.rest.length ? ['\nWer die übrigen Meldungen nur als "gesehen" markieren will, trägt zusätzlich diese Kennungen ein:\n\n```json\n' + snip(b.id, b.rest) + '\n```'] : [])].join('\n')).join('\n\n');
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## Auswertung\n\n' + md + '\n');
})().catch(e => { console.error('Fehler:', e.message); process.exit(1); });
