# Tanz mit mir – Hinweise für Claude

Statische Web-App (`web/`), ES-Module ohne Build, keine Fremdbibliotheken. Was die App kann: [README.md](README.md).

Version 1.0 ist der Neustart ohne den früheren Verlauf (25.12.2026). Davor hieß die App „Wo steh ich?“ und „Narren-Navi“ (Versionen 1 bis 65). Hier
steht, was gilt; die ausführliche Liste mit Begründungen und ersetzten Entscheidungen liegt in der `CLAUDE.md` des alten Repos `narren-navi`.
Angaben wie „Version 61“ oder „Prüfung von -53“ in Kommentaren und Tests meinen die Zählung vor 1.0.

## Grundsätze

- Kein Konto, kein Server mit Daten, kein fremder Dienst. Weitergabe und Sicherung als eine Datei, die App läuft ohne Internet.
- **Smartphone zuerst, flach:** höchstens ein Blatt über der Ansicht. Menü, „+“, Sichern und Videobearbeitung passen bei 390 × 664 und quer ohne
  Scrollen (Reihe `alles_dabei`). Neues zuerst dort unterbringen, nicht als weitere Ebene.
- **Eine Tanzansicht mit Fokus** (Alle oder eine Person) für Probe und Üben. **Vorbereiten** gibt es nur am großen Bildschirm. „Handy“ heißt schmaler als
  700 px oder schmale Seite unter 500 px (`P.HANDY` und CSS-Klasse `.nur-gross`, gleiche Grenze).
- **Foto ist die Aufstellung**, der Plan von oben ist freiwillig. Zwischen zwei Aufstellungen gehen alle gerade zum neuen Platz.
- **Teil** heißt in der Oberfläche, was im Code und in der Datei `sequenzen` ist.
- Entfallen und nicht wieder einbauen ohne Rückfrage: Tempo mittippen und Zählzeiten, Blickrichtung, Wege mit Zwischenpunkten, Warnungen vor
  Zusammenstößen, Wellenform in der Tanzansicht (`WELLENFORM` bleibt `false`), Video von sich aus gespiegelt.
- **Farben:** Vereinsrot `--rot` #c8202b nur als Fläche mit weißer Schrift; Text und Linien auf Dunkel `--akzent` #ff6b73, Warntext #ff9a9f. Eigener Platz:
  weißer Ring, außen rot. Violett Videos, Grün „sicher“. Kein Gelb. Löschen nie rot gefüllt.
- Texte einfach und kurz; Meldungen höchstens zwei Zeilen, sie dürfen keine Taste verdecken.

## Was gleich bleiben muss

Sonst gehen Tänze auf den Geräten verloren oder alte Dateien lassen sich nicht mehr öffnen:
- Speicher im Browser: IndexedDB `wostehich` (Datenbankversion 3), Schlüssel in `localStorage` und `sessionStorage`.
- Kennungen in Dateien: `format: "wostehich"` und `"narren-navi-vorlagen"`. Endungen seit 1.0: `.tanz-mit-mir.json`, `.tanz-mit-mir.zip`,
  `.tanz-mit-mir-vorlagen.json`. Die früheren (`.narren-navi.*`, `.wostehich.json`) werden weiter gelesen.
- `version: 1` in der Tanzdatei, `version: 2` nur bei Musik aus mehreren Liedern.
- Alle Projekte unter `mferchof.github.io` teilen sich Datenbank und Zwischenspeicher: nur Eigenes löschen (`tanz-mit-mir-…`, `narren-navi-…`,
  `wostehich-…`). `alteAdresseAufraeumen` in `haupt.js` meldet die Offline-Kopie der früheren Adressen ab (Reihe `umzug`).

**Nie ins Repo:** Tanzdateien, Vorlagen-Dateien, Musik, Fotos, echte Namen. Testdaten sind erfunden. Das Repo ist öffentlich.

## Regeln aus Fehlern

**Dateien und Speicher**
- Alles aus einer Datei läuft durch `modell.js` und wird dort streng geprüft (`tanzPruefen`, `personPruefen`, `bildDaten`). Neue Felder dort mitprüfen, in HTML
  immer `esc()`. Die Sperre in `index.html` (Content-Security-Policy) verbietet fremde Adressen, `onclick=` im HTML und `eval`. Reihe `fremde_datei`.
