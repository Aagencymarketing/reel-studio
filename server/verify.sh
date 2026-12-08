#!/usr/bin/env bash
# =============================================================================
# Reel Studio – verifica del motore installato (tappe M1 e M2)
#
#   sudo bash /opt/reel-engine/tools/verify.sh            controlli + prova completa su video sintetico
#   sudo bash /opt/reel-engine/tools/verify.sh --veloce   solo controlli (niente render, ~10 secondi)
#
# 1. versioni: uguali a quelle registrate all'installazione (VERSIONS.txt)?
# 2. kit: file identici a kit.json (checksum), correzione di fontfit.py presente
# 3. chiave ElevenLabs: presente e accettata (una chiamata gratuita di sola lettura)
# 4. worker: collegato a Supabase e R2, servizio reel-worker acceso (se le chiavi del worker sono inserite)
# 5. prova completa della pipeline su un grezzo sintetico 4K HDR (selftest.py, nessun costo API)
# Esce con codice 0 solo se tutto è a posto.
# =============================================================================
set -uo pipefail
ENGINE_DIR="${REEL_ENGINE_DIR:-/opt/reel-engine}"
KIT="$ENGINE_DIR/kit"
TOOLS="$ENGINE_DIR/tools"
FAST=0; [ "${1:-}" = "--veloce" ] && FAST=1
fails=0
ok()   { printf '  [OK] %s\n' "$*"; }
ko()   { printf '  [ERRORE] %s\n' "$*"; fails=$((fails + 1)); }
warn() { printf '  [ATTENZIONE] %s\n' "$*"; }

[ "$(id -u)" -eq 0 ] || { echo "lanciare come root (sudo)"; exit 1; }
[ -f "$ENGINE_DIR/VERSIONS.txt" ] || { echo "motore non installato: manca $ENGINE_DIR/VERSIONS.txt"; exit 1; }

echo "== 1. Versioni rispetto all'installazione"
now=$(bash "$TOOLS/versions.sh" "$ENGINE_DIR")
drift=$(diff <(grep -v '^info\.' "$ENGINE_DIR/VERSIONS.txt") <(echo "$now" | grep -v '^info\.') | grep '^[<>]' || true)
if [ -z "$drift" ]; then ok "nessuna versione cambiata"; else ko "versioni cambiate (l'output può essere diverso dai video approvati):"; echo "$drift" | sed 's/^/      /'; fi
held=$(apt-mark showhold | grep -c '^ffmpeg$' || true)
[ "$held" = 1 ] && ok "FFmpeg bloccato agli aggiornamenti automatici" || ko "FFmpeg non bloccato (apt-mark hold)"
ffmpeg -hide_banner -filters 2>/dev/null | grep ' zscale ' >/dev/null && ok "FFmpeg con zscale" || ko "FFmpeg senza zscale"

echo "== 2. Kit"
python3 - "$KIT" <<'PY' && ok "kit identico a kit.json" || fails=$((fails + 1))
import hashlib, json, sys
from pathlib import Path
kit = Path(sys.argv[1])
meta = json.loads((kit / "kit.json").read_text())
bad = []
for p, content in meta["file"].items():
    f = kit / p
    if not f.exists():
        bad.append(f"manca {p}")
    elif f.read_text() != content:
        orig = f.with_name(f.name + ".orig")
        if p == "pipeline/fontfit.py" and orig.exists() and orig.read_text() == content:
            print("  [OK] pipeline/fontfit.py: unica differenza = correzione del percorso dei font (install.sh)")
        else:
            bad.append(f"diverso {p}")
for b in meta["file_binari_solo_nello_zip"]:
    f = kit / b["percorso"]
    if not f.exists():
        bad.append(f"manca {b['percorso']}")
    elif hashlib.sha256(f.read_bytes()).hexdigest() != b["sha256"]:
        bad.append(f"checksum diverso {b['percorso']}")
for b in bad:
    print("  [ERRORE] " + b)
print(f"  {len(meta['file'])} file di testo e {len(meta['file_binari_solo_nello_zip'])} binari controllati (kit del {meta.get('data', '?')})")
sys.exit(1 if bad else 0)
PY
grep -q '/root/.cache/hyperframes/fonts"$' "$KIT/pipeline/fontfit.py" && ko "pipeline/fontfit.py punta ancora a /root (rilanciare install.sh)"

echo "== 3. Chiave ElevenLabs"
key=$(grep -oP '^ELEVENLABS_API_KEY=\K.*' /etc/reel-engine/secrets.env 2>/dev/null || true)
[ -n "$key" ] || warn "ELEVENLABS_API_KEY vuota in /etc/reel-engine/secrets.env: la trascrizione non funzionerà (salvo proxy che inietta la chiave)"
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H "xi-api-key: ${key:-proxy-injected}" https://api.elevenlabs.io/v1/user)
case "$code" in
  200) ok "ElevenLabs raggiungibile e chiave accettata" ;;
  401|403) ko "ElevenLabs rifiuta la chiave (HTTP $code)" ;;
  *) ko "ElevenLabs non raggiungibile (HTTP $code)" ;;
esac
unset key

echo "== 4. Worker (il collegamento con l'app)"
if grep -qE '^SUPABASE_SECRET_KEY=.+' /etc/reel-engine/secrets.env 2>/dev/null; then
  if reel python3 "$TOOLS/worker/worker.py" --check; then ok "worker collegato a Supabase e R2"; else ko "controllo del worker non superato (righe KO qui sopra)"; fi
  if [ -d /run/systemd/system ]; then
    systemctl is-active --quiet reel-worker && ok "servizio reel-worker acceso" \
      || ko "servizio reel-worker spento: sudo systemctl restart reel-worker; il perché con journalctl -u reel-worker -n 50"
  fi
else
  warn "chiavi del worker non ancora inserite (SUPABASE_SECRET_KEY e R2_* in /etc/reel-engine/secrets.env): il motore non prende lavori dall'app"
fi

if [ "$FAST" = 1 ]; then
  echo; [ "$fails" -eq 0 ] && echo "TUTTO A POSTO (controlli veloci)" || echo "$fails PROBLEMI"; exit $(( fails > 0 ))
fi

echo "== 5. Prova completa su grezzo sintetico (qualche minuto)"
start=$(date +%s)
if reel python3 "$TOOLS/selftest.py"; then ok "prova completa superata in $(( $(date +%s) - start )) s"; else ko "prova completa fallita (vedi $KIT/work/_prova_motore/selftest.log)"; fi

echo
if [ "$fails" -eq 0 ]; then
  echo "TUTTO A POSTO. Fotogrammi da guardare: $KIT/work/_prova_motore/verifica/"
  echo "Passo successivo: confronto con un video approvato (docs/M1_MOTORE.md)."
else
  echo "$fails PROBLEMI da risolvere prima di usare il motore."
fi
exit $(( fails > 0 ))
