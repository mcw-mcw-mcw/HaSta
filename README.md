# Handball-Auswertung SC Freising

Das Dashboard liest die Spiele aus dem Parse Server (nur lesend), gleicht sie mit dem Spielbericht ab und wird als Webseite veröffentlicht.

## Einmal einrichten
1. Neues Repository auf GitHub anlegen und den Inhalt dieses Ordners hochladen.
2. Unter *Settings → Secrets and variables → Actions* fünf Secrets anlegen: `PARSE_URL`, `PARSE_APP_ID`, `PARSE_CLIENT_KEY`, `PARSE_USER`, `PARSE_PASS`.
3. Unter *Settings → Pages* als Quelle **GitHub Actions** wählen.
4. Unter *Actions → Auswertung bauen und veröffentlichen* den Workflow einmal mit *Run workflow* starten. Danach läuft er jede Nacht von selbst.

## Nach jedem Spiel
1. Spiel in der App abschließen.
2. Spielbericht als PDF einlesen (Node.js und `pdftotext` nötig):
   `node scripts/bericht.js einlesen spielbericht.pdf <objectId-des-Spiels>`
   Die Datei `berichte/<objectId>.json` ins Repository hochladen. Das PDF selbst bleibt auf dem Rechner. In der Datei stehen keine Namen, Geburtsdaten oder Mailadressen.
3. Workflow starten. In der Zusammenfassung des Laufs stehen **offene Abweichungen** zwischen App und Bericht.
4. Abweichungen, die stimmen, mit ihrer Kennung in `bestaetigt.json` eintragen, zum Beispiel:
   `{ "4TJcPQ6QEA": ["Strafe: anderer Spieler im Bericht:6la5IEsWQm"] }`
   Erst dann wird die Korrektur angewendet. Nicht bestätigte bleiben nur Warnungen.

## Datenschutz
- Standard sind **Initialen** (`NAMEN: initialen`, zum Beispiel "M. T."). Alternativen im Workflow: `vornamen` ("Marc T.") oder `nummern` ("#7"). Trikotnummern können sich von Spiel zu Spiel ändern, die Zuordnung der Spieler läuft intern über ihre Parse-ID.
- Haben zwei Spieler im selben Spiel dieselben Initialen, steht die Nummer dahinter, zum Beispiel "E. W. (28)".
- Gegnerische Spieler erscheinen nur mit Trikotnummer.
- Das Repository und die Seite sind öffentlich lesbar, wenn ihr sie so einstellt. Vor dem Veröffentlichen klären, ob die Namen von Jugendspielern gezeigt werden dürfen.

## Lokal testen
`PARSE_EXPORT=export_<id>.json node scripts/build_daten.js` liest einen mit `scripts/parse_export.js` erzeugten Export statt des Servers.
