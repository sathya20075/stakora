#!/bin/bash
# Starts beldexd, beldex-wallet-rpc (view-only deposit wallet) and bdxgate.
# If any of them exits, the container exits so Railway restarts it.
#
# Required secrets (Railway service variables, never committed):
#   BDX_ADDRESS      the central wallet's primary address (public)
#   BDX_VIEW_KEY     its PRIVATE VIEW key: lets the wallet see incoming BDX, cannot spend
#   WALLET_PASSWORD  encrypts the wallet file on the volume
#   BDX_GATE_TOKEN   bearer token the API uses to reach bdxgate
# Optional:
#   RESTORE_HEIGHT   block height to start scanning from (first start only)
set -euo pipefail

DATA=${DATA_DIR:-/data}
WALLET_DIR="$DATA/wallets"
WALLET_NAME=deposits
DAEMON_RPC=127.0.0.1:19091
WALLET_RPC=127.0.0.1:19092

mkdir -p "$DATA/chain" "$WALLET_DIR"
chmod 700 "$WALLET_DIR"

beldexd --data-dir "$DATA/chain" --non-interactive --no-igd \
  --p2p-bind-port 19090 --rpc-bind-ip 127.0.0.1 --rpc-bind-port 19091 \
  --log-level 0 &

# The node syncs on its own; the deposit wallet starts once its secrets are set.
missing=""
for v in BDX_ADDRESS BDX_VIEW_KEY WALLET_PASSWORD BDX_GATE_TOKEN; do
  if [ -z "${!v:-}" ]; then missing="$missing $v"; fi
done
if [ -n "$missing" ]; then
  echo "node only: deposit wallet not started, missing variable(s):$missing" >&2
  wait -n
  exit 1
fi

beldex-wallet-rpc --wallet-dir "$WALLET_DIR" --non-interactive \
  --rpc-bind-ip 127.0.0.1 --rpc-bind-port 19092 --disable-rpc-login \
  --daemon-address "$DAEMON_RPC" --trusted-daemon --log-level 0 &

# Wallet RPC is on localhost only; bdxgate below is the only door to it.
rpc() { curl -fsS --max-time 120 -H 'Content-Type: application/json' -d @- "http://$WALLET_RPC/json_rpc"; }

for i in $(seq 1 120); do
  if printf '{"jsonrpc":"2.0","id":"0","method":"get_version"}' | rpc >/dev/null 2>&1; then break; fi
  sleep 2
done

json_str() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

if [ -f "$WALLET_DIR/$WALLET_NAME.keys" ]; then
  echo "opening deposit wallet"
  printf '{"jsonrpc":"2.0","id":"0","method":"open_wallet","params":{"filename":"%s","password":"%s"}}' \
    "$WALLET_NAME" "$(json_str "$WALLET_PASSWORD")" | rpc | grep -q '"result"' \
    || { echo "could not open the deposit wallet (wrong WALLET_PASSWORD?)" >&2; exit 1; }
else
  echo "creating VIEW-ONLY deposit wallet from address + view key (no spend key)"
  # Sent over stdin to localhost, so the key never appears in a process list or log.
  printf '{"jsonrpc":"2.0","id":"0","method":"generate_from_keys","params":{"filename":"%s","address":"%s","viewkey":"%s","password":"%s","restore_height":%d,"autosave_current":true}}' \
    "$WALLET_NAME" "$(json_str "$BDX_ADDRESS")" "$(json_str "$BDX_VIEW_KEY")" "$(json_str "$WALLET_PASSWORD")" "${RESTORE_HEIGHT:-0}" \
    | rpc | grep -q '"result"' \
    || { echo "could not create the deposit wallet (check BDX_ADDRESS / BDX_VIEW_KEY)" >&2; exit 1; }
fi

# bdxgate never needs the keys.
env -u BDX_VIEW_KEY -u WALLET_PASSWORD bdxgate &

wait -n
echo "a Beldex process exited; restarting container" >&2
exit 1
