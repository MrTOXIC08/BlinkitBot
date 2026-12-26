import { logger } from '../utils/logger.js';

export const CALLMEBOT_ENDPOINT = 'https://api.callmebot.com/start.php';
export const CALLMEBOT_MAX_TEXT_LENGTH = 256;

export interface CallMeBotParams {
  user: string;
  text: string;
  lang: string;
  repeat: number;
}

export interface CallMeBotResult {
  ok: boolean;
  status?: number;
  details?: string;
  error?: string;
}

export function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isCallMeBotErrorBody(plainText: string): boolean {
  const lower = plainText.toLowerCase();
  return (
    /\berror\b/.test(lower) ||
    lower.includes('not authorized') ||
    lower.includes('not allowed') ||
    lower.includes('cannot call') ||
    lower.includes('privacy') ||
    lower.includes('invalid user') ||
    lower.includes('user not found') ||
    lower.includes('rate limit') ||
    lower.includes('too many') ||
    lower.includes('please authorize')
  );
}

export function truncateTtsText(text: string, maxLen = CALLMEBOT_MAX_TEXT_LENGTH): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

export function buildCallMeBotUrl(params: CallMeBotParams): string {
  const search = new URLSearchParams({
    user: params.user,
    text: truncateTtsText(params.text),
    lang: params.lang,
    rpt: String(Math.max(1, Math.min(5, params.repeat))),
  });
  return `${CALLMEBOT_ENDPOINT}?${search.toString()}`;
}

export function formatGrailCallText(params: {
  locationName: string;
  productName: string;
  priceInr: number;
}): string {
  return truncateTtsText(
    `Grail alert on Blinkit at ${params.locationName}! ${params.productName} is in stock for ${params.priceInr} rupees.`
  );
}

export class CallMeBotClient {
  private readonly user: string;
  private readonly lang: string;
  private readonly repeat: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    user: string;
    lang: string;
    repeat: number;
    fetchImpl?: typeof fetch;
  }) {
    this.user = options.user;
    this.lang = options.lang;
    this.repeat = options.repeat;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async placeCall(text: string): Promise<CallMeBotResult> {
    const url = buildCallMeBotUrl({
      user: this.user,
      text,
      lang: this.lang,
      repeat: this.repeat,
    });

    try {
      const response = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(20_000),
      });
      const rawBody = await response.text().catch(() => '');
      const plainBody = stripHtmlTags(rawBody).slice(0, 300);

      if (!response.ok) {
        logger.warn('CallMeBot request returned non-OK status', {
          status: response.status,
          body: plainBody,
        });
        return {
          ok: false,
          status: response.status,
          details: plainBody,
          error: plainBody || `HTTP ${response.status}`,
        };
      }

      if (plainBody && isCallMeBotErrorBody(plainBody)) {
        logger.warn('CallMeBot rejected call inside HTTP 200 response', {
          body: plainBody,
        });
        return {
          ok: false,
          status: response.status,
          details: plainBody,
          error: plainBody,
        };
      }

      logger.info('CallMeBot Telegram voice call initiated', {
        response: plainBody || '(empty response)',
      });
      return { ok: true, status: response.status, details: plainBody };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('CallMeBot Telegram voice call failed (non-fatal)', { error: message });
      return { ok: false, error: message };
    }
  }
}
