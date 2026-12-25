#!/usr/bin/env bash
# Veröffentlicht den Ordner prototyp/ aus dem Branch „prototyp“ nach gh-pages:…/prototyp/ (App bleibt unverändert).
# Nur nach Rückfrage beim Nutzer ausführen.
set -euo pipefail
cd "$(dirname "$0")/.."
git fetch -q origin gh-pages prototyp
proto=$(git rev-parse --verify "origin/prototyp:prototyp")
baum=$( (git ls-tree origin/gh-pages | grep -v $'\tprototyp$'; printf '040000 tree %s\tprototyp\n' "$proto") | git mktree )
stand=$(git commit-tree "$baum" -p origin/gh-pages -m "Prototypen veröffentlicht ($(git rev-parse --short origin/prototyp))")
git push origin "$stand:refs/heads/gh-pages"
repo=$(git remote get-url origin | sed -E 's#.*/([^/]+)(\.git)?$#\1#; s#\.git$##')
echo "Prototypen veröffentlicht: $stand → gh-pages. Adresse: https://mferchof.github.io/$repo/prototyp/"
