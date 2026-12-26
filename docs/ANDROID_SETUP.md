# BlinkitBot — Android 24/7 Installation Guide (Termux)

This guide walks you through running **BlinkitBot 24/7 on a spare Android phone** over home Wi-Fi using **Termux** + **Ubuntu (`proot-distro`)** + **system Chromium**.

> **Why a spare Android phone on home Wi-Fi?**
> Unlike cloud VMs (which use datacenter IPs that Blinkit frequently challenges), a plugged-in Android phone on your home Wi-Fi uses a residential Indian IP and runs at near-zero electricity cost.

---

## Important Rule: OS-Native Authentication

Chromium encrypts its cookie database using the host operating system's keystore (macOS Keychain on Mac, Linux keystore on Android/Ubuntu).

- **NEVER copy `.blinkit-profile/` from your Mac to Android** — Linux Chromium cannot decrypt macOS cookies and your Blinkit login will silently fail.
- **DO copy** only your `.env` and `config.json` (or create them fresh on Android), and run `npm run setup` directly on the Android phone so it builds its own Linux-native `.blinkit-profile/`.

---

## Prerequisites

- A spare Android phone (Android 9+ recommended, **3 GB+ RAM** for Chromium) plugged into power on Wi-Fi.
- Your **Telegram Bot Token** (`@BotFather`), **Telegram Chat ID** (`@userinfobot`), and optional **CallMeBot** username (`@CallMeBot_API`).
- Access to this private GitHub repository (via a GitHub Personal Access Token or SSH key).

---

## Step 1: Install Termux from F-Droid

> Do **NOT** install Termux from Google Play Store (that build is deprecated and broken).

1. On the spare Android phone, download and install **F-Droid** from https://f-droid.org/.
2. Open **F-Droid** and install:
   - **Termux**
   - **Termux:API** *(optional, for wake-lock helpers)*
   - **Termux:X11** *(optional — only needed if Blinkit shows a CAPTCHA during login and you want a visual browser window)*

---

## Step 2: Prevent Android from Killing Background Chromium

Android aggressively kills background processes unless you exempt Termux:

1. **Disable Battery Optimization:**
   - Open Android **Settings → Apps → Termux → Battery** → set to **Unrestricted** (or **Don't optimize**).
   - On Xiaomi / OnePlus / Oppo / Samsung phones, also enable **Autostart** / **Allow background activity** and lock Termux in the Recents screen.
2. **Android 12+ Phantom Process Killer (Recommended if Chromium exits unexpectedly):**
   - Enable **Developer Options** on the phone → turn on **Disable child process restrictions** (available on Android 12L / 13 / 14 / 15 under Developer Options).
   - Or via USB `adb` from your Mac:
     ```bash
     adb shell "/system/bin/device_config set_sync_disabled_for_tests persistent"
     adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"
     ```
3. **Keep Wake Lock Active:**
   - Inside Termux, pull down the notification shade and tap **Acquire wakelock** (or run `termux-wake-lock`).

---

## Step 3: Install Ubuntu, Node.js & Chromium inside Termux

Open **Termux** on the Android phone and run:

```bash
pkg update -y && pkg upgrade -y
pkg install -y proot-distro git tmux termux-api
termux-wake-lock
```

Clone your private repository inside Termux (or run `scripts/termux-setup.sh` after cloning):

```bash
# Using HTTPS (enter your GitHub username + Personal Access Token when prompted):
git clone https://github.com/MrTOXIC08/BlinkitBot.git
cd BlinkitBot
bash scripts/termux-setup.sh
```

`scripts/termux-setup.sh` automatically installs:
- `proot-distro` **Ubuntu**
- **Node.js 22+** inside Ubuntu
- **Chromium shared libraries** inside Ubuntu (so Playwright's native Linux ARM64 Chromium runs cleanly without Ubuntu's Snap stub)

---

## Step 4: Install Dependencies & Native ARM64 Chromium inside Ubuntu

Enter Ubuntu and clone the repo into Ubuntu's native filesystem (faster I/O than Android shared storage):

```bash
proot-distro login ubuntu
git clone https://github.com/MrTOXIC08/BlinkitBot.git ~/BlinkitBot
cd ~/BlinkitBot

npm install
npx playwright install chromium
npx playwright install-deps chromium
```

> **Why Playwright's Chromium instead of `apt install chromium-browser`?**
> On modern Ubuntu, `chromium-browser` via `apt` is a dummy Snap wrapper (`snap install chromium`), and Snap cannot run inside `proot-distro`. Playwright's bundled `linux-arm64` Chromium runs natively with zero Snap dependency.

---

## Step 5: Configure `.env` and `config.json`

Create `.env` and `config.json` from the templates:

```bash
cp .env.example .env
cp config.example.json config.json
```

### Edit `.env` (`nano .env`)
```env
TELEGRAM_BOT_TOKEN=123456789:your-botfather-token
TELEGRAM_CHAT_ID=123456789
CALLMEBOT_TELEGRAM_USER=@your_telegram_username
```

### Edit `config.json` (`nano config.json`)
Set these Android-specific fields (leave `executablePath` as `null` to use Playwright's native ARM64 Chromium):
```json
{
  "polling": {
    "intervalSeconds": 45,
    "jitterSeconds": 20,
    "locationDelaySeconds": 5,
    "headless": true
  },
  "browser": {
    "profileDir": ".blinkit-profile",
    "executablePath": null
  }
}
```

Also customize:
- `locations[]`: set `addressMatch`, `verifyText` (matching Blinkit's delivery header text), `enabled`, and `autoCart` per Location.
- `search.pinnedListings[]`: add any direct Blinkit product URLs with their `priority`, `maxPriceInr`, `maxQty`, and `fastBuy`.
- `filter.grailKeywords` & `filter.wishlistKeywords`.
- Start with `"autoCart": { "dryRun": true }` until your first dry-run succeeds.

Verify Telegram alerts & optional Grail voice call right away:

```bash
npm run test-notify
# Or include CallMeBot voice call test:
npm run test-notify -- --call
```

---

## Step 6: Authenticate Blinkit Directly on Android (OS-Native Profile)

Choose **Option A** (fastest, terminal-only) or **Option B** (visual browser via Termux:X11 if Blinkit asks for a CAPTCHA):

### Option A — Terminal OTP Login (Recommended First Try)
```bash
BLINKIT_NO_SANDBOX=1 npm run setup -- --cli-otp
```
1. Enter your 10-digit Blinkit phone number when prompted.
2. Enter the SMS OTP received on your phone.
3. Verify your session and catalog parsing:
   ```bash
   BLINKIT_NO_SANDBOX=1 npm run inspect
   ```

### Option B — Visual Browser Login via Termux:X11 (If CAPTCHA Appears)
1. In a normal Termux tab (outside Ubuntu), install & start X11:
   ```bash
   pkg install -y x11-repo && pkg install -y termux-x11-nightly
   termux-x11 :0 &
   ```
2. Open the **Termux:X11** app.
3. Inside `proot-distro login ubuntu`:
   ```bash
   cd ~/BlinkitBot
   DISPLAY=:0 BLINKIT_NO_SANDBOX=1 npm run setup
   ```
4. Complete Blinkit login + any verification in the Chromium window, then press **ENTER** in the terminal to save your Linux-native `.blinkit-profile/`.

---

## Step 7: Dry-Run & Start 24/7 in `tmux`

First, verify one full cycle safely without clicking `ADD`:

```bash
BLINKIT_NO_SANDBOX=1 npm run start -- --once --dry-run
```

Once everything looks good (and you've flipped `"dryRun": false` in `config.json` if you want live auto-carting), launch BlinkitBot inside `tmux` so it keeps running even if you close the Termux window:

```bash
# Inside Ubuntu (`proot-distro login ubuntu`):
apt-get install -y tmux
tmux new -s blinkit
cd ~/BlinkitBot
BLINKIT_NO_SANDBOX=1 npm run start
```

- **Detach without stopping the bot:** press `Ctrl + B`, then `D`.
- **Re-attach later to view logs:** `tmux attach -t blinkit`.

---

## Step 8: Control Remotely from Your Main Phone via Telegram

Once running on the spare Android phone, you rarely need to touch it—control everything from Telegram:

| Command | Action |
| --- | --- |
| `/status` | View running/paused state, Alert & Cart Thresholds, Cart Cycle & IST Daily Guardrail |
| `/addfav <keyword \| url [fastbuy] [maxPrice]>` | Add a **Wishlist** favorite car live without Grail voice calls (optionally with `fastbuy` COD) |
| `/favs` | List Telegram-added Wishlist favorites |
| `/delfav <number \| keyword \| url>` | Remove a Telegram-added favorite |
| `/wishlist` | Mute `STANDARD` alerts (alerts on `WISHLIST` + `GRAIL` only; never touches Cart Threshold) |
| `/grail` | Quietest mode (`GRAIL` alerts + CallMeBot calls only) |
| `/all` | Alert on all qualifying Mainline & Premium drops (never widens Cart Threshold) |
| `/reset` | Revert Alert Threshold back to `config.json` default |
| `/pause` | Pause polling across all Locations |
| `/resume` | Resume polling & start a fresh **Cart Cycle** after paying in your Blinkit app |
| `/locations` | Check enabled Locations, `autoCart` gates, and Baseline status |

When BlinkitBot auto-carts a drop and sends **`🛒 CART READY — Checkout Open`**, open the **Blinkit app** on your main phone (logged into the same account—your cart syncs automatically!), complete payment, and send `/resume` on Telegram.

---

## Updating Later

Whenever you push updates to your private GitHub repo from your Mac:

```bash
proot-distro login ubuntu
cd ~/BlinkitBot
git pull
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
# Restart inside tmux
```

---

## Troubleshooting

| Issue | Fix |
| --- | --- |
| `Command '/usr/bin/chromium-browser' requires the chromium snap` | Set `"executablePath": null` in `config.json` and run `npx playwright install chromium && npx playwright install-deps chromium` inside Ubuntu. |
| `Failed to launch browser` / sandbox error | Always launch with `BLINKIT_NO_SANDBOX=1` inside `proot-distro`. |
| Bot stops overnight | Confirm Termux battery optimization is set to **Unrestricted**, **Acquire wakelock** is enabled in Termux notification, and **Disable child process restrictions** is enabled in Android Developer Options (Android 12+). |
| `BOT PAUSED — CAPTCHA / LOGIN` alert | Re-authenticate on the Android phone (`npm run setup -- --cli-otp` or via Termux:X11), then send `/resume` on Telegram. |
| Out of Memory (OOM) | Close other apps on the spare phone, keep `"headless": true`, and keep `"polling.intervalSeconds": 45` or higher. |