- Lieder aus einer Datei bekommen neue Kennungen (`liederNeuBenennen`), sonst ließe sich die Musik eines anderen Tanzes überschreiben.
- Nie einen Ausschnitt (`Blob.slice`) direkt speichern: Safari legt dann die ganze Datei ab. Immer `S.eigenstaendig`.
- Safari lehnt manche Dateien in IndexedDB ab: dann als ArrayBuffer speichern (Reihe `video_speicher`).
- Erst der Eintrag im Tanz, dann die große Datei. Was den Tanz schließt, wartet auf laufendes Einlesen (Reihe `video_bleibt`).
- Nichts still überschreiben: Wer einen Tanz zum Bearbeiten lädt, ruft `S.standMerken` (Reihe `nichts_verlieren`). Eigene Teile und Videos bleiben beim
  Ersetzen erhalten (`eigenes_bleibt`). Eine Datei „zum Üben“ ersetzt nie den eigenen Tanz.
- Änderungen werden sofort gespeichert (`S.sofortSpeicher`). Wer den Tanz außerhalb von `aendern` ändert, ruft vorher `verlaufStand` (Rückgängig).
- Den Saal nur über `M.buehneAendern` ändern, Grenzen von Teilen nur über `M.teilGrenzeSetzen`.

**Musik und Video**
- Im Reiter „Video“ spielt das Video mit eigenem Ton, sonst die Musik. Beides nebeneinander läuft auf dem iPhone auseinander; das gibt es nur noch beim
  Zuordnen und im Vorbereiten.
- Springen immer über `musikSpielen(t)` oder `stelleWaehlen`, nie über `audio.currentTime`. Anzeigen immer über `position()`.
- Musik nicht stumm anspielen: Den ersten Anlauf bekommt sie hörbar, die Freigabe fürs iPhone kommt aus `load()` beim Tippen auf „Öffnen“ (`wecken`).
- Bereit bleiben nur das aktuelle und das nächste Video (`FILME_MAX`).
- Verdeckt oder gesperrt gilt das Ende eines Teils über `beiZeit`, nicht über den Bildtakt (Reihe `verdeckt_video`).
- Videos finden ihre Stelle über den Ton (`tonsuche.js`): „sicher“ ab z 8 und drei Vierteln der Teilstücke, „unsicher“ ab 6,5.

**Oberfläche**
- Teilen: `navigator.share` bekommt nur `files`; die Datei ist vor dem Tippen fertig, sonst verweigert Safari das Teilen.
- Die Adresse nur über `adresseTanz`/`adresseListe` ändern; neue Fenster in `ebeneZurueck` eintragen (Zurück-Taste).
- Dateiwahl im Knopf mit Klasse `datei-feld` statt `hidden` (Tastatur). Tippflächen mindestens 44 px.
- Die Tanzansicht ist über `inset: 0` festgemacht, ohne `height: 100dvh` (weißer Streifen in der App auf dem iPhone).
- Zeichenflächen passen ihre Bildpunkte über einen eigenen ResizeObserver an, sonst erscheinen Punkte versetzt.

## Aufbau

- `web/js/modell.js`: reine Logik ohne DOM, auch in Node testbar. `speicher.js`: IndexedDB (Tänze, Musik, Videos, Vorlagen).
- `datei.js`: Tanzdatei und Vorlagen-Datei schreiben und lesen. `paket.js`: ZIP für Tanz samt Videos.
- `haupt.js`: Startseite und Vorbereiten, dazu `buehne.js` (Plan zeichnen) und `zeitleiste.js`. Testzugang: `window.tanzapp`.
- `probe.js` und `probe.css`: Tanzansicht (`window.tanzapp.probe`), dazu `pult.js` (Zeitleiste zeichnen und ziehen) und `uhr.js` (ruhige Zeit).
- `lieder.js` und `lieder.css`: Fenster „Musik“ (`window.tanzapp.lieder`), dazu `stuecke.js` (Umrechnen), `mix.js` (Zusammensetzen), `abgleich.js` (Schnitt finden).
- `tonsuche.js`: Videos über den Ton finden. `filmton.js`: Tonspur aus MOV/MP4 holen.
- `sw.js`: Offline-Teil. Neue Dateien in `DATEIEN` eintragen (ein Test prüft die Liste).

