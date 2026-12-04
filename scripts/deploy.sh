#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ -f "${PROJECT_ROOT}/.env.deploy" ]; then
  set -a
  source "${PROJECT_ROOT}/.env.deploy"
  set +a
fi

REMOTE_HOST="${AENIMA_REMOTE_HOST:?Set AENIMA_REMOTE_HOST in .env.deploy or environment}"
REMOTE_PORT="${AENIMA_REMOTE_PORT:-22}"
REMOTE_DIR="/opt/aenima"

echo "Building frontend..."
cd "${PROJECT_ROOT}/frontend"
npm run build

echo "Syncing backend and frontend dist to ${REMOTE_HOST}:${REMOTE_DIR}..."
rsync -az --delete \
  --exclude '.venv/' \
  --exclude '__pycache__/' \
  --exclude '*.pyc' \
  --exclude '.env' \
  -e "ssh -p ${REMOTE_PORT}" \
  "${PROJECT_ROOT}/backend/" "${REMOTE_HOST}:${REMOTE_DIR}/backend/"

rsync -az --delete \
  -e "ssh -p ${REMOTE_PORT}" \
  "${PROJECT_ROOT}/frontend/dist/" "${REMOTE_HOST}:${REMOTE_DIR}/frontend/dist/"

echo "Updating backend venv, running migrations, and restarting service..."
ssh -p "${REMOTE_PORT}" "${REMOTE_HOST}" bash -s <<'EOF'
set -euo pipefail
cd /opt/aenima/backend
if [ ! -d .venv ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install --quiet -r requirements.txt
set -a
source /opt/aenima/.env
set +a
.venv/bin/alembic upgrade head
systemctl restart aenima
EOF

echo "Deploy complete."
