#!/usr/bin/env bash
# =============================================================================
# Reel Studio – installazione del motore di montaggio (tappe M1 e M2: pipeline + worker che prende i lavori)
#
# Server: Ubuntu 24.04 LTS, x86_64, appena installato. Da lanciare come root:
#
#   sudo bash server/install.sh --kit kit-montaggio-reel.zip --kit kit-asset-pesanti.zip
#   sudo bash server/install.sh --kit /percorso/kit-montaggio-reel      # oppure la cartella già scompattata
#   sudo bash server/install.sh                                          # solo software (kit già installato)
#   aggiungere --firewall per chiudere tutte le porte in ingresso tranne SSH
#
# Idempotente: si può rilanciare (per esempio dopo aver aggiornato il kit).
# Le chiavi API NON stanno in questo file né nel repository: vanno in /etc/reel-engine/secrets.env
# (creato vuoto al primo giro; ai giri successivi si aggiungono solo le voci nuove, quelle scritte restano).
#
# Le versioni sono fissate apposta: sono quelle dell'ambiente in cui sono stati approvati i video del kit
# (Ubuntu 24.04, FFmpeg 6.1.1 di Ubuntu, Node 22.23.5, HyperFrames 0.9.81). Cambiarle solo di proposito e poi
# rifare il confronto con i video approvati (docs/M1_MOTORE.md).
# =============================================================================
set -Eeuo pipefail
trap 'echo "ERRORE alla riga $LINENO: $BASH_COMMAND" >&2' ERR

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---- versioni fissate --------------------------------------------------------
NODE_VERSION="22.23.5"
HYPERFRAMES_VERSION="0.9.81"                  # deve coincidere con server/node/package.json e con HF in pipeline/reel.py
CHROME_HEADLESS_SHELL="158.0.8127.36"         # il Chrome che HyperFrames 0.9.81 gestisce da solo
FFMPEG_APT_VERSION="7:6.1.1-3ubuntu5"         # FFmpeg di Ubuntu 24.04 (ha zscale/libzimg e libx265)
REMBG_MODELS="isnet-general-use"              # il modello usato da pipeline/cutout.py
RVM_URL="https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx"
RVM_SHA256="88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828"

# ---- percorsi ------------------------------------------------------------------
ENGINE_DIR="${REEL_ENGINE_DIR:-/opt/reel-engine}"
ENGINE_USER="${REEL_ENGINE_USER:-reel}"
KIT_DIR="$ENGINE_DIR/kit"
ENGINE_HOME="$ENGINE_DIR/home"
VENV="$ENGINE_DIR/venv"
MODELS="$ENGINE_DIR/models"
ETC_DIR=/etc/reel-engine
TOOLS="$ENGINE_DIR/tools"
NODE_DIR="/opt/node-v$NODE_VERSION-linux-x64"
# Solo per prove senza accesso a storage.googleapis.com: un chrome-headless-shell già presente sulla macchina.
HEADLESS_SHELL_OVERRIDE="${REEL_HEADLESS_SHELL_PATH:-}"

KITS=()
FIREWALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --kit) KITS+=("$(realpath "$2")"); shift 2 ;;
    --firewall) FIREWALL=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "Opzione sconosciuta: $1 (vedi --help)" >&2; exit 2 ;;
  esac
done

step() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die()  { printf '\nERRORE: %s\n' "$*" >&2; exit 1; }
# Ogni comando del motore, anche durante l'installazione, gira senza telemetria né controlli di aggiornamento.
ENGINE_ENV=(HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_SKIP_SKILLS=1 NPM_CONFIG_UPDATE_NOTIFIER=false)
as_engine() { runuser -u "$ENGINE_USER" -- env HOME="$ENGINE_HOME" PATH="$VENV/bin:/usr/local/bin:/usr/bin:/bin" "${ENGINE_ENV[@]}" "$@"; }

