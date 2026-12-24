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
  error?: string;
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
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        logger.warn('CallMeBot request returned non-OK status', {
          status: response.status,
          body: body.slice(0, 200),
        });
        return {
          ok: false,
          status: response.status,
          error: `HTTP ${response.status}`,
        };
      }
      logger.info('CallMeBot Telegram voice call initiated');
      return { ok: true, status: response.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn('CallMeBot Telegram voice call failed (non-fatal)', { error: message });
      return { ok: false, error: message };
    }
  }
}
