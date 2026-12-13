#!/usr/bin/env node
// Export eines Spiels aus dem Parse Server (Game, GameParticipant, Player, GameEvent) als JSON.
// NUR LESEND: Nach dem Login (legt eine Session an) werden ausschließlich GET-Anfragen gesendet.
// Es werden keine Objekte angelegt, geändert oder gelöscht.
//
// Aufruf (Node 18 oder neuer, Zugangsdaten nur als Umgebungsvariablen, nie in die Datei schreiben):
//   PARSE_URL=https://scf.muenchmeyer.org/parse PARSE_APP_ID=parse PARSE_CLIENT_KEY=... \
//   PARSE_USER=viewer PARSE_PASS=... node 08_parse_export.js            -> listet die Spiele
//   ... node 08_parse_export.js <objectId-des-Spiels>                    -> schreibt export_<objectId>.json
// Standardmäßig werden Spielernamen durch "Spieler <Rückennummer>" ersetzt (Datenschutz, Jugendspieler).
// Mit --mit-namen bleiben die Namen erhalten.
const fs = require('fs');
const { PARSE_URL: BASE, PARSE_APP_ID: APP, PARSE_CLIENT_KEY: CK, PARSE_USER: USER, PARSE_PASS: PASS } = process.env;
const args = process.argv.slice(2), gameId = args.find(a => !a.startsWith('--')), mitNamen = args.includes('--mit-namen');
if (!BASE || !APP || !USER || !PASS) { console.error('Bitte PARSE_URL, PARSE_APP_ID, PARSE_USER und PARSE_PASS setzen (PARSE_CLIENT_KEY falls nötig).'); process.exit(1); }

let token = null;
async function api(path, { method = 'GET', body } = {}) {
  const h = { 'X-Parse-Application-Id': APP, 'Content-Type': 'application/json' };
  if (CK) h['X-Parse-Client-Key'] = CK;
  if (token) h['X-Parse-Session-Token'] = token;
  const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) throw new Error(`${method} ${path.split('?')[0]} -> ${r.status} ${j.error || j.raw || ''}`.trim());
  return j;
}
const ptr = (cls, id) => ({ __type: 'Pointer', className: cls, objectId: id });
const q = o => encodeURIComponent(JSON.stringify(o));
async function all(cls, where) {                              // seitenweise lesen (GET)
  const out = []; for (let skip = 0; ; skip += 1000) {
    const r = await api(`/classes/${cls}?where=${q(where)}&limit=1000&skip=${skip}&order=createdAt`);
    out.push(...r.results); if (r.results.length < 1000) return out;
  }
}
const clean = o => { const { ACL, user, ...rest } = o; return rest; };   // keine Zugriffsrechte, keine User-Zuordnung

(async () => {
  const login = await api('/login', { method: 'POST', body: { username: USER, password: PASS } });   // einzige Nicht-GET-Anfrage
  token = login.sessionToken;
  if (!gameId) {
    const g = await api('/classes/Game?limit=100&order=-date&keys=opponent,date,isCompleted,isHomeGame');
    console.log('Spiele (neueste zuerst):'); g.results.forEach(x => console.log(`${x.objectId}  ${(x.date && x.date.iso || '').slice(0, 10)}  ${x.opponent}${x.isCompleted ? '  (abgeschlossen)' : ''}`));
    return;
  }
  const game = await api(`/classes/Game/${gameId}`);
  const team = game.team ? await api(`/classes/Team/${game.team.objectId}`) : null;
  const gp = await all('GameParticipant', { game: ptr('Game', gameId) });
  const events = await all('GameEvent', { game: ptr('Game', gameId) });
  const ids = [...new Set([...gp.map(x => x.player.objectId), ...events.map(e => e.player && e.player.objectId).filter(Boolean)])];
  const players = ids.length ? (await api(`/classes/Player?where=${q({ objectId: { $in: ids } })}&limit=1000`)).results : [];
  const nr = Object.fromEntries(gp.map(x => [x.player.objectId, x.number]));
  const spieler = players.map(p => ({ objectId: p.objectId, isGoalkeeper: !!p.isGoalkeeper, name: mitNamen ? p.name : `Spieler ${nr[p.objectId] ?? p.objectId.slice(0, 4)}` }));
  const out = { exportiertAm: new Date().toISOString(), namenAnonymisiert: !mitNamen, game: clean(game), team: team && { objectId: team.objectId, name: team.name },
                participants: gp.map(clean), players: spieler, events: events.map(clean) };
  const f = `export_${gameId}.json`; fs.writeFileSync(f, JSON.stringify(out, null, 1));
  const n = {}; events.forEach(e => n[e.eventType] = (n[e.eventType] || 0) + 1);
  console.log(`${f}: ${events.length} Ereignisse`, JSON.stringify(n), `| ${gp.length} Teilnehmer | Namen ${mitNamen ? 'enthalten' : 'anonymisiert'}`);
})().catch(e => { console.error('Fehler:', e.message); process.exit(1); });
