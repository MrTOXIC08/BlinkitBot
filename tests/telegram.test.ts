import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configSchema } from '../src/config/schema.js';
import { classifyProduct } from '../src/filter/classifier.js';
import { StateStore } from '../src/state/store.js';
import {
  escapeHtml,
  formatAlertEvent,
  TelegramNotifier,
} from '../src/notify/telegram.js';
import {
  buildCallMeBotUrl,
  CALLMEBOT_MAX_TEXT_LENGTH,
  CallMeBotClient,
  truncateTtsText,
} from '../src/notify/callmebot.js';
import { handleTelegramCommand } from '../src/notify/telegramCommands.js';

const tempDirs: string[] = [];

function createTempStore(): StateStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blinkitbot-tg-'));
  tempDirs.push(dir);
  return new StateStore(path.join(dir, 'state.json'));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('TelegramNotifier & HTML formatting', () => {
  it('escapes HTML entities safely and formats ProductLine x WatchPriority + Location tags', () => {
    expect(escapeHtml('Fast & Furious <GT>')).toBe('Fast &amp; Furious &lt;GT&gt;');

    const formatted = formatAlertEvent({
      kind: 'STOCK_DROP',
      locationName: 'Home & Terrace',
      product: {
        id: '101',
        name: 'Hot Wheels Fast & Furious <F40>',
        priceInr: 549,
        inStock: true,
        url: 'https://blinkit.com/prn/f40/prid/101',
        imageUrl: 'https://cdn.example.com/f40.jpg',
        source: 'network',
      },
      classification: {
        matched: true,
        productLine: 'PREMIUM',
        priority: 'GRAIL',
        matchedTerms: ['f40'],
        reason: 'Matched Grail',
      },
    });

    expect(formatted.html).toContain('GRAIL · PREMIUM');
    expect(formatted.html).toContain('Home &amp; Terrace');
    expect(formatted.html).toContain('Fast &amp; Furious &lt;F40&gt;');
    expect(formatted.button?.url).toBe('https://blinkit.com/prn/f40/prid/101');
  });

  it('includes dirty-cart warning and Clean Cart fallback notice on CART_READY alerts', () => {
    const formatted = formatAlertEvent({
      kind: 'CART_READY',
      locationName: 'Home',
      items: [
        {
          product: {
            id: '999',
            name: 'Hot Wheels Ferrari F40',
            priceInr: 179,
            inStock: true,
            url: 'https://blinkit.com/prn/f40/prid/999',
            source: 'pinned_url',
          },
          classification: {
            matched: true,
            productLine: 'MAINLINE',
            priority: 'GRAIL',
            matchedTerms: ['F40'],
            reason: 'Pinned',
          },
          quantity: 1,
          unitPriceInr: 179,
          lineTotalInr: 179,
        },
      ],
      batchItemTotalInr: 179,
      payableTotalInr: 2579,
      remainingDailyBudgetInr: 2221,
      preExistingCartCount: 11,
      fallbackNotice: 'Detected 11 pre-existing item(s) in Blinkit cart — aborting COD auto-place',
      details: 'Paused cleanly at payment',
    });

    expect(formatted.html).toContain('11 item(s) were already in your Blinkit cart');
    expect(formatted.html).toContain('Clean Cart Fallback');
    expect(formatted.html).toContain('/resume');
  });

  it('falls back from sendPhoto to sendMessage when photo upload fails and retries HTTP 429', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('sendPhoto')) {
        return new Response('Bad Request: wrong file identifier', { status: 400 });
      }
      if (calls.filter((u) => u.includes('sendMessage')).length === 1) {
        return new Response(JSON.stringify({ parameters: { retry_after: 1 } }), {
          status: 429,
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const notifier = new TelegramNotifier({
      botToken: 'TEST_TOKEN',
      chatId: '42',
      includeProductImage: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
      sleepImpl: async () => undefined,
    });

    await notifier.notify({
      kind: 'STOCK_DROP',
      locationName: 'Home',
      product: {
        id: '1',
        name: 'Hot Wheels Supra',
        priceInr: 179,
        inStock: true,
        url: 'https://blinkit.com/prn/supra/prid/1',
        imageUrl: 'https://cdn.example.com/broken.jpg',
        source: 'network',
      },
      classification: {
        matched: true,
        productLine: 'MAINLINE',
        priority: 'WISHLIST',
        matchedTerms: ['supra'],
        reason: 'Matched Wishlist',
      },
    });

    expect(calls.some((u) => u.includes('sendPhoto'))).toBe(true);
    expect(calls.filter((u) => u.includes('sendMessage'))).toHaveLength(2);
  });
});

describe('CallMeBotClient', () => {
  it('truncates TTS text to 256 chars and URL-encodes parameters properly', async () => {
    const longText = `Grail alert! ${'Ferrari F40 '.repeat(40)}`;
    const truncated = truncateTtsText(longText);
    expect(truncated.length).toBeLessThanOrEqual(CALLMEBOT_MAX_TEXT_LENGTH);

    const url = buildCallMeBotUrl({
      user: '@collector',
      text: longText,
      lang: 'en-GB-Standard-B',
      repeat: 2,
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://api.callmebot.com/start.php');
    expect(parsed.searchParams.get('user')).toBe('@collector');
    expect(parsed.searchParams.get('rpt')).toBe('2');
    expect((parsed.searchParams.get('text') ?? '').length).toBeLessThanOrEqual(256);

    const failingFetch = vi.fn(async () => new Response('Rate limited', { status: 429 }));
    const client = new CallMeBotClient({
      user: '@collector',
      lang: 'en-GB-Standard-B',
      repeat: 2,
      fetchImpl: failingFetch as unknown as typeof fetch,
    });

    const res = await client.placeCall('Grail alert');
    expect(res.ok).toBe(false);
    expect(res.status).toBe(429);

    // CallMeBot often returns HTTP 200 with an HTML error body when unauthorized or blocked by privacy settings
    const http200ErrorFetch = vi.fn(
      async () =>
        new Response('<p>ERROR: User not authorized. Please authorize @CallMeBot_txtbot first.</p>', {
          status: 200,
        })
    );
    const client2 = new CallMeBotClient({
      user: '@collector',
      lang: 'en-GB-Standard-B',
      repeat: 2,
      fetchImpl: http200ErrorFetch as unknown as typeof fetch,
    });
    const res2 = await client2.placeCall('Grail alert');
    expect(res2.ok).toBe(false);
    expect(res2.error).toContain('not authorized');
  });
});

describe('handleTelegramCommand — auth, Alert Threshold scoping, and persisted overrides', () => {
  const cfg = configSchema.parse({
    polling: {},
    search: { queries: ['hot wheels'], pinnedListings: [] },
    filter: {},
    notifications: { minPriority: 'STANDARD' },
    autoCart: { minPriority: 'WISHLIST' },
  });

  it('strictly ignores unauthorized chat IDs', () => {
    const store = createTempStore();
    const reply = handleTelegramCommand({
      chatId: '999999',
      authorizedChatId: '123456',
      text: '/pause',
      store,
      config: cfg,
    });
    expect(reply).toBeNull();
    expect(store.getRuntimeOverrides().paused).toBe(false);
  });

  it('scopes /wishlist, /grail, /all, and /reset strictly to Alert Threshold without touching Cart Threshold', () => {
    const store = createTempStore();

    const wReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/wishlist@my_bot',
      store,
      config: cfg,
    });
    expect(wReply).toContain('WISHLIST');
    expect(store.getEffectiveAlertMinPriority('STANDARD')).toBe('WISHLIST');
    expect(cfg.autoCart.minPriority).toBe('WISHLIST');

    handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/grail',
      store,
      config: cfg,
    });
    expect(store.getEffectiveAlertMinPriority('STANDARD')).toBe('GRAIL');

    const allReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/all',
      store,
      config: cfg,
    });
    expect(allReply).toContain('NOT widened');
    expect(store.getEffectiveAlertMinPriority('STANDARD')).toBe('STANDARD');
    expect(cfg.autoCart.minPriority).toBe('WISHLIST');

    handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/reset',
      store,
      config: cfg,
    });
    expect(store.getRuntimeOverrides().alertMinPriority).toBeUndefined();
  });

  it('handles /pause and /resume (starting a fresh Cart Cycle)', () => {
    const store = createTempStore();
    store.recordCartedItem({
      locationName: 'Home',
      productId: '1',
      quantity: 1,
      lineTotalInr: 179,
    });
    store.lockCartCycleAtCheckout('Home', true);

    const statusBefore = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/status',
      store,
      config: cfg,
    });
    expect(statusBefore).toContain('PAUSED');
    expect(statusBefore).toContain('LOCKED AT CHECKOUT');

    const resumeReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/resume',
      store,
      config: cfg,
    });
    expect(resumeReply).toContain('fresh Cart Cycle');
    expect(store.getRuntimeOverrides().paused).toBe(false);
    expect(store.getActiveCartCycle().lockedAtCheckout).toBe(false);
    expect(store.getActiveCartCycle().itemCount).toBe(0);
    expect(store.getDailyGuardrail().spendInr).toBe(179);
  });

  it('adds, lists, classifies as WISHLIST (not GRAIL), persists, and removes Telegram favorites via /addfav, /favs, /delfav', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blinkitbot-favs-'));
    tempDirs.push(dir);
    const statePath = path.join(dir, 'state.json');
    const store = new StateStore(statePath);

    // 1. Add a keyword favorite without Grail
    const addKwReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/addfav kei swap',
      store,
      config: cfg,
    });
    expect(addKwReply).toContain('No Grail Call');
    expect(addKwReply).toContain('kei swap');

    // 2. Add a Blinkit URL Pinned Listing with Fast-Buy COD & custom max price — still WISHLIST (not GRAIL)
    const addUrlReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/addfav https://blinkit.com/prn/hot-wheels-deora-too/prid/555999 fastbuy 199',
      store,
      config: cfg,
    });
    expect(addUrlReply).toContain('WISHLIST');
    expect(addUrlReply).toContain('Fast-Buy (COD eligible): <b>ON</b>');
    expect(addUrlReply).toContain('₹199');

    // 3. Verify persistence across restart & classification strictly as WISHLIST (never GRAIL)
    const reloaded = new StateStore(statePath);
    const effective = reloaded.getEffectiveConfig(cfg);

    const kwClass = classifyProduct(
      {
        id: '101',
        name: 'Hot Wheels Kei Swap Die Cast Car',
        priceInr: 179,
        inStock: true,
        url: 'https://blinkit.com/prn/kei-swap/prid/101',
        source: 'network',
      },
      effective
    );
    expect(kwClass.matched).toBe(true);
    expect(kwClass.priority).toBe('WISHLIST');

    const urlClass = classifyProduct(
      {
        id: '555999',
        name: 'Hot Wheels Deora Too Die Cast Car',
        priceInr: 179,
        inStock: true,
        url: 'https://blinkit.com/prn/hot-wheels-deora-too/prid/555999',
        source: 'pinned_url',
      },
      effective
    );
    expect(urlClass.matched).toBe(true);
    expect(urlClass.priority).toBe('WISHLIST');
    expect(urlClass.pinnedListing?.fastBuy).toBe(true);
    expect(urlClass.pinnedListing?.maxPriceInr).toBe(199);

    // 4. List & delete via /favs and /delfav
    const favsReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/favs',
      store: reloaded,
      config: cfg,
    });
    expect(favsReply).toContain('kei swap');
    expect(favsReply).toContain('Hot Wheels Deora Too');

    const del1 = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/delfav 1',
      store: reloaded,
      config: cfg,
    });
    expect(del1).toContain('Removed Wishlist keyword');
    expect(reloaded.getDynamicWishlistKeywords()).toHaveLength(0);

    const del2 = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/delfav 1',
      store: reloaded,
      config: cfg,
    });
    expect(del2).toContain('Removed Pinned Listing');
    expect(reloaded.getDynamicPinnedListings()).toHaveLength(0);

    // 5. Add Grail favorite with phone call via /addgrail and /addfav ... callme
    const addGrailReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/addgrail skyline r34',
      store: reloaded,
      config: cfg,
    });
    expect(addGrailReply).toContain('CallMeBot Phone Call ON');
    expect(addGrailReply).toContain('GRAIL');
    expect(addGrailReply).toContain('skyline r34');

    const addCallmeReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/addfav supra mk4 callme',
      store: reloaded,
      config: cfg,
    });
    expect(addCallmeReply).toContain('CallMeBot Phone Call ON');
    expect(addCallmeReply).toContain('GRAIL');
    expect(addCallmeReply).toContain('supra mk4');

    // Verify classification as GRAIL
    const grailEffective = reloaded.getEffectiveConfig(cfg);
    const skylineClass = classifyProduct(
      {
        id: '201',
        name: 'Hot Wheels Nissan Skyline R34 GT-R',
        priceInr: 179,
        inStock: true,
        url: 'https://blinkit.com/prn/skyline/prid/201',
        source: 'network',
      },
      grailEffective
    );
    expect(skylineClass.matched).toBe(true);
    expect(skylineClass.priority).toBe('GRAIL');

    const favsGrailReply = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/favs',
      store: reloaded,
      config: cfg,
    });
    expect(favsGrailReply).toContain('Phone Call ON');
    expect(favsGrailReply).toContain('skyline r34');
    expect(favsGrailReply).toContain('supra mk4');

    // Remove grail favorite
    const delGrail = handleTelegramCommand({
      chatId: '123456',
      authorizedChatId: '123456',
      text: '/delfav 1',
      store: reloaded,
      config: cfg,
    });
    expect(delGrail).toContain('Removed Grail keyword');
    expect(reloaded.getDynamicGrailKeywords()).toHaveLength(1);
  });
});
