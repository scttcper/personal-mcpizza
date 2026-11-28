#!/usr/bin/env bash
# Deploys main to the Sprite: pull, install, build the web UI, (re)start the service.
# Provider credentials never touch the Sprite. They live in Sprites connectors.
set -euo pipefail

SPRITE="${SPRITE:-personal-mcpizza}"
REPO="${REPO:-https://github.com/scttcper/personal-mcpizza.git}"

sprite exec -s "$SPRITE" --no-stdin -- bash -c "
set -euo pipefail
export PATH=/.sprite/bin:\$PATH
export PATH=\"\$(npm prefix -g)/bin:\$PATH\"
command -v pnpm >/dev/null || npm install -g pnpm@12.23.0
[ -d ~/app/.git ] || git clone -q '$REPO' ~/app
cd ~/app
git fetch -q origin main
git reset -q --hard origin/main
pnpm install --frozen-lockfile
bun run build:web
if sprite-env services get web >/dev/null 2>&1; then
  sprite-env services restart web
else
  sprite-env services create web --cmd /.sprite/bin/bun --args src/index.ts --dir /home/sprite/app --http-port 8080 --no-stream
fi
sleep 2
curl -fsS localhost:8080/healthz
"