# ---- 0. controlli preliminari ---------------------------------------------------
step "Controlli preliminari"
[ "$(id -u)" -eq 0 ] || die "lanciare come root (sudo bash server/install.sh ...)"
. /etc/os-release
[ "${ID:-}" = ubuntu ] && [ "${VERSION_ID:-}" = "24.04" ] || die "serve Ubuntu 24.04 LTS (trovato: ${PRETTY_NAME:-sconosciuto})"
[ "$(uname -m)" = x86_64 ] || die "serve un server x86_64 (trovato $(uname -m)): Chrome for Testing non esiste per ARM Linux"
cores=$(nproc); ram_gb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 / 1024 ))
disk_gb=$(( $(df -Pk "$(dirname "$ENGINE_DIR")" | awk 'NR==2 {print $4}') / 1024 / 1024 ))
info "CPU: $cores core, RAM: ${ram_gb} GB, disco libero: ${disk_gb} GB"
[ "$cores" -ge 8 ]    || info "ATTENZIONE: la specifica indica 8+ core (con $cores un master 4K dura di più)"
[ "$ram_gb" -ge 30 ]  || info "ATTENZIONE: la specifica indica 32 GB di RAM"
[ "$disk_gb" -ge 400 ] || info "ATTENZIONE: la specifica indica 500 GB+ di disco (grezzi 4K da 1-2 GB l'uno)"

# ---- 1. pacchetti di sistema -------------------------------------------------------
step "Pacchetti di sistema (apt)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
APT_PKGS=(
  ca-certificates curl xz-utils unzip rsync git jq
  python3 python3-venv
  # librerie per Chrome headless (stesso elenco del Dockerfile di render di HyperFrames, nomi Ubuntu 24.04)
  libgbm1 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libdrm2 libxcomposite1 libxdamage1 libxrandr2
  libxkbcommon0 libcups2t64 libasound2t64 libpangocairo-1.0-0 libxshmfence1 libgtk-3-0t64
  # font: DejaVu serve a pipeline/review.py (fogli di revisione), gli altri come ripiego del browser
  fontconfig fonts-dejavu-core fonts-liberation fonts-noto-core fonts-noto-color-emoji
)
apt-get install -y -qq --no-install-recommends "${APT_PKGS[@]}" >/dev/null
# FFmpeg: versione esatta, poi bloccata (un aggiornamento automatico cambierebbe l'output senza avvisare)
FF_PKGS=(ffmpeg libavcodec60 libavformat60 libavfilter9 libavutil58 libswscale7 libswresample4 libpostproc57 libavdevice60)
FF_SPEC=(); for p in "${FF_PKGS[@]}"; do FF_SPEC+=("$p=$FFMPEG_APT_VERSION"); done
apt-mark unhold "${FF_PKGS[@]}" >/dev/null 2>&1 || true
apt-get install -y -qq --no-install-recommends --allow-downgrades "${FF_SPEC[@]}" >/dev/null \
  || die "FFmpeg $FFMPEG_APT_VERSION non disponibile da apt: controllare 'apt-cache policy ffmpeg' e decidere se aggiornare la versione fissata"
apt-mark hold "${FF_PKGS[@]}" >/dev/null
ffmpeg -hide_banner -filters 2>/dev/null | grep ' zscale ' >/dev/null || die "FFmpeg senza filtro zscale"
ffmpeg -hide_banner -encoders 2>/dev/null | grep ' libx265 ' >/dev/null || die "FFmpeg senza libx265"
info "$(ffmpeg -hide_banner -version | head -1) (bloccato con apt-mark hold)"

# ---- 2. Node.js ------------------------------------------------------------------
step "Node.js $NODE_VERSION"
if [ "$("$NODE_DIR/bin/node" --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  base="https://nodejs.org/dist/v$NODE_VERSION"
  file="node-v$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSL -o "$tmp/$file" "$base/$file"
  curl -fsSL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c --quiet -) || die "checksum di Node.js non valido"
  tar -xJf "$tmp/$file" -C /opt
  rm -rf "$tmp"
