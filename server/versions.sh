#!/usr/bin/env bash
# Stampa le versioni di tutto ciò che può cambiare l'output del motore (una riga chiave=valore).
# Le righe "info." sono solo informative e verify.sh non le confronta.
# Uso: bash versions.sh /opt/reel-engine [percorso chrome-headless-shell]
set -uo pipefail
ENGINE_DIR="${1:-/opt/reel-engine}"
SHELL_BIN="${2:-}"
KIT="$ENGINE_DIR/kit"
. /etc/os-release
v() { printf '%s=%s\n' "$1" "$2"; }
v os "$PRETTY_NAME"
v ffmpeg "$(ffmpeg -hide_banner -version | head -1 | awk '{print $3}')"
v ffmpeg_apt "$(dpkg-query -W -f='${Version}' ffmpeg 2>/dev/null)"
v libzimg "$(dpkg-query -W -f='${Version}' libzimg2 2>/dev/null)"
v libx265 "$(dpkg-query -W -f='${Package} ${Version}' 'libx265-*' 2>/dev/null | head -1)"
v node "$(node --version)"
v hyperframes "$(cd "$KIT" 2>/dev/null && HOME="$ENGINE_DIR/home" npx --no-install hyperframes --version 2>/dev/null | tail -1)"
v npm_lock_sha256 "$(sha256sum "$KIT/package-lock.json" 2>/dev/null | cut -c1-16)"
if [ -z "$SHELL_BIN" ] && [ -f "$ENGINE_DIR/engine.env" ]; then
  SHELL_BIN=$(grep -oP '^PRODUCER_HEADLESS_SHELL_PATH=\K.*' "$ENGINE_DIR/engine.env" || true)
fi
[ -n "$SHELL_BIN" ] || SHELL_BIN=$(find "$ENGINE_DIR/home/.cache" -type f -name chrome-headless-shell 2>/dev/null | sort | tail -1)
v chrome "$("$SHELL_BIN" --version 2>/dev/null | head -1)"
v python "$("$ENGINE_DIR/venv/bin/python3" --version 2>&1 | awk '{print $2}')"
v pip_freeze_sha256 "$("$ENGINE_DIR/venv/bin/pip" --disable-pip-version-check freeze 2>/dev/null | sha256sum | cut -c1-16)"
for p in onnxruntime rembg pillow numpy; do
  v "py_$p" "$("$ENGINE_DIR/venv/bin/pip" --disable-pip-version-check show "$p" 2>/dev/null | awk '/^Version:/ {print $2}')"
done
v kit_pipeline_sha256 "$(cd "$KIT" 2>/dev/null && cat pipeline/*.py config/*.json 2>/dev/null | sha256sum | cut -c1-16)"
v fonts_cache "$(cd "$ENGINE_DIR/home/.cache/hyperframes/fonts" 2>/dev/null && find . -type f | sort | sha256sum | cut -c1-16)"
v info.kernel "$(uname -r)"
v info.cpu "$(nproc) x $(awk -F: '/model name/ {print $2; exit}' /proc/cpuinfo | xargs)"
v info.ram_gb "$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 / 1024 ))"
v info.date "$(date -u +%FT%TZ)"
