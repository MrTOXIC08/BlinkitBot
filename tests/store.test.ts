import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { configSchema } from '../src/config/schema.js';
import { classifyProduct } from '../src/filter/classifier.js';
import { getIstDateString, StateStore } from '../src/state/store.js';
import type { Product } from '../src/types.js';

const tempDirs: string[] = [];

function createTempStatePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blinkitbot-store-'));
  tempDirs.push(dir);
  return path.join(dir, 'state.json');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const cfg = configSchema.parse({
  polling: {},
  search: { queries: ['hot wheels'], pinnedListings: [] },
  filter: {
    grailKeywords: ['ferrari'],
    wishlistKeywords: ['supra', 'skyline'],
  },
  notifications: {},
  autoCart: {},
});

function makeObserved(id: string, name: string, priceInr: number, inStock: boolean) {
  const product: Product = {
    id,
    name,
    priceInr,
    inStock,
    url: `https://blinkit.com/prn/item/prid/${id}`,
    source: 'network',
  };
  return { product, classification: classifyProduct(product, cfg) };
}

describe('StateStore — Baseline, Anti-Flap OOS, Cart Cycle, IST Daily Guardrail & Health', () => {
  it('records a silent Baseline on first scrape per Location and detects genuine Stock Drops from poll #2', () => {
    const statePath = createTempStatePath();
    const store = new StateStore(statePath);

    // Poll #1 at Home: 2 cars already sitting on shelf -> Baseline, ZERO Stock Drops!
    const poll1 = store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [
        makeObserved('1', 'Hot Wheels Ferrari F40', 179, true),
        makeObserved('2', 'Hot Wheels Bone Shaker', 167, true),
      ],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 30,
    });
    expect(poll1.isBaseline).toBe(true);
    expect(poll1.baselineInStock).toHaveLength(2);
    expect(poll1.stockDrops).toHaveLength(0);

    // Poll #1 at Office: completely empty shelf -> still establishes Baseline!
    const officePoll1 = store.reconcileLocationScrape({
      locationName: 'Office',
      observed: [],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 30,
    });
    expect(officePoll1.isBaseline).toBe(true);
    expect(store.isLocationBaselined('Office')).toBe(true);

    // Poll #2 at Home: new SKU #3 arrives -> genuine Stock Drop!
    const poll2 = store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [
        makeObserved('1', 'Hot Wheels Ferrari F40', 179, true),
        makeObserved('2', 'Hot Wheels Bone Shaker', 167, true),
        makeObserved('3', 'Hot Wheels Toyota Supra', 179, true),
      ],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 30,
    });
    expect(poll2.isBaseline).toBe(false);
    expect(poll2.stockDrops.map((d) => d.product.id)).toEqual(['3']);
    // Existing baseline items must NOT fire immediate Poll #2 reminders even with renotifyCooldownMinutes > 0
    expect(poll2.reminders).toHaveLength(0);

    // Poll #2 at Office: car #1 drops at Office independently of Home!
    const officePoll2 = store.reconcileLocationScrape({
      locationName: 'Office',
      observed: [makeObserved('1', 'Hot Wheels Ferrari F40', 179, true)],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 30,
    });
    expect(officePoll2.stockDrops.map((d) => d.product.id)).toEqual(['1']);
  });

  it('implements anti-flap OOS (ignores empty scrapes, requires 2 consecutive misses, honors explicit OOS immediately)', () => {
    const statePath = createTempStatePath();
    const store = new StateStore(statePath);

    // Baseline with car #1 and car #2 in stock
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [
        makeObserved('1', 'Hot Wheels Ferrari F40', 179, true),
        makeObserved('2', 'Hot Wheels Toyota Supra', 179, true),
      ],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });

    // Flaky empty scrape -> must NOT increment missedScrapes or flip OOS
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [],
      searchScrapeFailedOrEmpty: true,
      renotifyCooldownMinutes: 0,
    });
    expect(store.getTrackedItem('Home', '1')?.lastStatus).toBe('IN_STOCK');
    expect(store.getTrackedItem('Home', '1')?.missedScrapes).toBe(0);

    // 1 non-empty scrape missing car #1 (only car #2 present) -> missedScrapes = 1, still IN_STOCK!
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [makeObserved('2', 'Hot Wheels Toyota Supra', 179, true)],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(store.getTrackedItem('Home', '1')?.lastStatus).toBe('IN_STOCK');
    expect(store.getTrackedItem('Home', '1')?.missedScrapes).toBe(1);

    // Car #1 reappears on next poll -> ZERO phantom Stock Drop!
    const reappear = store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [
        makeObserved('1', 'Hot Wheels Ferrari F40', 179, true),
        makeObserved('2', 'Hot Wheels Toyota Supra', 179, true),
      ],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(reappear.stockDrops).toHaveLength(0);
    expect(store.getTrackedItem('Home', '1')?.missedScrapes).toBe(0);

    // Explicit inStock: false flips car #2 to OUT_OF_STOCK immediately
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [
        makeObserved('1', 'Hot Wheels Ferrari F40', 179, true),
        makeObserved('2', 'Hot Wheels Toyota Supra', 179, false),
      ],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(store.getTrackedItem('Home', '2')?.lastStatus).toBe('OUT_OF_STOCK');

    // Car #1 absent for 2 consecutive non-empty scrapes -> flips to OUT_OF_STOCK
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [makeObserved('2', 'Hot Wheels Toyota Supra', 179, false)],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(store.getTrackedItem('Home', '1')?.lastStatus).toBe('IN_STOCK');
    store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [makeObserved('2', 'Hot Wheels Toyota Supra', 179, false)],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(store.getTrackedItem('Home', '1')?.lastStatus).toBe('OUT_OF_STOCK');

    // Car #1 returning now is a genuine Stock Drop!
    const realRestock = store.reconcileLocationScrape({
      locationName: 'Home',
      observed: [makeObserved('1', 'Hot Wheels Ferrari F40', 179, true)],
      searchScrapeFailedOrEmpty: false,
      renotifyCooldownMinutes: 0,
    });
    expect(realRestock.stockDrops.map((d) => d.product.id)).toEqual(['1']);
  });

  it('persists RuntimeOverrides, Cart Cycle lock, and IST Daily Guardrail across restarts and IST midnight rollover', () => {
    const statePath = createTempStatePath();
    const beforeMidnightIst = new Date('2026-12-25T18:25:00.000Z'); // 23:55 IST on Dec 25
    const afterMidnightIst = new Date('2026-12-25T18:35:00.000Z');  // 00:05 IST on Dec 26

    expect(getIstDateString(beforeMidnightIst)).toBe('2026-12-25');
    expect(getIstDateString(afterMidnightIst)).toBe('2026-12-26');

    const store = new StateStore(statePath, beforeMidnightIst);
    store.setAlertMinPriority('WISHLIST');
    store.recordCartedItem({
      locationName: 'Home',
      productId: '1',
      quantity: 1,
      lineTotalInr: 179,
      now: beforeMidnightIst,
    });
    store.lockCartCycleAtCheckout('Home', true);

    // Reload from disk (simulating crash/restart on 24/7 host)
    const reloaded = new StateStore(statePath, beforeMidnightIst);
    expect(reloaded.getEffectiveAlertMinPriority('STANDARD')).toBe('WISHLIST');
    expect(reloaded.getRuntimeOverrides().paused).toBe(true);
    expect(reloaded.getActiveCartCycle().lockedAtCheckout).toBe(true);
    expect(reloaded.getActiveCartCycle().spendInr).toBe(179);
    expect(reloaded.getDailyGuardrail(beforeMidnightIst).spendInr).toBe(179);

    // /resume starts a fresh Cart Cycle while preserving Daily Guardrail
    const resumed = reloaded.resumeAndStartFreshCartCycle();
    expect(resumed.wasLockedAtCheckout).toBe(true);
    expect(reloaded.getRuntimeOverrides().paused).toBe(false);
    expect(reloaded.getActiveCartCycle().itemCount).toBe(0);
    expect(reloaded.getActiveCartCycle().lockedAtCheckout).toBe(false);
    expect(reloaded.getDailyGuardrail(beforeMidnightIst).spendInr).toBe(179);

    // Crossing IST midnight resets Daily Guardrail cleanly
    expect(reloaded.getDailyGuardrail(afterMidnightIst).spendInr).toBe(0);
    expect(reloaded.getDailyGuardrail(afterMidnightIst).dateIst).toBe('2026-12-26');
  });

  it('tracks consecutive Location switch failures and triggers alert on 3rd failure', () => {
    const statePath = createTempStatePath();
    const store = new StateStore(statePath);

    expect(store.recordLocationSwitchFailure('Office').shouldAlert).toBe(false);
    expect(store.recordLocationSwitchFailure('Office').shouldAlert).toBe(false);
    const third = store.recordLocationSwitchFailure('Office');
    expect(third.consecutiveFailures).toBe(3);
    expect(third.shouldAlert).toBe(true);

    // Immediate 4th failure suppressed by cooldown
    expect(store.recordLocationSwitchFailure('Office').shouldAlert).toBe(false);

    // Verified switch resets failure count
    store.recordLocationSwitchSuccess('Office');
    expect(store.recordLocationSwitchFailure('Office').consecutiveFailures).toBe(1);
  });
});