fi
for b in node npm npx; do ln -sf "$NODE_DIR/bin/$b" "/usr/local/bin/$b"; done
info "node $(node --version), npm $(npm --version)"

# ---- 3. utente e cartelle --------------------------------------------------------
step "Utente '$ENGINE_USER' e cartelle in $ENGINE_DIR"
if ! id "$ENGINE_USER" >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$ENGINE_HOME" --shell /usr/sbin/nologin "$ENGINE_USER"
fi
install -d -o "$ENGINE_USER" -g "$ENGINE_USER" -m 0750 "$ENGINE_DIR" "$ENGINE_HOME" "$KIT_DIR" "$MODELS"
install -d -o root -g "$ENGINE_USER" -m 0750 "$ETC_DIR"
# strumenti del motore (verifica, prova, confronto) in una cartella leggibile dall'utente del motore
rm -rf "$TOOLS"; install -d -o root -g "$ENGINE_USER" -m 0755 "$TOOLS"
cp -r "$HERE/verify.sh" "$HERE/versions.sh" "$HERE/prewarm_fonts.sh" "$HERE/selftest.py" "$HERE/compare_output.py" "$HERE/smoke" \
      "$HERE/worker" "$TOOLS/"
find "$TOOLS" -name __pycache__ -prune -exec rm -rf {} +
chmod -R a+rX "$TOOLS"

