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
    case '/help':
      return baseCommand;
    default:
      return null;
  }
}

export interface HandleCommandParams {
  chatId: string | number;
  authorizedChatId: string;
  text: string;
  store: StateStore;
  config: AppConfig;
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

      const lines = [
        '📊 <b>BlinkitBot Status</b>',
        `State: <b>${overrides.paused ? '⏸️ PAUSED' : '▶️ RUNNING'}</b>` +
          (overrides.pauseReason ? ` — ${escapeHtml(overrides.pauseReason)}` : ''),
        `Alert Threshold: <b>${escapeHtml(effectiveAlert)}</b>${alertOverrideNote}`,
        `Cart Threshold: <b>${escapeHtml(config.autoCart.minPriority)}</b> (dryRun: ${config.autoCart.dryRun ? 'ON' : 'OFF'})`,
        `Locations: ${enabledLocs.length > 0 ? escapeHtml(enabledLocs.join(', ')) : 'Default profile address'}`,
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
        '/wishlist — Set Alert Threshold to WISHLIST (Wishlist + Grail)',
        '/grail — Set Alert Threshold to GRAIL only',
        '/all — Set Alert Threshold to STANDARD (all singles; never widens Cart Threshold)',
        '/reset — Revert Alert Threshold back to config.json default',
        '/pause — Pause polling across all Locations',
        '/resume — Resume polling & start a fresh Cart Cycle',
        '/locations — List configured Locations and autoCart gates',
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
  private timer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(options: {
    botToken: string;
    authorizedChatId: string;
    store: StateStore;
    config: AppConfig;
    notifier: TelegramNotifier;
    fetchImpl?: typeof fetch;
  }) {
    this.botToken = options.botToken;
    this.authorizedChatId = options.authorizedChatId;
    this.store = options.store;
    this.config = options.config;
    this.notifier = options.notifier;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  start(intervalMs = 4000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, intervalMs);
    this.timer.unref();
    void this.pollOnce();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const lastId = this.store.getTelegramLastUpdateId();
      const params = new URLSearchParams({
        timeout: '0',
        allowed_updates: JSON.stringify(['message']),
      });
      if (typeof lastId === 'number') {
        params.set('offset', String(lastId + 1));
      }

      const url = `https://api.telegram.org/bot${this.botToken}/getUpdates?${params.toString()}`;
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return;

      const data = (await res.json()) as { ok?: boolean; result?: TelegramUpdate[] };
      if (!data.ok || !Array.isArray(data.result) || data.result.length === 0) return;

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
    } catch (err) {
      logger.debug('Telegram command poll error', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.polling = false;
    }
  }
}
