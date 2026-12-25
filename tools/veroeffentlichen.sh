#!/usr/bin/env bash
# Veröffentlicht web/ auf GitHub Pages (Zweig gh-pages). Ohne Rückfrage erlaubt (Nutzer 21.12.2026, CLAUDE.md).
#   tools/veroeffentlichen.sh kalte_musik pult   nur diese Reihen vorher, der Gesamtlauf (tests/alle.sh) folgt danach
#   tools/veroeffentlichen.sh                    Gesamtlauf vorher: Pflicht bei Änderungen am Speichern, Löschen, Dateiformat
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -n "$(git status --porcelain)" ]; then echo "Abbruch: Es gibt nicht committete Änderungen."; exit 1; fi
# Gleiche VERSION wie live: installierte Apps behielten den alten Stand
version() { sed -n 's/^const VERSION = "\(.*\)";/\1/p'; }
neu=$(version < web/sw.js)
[ -n "$neu" ] || { echo "Abbruch: VERSION in web/sw.js nicht gefunden."; exit 1; }
live=""
# Nur Code 2 heißt „gibt es noch nicht“; bei jedem anderen Fehler (z. B. kein Netz) fiele sonst die Versionssperre still weg
code=0; git ls-remote --exit-code -q origin refs/heads/gh-pages > /dev/null || code=$?
if [ "$code" != 0 ] && [ "$code" != 2 ]; then echo "Abbruch: Der veröffentlichte Stand lässt sich nicht abfragen (git meldet $code). Netz prüfen und noch einmal versuchen."; exit 1; fi
if [ "$code" = 0 ]; then
  git fetch -q origin gh-pages
  live=$(git show origin/gh-pages:sw.js | version)
fi
if [ "$neu" = "$live" ]; then echo "Abbruch: VERSION in web/sw.js ist noch $neu wie live. Bitte erhöhen."; exit 1; fi
# Git holt nur das Programm zurück, nicht die Tänze auf den Geräten: Speichern und Dateien nie mit Teilprüfung
if [ $# -gt 0 ] && [ -n "$live" ]; then
  for d in js/speicher.js js/datei.js js/paket.js; do
    if [ "$(git rev-parse -q --verify "HEAD:web/$d" || true)" != "$(git rev-parse -q --verify "origin/gh-pages:$d" || true)" ]; then
      echo "Abbruch: $d ist geändert (Speichern oder Dateien). Bitte ohne Reihen aufrufen, dann läuft vorher alles."; exit 1
    fi
  done
fi
log="${TMPDIR:-/tmp}/tanz-mit-mir-vor-veroeffentlichen.log"
tests/alle.sh "$@" > "$log" 2>&1 || { echo "Abbruch: Tests rot, siehe $log"; exit 1; }
echo "Tests grün. Version: $neu (live: ${live:-noch keine})"
git push origin main
stand=$(git subtree split --prefix web main)
# Prototypen (Ordner prototyp/ auf gh-pages, kommen aus dem Branch prototyp) beim Veröffentlichen der App behalten
if proto=$(git rev-parse -q --verify "origin/gh-pages:prototyp"); then
  baum=$( (git ls-tree "$stand"; printf '040000 tree %s\tprototyp\n' "$proto") | git mktree )
  stand=$(git commit-tree "$baum" -p "$stand" -p origin/gh-pages -m "Veröffentlichen: App ($(git rev-parse --short main)) mit Prototypen")
fi
git push origin "$stand:refs/heads/gh-pages"
# Adresse aus dem Repo-Namen (GitHub leitet nach einer Umbenennung git weiter, die Pages-Adresse nicht)
repo=$(git remote get-url origin | sed -E 's#.*/([^/]+)(\.git)?$#\1#; s#\.git$##')
echo "Veröffentlicht: $stand → gh-pages. Adresse: https://mferchof.github.io/$repo/"
if [ $# -gt 0 ]; then echo "Nur geprüft: $*. Jetzt noch der Gesamtlauf: tests/alle.sh"; fi
