#!/usr/bin/env bash
# Mette in cache i font Google usati dalla pipeline (Poppins, Inter) con un render di 1 secondo della composizione
# di prova, lanciato come lo lancia reel.py (npx -y hyperframes@0.9.81 da una cartella dentro work/).
# Uso: reel bash /opt/reel-engine/tools/prewarm_fonts.sh
set -euo pipefail
TOOLS="$(cd "$(dirname "$0")" && pwd)"
KIT="$PWD"
[ -f "$KIT/pipeline/reel.py" ] || { echo "lanciare dalla cartella del kit (usare il comando reel)" >&2; exit 1; }
d="$KIT/work/_prewarm_fonts"
rm -rf "$d"; mkdir -p "$d"
cp "$TOOLS/smoke/index.html" "$d/"
cp "$KIT/node_modules/gsap/dist/gsap.min.js" "$d/"
(cd "$d" && npx -y hyperframes@0.9.81 render --format png-sequence -o "$d/frames" --quiet)
ls "$d/frames"/*.png >/dev/null
rm -rf "$d"
ls "$HOME/.cache/hyperframes/fonts"
