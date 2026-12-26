# BlinkitBot — Hot Wheels Monitor & Auto-Cart

Hyper-local Blinkit inventory monitor for individual, named **Hot Wheels Mainline & Premium** single cars across one or more **Locations**, with instant **Telegram alerts**, **Grail Telegram voice calls** (via CallMeBot), priority-sorted **Cart Cycle** batching, fail-closed **Clean Cart** verification for opt-in COD **Fast-Buy**, and Telegram remote controls.

---

## Key Concepts

- **Product Line (`MAINLINE` | `PREMIUM` | `EXCLUDED`):** What a listing is. Assorted/blind-SKU listings (`assorted`, `color may vary`, `colour may vary`, `design may vary`, `random`), multipacks, tracks, monster trucks, and non-Hot-Wheels brands are `EXCLUDED` by default. Setting `filter.includePremiums: false` strictly excludes all `PREMIUM` search matches (overridden only by an explicit **Pinned Listing**).
- **Watch Priority (`GRAIL` | `WISHLIST` | `STANDARD`):** Collector urgency, orthogonal to Product Line.
- **Alert Threshold & Cart Threshold:**
  - `notifications.minPriority` (**Alert Threshold**, default `STANDARD`) controls which Stock Drops trigger Telegram alerts.
  - `autoCart.minPriority` (**Cart Threshold**, default `WISHLIST`, covering `WISHLIST` + `GRAIL`) controls which Stock Drops auto-cart.
  - Telegram commands (`/wishlist`, `/grail`, `/all`) and CLI flags (`--wishlist-only`, `--grail-only`, `--all`) **only** change the Alert Threshold—they never widen auto-cart.
- **Pinned Listing (`search.pinnedListings`):** Direct Blinkit product URL with its own `priority` (default `GRAIL`), `maxPriceInr`, `maxQty`, and `fastBuy` (default `false`).
- **Location (`locations[]`):** Delivery address tracked independently for Baselines and Stock Drops. `location.autoCart: false` is an absolute hard gate (still alerts and rings for Grails, never touches cart or checkout).
- **Baseline & Anti-Flap OOS:** Each Location's first successful scrape records a silent **Baseline** (sending one shelf digest, zero alert/cart storm). Afterward, explicit `inStock: false` flips OOS immediately, while disappearing search listings require **2 consecutive non-empty scrapes** before flipping OOS.
- **Cart Cycle & Daily Guardrail:** Within one Location's poll, qualifying Stock Drops are sorted (`Pinned Fast-Buy → Grail → Wishlist → Standard`), batched up to `maxItemsPerCart` and `maxCartBudgetInr`, opened in checkout **once**, and locked across all Locations until you pay and send `/resume`. An IST (`Asia/Kolkata`) **Daily Guardrail** (`maxSpendPerDayInr`, `maxOrdersPerDay`) persists across restarts and `/resume` cycles.

---

## 1. Prerequisites & Local macOS Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
cp config.example.json config.json
```

### Set Up Telegram Bot & Optional Grail Voice Calls

1. Message `@BotFather` on Telegram → `/newbot` → copy the token into `TELEGRAM_BOT_TOKEN` in `.env`.
2. Message your new bot once, then message `@userinfobot` to get your numeric chat ID → put it into `TELEGRAM_CHAT_ID` in `.env`.
3. *(Optional — Grail Voice Calls)* Message `@CallMeBot_API` on Telegram with `/start` (or authorize at https://api2.callmebot.com/txt/login.php) to authorize voice calls, ensure Telegram **Settings → Privacy and Security → Calls** allows CallMeBot, then set `CALLMEBOT_TELEGRAM_USER=@your_telegram_username` in `.env`.
4. *(Tip for Android without CallMeBot)* You can also assign a custom alarm ringtone + Do Not Disturb override to your Telegram bot chat on Android.
5. Verify credentials:
   ```bash
   npm run test-notify
   # Or test both Telegram push + CallMeBot voice call:
   npm run test-notify -- --call
   ```

---

## 2. OS-Native Blinkit Authentication

> **Important:** Chromium encrypts its cookie database using the host OS keystore (macOS Keychain on macOS, Linux keystore on Linux/Termux). **Never copy `.blinkit-profile/` across operating systems**—only copy `config.json` and `.env`, and run `npm run setup` directly on each host.

```bash
# Headed login (macOS desktop, or Termux:X11 / VNC on Android/Linux)
npm run setup

# Or headless terminal OTP helper (for SSH / Termux without X11)
npm run setup -- --cli-otp
```

Log in with your phone number + SMS OTP and confirm your saved delivery addresses match `locations[]` in `config.json` (set `verifyText` to a unique substring shown in Blinkit's delivery header for each Location, e.g., `"Indiranagar"`, `"Koramangala"`).

---

## 3. Calibrate & Dry-Run

```bash
# Inspect live catalog + save sanitized JSON snapshot to debug/
npm run inspect

# Run one full pass in dry-run mode (no live cart clicks)
npm run start -- --once --dry-run

