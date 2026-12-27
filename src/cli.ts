import dns from 'node:dns';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

// Prefer IPv4 first to avoid slow IPv6 DNS timeouts on Android/Termux Wi-Fi networks
dns.setDefaultResultOrder('ipv4first');
import { loadConfig, loadEnv } from './config/load.js';
import type { WatchPriority } from './types.js';
import { openBrowserSession } from './browser/session.js';
import { detectChallenge } from './browser/challengeDetector.js';
import { classifyProduct } from './filter/classifier.js';
import { switchToLocation } from './blinkit/location.js';
import { scrapeLocation } from './blinkit/scraper.js';
import { TelegramNotifier } from './notify/telegram.js';
import { CallMeBotClient } from './notify/callmebot.js';
import { runMonitor } from './monitor/runner.js';
import { logger } from './utils/logger.js';

async function runSetup(args: string[]): Promise<void> {
  const cliOtp = args.includes('--cli-otp');
  const config = loadConfig();

  const session = await openBrowserSession({
    browserConfig: config.browser,
    headless: cliOtp,
  });

  const rl = readline.createInterface({ input, output });
  try {
    await session.page.goto('https://blinkit.com/', { waitUntil: 'domcontentloaded' });
    await session.page.waitForTimeout(2000);

    if (!cliOtp) {
      console.log('\n==============================================================');
      console.log(' BlinkitBot OS-Native Setup (Headed Browser)');
      console.log('==============================================================');
      console.log('1. Log into your Blinkit account (Phone + OTP) in the browser.');
      console.log('2. Select and verify your saved delivery Locations.');
      console.log('3. Keep this profile local to this OS (never copy across OSes).');
      console.log('==============================================================\n');
      await rl.question('Press ENTER once you are logged in and ready to save the profile...');
      console.log('Profile saved cleanly.');
      return;
    }

    // Headless terminal OTP helper for SSH / Termux without X11
    console.log('\nBlinkitBot OS-Native CLI OTP Setup (Headless)');
    const challenge = await detectChallenge(session.page);
    if (challenge.blocked && challenge.kind === 'CAPTCHA') {
      console.error(
        'Blinkit presented a CAPTCHA / verification challenge. Headless --cli-otp cannot solve challenges — please use Termux:X11 or VNC with `npm run setup`.'
      );
      process.exitCode = 1;
      return;
    }

    const loginBtn = session.page
      .locator('button, div[role="button"]')
      .filter({ hasText: /^login$/i })
      .first();
    if (await loginBtn.isVisible().catch(() => false)) {
      await loginBtn.click();
      await session.page.waitForTimeout(1500);
    }

    const phoneInput = session.page
      .locator('input[type="tel"], input[placeholder*="mobile" i], input[placeholder*="phone" i]')
      .first();
    if (!(await phoneInput.isVisible().catch(() => false))) {
      console.log('Login prompt not visible — this profile may already be logged in.');
      return;
    }

    const phone = (await rl.question('Enter 10-digit Blinkit phone number: ')).trim();
    await phoneInput.fill(phone);
    const continueBtn = session.page
      .locator('button, div[role="button"]')
      .filter({ hasText: /continue|send otp|next/i })
      .first();
    if (await continueBtn.isVisible().catch(() => false)) {
      await continueBtn.click();
      await session.page.waitForTimeout(2000);
    }

    const postPhoneChallenge = await detectChallenge(session.page);
    if (postPhoneChallenge.blocked && postPhoneChallenge.kind === 'CAPTCHA') {
      console.error(
        'CAPTCHA appeared after entering phone number. Please run `npm run setup` via Termux:X11 or VNC to authenticate.'
      );
      process.exitCode = 1;
      return;
    }

    const otp = (await rl.question('Enter SMS OTP received from Blinkit: ')).trim();
    const otpInputs = session.page.locator('input[type="tel"], input[inputmode="numeric"]');
    const count = await otpInputs.count();
    if (count >= 4) {
      for (let i = 0; i < Math.min(otp.length, count); i++) {
        await otpInputs.nth(i).fill(otp[i]!);
      }
    } else if (count === 1) {
      await otpInputs.first().fill(otp);
    }

    await session.page.waitForTimeout(3000);
    console.log('OTP submitted. Run `npm run inspect` to verify your OS-native Blinkit session.');
  } finally {
    rl.close();
    await session.close();
  }
}

