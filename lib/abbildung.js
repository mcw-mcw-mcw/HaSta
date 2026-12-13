// Abbildung der HAMSTA-Ereignisse (GameEvent) auf das Statistikmodell.
// Gleicher Code wie in 02_cloud_sync.js (Cloud Code), hier ohne Parse- und Datenbank-Abhängigkeit.
// ---------- Abbildung der App-Enums auf das Statistik-Modell (ANNAHMEN, siehe Hinweise) ----------
const NAH = { la: 'Linksaußen', khl: 'Halblinks', km: 'Mitte', khr: 'Halbrechts', ra: 'Rechtsaußen' };
const RR  = { rrl: 'Halblinks', rrm: 'Mitte', rrr: 'Halbrechts' };
const HIT = { ol: ['Hoch', 'Links'], om: ['Hoch', 'Mitte'], or: ['Hoch', 'Rechts'],
              hl: ['Halbhoch', 'Links'], hm: ['Halbhoch', 'Mitte'], hr: ['Halbhoch', 'Rechts'],
              ul: ['Unten', 'Links'], um: ['Unten', 'Mitte'], ur: ['Unten', 'Rechts'],
              missL: ['Drüber', 'Links vorbei'], missR: ['Drüber', 'Rechts vorbei'], missO: ['Drüber', 'Mitte'] };
const FEHLER = { pass: 'Fehlpass', offensiveFoul: 'Sturmfoul', steps: 'Schritte', double: 'Doppeldribbel', goalArea: 'Kreis übertreten' };
const KARTE = { yellow: 'Gelbe Karte', red: 'Rote Karte', blue: 'Blaue Karte' };

function wurfzone(pos, action) {
  if (!pos) return action === 'counter' ? 'Gegenstoß' : action === 'breakthrough' ? 'Durchbruch' : null;   // ohne Position: 'play' ist nur der Standardwert
  if (pos === 'sevenMeter') return '7-Meter';
  if (action === 'counter') return 'Gegenstoß';
  if (action === 'breakthrough') return 'Durchbruch';
  return RR[pos] ? 'Rückraum' : 'Kreis';            // action 'play' (Standard)
}

// GameEvent -> Zeile für Tabelle ereignis
function mapEreignis(o) {
  const t = o.get('eventType');
  const row = { spiel_id: o.get('game')?.id, spieler_id: o.get('player')?.id,
                spielzeit_sek: Math.round(o.get('gameTime') ?? 0), seite: 'eigen',
                roh: { eventType: t, shotPosition: o.get('shotPosition'), hitPosition: o.get('hitPosition'), action: o.get('action'),
                       card: o.get('card'), technicalError: o.get('technicalError'), win: o.get('win'), loss: o.get('loss') } };
  if (t === 'shot' || t === 'opponentShot') {
    const pos = o.get('shotPosition'), hit = HIT[o.get('hitPosition')] || [null, null];
    return { ...row, seite: t === 'shot' ? 'eigen' : 'gegner', typ: o.get('isGoal') ? 'tor' : 'kein_tor',
             wurfzone: wurfzone(pos, o.get('action')), wurfposition: pos === 'sevenMeter' ? 'Mitte' : (NAH[pos] || RR[pos] || null),
             ziel_hoehe: hit[0], ziel_seite: hit[1], gegner_nummer: o.get('opponentNumber') ?? null };
  }
  if (t === 'technicalError') return { ...row, typ: 'ballverlust', ballverlust_grund: FEHLER[o.get('technicalError')] || null };
  if (t === 'card') return { ...row, typ: 'strafe_verursacht', strafe_art: KARTE[o.get('card')] || null };
  if (t === 'win') {
    const w = o.get('win');
    if (w === 'ball') return { ...row, typ: 'ballgewinn' };
    if (w === 'defense') return { ...row, typ: 'abwehr_plus' };
    return { ...row, typ: 'strafe_gegner_verursacht', strafe_art: w === 'sevenMeter' ? '7-Meter' : '2-Minuten' };
  }
  if (t === 'loss') {
    const l = o.get('loss');
    if (l === 'ball') return { ...row, typ: 'ballverlust', ballverlust_grund: 'Abwehr Gegner' };   // ANNAHME
    if (l === 'defense') return { ...row, typ: 'abwehr_minus' };
    return { ...row, typ: 'strafe_verursacht', strafe_art: l === 'sevenMeter' ? '7-Meter' : '2-Minuten' };
  }
  return null;                                                                                        // unbekannter Typ: nicht spiegeln
}


module.exports = { mapEreignis, wurfzone };