# ---- 4. kit (pipeline, config, assets, esempi) ------------------------------------
if [ ${#KITS[@]} -gt 0 ]; then
  step "Kit di montaggio -> $KIT_DIR"
  stage=$(mktemp -d)
  for k in "${KITS[@]}"; do
    if [ -d "$k" ]; then
      rsync -a "$k/" "$stage/"
    elif [ -f "$k" ] && [[ "$k" == *.zip ]]; then
      unzip -q -o "$k" -d "$stage/zip"
      # gli zip contengono la cartella kit-montaggio-reel/: si fondono nella stessa destinazione
      src="$stage/zip"; [ -d "$stage/zip/kit-montaggio-reel" ] && src="$stage/zip/kit-montaggio-reel"
      rsync -a "$src/" "$stage/"; rm -rf "$stage/zip"
    else
      die "--kit $k: serve una cartella o un file .zip"
    fi
  done
  [ -f "$stage/pipeline/reel.py" ] || die "il kit non contiene pipeline/reel.py"
  # niente --delete: input/, work/ e output/ sul server non si toccano mai
  rsync -a --exclude 'input/' --exclude 'work/' --exclude 'output/' "$stage/" "$KIT_DIR/"
  rm -rf "$stage"
fi
[ -f "$KIT_DIR/pipeline/reel.py" ] || die "kit mancante: rilanciare con --kit kit-montaggio-reel.zip --kit kit-asset-pesanti.zip"
install -d -o "$ENGINE_USER" -g "$ENGINE_USER" -m 0750 "$KIT_DIR/input" "$KIT_DIR/work" "$KIT_DIR/output"
grep -q "hyperframes@$HYPERFRAMES_VERSION" "$KIT_DIR/pipeline/reel.py" \
  || die "pipeline/reel.py non usa hyperframes@$HYPERFRAMES_VERSION: allineare la versione fissata qui e in server/node/package.json"

# modello di scontorno video (Robust Video Matting): dal kit pesante, altrimenti dalla fonte ufficiale
rvm="$KIT_DIR/assets/models/rvm_mobilenetv3_fp32.onnx"
if ! echo "$RVM_SHA256  $rvm" | sha256sum -c --quiet - 2>/dev/null; then
  info "modello RVM assente o diverso: lo scarico da github.com/PeterL1n/RobustVideoMatting (v1.0.0)"
  install -d "$(dirname "$rvm")"
  curl -fsSL -o "$rvm.tmp" "$RVM_URL"
  echo "$RVM_SHA256  $rvm.tmp" | sha256sum -c --quiet - || die "checksum del modello RVM non valido"
  mv "$rvm.tmp" "$rvm"
fi

# Compatibilità: pipeline/fontfit.py legge i font da /root/.cache/hyperframes/fonts, che esiste solo se il
# motore gira come root. Qui gira come utente dedicato: senza questa correzione le grafiche §12 (Inter) userebbero
# una stima delle larghezze invece dei font veri, SENZA errori visibili. Come root il percorso resta identico.
ff="$KIT_DIR/pipeline/fontfit.py"
if grep -q '^CACHE = "/root/.cache/hyperframes/fonts"$' "$ff"; then
  cp -f "$ff" "$ff.orig"
  sed -i 's|^CACHE = "/root/.cache/hyperframes/fonts"$|CACHE = __import__("os").path.expanduser("~/.cache/hyperframes/fonts")  # era /root/... (correzione install.sh)|' "$ff"
  info "corretto pipeline/fontfit.py: cache dei font nella home dell'utente che lancia la pipeline (originale in fontfit.py.orig)"
fi
chown -R "$ENGINE_USER:$ENGINE_USER" "$KIT_DIR"

# ---- 5. HyperFrames (versioni bloccate dal lockfile) ------------------------------
step "HyperFrames $HYPERFRAMES_VERSION (npm ci nel kit)"
# reel.py lancia "npx -y hyperframes@0.9.81" dalle cartelle work/<nome>/...: npx risale fino al package.json del kit
# e usa questa installazione, senza scaricare nulla e con le stesse dipendenze ogni volta.
install -o "$ENGINE_USER" -g "$ENGINE_USER" -m 0644 "$HERE/node/package.json" "$HERE/node/package-lock.json" "$KIT_DIR/"
(cd "$KIT_DIR" && as_engine npm ci --no-audit --no-fund --loglevel=error)
hfv=$(cd "$KIT_DIR" && as_engine npx --no-install hyperframes --version 2>/dev/null | tail -1)
[ "$hfv" = "$HYPERFRAMES_VERSION" ] || die "hyperframes --version ha risposto '$hfv' invece di $HYPERFRAMES_VERSION"
# telemetria spenta anche nella configurazione salvata, non solo con la variabile d'ambiente
(cd "$KIT_DIR" && as_engine npx --no-install hyperframes telemetry disable) >/dev/null 2>&1 || true
info "hyperframes $hfv"

# ---- 6. Chrome headless per il render ----------------------------------------------
step "Chrome headless ($CHROME_HEADLESS_SHELL)"
if [ -n "$HEADLESS_SHELL_OVERRIDE" ]; then
  shell_bin="$HEADLESS_SHELL_OVERRIDE"
  info "uso il chrome-headless-shell indicato in REEL_HEADLESS_SHELL_PATH (solo per prove)"
else
  (cd "$KIT_DIR" && as_engine npx --no-install hyperframes browser ensure) >/dev/null
  shell_bin=$(cd "$KIT_DIR" && as_engine npx --no-install hyperframes browser path 2>/dev/null | grep -o '/[^ ]*chrome-headless-shell' | tail -1 || true)
  [ -n "$shell_bin" ] || shell_bin=$(find "$ENGINE_HOME/.cache" -type f -name chrome-headless-shell -path "*$CHROME_HEADLESS_SHELL*" | head -1)
fi
[ -x "$shell_bin" ] || die "chrome-headless-shell non trovato"
missing=$(ldd "$shell_bin" 2>/dev/null | awk '/not found/ {print $1}' | sort -u | tr '\n' ' ')
[ -z "$missing" ] || die "a Chrome mancano librerie di sistema: $missing"
info "$("$shell_bin" --version 2>/dev/null || echo "$shell_bin")"

# ---- 7. Python ------------------------------------------------------------------------
step "Ambiente Python ($VENV)"
[ -x "$VENV/bin/python3" ] || { python3 -m venv "$VENV"; chown -R "$ENGINE_USER:$ENGINE_USER" "$VENV"; }
as_engine "$VENV/bin/pip" install -q --disable-pip-version-check -r "$HERE/requirements.lock.txt"
info "$("$VENV/bin/python3" --version), $("$VENV/bin/pip" --disable-pip-version-check list 2>/dev/null | grep -ciE '^(requests|fonttools|brotli|pillow|onnxruntime|rembg) ') pacchetti richiesti presenti"
# modelli rembg (scontorno foto prodotto) scaricati ora, non al primo lavoro
for m in $REMBG_MODELS; do
  as_engine env U2NET_HOME="$MODELS" python3 -c "from rembg import new_session; new_session('$m')" >/dev/null 2>&1 \
    || die "download del modello rembg '$m' non riuscito (github.com raggiungibile?)"
done
info "modelli rembg: $(find "$MODELS" -name '*.onnx' -printf '%f (%s byte) ' )"

# ---- 8. configurazione ------------------------------------------------------------------
step "Configurazione"
cat > "$ENGINE_DIR/engine.env" <<EOF
# Generato da server/install.sh: non modificare a mano (viene riscritto). Le chiavi stanno in $ETC_DIR/secrets.env.
HOME=$ENGINE_HOME
PATH=$VENV/bin:/usr/local/bin:/usr/bin:/bin
LANG=C.UTF-8
U2NET_HOME=$MODELS
HYPERFRAMES_NO_TELEMETRY=1
HYPERFRAMES_NO_UPDATE_CHECK=1
HYPERFRAMES_SKIP_SKILLS=1
NPM_CONFIG_UPDATE_NOTIFIER=false
EOF
[ -n "$HEADLESS_SHELL_OVERRIDE" ] && echo "PRODUCER_HEADLESS_SHELL_PATH=$HEADLESS_SHELL_OVERRIDE" >> "$ENGINE_DIR/engine.env"
chmod 0644 "$ENGINE_DIR/engine.env"
if [ ! -f "$ETC_DIR/secrets.env" ]; then
  printf '# Chiavi API del motore: solo su questo server, mai nel browser né nel repository.\n' > "$ETC_DIR/secrets.env"
  info "creato $ETC_DIR/secrets.env: inserire le chiavi"
fi
# Ogni voce si aggiunge solo se manca: rilanciare install.sh non cancella né cambia le chiavi già inserite.
secret() {   # secret NOME "commento" [valore iniziale, solo per dati non segreti]
  grep -q "^$1=" "$ETC_DIR/secrets.env" && return 0
  printf '\n# %s\n%s=%s\n' "$2" "$1" "${3:-}" >> "$ETC_DIR/secrets.env"
  info "aggiunta la voce $1 a $ETC_DIR/secrets.env"
}
secret ELEVENLABS_API_KEY "ElevenLabs Speech to Text (trascrizione e seconda trascrizione di revisione). Serve un piano a pagamento."
secret ANTHROPIC_API_KEY "Claude API (editor e revisore AI): servirà dalla tappa M3."
secret SUPABASE_URL "Worker: indirizzo del progetto Supabase (non segreto)." "https://rqrmzfkppycshykwvqhm.supabase.co"
secret SUPABASE_SECRET_KEY "Worker: chiave SEGRETA di Supabase (Project Settings > API Keys > Secret keys). Scavalca le regole RLS: solo qui."
secret R2_ACCOUNT_ID "Worker: archivio Cloudflare R2, ID dell'account."
secret R2_ACCESS_KEY_ID "Worker: R2, Access Key ID di un token con lettura e scrittura sul bucket."
secret R2_SECRET_ACCESS_KEY "Worker: R2, Secret Access Key dello stesso token."
secret R2_BUCKET "Worker: nome del bucket R2 (lo stesso usato dall'app su Vercel)." "reel-studio"
chown root:"$ENGINE_USER" "$ETC_DIR/secrets.env"; chmod 0640 "$ETC_DIR/secrets.env"

cat > /usr/local/bin/reel <<EOF
#!/usr/bin/env bash
# Esegue un comando del motore come utente $ENGINE_USER, dalla cartella del kit, con ambiente e chiavi.
# Esempi:  reel python3 pipeline/reel.py input/NOME.mov --until plan
#          reel bash pipeline/batch.sh input/A.mov input/B.mov
set -euo pipefail
if [ "\$(id -un)" != "$ENGINE_USER" ]; then
  [ "\$(id -u)" -eq 0 ] || { echo "usare: sudo reel ..." >&2; exit 1; }
  exec runuser -u "$ENGINE_USER" -- "\$0" "\$@"
fi
set -a; . "$ENGINE_DIR/engine.env"; [ -r "$ETC_DIR/secrets.env" ] && . "$ETC_DIR/secrets.env"; set +a
cd "$KIT_DIR"
exec "\$@"
EOF
chmod 0755 /usr/local/bin/reel
info "comando 'reel' installato in /usr/local/bin/reel"

# Font Google (Poppins, Inter) nella cache di HyperFrames subito, non al primo video: fontfit.py misura i testi
# con quei file, e senza cache il primo video userebbe una stima diversa dai successivi.
if reel true 2>/dev/null; then
  if reel bash "$TOOLS/prewarm_fonts.sh" >/dev/null 2>&1; then
    info "font Poppins e Inter in cache: $(ls "$ENGINE_HOME/.cache/hyperframes/fonts" 2>/dev/null | tr '\n' ' ')"
  else
    info "ATTENZIONE: precaricamento dei font non riuscito (rete verso fonts.googleapis.com?): verify.sh lo ricontrolla"
  fi
fi

# ---- 9. worker: servizio systemd che prende i lavori dall'app ---------------------------------
step "Worker (servizio reel-worker)"
if [ -d /run/systemd/system ]; then
  sed -e "s|/opt/reel-engine|$ENGINE_DIR|g" -e "s|^User=reel$|User=$ENGINE_USER|" -e "s|^Group=reel$|Group=$ENGINE_USER|" \
      "$HERE/worker/reel-worker.service" > /etc/systemd/system/reel-worker.service
  systemctl daemon-reload
  systemctl enable reel-worker >/dev/null 2>&1
  if grep -qE '^SUPABASE_SECRET_KEY=.+' "$ETC_DIR/secrets.env"; then
    systemctl restart reel-worker
    sleep 3
    if systemctl is-active --quiet reel-worker; then info "reel-worker acceso (log dal vivo: journalctl -u reel-worker -f)"
    else info "ATTENZIONE: reel-worker non parte, il perché con: journalctl -u reel-worker -n 50"; fi
  else
    systemctl stop reel-worker >/dev/null 2>&1 || true
    info "reel-worker installato ma spento: mancano le chiavi del worker in $ETC_DIR/secrets.env"
  fi
else
  info "systemd non attivo (container di prova): servizio non installato; a mano: reel python3 $TOOLS/worker/worker.py"
fi

# ---- 10. firewall (facoltativo) ------------------------------------------------------------
if [ "$FIREWALL" = 1 ]; then
  step "Firewall: in ingresso solo SSH"
  apt-get install -y -qq ufw >/dev/null
  ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
  ufw allow OpenSSH >/dev/null; ufw --force enable >/dev/null
  info "$(ufw status | head -1)"
fi

# ---- 11. registro delle versioni ---------------------------------------------------------
step "Registro delle versioni ($ENGINE_DIR/VERSIONS.txt)"
bash "$TOOLS/versions.sh" "$ENGINE_DIR" "$shell_bin" > "$ENGINE_DIR/VERSIONS.txt"
cat "$ENGINE_DIR/VERSIONS.txt" | sed 's/^/    /'

step "Installazione completata"
cat <<EOF
    Prossimi passi:
    1. inserire le chiavi in $ETC_DIR/secrets.env      (sudo nano $ETC_DIR/secrets.env)
    2. sudo systemctl restart reel-worker              (il worker si collega all'app e prende i lavori)
    3. sudo bash $TOOLS/verify.sh                      (controlli + prova completa su video sintetico, qualche minuto)
    4. confronto con un video approvato: docs/M1_MOTORE.md
EOF
