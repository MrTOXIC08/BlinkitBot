import fs from 'node:fs';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { AppConfig } from '../config/schema.js';
import { logger } from '../utils/logger.js';

export interface BrowserSession {
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
}

export async function openBrowserSession(options: {
  browserConfig: AppConfig['browser'];
  headless: boolean;
}): Promise<BrowserSession> {
  const profileDir = path.resolve(process.cwd(), options.browserConfig.profileDir);
  fs.mkdirSync(profileDir, { recursive: true });

  const launchArgs = [
    '--disable-blink-features=AutomationControlled',
    '--disable-dev-shm-usage',
  ];

  // Needed in Docker containers or Termux proot-distro Ubuntu when running Chromium
  const needsNoSandbox =
    process.env.BLINKIT_NO_SANDBOX === '1' ||
    Boolean(options.browserConfig.executablePath) ||
    (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0);

  if (needsNoSandbox) {
    launchArgs.push('--no-sandbox', '--disable-setuid-sandbox');
  }

  logger.info('Launching persistent OS-native Chromium profile', {
    profileDir,
    headless: options.headless,
    executablePath: options.browserConfig.executablePath ?? 'playwright-bundled',
  });

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: options.headless,
    executablePath: options.browserConfig.executablePath ?? undefined,
    viewport: { width: 1366, height: 900 },
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    args: launchArgs,
  });

  const existingPages = context.pages();
  const page = existingPages[0] ?? (await context.newPage());
  page.setDefaultTimeout(20_000);

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await context.close().catch((err) => {
      logger.debug('Error closing browser context', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };

  return { context, page, close };
}