Koordinaten: x in Metern von links (Sicht von vorne), y in Metern von der vorderen Kante (gegenüber dem Elferrat). Wartebereiche liegen außerhalb der
Tanzfläche (`warteZonen()`, `randMeter()`). `tanz.buehne`: `{ breite, tiefe, seiten: {vorne, hinten, links, rechts}, warten: [...] }`.

## Veröffentlichen

**Freigabe des Nutzers (21.12.2026, vom alten Repo übernommen): Veröffentlichen ohne Rückfrage**, auch von CT 103; geht der globalen Regel vor. Ausnahme:
die **erste** Veröffentlichung von 1.0 und alles am Umzug nur nach seinem Ja. Danach live prüfen und melden, welche Commits live sind.

1. `VERSION` in `web/sw.js` und `STAND` in `web/js/haupt.js` gleich erhöhen (`tanz-mit-mir-1.1`), sonst behalten installierte Apps den alten Stand. Das
   Skript bricht ab, wenn sie noch der live laufenden gleicht.
2. `tools/veroeffentlichen.sh <reihe> <reihe>` prüft die betroffenen Reihen und veröffentlicht. **Bei Speichern, Löschen oder Dateiformat ohne Reihen
   aufrufen**, dann läuft vorher alles: Git holt nur das Programm zurück, nicht die Tänze auf den Geräten.
3. Live kurz prüfen, danach den Gesamtlauf `tests/alle.sh`. Rot: sofort beheben oder zurücknehmen (`git revert`, Version trotzdem erhöhen).

Das Skript legt `web/` als Zweig `gh-pages` ab, GitHub Pages liefert ihn aus. Kein GitHub-Actions-Workflow: Der Zugang auf CT 103 darf weder Workflows
hochladen noch Pages einschalten. GitHub Pages erlaubt dem Browser 10 Minuten Zwischenspeichern; der Offline-Teil lädt deshalb mit `cache: "reload"`.

## Tests

```bash
tests/alle.sh                 # alles: Logik (Node) und Browser (Playwright)
tests/alle.sh fokus datei     # einzelne Browser-Reihen
```

- Grün heißt Exit 0 und am Ende „Alles grün“. Neue Reihe in `REIHEN` und `DAUER` eintragen (Verteilung auf 3 Prozesse).
- Auf Zustände in `window.tanzapp.z` warten, nie auf feste Zeiten. Bildschirmfotos landen in `tests/ausgabe/` (nicht im Repo) und werden nach Änderungen am
  Aussehen angesehen. Testmusik und Testvideo erzeugen `testmusik.py` und `testvideo.py`.
- Der Beispieltanz ist absichtlich im ältesten Format, einzelne Testdateien tragen die alten Endungen: So bleibt das Lesen alter Dateien geprüft.
- WebKit (Safari-Technik): `source ~/.local/browser-umgebung.sh; source ~/.local/webkit-umgebung.sh; BROWSER=webkit PARALLEL=1
  ~/.venvs/playwright/bin/python tests/pruefen.py sprung`. H.264 über `blob:` scheitert dort zufällig, das sagt nichts über das iPhone.
- Mac: einmalig `python3 -m venv .venv && .venv/bin/pip install playwright`; `alle.sh` nimmt Google Chrome und `ffmpeg` aus Homebrew.
- Auf CT 103 nicht prüfbar: echtes iPhone (Home-Bildschirm, Teilen-Menü, Dateien-App), Hörbarkeit, Gleichlauf und Videoformate vom iPhone.

## Symbole

`web/icon.svg` ist die Vorlage, `web/logo.svg` dasselbe Bild ohne rotes Quadrat (von Hand mitziehen). Danach:
`source ~/.local/browser-umgebung.sh && ~/.venvs/playwright/bin/python tools/symbole_erzeugen.py`. Die Symbole sind **relativ** verlinkt, weil die App unter
einem Unterpfad liegt (vom Nutzer bestätigt, 20.12.2026).
