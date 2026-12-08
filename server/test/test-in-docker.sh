#!/usr/bin/env bash
# Prova install.sh + verify.sh in un container Ubuntu 24.04 vergine: lo stesso punto di partenza di un server
# appena consegnato. Serve Docker. Il container resta acceso per guardarci dentro (docker exec -it reel-engine-test bash).
#
# Uso: bash server/test/test-in-docker.sh kit-montaggio-reel.zip kit-asset-pesanti.zip
#
# Se la macchina esce su internet tramite un proxy con un suo certificato (rete aziendale, sandbox), le variabili
# HTTPS_PROXY / SSL_CERT_FILE vengono passate al container. Sul server vero non servono.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${IMAGE:-ubuntu:24.04}"
NAME="${NAME:-reel-engine-test}"
[ $# -ge 1 ] || { sed -n '2,9p' "$0"; exit 2; }

args=(--network host -v "$REPO:/src:ro" --name "$NAME")
kits=(); i=0
for z in "$@"; do
  args+=(-v "$(realpath "$z"):/kit/$i-$(basename "$z"):ro"); kits+=(--kit "/kit/$i-$(basename "$z")"); i=$((i + 1))
done
if [ -n "${HTTPS_PROXY:-}" ]; then
  args+=(-e HTTPS_PROXY -e https_proxy -e NO_PROXY -e no_proxy -e NODE_USE_ENV_PROXY=1)
fi
if [ -n "${SSL_CERT_FILE:-}" ]; then
  args+=(-v "$SSL_CERT_FILE:/extra-ca.crt:ro" -e SSL_CERT_FILE=/extra-ca.crt -e NODE_EXTRA_CA_CERTS=/extra-ca.crt
         -e PIP_CERT=/extra-ca.crt -e REQUESTS_CA_BUNDLE=/extra-ca.crt)
fi
[ -n "${REEL_HEADLESS_SHELL_PATH:-}" ] && args+=(-v "$(dirname "$(dirname "$REEL_HEADLESS_SHELL_PATH")"):/hs:ro"
                                              -e REEL_HEADLESS_SHELL_PATH="/hs/$(basename "$(dirname "$REEL_HEADLESS_SHELL_PATH")")/$(basename "$REEL_HEADLESS_SHELL_PATH")")

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d "${args[@]}" "$IMAGE" sleep infinity >/dev/null
echo "== install.sh (container $NAME, immagine $IMAGE)"
start=$(date +%s)
docker exec "$NAME" bash /src/server/install.sh "${kits[@]}"
echo "   installazione in $(( $(date +%s) - start )) s"

if [ -n "${SSL_CERT_FILE:-}" ]; then
  # solo per il proxy: Chrome legge i certificati dal suo archivio NSS, non da SSL_CERT_FILE
  docker exec "$NAME" bash -c 'apt-get install -y -qq libnss3-tools >/dev/null && \
    runuser -u reel -- bash -c "mkdir -p ~/.pki/nssdb && certutil -d sql:\$HOME/.pki/nssdb -N --empty-password 2>/dev/null; \
    certutil -d sql:\$HOME/.pki/nssdb -A -t C,, -n proxy-ca -i /extra-ca.crt"'
fi

echo "== verify.sh"
docker exec "$NAME" bash /opt/reel-engine/tools/verify.sh
