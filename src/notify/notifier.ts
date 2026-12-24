import type { AlertEvent } from '../types.js';

export interface Notifier {
  notify(event: AlertEvent): Promise<void>;
  sendRawHtml?(html: string): Promise<void>;
}
