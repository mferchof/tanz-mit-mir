#!/usr/bin/env bash
# Alle Tests. Grün = Exit 0; jede Reihe wird mit ihrem Exit-Code gezählt.
# CT 103: ~/.local/browser-umgebung.sh und ~/.venvs/playwright. Mac: .venv im Repo (siehe CLAUDE.md, Tests) und Google Chrome.
cd "$(dirname "$0")/.." || exit 1
[ -f ~/.local/browser-umgebung.sh ] && source ~/.local/browser-umgebung.sh
[ "$(uname)" = Darwin ] && export CHROME=1
PY=~/.venvs/playwright/bin/python; [ -x "$PY" ] || PY=.venv/bin/python
log=$(mktemp); trap 'rm -f "$log"' EXIT
rot=0
echo "== Logik (Node)"
node --test tests/*.test.mjs > "$log" 2>&1; code=$?
grep -E "^ℹ (tests|pass|fail)" "$log"
anzahl=$(grep -E "^ℹ pass" "$log" | awk '{print $3}')
if [ "$code" -ne 0 ] || [ "${anzahl:-0}" -eq 0 ]; then echo "Logik: ROT (Exit $code)"; tail -30 "$log"; rot=1; fi
echo "== Browser (Playwright)"
"$PY" tests/pruefen.py "$@"; code=$?
if [ "$code" -ne 0 ]; then echo "Browser: ROT (Exit $code)"; rot=1; fi
if [ "$rot" -ne 0 ]; then echo "GESAMT: ROT"; exit 1; fi
echo "GESAMT: Alles grün"
