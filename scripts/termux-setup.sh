#!/usr/bin/env bash
set -euo pipefail

# BlinkitBot Spare Android (Termux + proot-distro Ubuntu) Setup Helper
# Run this script INSIDE Termux on your spare plugged-in Android phone.
#
# IMPORTANT (OS-Native Auth):
# Never copy `.blinkit-profile/` from macOS to Termux/Linux!
# Chromium encrypts cookies using the host OS keystore, so macOS cookies
# cannot be decrypted on Linux. Only copy `config.json` and `.env`, then
# authenticate directly on this Android host using `npm run setup`.

echo "=== BlinkitBot Termux Setup ==="

if ! command -v proot-distro >/dev/null 2>&1; then
  echo "[1/4] Updating Termux packages and installing proot-distro..."
  pkg update -y && pkg upgrade -y
  pkg install -y proot-distro git termux-api
else
  echo "[1/4] proot-distro already installed."
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
  echo "[2/4] Acquiring Termux wake lock (keep phone plugged in & disable battery optimization for Termux)..."
  termux-wake-lock || true
fi

if ! proot-distro list 2>/dev/null | grep -qi "ubuntu.*installed"; then
  echo "[3/4] Installing Ubuntu via proot-distro..."
  proot-distro install ubuntu
else
  echo "[3/4] Ubuntu proot-distro already installed."
fi

echo "[4/4] Installing Node.js 22+ and system Chromium inside Ubuntu..."
proot-distro login ubuntu -- bash -lc '
  set -euo pipefail
  apt-get update
  apt-get install -y curl ca-certificates gnupg git chromium-browser || apt-get install -y curl ca-certificates gnupg git chromium
  if ! command -v node >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
    apt-get install -y nodejs
  fi
  echo "Node version: $(node -v)"
  CHROMIUM_BIN="$(command -v chromium || command -v chromium-browser || true)"
  echo "Chromium binary: ${CHROMIUM_BIN:-NOT FOUND}"
'

cat <<'EOF'

======================================================================
 Next Steps inside Ubuntu (`proot-distro login ubuntu`):
======================================================================
 1. Clone or copy BlinkitBot (ONLY copy `config.json` & `.env` — NEVER `.blinkit-profile/`).
 2. Inside BlinkitBot, run:
      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
 3. In `config.json`, set:
      "browser": {
        "profileDir": ".blinkit-profile",
        "executablePath": "/usr/bin/chromium"
      },
      "polling": {
        "headless": true
      }
 4. Authenticate directly on this Android host to build a Linux-native profile:
      - With Termux:X11 or VNC:  npm run setup
      - Headless terminal OTP:   npm run setup -- --cli-otp
 5. Verify with:
      npm run test-notify
      npm run inspect
      npm run start -- --once --dry-run
 6. Run 24/7:
      BLINKIT_NO_SANDBOX=1 npm run start
======================================================================
EOF
