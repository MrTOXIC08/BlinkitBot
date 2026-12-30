import type { AppConfig } from '../config/schema.js';
import type { StateStore } from '../state/store.js';
import { escapeHtml, type TelegramNotifier } from './telegram.js';
import { logger } from '../utils/logger.js';

export type SupportedTelegramCommand =
  | '/status'
  | '/wishlist'
  | '/grail'
  | '/all'
  | '/pause'
  | '/resume'
  | '/reset'
  | '/locations'
  | '/addfav'
  | '/addgrail'
  | '/delfav'
  | '/favs'
  | '/help';

export function parseTelegramCommand(text: string): SupportedTelegramCommand | null {
  const firstToken = text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const baseCommand = firstToken.split('@')[0];

  switch (baseCommand) {
    case '/status':
    case '/wishlist':
    case '/grail':
    case '/all':
    case '/pause':
    case '/resume':
    case '/reset':
    case '/locations':
    case '/addfav':
    case '/addgrail':
    case '/delfav':
    case '/favs':
    case '/help':
      return baseCommand;
    case '/removefav':
      return '/delfav';
    case '/listfavs':
      return '/favs';
    default:
      return null;
  }
}

function extractCommandArgs(text: string): string {
  const trimmed = text.trim();
  const firstSpace = trimmed.search(/\s/);
  if (firstSpace === -1) return '';
  return trimmed.slice(firstSpace).trim();
}

function deriveLabelFromBlinkitUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const prnMatch = /\/prn\/([^/]+)/i.exec(parsed.pathname);
    if (prnMatch?.[1]) {
      return decodeURIComponent(prnMatch[1])
        .replace(/-/g, ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase())
        .slice(0, 60);
    }
    const pridMatch = /\/prid\/(\d+)/i.exec(parsed.pathname);
    if (pridMatch?.[1]) return `Blinkit #${pridMatch[1]}`;
  } catch {
    // ignore URL parse error
  }
  return 'Telegram Fav Car';
}

export interface HandleCommandParams {
  chatId: string | number;
  authorizedChatId: string;
  text: string;
  store: StateStore;
  config: AppConfig;
  lastPollCompletedAt?: Date | null;
  now?: Date;
}

