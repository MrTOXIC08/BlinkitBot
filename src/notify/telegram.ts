import type { AlertEvent, ClassificationResult } from '../types.js';
import type { Notifier } from './notifier.js';
import { logger } from '../utils/logger.js';

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatPriorityHeader(classification: ClassificationResult): string {
  const line = classification.productLine;
  if (classification.priority === 'GRAIL') {
    return `🚨 <b>GRAIL · ${escapeHtml(line)}</b>`;
  }
  if (classification.priority === 'WISHLIST') {
    return `🔥 <b>WISHLIST · ${escapeHtml(line)}</b>`;
  }
  if (line === 'PREMIUM') {
    return '⭐ <b>PREMIUM IN STOCK</b>';
  }
  return '🚗 <b>MAINLINE IN STOCK</b>';
}

export interface FormattedTelegramAlert {
  html: string;
  imageUrl?: string;
  button?: { text: string; url: string };
}

export function formatAlertEvent(event: AlertEvent): FormattedTelegramAlert {
  switch (event.kind) {
    case 'BASELINE_DIGEST': {
      const grailCount = event.highlights.filter(
        (h) => h.classification.priority === 'GRAIL'
      ).length;
      const wishlistCount = event.highlights.filter(
        (h) => h.classification.priority === 'WISHLIST'
      ).length;

      const lines = [
        `📋 <b>BASELINE RECORDED — 📍 ${escapeHtml(event.locationName)}</b>`,
        `Shelf snapshot: <b>${event.totalInStock}</b> qualifying car(s) currently in stock` +
          (grailCount || wishlistCount
            ? ` (${grailCount} Grail, ${wishlistCount} Wishlist)`
            : ''),
      ];

      if (event.highlights.length > 0) {
        lines.push('', '<b>Already on shelf:</b>');
        for (const h of event.highlights.slice(0, 10)) {
          const icon = h.classification.priority === 'GRAIL' ? '🚨' : '🔥';
          lines.push(
            `${icon} <a href="${escapeHtml(h.product.url)}">${escapeHtml(h.product.name)}</a> — ₹${h.product.priceInr} (${escapeHtml(h.classification.productLine)})`
          );
        }
        if (event.highlights.length > 10) {
          lines.push(`…and ${event.highlights.length - 10} more.`);
        }
      }

      lines.push('', '<i>Future new arrivals or restocks will alert as Stock Drops.</i>');
      return { html: lines.join('\n') };
    }

    case 'STOCK_DROP': {
      const { product, classification, locationName, isReminder } = event;
      const header = formatPriorityHeader(classification);
      const lines = [
        isReminder ? `${header} <i>(Reminder)</i>` : header,
        `📍 <b>Location:</b> ${escapeHtml(locationName)}`,
        `🏎️ <b>${escapeHtml(product.name)}</b>`,
        product.mrpInr && product.mrpInr > product.priceInr
          ? `💰 <b>₹${product.priceInr}</b> <s>₹${product.mrpInr}</s>`
          : `💰 <b>₹${product.priceInr}</b>`,
      ];

      if (classification.pinnedListing) {
        const fb = classification.pinnedListing.fastBuy ? ' · Fast-Buy enabled' : '';
        lines.push(
          `📌 <b>Pinned Listing:</b> ${escapeHtml(classification.pinnedListing.label)}${fb}`
        );
      } else if (classification.matchedTerms.length > 0) {
        lines.push(`🏷️ <b>Match:</b> ${escapeHtml(classification.matchedTerms.join(', '))}`);
      }

      return {
        html: lines.join('\n'),
        imageUrl: product.imageUrl,
        button: product.url
          ? { text: 'Open on Blinkit ↗', url: product.url }
          : undefined,
      };
    }

    case 'CART_READY':
    case 'COD_ORDERED':
    case 'CART_DRY_RUN': {
      const heading =
        event.kind === 'COD_ORDERED'
          ? '✅ <b>FAST-BUY COD ORDER PLACED</b>'
          : event.kind === 'CART_DRY_RUN'
            ? '🧪 <b>[DRY RUN] CART CYCLE PLAN</b>'
            : '🛒 <b>CART READY — Checkout Open</b>';

      const lines = [
        heading,
        `📍 <b>Location:</b> ${escapeHtml(event.locationName)}`,
        '',
        '<b>Items in this Cart Cycle:</b>',
      ];

      for (const item of event.items) {
        const badge =
          item.classification.priority === 'GRAIL'
            ? '🚨'
            : item.classification.priority === 'WISHLIST'
              ? '🔥'
              : '🚗';
        lines.push(
          `${badge} ${escapeHtml(item.product.name)} ×${item.quantity} — ₹${item.lineTotalInr}`
        );
      }

      lines.push('', `🧾 <b>Batch Item Total:</b> ₹${event.batchItemTotalInr}`);
      if (typeof event.payableTotalInr === 'number') {
        lines.push(`💳 <b>Checkout Payable Total:</b> ₹${event.payableTotalInr}`);
      }
      lines.push(`🛡️ <b>Remaining Daily Guardrail:</b> ₹${event.remainingDailyBudgetInr}`);

      if (typeof event.preExistingCartCount === 'number' && event.preExistingCartCount > 0) {
        lines.push(
          '',
          `⚠️ <b>Pre-existing cart items detected:</b> ${event.preExistingCartCount} item(s) were already in your Blinkit cart — review carefully before paying.`
        );
      }

      if (event.fallbackNotice) {
        lines.push('', `⚠️ <b>Clean Cart Fallback:</b> ${escapeHtml(event.fallbackNotice)}`);
      }

      if (event.details) {
        lines.push('', escapeHtml(event.details));
      }

      if (event.kind === 'CART_READY') {
        lines.push(
          '',
          '<i>Bot is paused across all Locations so your cart stays intact. After paying (or clearing the cart), send /resume to start a fresh Cart Cycle.</i>'
        );
      }

      const firstUrl = event.items[0]?.product.url ?? 'https://blinkit.com/checkout';
      return {
        html: lines.join('\n'),
        button: { text: 'Open Blinkit ↗', url: firstUrl },
      };
    }

    case 'BOT_PAUSED': {
      const lines = [
        '⚠️ <b>BOT PAUSED — Manual Action Required</b>',
        event.locationName ? `📍 <b>Location:</b> ${escapeHtml(event.locationName)}` : null,
        event.challengeKind ? `🛑 <b>Type:</b> ${escapeHtml(event.challengeKind)}` : null,
        `📝 ${escapeHtml(event.reason)}`,
        '',
        '<i>Resolve this in the browser, then send /resume on Telegram.</i>',
      ].filter((line): line is string => line !== null);

      return { html: lines.join('\n') };
    }

    case 'NOTICE': {
      return {
        html: `ℹ️ <b>${escapeHtml(event.title)}</b>\n${escapeHtml(event.message)}`,
      };
    }
  }
}

