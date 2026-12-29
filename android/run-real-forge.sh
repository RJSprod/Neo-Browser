#!/usr/bin/env bash
# Installs and starts the real Forge Neo without a graphics card, so the app can be tried against it.
set -euo pipefail
dir="$1"
git clone -q --depth 1 -b neo https://github.com/Haoming02/sd-webui-forge-classic "$dir"
cd "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 30 -subj '/CN=localhost' 2>/dev/null
export TORCH_COMMAND='pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu'
nohup python launch.py --skip-python-version-check --skip-torch-cuda-test --cpu --ui-debug-mode \
  --listen --port 7868 --tls-keyfile key.pem --tls-certfile cert.pem --disable-tls-verify > forge.log 2>&1 &
for _ in $(seq 200); do
  curl -skf -o /dev/null https://localhost:7868/ && echo "Forge Neo is running" && exit 0
  sleep 3
done
tail -60 forge.log
exit 1