export function handleTelegramCommand(params: HandleCommandParams): string | null {
  // Strictly ignore any chat other than the configured owner chat ID.
  if (String(params.chatId).trim() !== String(params.authorizedChatId).trim()) {
    return null;
  }

  const command = parseTelegramCommand(params.text);
  if (!command) return null;

  const { store, config, now } = params;

  switch (command) {
    case '/wishlist': {
      store.setAlertMinPriority('WISHLIST');
      return (
        '🔕 <b>Alert Threshold updated → WISHLIST</b>\n' +
        'Alerts will fire for <b>Wishlist</b> and <b>Grail</b> drops only.\n' +
        `<i>Cart Threshold remains unchanged (${escapeHtml(config.autoCart.minPriority)}). Persisted across restarts.</i>`
      );
    }

    case '/grail': {
      store.setAlertMinPriority('GRAIL');
      return (
        '🚨 <b>Alert Threshold updated → GRAIL</b>\n' +
        'Quietest mode: alerts & voice calls will fire for <b>Grail</b> drops only.\n' +
        `<i>Cart Threshold remains unchanged (${escapeHtml(config.autoCart.minPriority)}). Persisted across restarts.</i>`
      );
    }

    case '/all': {
      store.setAlertMinPriority('STANDARD');
      return (
        '🔔 <b>Alert Threshold updated → STANDARD (All)</b>\n' +
        'Alerts will fire for all qualifying Mainline & Premium drops.\n' +
        `<i>Cart Threshold remains unchanged (${escapeHtml(config.autoCart.minPriority)}) — auto-cart was NOT widened.</i>`
      );
    }

    case '/reset': {
      store.setAlertMinPriority(undefined);
      return (
        `↩️ <b>Alert Threshold reset to config default (${escapeHtml(config.notifications.minPriority)})</b>\n` +
        `<i>Cart Threshold: ${escapeHtml(config.autoCart.minPriority)}</i>`
      );
    }

    case '/pause': {
      store.setPaused(true, 'Paused via Telegram /pause');
      return '⏸️ <b>Bot paused across all Locations.</b>\nSend /resume when you want polling to continue.';
    }

    case '/resume': {
      const { wasLockedAtCheckout } = store.resumeAndStartFreshCartCycle();
      return wasLockedAtCheckout
        ? '▶️ <b>Resumed & started a fresh Cart Cycle!</b>\nPrevious checkout lock cleared; Daily Guardrail totals remain intact.'
        : '▶️ <b>Bot resumed.</b> Polling will continue on the next tick.';
    }

    case '/locations': {
      if (config.locations.length === 0) {
        return '📍 <b>Locations:</b> Using default Blinkit profile address (no entries in locations[]).';
      }
      const lines = ['📍 <b>Configured Locations:</b>'];
      for (const loc of config.locations) {
        const status = loc.enabled ? '✅ Enabled' : '⬜ Disabled';
        const cart = loc.autoCart ? '🛒 autoCart ON' : '🚫 autoCart OFF';
        const baseline = store.isLocationBaselined(loc.name) ? 'Baselined' : 'Pending Baseline';
        lines.push(`• <b>${escapeHtml(loc.name)}</b> — ${status} · ${cart} · ${baseline}`);
      }
      return lines.join('\n');
    }

    case '/addgrail':
    case '/addfav': {
      const isAddGrailCmd = command === '/addgrail';
      const argText = extractCommandArgs(params.text);
      if (!argText) {
        return [
          '❗ <b>Usage:</b>',
          '• <code>/addfav porsche 911</code> — Wishlist (Telegram notification + auto-cart)',
          '• <code>/addfav skyline r34 callme</code> — Grail (📞 Rings phone via CallMeBot + alert + auto-cart)',
          '• <code>/addgrail skyline r34</code> — Grail shortcut (📞 Rings phone via CallMeBot)',
          '• <code>/addfav https://blinkit.com/prn/... callme fastbuy 549</code> — Pinned URL with phone call & Fast-Buy',
        ].join('\n');
      }

      const rawTokens = argText.split(/\s+/);
      const isGrailFlag = (token: string) =>
        ['grail', '--grail', 'call', '--call', 'callme', '--callme'].includes(token.toLowerCase());

      const hasGrailFlag = rawTokens.some(isGrailFlag);
      const isGrail = isAddGrailCmd || hasGrailFlag;
      const targetPriority = isGrail ? 'GRAIL' : 'WISHLIST';

      const first = rawTokens[0] ?? '';

      if (/^https?:\/\//i.test(first)) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(first);
        } catch {
          return '❌ Invalid URL. Please send a valid Blinkit product link (https://blinkit.com/prn/.../prid/...).';
        }
        if (!parsedUrl.hostname.toLowerCase().includes('blinkit.com')) {
          return '❌ Only <code>blinkit.com</code> product URLs are supported for Pinned Listings.';
        }

        const restTokens = rawTokens.slice(1).filter((t) => !isGrailFlag(t));
        const fastBuy = restTokens.some((t) =>
          ['fastbuy', '--fastbuy', 'cod', '--cod'].includes(t.toLowerCase())
        );
        const priceToken = restTokens.find((t) => /^\d+(?:\.\d{1,2})?$/.test(t));
        const maxPriceInr = priceToken
          ? Number.parseFloat(priceToken)
          : config.filter.maxPriceInr;

        if (!Number.isFinite(maxPriceInr) || maxPriceInr <= 0) {
          return '❌ Invalid max price. Example: <code>/addfav https://blinkit.com/prn/.../prid/123456 fastbuy 549</code>';
        }

        const label = deriveLabelFromBlinkitUrl(first);
        const res = store.addDynamicPinnedListing({
          label,
          url: first,
          priority: targetPriority,
          maxPriceInr,
          maxQty: config.autoCart.maxQtyPerItem,
          fastBuy,
          enabled: true,
        });

        const verb = res.updated ? 'Updated' : 'Added';
        const callInfo = isGrail
          ? '• Priority: <b>GRAIL (📞 CallMeBot Phone Call ON)</b>'
          : '• Priority: <b>WISHLIST</b> (no phone call)';

        return [
          `🔥 <b>${verb} Pinned Listing:</b> ${escapeHtml(label)}`,
          callInfo,
          `• Max Price: <b>₹${maxPriceInr}</b>`,
          `• Fast-Buy (COD eligible): <b>${fastBuy ? 'ON' : 'OFF'}</b>`,
          '<i>Active on the very next poll and persisted across restarts. Use /favs to view.</i>',
        ].join('\n');
      }

      // It is a keyword favorite. Strip any trailing/leading grail/callme flag words if present.
      const cleanedTokens = isAddGrailCmd ? rawTokens : rawTokens.filter((t) => !isGrailFlag(t));
      const keyword = cleanedTokens.join(' ').trim();

      if (!keyword) {
        return '❌ Please provide a car keyword name or Blinkit URL.';
      }

      if (isGrail) {
        const added = store.addDynamicGrailKeyword(keyword);
        if (!added.normalized) {
          return '❌ Please provide a valid keyword.';
        }
        if (!added.added) {
          return `ℹ️ <code>${escapeHtml(added.normalized)}</code> is already in your Grail favorites.`;
        }
        return [
          `🚨 <b>Added Grail Favorite (📞 CallMeBot Phone Call ON):</b> <code>${escapeHtml(added.normalized)}</code>`,
          '• Priority: <b>GRAIL</b> (Will ring your phone via CallMeBot + send alert + auto-cart)',
          '<i>Active on the very next poll and persisted across restarts. Use /favs to view or /delfav to remove.</i>',
        ].join('\n');
      }

      const added = store.addDynamicWishlistKeyword(keyword);
      if (!added.normalized) {
        return '❌ Please provide a keyword or Blinkit URL.';
      }
      if (!added.added) {
        return `ℹ️ <code>${escapeHtml(added.normalized)}</code> is already in your Telegram Wishlist favorites.`;
      }
      return [
        `🔥 <b>Added Wishlist Favorite (No Grail Call):</b> <code>${escapeHtml(added.normalized)}</code>`,
        '• Priority: <b>WISHLIST</b> (triggers alerts & auto-cart, won\'t ring CallMeBot)',
        '<i>Active on the very next poll and persisted across restarts. Use /favs to view or /delfav to remove.</i>',
      ].join('\n');
    }

    case '/delfav': {
      const argText = extractCommandArgs(params.text);
      if (!argText) {
        return '❗ Usage: <code>/delfav &lt;number | keyword | url&gt;</code> (run /favs to see numbers).';
      }
      const res = store.removeDynamicFavorite(argText);
      if (!res.removed) {
        return `❌ No Telegram-added favorite matched <code>${escapeHtml(argText)}</code>. Run /favs to list removable items.`;
      }
      const kindLabel =
        res.kind === 'grail'
          ? 'Grail keyword'
          : res.kind === 'pinned'
            ? 'Pinned Listing'
            : 'Wishlist keyword';
      return `🗑️ Removed ${kindLabel}: <b>${escapeHtml(res.label ?? argText)}</b>`;
    }

    case '/favs': {
      const grailKeywords = store.getDynamicGrailKeywords();
      const wishlistKeywords = store.getDynamicWishlistKeywords();
      const pinned = store.getDynamicPinnedListings();
      if (grailKeywords.length === 0 && wishlistKeywords.length === 0 && pinned.length === 0) {
        return (
          '🔥 <b>No Telegram-added favorites yet.</b>\n' +
          'Add one from Telegram:\n' +
          '• <code>/addfav porsche 911</code> — Wishlist alert (no call)\n' +
          '• <code>/addfav skyline r34 callme</code> — Grail (📞 phone call)\n' +
          '• <code>/addgrail supra mk4</code> — Grail shortcut (📞 phone call)\n' +
          '• <code>/addfav https://blinkit.com/prn/... fastbuy 549</code>\n' +
          `<i>(Static config.json tracks ${config.filter.grailKeywords.length} grail(s), ${config.filter.wishlistKeywords.length} wishlist(s), and ${config.search.pinnedListings.filter((p) => p.enabled).length} pinned.)</i>`
        );
      }

      const lines = ['🔥 <b>Telegram-Added Favorites</b>'];
      let idx = 1;
      for (const kw of grailKeywords) {
        lines.push(`${idx}. 🚨 Keyword: <code>${escapeHtml(kw)}</code> (GRAIL · 📞 Phone Call ON)`);
        idx += 1;
      }
      for (const kw of wishlistKeywords) {
        lines.push(`${idx}. 🏷️ Keyword: <code>${escapeHtml(kw)}</code> (WISHLIST)`);
        idx += 1;
      }
      for (const p of pinned) {
        const fb = p.fastBuy ? ' · Fast-Buy ON' : '';
        const callTag = p.priority === 'GRAIL' ? ' · 📞 Phone Call ON' : '';
        lines.push(
          `${idx}. 📌 <a href="${escapeHtml(p.url)}">${escapeHtml(p.label)}</a> — <b>${escapeHtml(p.priority)}</b>${callTag} · max ₹${p.maxPriceInr}${fb}`
        );
        idx += 1;
      }
      lines.push('', '<i>Remove any entry with <code>/delfav &lt;number&gt;</code>.</i>');
      return lines.join('\n');
    }

    case '/status': {
      const overrides = store.getRuntimeOverrides();
      const effectiveAlert = store.getEffectiveAlertMinPriority(
        config.notifications.minPriority
      );
      const alertOverrideNote = overrides.alertMinPriority
        ? ' (Telegram override)'
        : ' (config default)';
      const cycle = store.getActiveCartCycle();
      const daily = store.getDailyGuardrail(now);
      const enabledLocs = config.locations
        .filter((l) => l.enabled)
        .map((l) => `${l.name}${l.autoCart ? ' 🛒' : ''}`);
      const dynGrail = store.getDynamicGrailKeywords().length;
      const dynWish = store.getDynamicWishlistKeywords().length;
      const dynPinned = store.getDynamicPinnedListings().length;
      const totalDyn = dynGrail + dynWish + dynPinned;
      const favSummary = `${totalDyn} (${dynGrail} Grail 📞, ${dynWish + dynPinned} wishlist)`;
      const nowMs = (now ?? new Date()).getTime();
      const lastPollLabel = params.lastPollCompletedAt
        ? `${Math.max(0, Math.round((nowMs - params.lastPollCompletedAt.getTime()) / 1000))}s ago`
        : 'Pending first check';

      const lines = [
        '📊 <b>BlinkitBot Status</b>',
        `State: <b>${overrides.paused ? '⏸️ PAUSED' : '▶️ RUNNING'}</b>` +
          (overrides.pauseReason ? ` — ${escapeHtml(overrides.pauseReason)}` : ''),
        `Last Blinkit Check: <b>${escapeHtml(lastPollLabel)}</b>`,
        `Alert Threshold: <b>${escapeHtml(effectiveAlert)}</b>${alertOverrideNote}`,
        `Cart Threshold: <b>${escapeHtml(config.autoCart.minPriority)}</b> (dryRun: ${config.autoCart.dryRun ? 'ON' : 'OFF'})`,
        `Locations: ${enabledLocs.length > 0 ? escapeHtml(enabledLocs.join(', ')) : 'Default profile address'}`,
        `Telegram Favs: <b>${escapeHtml(favSummary)}</b> (/favs)`,
        `Active Cart Cycle: ${cycle.itemCount}/${config.autoCart.maxItemsPerCart} items · ₹${cycle.spendInr}/₹${config.autoCart.maxCartBudgetInr}` +
          (cycle.lockedAtCheckout ? ' 🔒 LOCKED AT CHECKOUT' : ''),
        `Daily Guardrail (${escapeHtml(daily.dateIst)} IST): ₹${daily.spendInr}/₹${config.autoCart.maxSpendPerDayInr} · ${daily.ordersPlaced}/${config.autoCart.fastBuy.maxOrdersPerDay} COD orders`,
      ];
      return lines.join('\n');
    }

    case '/help': {
      return [
        '🤖 <b>BlinkitBot Commands</b>',
        '/status — View bot state, thresholds, Cart Cycle & Daily Guardrail',
        '/addfav &lt;keyword | url [callme] [fastbuy] [price]&gt; — Add favorite car (add "callme" for phone call)',
        '/addgrail &lt;keyword | url [fastbuy] [price]&gt; — Add Grail car (📞 CallMeBot phone call ON)',
        '/favs — List Telegram-added favorites with call status',
        '/delfav &lt;number | keyword | url&gt; — Remove a Telegram-added favorite',
        '/wishlist — Set Alert Threshold to WISHLIST (Wishlist + Grail)',
        '/grail — Set Alert Threshold to GRAIL only',
        '/all — Set Alert Threshold to STANDARD (all singles; never widens Cart Threshold)',
        '/reset — Revert Alert Threshold back to config.json default',
        '/pause — Pause polling across all Locations',
        '/resume — Resume polling & start a fresh Cart Cycle',
        '/locations — List configured delivery locations',
        '/help — Show this help menu',
      ].join('\n');
    }
  }
}