# Run continuous monitor (safe: autoCart.dryRun defaults to true in config.example.json)
npm run start
```

When you're happy with the classifications and alerts, set `"dryRun": false` in `config.json`.

### CLI Flags

```bash
npm run start -- --once           # Run one poll cycle and exit
npm run start -- --dry-run        # Never click ADD or checkout
npm run start -- --alerts-only    # Disable autoCart for this run
npm run start -- --wishlist-only  # Override Alert Threshold to WISHLIST (never changes Cart Threshold)
npm run start -- --grail-only     # Override Alert Threshold to GRAIL (never changes Cart Threshold)
npm run start -- --all            # Override Alert Threshold to STANDARD (never widens Cart Threshold)
```

---

## 4. Telegram Remote Commands

Authorized strictly to `TELEGRAM_CHAT_ID` and persisted in `data/state.json` across restarts:

| Command | Effect |
| --- | --- |
| `/status` | Shows running/paused state, Alert & Cart Thresholds, active Locations, Cart Cycle, and IST Daily Guardrail |
| `/addfav <keyword>` | Adds a **Wishlist** favorite keyword live (no Grail voice call, persisted in `data/state.json`) |
| `/addfav <blinkit-url> [fastbuy] [maxPrice]` | Pins a Blinkit car URL at **WISHLIST** priority (no Grail voice call), optionally enabling COD Fast-Buy and a custom price cap |
| `/favs` | Lists all Telegram-added Wishlist keywords & Pinned Listings |
| `/delfav <number \| keyword \| url>` | Removes a Telegram-added favorite |
| `/wishlist` | Sets Alert Threshold → `WISHLIST` (`WISHLIST` + `GRAIL` alerts only; Cart Threshold unchanged) |
| `/grail` | Sets Alert Threshold → `GRAIL` (Grail alerts & voice calls only; Cart Threshold unchanged) |
| `/all` | Sets Alert Threshold → `STANDARD` (all qualifying singles; never widens Cart Threshold) |
| `/reset` | Clears Telegram Alert Threshold override back to `config.json` |
| `/pause` | Pauses polling across all Locations |
| `/resume` | Resumes polling and starts a fresh **Cart Cycle** (keeping Daily Guardrail intact) |
| `/locations` | Lists configured Locations, `autoCart` gates, and Baseline status |

---

## 5. Payment Safety & Fast-Buy Modes

- **Credit Cards (`pause_at_payment`, default):** BlinkitBot never stores or types credit card numbers, CVVs, or bank OTPs. It batches qualifying drops, opens Blinkit's payment screen, rings you on Telegram/CallMeBot for Grails, and pauses globally so you enter CVV/OTP safely.
- **Opt-in COD Fast-Buy (`cod_auto_place`, off by default):** Only executes when `autoCart.dryRun: false`, `autoCart.fastBuy.enabled: true`, `paymentMode: "cod_auto_place"`, **every** item in the Cart Cycle is a Pinned Listing with `fastBuy: true`, `location.autoCart: true`, and fail-closed **Clean Cart Verification** passes (`initialCartItemCount === 0`, `finalCheckoutItemCount === batchQty`, `payableTotalInr <= batchItemTotal + maxCheckoutFeesInr`, within Daily Guardrail). Any pre-existing cart item, fee spike, or parse uncertainty immediately falls back to `pause_at_payment`.

---

## 6. Running 24/7 on a Spare Android Phone (Termux — Primary Fallback)

> **Full step-by-step guide:** See [docs/ANDROID_SETUP.md](docs/ANDROID_SETUP.md) for the complete spare-Android setup (F-Droid, Termux wake-lock, Android 12+ Phantom Process Killer fix, Ubuntu + Chromium install, OS-native OTP / Termux:X11 login, `tmux` backgrounding, and troubleshooting).

Quick summary:
1. Install **Termux** from F-Droid (not Play Store) and disable Android battery optimization for Termux.
2. Run `bash scripts/termux-setup.sh` inside Termux.
3. Inside `proot-distro login ubuntu`, clone this repo, install with `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install`, and set `"executablePath": "/usr/bin/chromium"` + `"headless": true` in `config.json`.
4. Authenticate directly on Android (`BLINKIT_NO_SANDBOX=1 npm run setup -- --cli-otp` or via Termux:X11) — **never** copy macOS `.blinkit-profile/`.
5. Run 24/7 inside `tmux`: `BLINKIT_NO_SANDBOX=1 npm run start`.

---

## 7. Secondary Option: Docker / Free Linux VM (Oracle Cloud Always Free)

If you prefer a cloud VM (e.g., Oracle Cloud Always Free ARM VM in Mumbai/Hyderabad):

```bash
# Authenticate Linux-native profile directly on the Linux host
docker compose run --rm blinkitbot npm run setup -- --cli-otp

# Start 24/7 monitor
docker compose up -d
```

*(Note: Datacenter IPs can face Blinkit verification prompts more often than home Wi-Fi. If a challenge ever appears, BlinkitBot pauses automatically and notifies you on Telegram.)*

---

## Development & Tests

```bash
npm run typecheck
npm test
```