async function runInspect(): Promise<void> {
  const config = loadConfig();
  const session = await openBrowserSession({
    browserConfig: config.browser,
    headless: config.polling.headless,
  });

  try {
    const locations =
      config.locations.filter((l) => l.enabled).length > 0
        ? config.locations.filter((l) => l.enabled)
        : [
            {
              name: 'Default',
              addressMatch: '',
              searchQuery: '',
              enabled: true,
              autoCart: true,
            },
          ];

    for (const loc of locations) {
      console.log(`\n=== Inspecting Location: ${loc.name} ===`);
      if (config.locations.filter((l) => l.enabled).length > 1 || loc.verifyText) {
        const sw = await switchToLocation(session.page, loc);
        console.log(`Switch status: ${sw.switched ? 'OK' : 'FAILED'} (${sw.observedHeaderText ?? 'n/a'})`);
        if (!sw.switched) {
          console.log(`Reason: ${sw.reason}`);
          continue;
        }
      }

      const res = await scrapeLocation(session.page, config, {
        saveDebugSnapshot: true,
        locationName: loc.name,
      });

      if (res.challenge.blocked) {
        console.error(`BLOCKED (${res.challenge.kind}): ${res.challenge.details}`);
        continue;
      }

      console.log(
        `Found ${res.products.length} product(s) (searchFailedOrEmpty=${res.searchScrapeFailedOrEmpty}):`
      );
      for (const product of res.products) {
        const c = classifyProduct(product, config);
        const stockLabel = product.inStock ? 'IN_STOCK' : 'OOS';
        const matchLabel = c.matched ? 'MATCH' : 'SKIP ';
        console.log(
          `  [${matchLabel}] [${stockLabel}] [${c.productLine} x ${c.priority}] ₹${product.priceInr} — ${product.name} (${c.reason})`
        );
      }
    }
  } finally {
    await session.close();
  }
}

async function runTestNotify(args: string[]): Promise<void> {
  const testCall = args.includes('--call');
  const config = loadConfig();
  const env = loadEnv({ requireTelegram: true });

  const notifier = new TelegramNotifier({
    botToken: env.telegramBotToken,
    chatId: env.telegramChatId,
    includeProductImage: config.notifications.includeProductImage,
  });

  await notifier.notify({
    kind: 'NOTICE',
    title: 'BlinkitBot Test Notification',
    message: 'Telegram Bot credentials are verified and ready for Hot Wheels Stock Drops!',
  });
  console.log('✅ Telegram test notification sent.');

  if (testCall) {
    if (!env.callMeBotUser) {
      console.error(
        '❌ CALLMEBOT_TELEGRAM_USER is not set in .env. Message @CallMeBot_API with /start and set CALLMEBOT_TELEGRAM_USER=@yourhandle.'
      );
      process.exitCode = 1;
      return;
    }
    const callClient = new CallMeBotClient({
      user: env.callMeBotUser,
      lang: config.notifications.grailCall.lang,
      repeat: config.notifications.grailCall.repeat,
    });
    const res = await callClient.placeCall(
      'Test Grail voice call from BlinkitBot! Your Telegram voice alerts are working.'
    );
    if (res.ok) {
      console.log(`✅ CallMeBot Telegram voice call initiated.${res.details ? ` (${res.details})` : ''}`);
    } else {
      console.error(`❌ CallMeBot voice call failed: ${res.error}`);
      process.exitCode = 1;
    }
  }
}

async function runStart(args: string[]): Promise<void> {
  const config = loadConfig();
  const env = loadEnv({ requireTelegram: true });

  let alertMinPriorityOverride: WatchPriority | undefined;
  if (args.includes('--grail-only')) alertMinPriorityOverride = 'GRAIL';
  else if (args.includes('--wishlist-only')) alertMinPriorityOverride = 'WISHLIST';
  else if (args.includes('--all')) alertMinPriorityOverride = 'STANDARD';

  await runMonitor(config, env, {
    once: args.includes('--once'),
    dryRun: args.includes('--dry-run'),
    alertsOnly: args.includes('--alerts-only'),
    alertMinPriorityOverride,
  });
}

function printUsage(): void {
  console.log(`
BlinkitBot — Hot Wheels Monitor & Auto-Cart

Usage:
  npm run setup [-- --cli-otp]
  npm run inspect
  npm run test-notify [-- --call]
  npm run start -- [--once] [--dry-run] [--alerts-only] [--wishlist-only | --grail-only | --all]

Note: --wishlist-only, --grail-only, and --all override Alert Threshold ONLY (never Cart Threshold).
`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  try {
    switch (command) {
      case 'setup':
        await runSetup(rest);
        break;
      case 'inspect':
        await runInspect();
        break;
      case 'test-notify':
        await runTestNotify(rest);
        break;
      case 'start':
        await runStart(rest);
        break;
      default:
        printUsage();
        if (command) process.exitCode = 1;
    }
  } catch (err) {
    logger.error('Command failed', {
      command,
      error: err instanceof Error ? err.message : String(err),
    });
    process.exitCode = 1;
  }
}

void main();