interface TelegramUpdate {
  update_id: number;
  message?: {
    chat?: { id?: number | string };
    text?: string;
  };
}

export class TelegramCommandPoller {
  private readonly botToken: string;
  private readonly authorizedChatId: string;
  private readonly store: StateStore;
  private readonly config: AppConfig;
  private readonly notifier: TelegramNotifier;
  private readonly fetchImpl: typeof fetch;
  private readonly getLastPollCompletedAt?: () => Date | null;
  private running = false;
  private abortController: AbortController | null = null;

  constructor(options: {
    botToken: string;
    authorizedChatId: string;
    store: StateStore;
    config: AppConfig;
    notifier: TelegramNotifier;
    getLastPollCompletedAt?: () => Date | null;
    fetchImpl?: typeof fetch;
  }) {
    this.botToken = options.botToken;
    this.authorizedChatId = options.authorizedChatId;
    this.store = options.store;
    this.config = options.config;
    this.notifier = options.notifier;
    this.getLastPollCompletedAt = options.getLastPollCompletedAt;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  start(longPollSeconds = 25): void {
    if (this.running) return;
    this.running = true;
    void this.loop(longPollSeconds);
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
    this.abortController = null;
  }

  private async loop(longPollSeconds: number): Promise<void> {
    while (this.running) {
      const ok = await this.pollOnce(longPollSeconds);
      if (!this.running) break;
      // Back off briefly only on network/HTTP errors; otherwise reconnect immediately for instant command replies
      if (!ok) {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }

  async pollOnce(longPollSeconds = 0): Promise<boolean> {
    const controller = new AbortController();
    this.abortController = controller;
    const timeoutMs = (longPollSeconds + 10) * 1000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref();

    try {
      const lastId = this.store.getTelegramLastUpdateId();
      const params = new URLSearchParams({
        timeout: String(longPollSeconds),
        allowed_updates: JSON.stringify(['message']),
      });
      if (typeof lastId === 'number') {
        params.set('offset', String(lastId + 1));
      }

      const url = `https://api.telegram.org/bot${this.botToken}/getUpdates?${params.toString()}`;
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) return false;

      const data = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
      if (!data.ok || !Array.isArray(data.result)) return false;
      if (data.result.length === 0) return true;

      let highestUpdateId = lastId ?? 0;
      for (const update of data.result) {
        if (update.update_id > highestUpdateId) {
          highestUpdateId = update.update_id;
        }
        const chatId = update.message?.chat?.id;
        const text = update.message?.text;
        if (chatId === undefined || !text) continue;

        const reply = handleTelegramCommand({
          chatId,
          authorizedChatId: this.authorizedChatId,
          text,
          store: this.store,
          config: this.config,
          lastPollCompletedAt: this.getLastPollCompletedAt?.() ?? null,
        });
        if (reply) {
          await this.notifier.sendRawHtml(reply).catch((err) => {
            logger.warn('Failed to send Telegram command reply', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      }

      if (highestUpdateId > (lastId ?? 0)) {
        this.store.setTelegramLastUpdateId(highestUpdateId);
        this.store.save();
      }
      return true;
    } catch (err) {
      if (this.running) {
        logger.debug('Telegram command poll error', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (this.abortController === controller) {
        this.abortController = null;
      }
    }
  }
}