export interface TelegramNotifierOptions {
  botToken: string;
  chatId: string;
  includeProductImage: boolean;
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class TelegramNotifier implements Notifier {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly includeProductImage: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(options: TelegramNotifierOptions) {
    this.botToken = options.botToken;
    this.chatId = options.chatId;
    this.includeProductImage = options.includeProductImage;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
  }

  private apiUrl(method: string): string {
    return `https://api.telegram.org/bot${this.botToken}/${method}`;
  }

  private async postJson(
    method: string,
    payload: Record<string, unknown>,
    maxAttempts = 3
  ): Promise<boolean> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await this.fetchImpl(this.apiUrl(method), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15_000),
        });

        if (response.ok) {
          return true;
        }

        const text = await response.text().catch(() => '');
        if (response.status === 429 && attempt < maxAttempts) {
          let retryAfterSec = attempt * 2;
          try {
            const parsed = JSON.parse(text) as {
              parameters?: { retry_after?: number };
            };
            if (parsed.parameters?.retry_after) {
              retryAfterSec = Math.min(30, parsed.parameters.retry_after);
            }
          } catch {
            // ignore JSON parse failure
          }
          await this.sleepImpl(retryAfterSec * 1000);
          continue;
        }

        if (response.status >= 500 && attempt < maxAttempts) {
          await this.sleepImpl(attempt * 1500);
          continue;
        }

        logger.warn(`Telegram ${method} failed`, {
          status: response.status,
          body: text.slice(0, 250),
        });
        return false;
      } catch (err) {
        if (attempt < maxAttempts) {
          await this.sleepImpl(attempt * 1500);
          continue;
        }
        logger.warn(`Telegram ${method} network error`, {
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }
    return false;
  }

  async sendRawHtml(
    html: string,
    button?: { text: string; url: string }
  ): Promise<void> {
    const payload: Record<string, unknown> = {
      chat_id: this.chatId,
      text: html,
      parse_mode: 'HTML',
      disable_web_page_preview: false,
    };
    if (button) {
      payload.reply_markup = {
        inline_keyboard: [[{ text: button.text, url: button.url }]],
      };
    }

    const ok = await this.postJson('sendMessage', payload);
    if (!ok) {
      throw new Error('Failed to send Telegram message');
    }
  }

  async notify(event: AlertEvent): Promise<void> {
    const formatted = formatAlertEvent(event);
    const replyMarkup = formatted.button
      ? {
          inline_keyboard: [[{ text: formatted.button.text, url: formatted.button.url }]],
        }
      : undefined;

    if (
      this.includeProductImage &&
      formatted.imageUrl &&
      formatted.html.length <= 1024
    ) {
      const photoOk = await this.postJson(
        'sendPhoto',
        {
          chat_id: this.chatId,
          photo: formatted.imageUrl,
          caption: formatted.html,
          parse_mode: 'HTML',
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        },
        2
      );
      if (photoOk) return;
      logger.debug('Telegram sendPhoto failed; falling back to sendMessage');
    }

    await this.sendRawHtml(formatted.html, formatted.button);
  }
}
