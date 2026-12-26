import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config/schema.js';
import {
  extractBlinkitProductId,
  normalizeBlinkitUrl,
  normalizeText,
} from '../filter/classifier.js';
import type {
  CartCycleState,
  ClassificationResult,
  DailyGuardrailState,
  PersistedState,
  PinnedListing,
  Product,
  RuntimeOverrides,
  TrackedItemState,
  WatchPriority,
} from '../types.js';

export function getIstDateString(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

export function makeItemKey(locationName: string, productId: string): string {
  return `${locationName}::${productId}`;
}

function createFreshCartCycle(): CartCycleState {
  return {
    cycleId: crypto.randomUUID(),
    cartedKeys: [],
    itemCount: 0,
    spendInr: 0,
    lockedAtCheckout: false,
  };
}

function createInitialState(now: Date = new Date()): PersistedState {
  return {
    version: 2,
    locationBaselines: {},
    items: {},
    runtimeOverrides: {
      paused: false,
    },
    dynamicWishlistKeywords: [],
    dynamicPinnedListings: [],
    activeCartCycle: createFreshCartCycle(),
    dailyGuardrail: {
      dateIst: getIstDateString(now),
      spendInr: 0,
      ordersPlaced: 0,
    },
    locationHealth: {},
    cartRotationNoticeSent: false,
  };
}

export interface ObservedClassifiedProduct {
  product: Product;
  classification: ClassificationResult;
}

export interface ReconcileScrapeInput {
  locationName: string;
  observed: ObservedClassifiedProduct[];
  /**
   * True when search scrape failed or returned 0 total raw products (before filtering),
   * meaning absence must NOT increment missedScrapes or flip items to OUT_OF_STOCK.
   */
  searchScrapeFailedOrEmpty: boolean;
  renotifyCooldownMinutes: number;
  now?: Date;
}

export interface ReconcileScrapeResult {
  isBaseline: boolean;
  baselineInStock: ObservedClassifiedProduct[];
  stockDrops: ObservedClassifiedProduct[];
  reminders: ObservedClassifiedProduct[];
}

export class StateStore {
  private readonly filePath: string;
  private state: PersistedState;

  constructor(filePath = path.resolve(process.cwd(), 'data/state.json'), now: Date = new Date()) {
    this.filePath = filePath;
    this.state = this.loadFromDisk(now);
    this.rolloverDailyGuardrailIfNeeded(now);
  }

  private loadFromDisk(now: Date): PersistedState {
    if (!fs.existsSync(this.filePath)) {
      return createInitialState(now);
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      const base = createInitialState(now);
      return {
        version: 2,
        locationBaselines: parsed.locationBaselines ?? base.locationBaselines,
        items: parsed.items ?? base.items,
        runtimeOverrides: {
          paused: parsed.runtimeOverrides?.paused ?? false,
          pauseReason: parsed.runtimeOverrides?.pauseReason,
          alertMinPriority: parsed.runtimeOverrides?.alertMinPriority,
        },
        dynamicWishlistKeywords: Array.isArray(parsed.dynamicWishlistKeywords)
          ? parsed.dynamicWishlistKeywords
          : [],
        dynamicPinnedListings: Array.isArray(parsed.dynamicPinnedListings)
          ? parsed.dynamicPinnedListings
          : [],
        activeCartCycle: parsed.activeCartCycle
          ? {
              ...createFreshCartCycle(),
              ...parsed.activeCartCycle,
            }
          : base.activeCartCycle,
        dailyGuardrail: parsed.dailyGuardrail
          ? {
              ...base.dailyGuardrail,
              ...parsed.dailyGuardrail,
            }
          : base.dailyGuardrail,
        locationHealth: parsed.locationHealth ?? {},
        cartRotationNoticeSent: parsed.cartRotationNoticeSent ?? false,
        lastGrailCallAt: parsed.lastGrailCallAt,
        telegramLastUpdateId: parsed.telegramLastUpdateId,
      };
    } catch {
      return createInitialState(now);
    }
  }

  save(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private rolloverDailyGuardrailIfNeeded(now: Date = new Date()): void {
    const todayIst = getIstDateString(now);
    if (this.state.dailyGuardrail.dateIst !== todayIst) {
      this.state.dailyGuardrail = {
        dateIst: todayIst,
        spendInr: 0,
        ordersPlaced: 0,
      };
    }
  }

  isLocationBaselined(locationName: string): boolean {
    return Boolean(this.state.locationBaselines[locationName]);
  }

  getRuntimeOverrides(): RuntimeOverrides {
    return { ...this.state.runtimeOverrides };
  }

  getEffectiveAlertMinPriority(configDefault: WatchPriority): WatchPriority {
    return this.state.runtimeOverrides.alertMinPriority ?? configDefault;
  }

  setPaused(paused: boolean, pauseReason?: string): void {
    this.state.runtimeOverrides.paused = paused;
    this.state.runtimeOverrides.pauseReason = paused ? pauseReason : undefined;
    this.save();
  }

  setAlertMinPriority(priority: WatchPriority | undefined): void {
    this.state.runtimeOverrides.alertMinPriority = priority;
    this.save();
  }

  getDynamicWishlistKeywords(): string[] {
    return [...this.state.dynamicWishlistKeywords];
  }

  getDynamicPinnedListings(): PinnedListing[] {
    return this.state.dynamicPinnedListings.map((entry) => ({ ...entry }));
  }

  addDynamicWishlistKeyword(rawKeyword: string): { added: boolean; normalized: string } {
    const normalized = normalizeText(rawKeyword);
    if (!normalized) {
      return { added: false, normalized: '' };
    }
    const exists = this.state.dynamicWishlistKeywords.some(
      (k) => normalizeText(k) === normalized
    );
    if (exists) {
      return { added: false, normalized };
    }
    this.state.dynamicWishlistKeywords.push(normalized);
    this.save();
    return { added: true, normalized };
  }

  addDynamicPinnedListing(entry: PinnedListing): { added: boolean; updated: boolean } {
    const targetPrid = extractBlinkitProductId(entry.url);
    const targetUrl = normalizeBlinkitUrl(entry.url);

    const existingIdx = this.state.dynamicPinnedListings.findIndex((item) => {
      const itemPrid = extractBlinkitProductId(item.url);
      if (targetPrid && itemPrid === targetPrid) return true;
      return normalizeBlinkitUrl(item.url) === targetUrl;
    });

    if (existingIdx >= 0) {
      this.state.dynamicPinnedListings[existingIdx] = { ...entry };
      this.save();
      return { added: false, updated: true };
    }

    this.state.dynamicPinnedListings.push({ ...entry });
    this.save();
    return { added: true, updated: false };
  }

  removeDynamicFavorite(selector: string): {
    removed: boolean;
    kind?: 'keyword' | 'pinned';
    label?: string;
  } {
    const trimmed = selector.trim();
    if (!trimmed) return { removed: false };

    // Support 1-based numeric index matching `/favs` output (keywords first, then pinned listings)
    if (/^\d+$/.test(trimmed)) {
      const idx = Number.parseInt(trimmed, 10) - 1;
      const kwCount = this.state.dynamicWishlistKeywords.length;
      if (idx >= 0 && idx < kwCount) {
        const [removed] = this.state.dynamicWishlistKeywords.splice(idx, 1);
        this.save();
        return { removed: true, kind: 'keyword', label: removed };
      }
      const pinIdx = idx - kwCount;
      if (pinIdx >= 0 && pinIdx < this.state.dynamicPinnedListings.length) {
        const [removed] = this.state.dynamicPinnedListings.splice(pinIdx, 1);
        this.save();
        return { removed: true, kind: 'pinned', label: removed?.label ?? removed?.url };
      }
      return { removed: false };
    }

    const norm = normalizeText(trimmed);
    const kwIdx = this.state.dynamicWishlistKeywords.findIndex(
      (k) => normalizeText(k) === norm
    );
    if (kwIdx >= 0) {
      const [removed] = this.state.dynamicWishlistKeywords.splice(kwIdx, 1);
      this.save();
      return { removed: true, kind: 'keyword', label: removed };
    }

    const targetPrid = extractBlinkitProductId(trimmed);
    const targetUrl = normalizeBlinkitUrl(trimmed);
    const pinIdx = this.state.dynamicPinnedListings.findIndex((item) => {
      const itemPrid = extractBlinkitProductId(item.url);
      if (targetPrid && itemPrid === targetPrid) return true;
      if (normalizeBlinkitUrl(item.url) === targetUrl) return true;
      return normalizeText(item.label) === norm;
    });

    if (pinIdx >= 0) {
      const [removed] = this.state.dynamicPinnedListings.splice(pinIdx, 1);
      this.save();
      return { removed: true, kind: 'pinned', label: removed?.label ?? removed?.url };
    }

    return { removed: false };
  }

  /**
   * Returns a non-mutating AppConfig view merging Telegram-added dynamic Wishlist
   * keywords and Wishlist Pinned Listings onto base config.json values.
   */
  getEffectiveConfig(baseConfig: AppConfig): AppConfig {
    if (
      this.state.dynamicWishlistKeywords.length === 0 &&
      this.state.dynamicPinnedListings.length === 0
    ) {
      return baseConfig;
    }

    const mergedKeywords = Array.from(
      new Set([...baseConfig.filter.wishlistKeywords, ...this.state.dynamicWishlistKeywords])
    );

    // Dynamic pinned listings take precedence on matching prid/url if also present in config
    const dynamicPinned = this.state.dynamicPinnedListings;
    const basePinnedFiltered = baseConfig.search.pinnedListings.filter((baseEntry) => {
      const basePrid = extractBlinkitProductId(baseEntry.url);
      const baseUrl = normalizeBlinkitUrl(baseEntry.url);
      return !dynamicPinned.some((dyn) => {
        const dynPrid = extractBlinkitProductId(dyn.url);
        return (basePrid && dynPrid === basePrid) || normalizeBlinkitUrl(dyn.url) === baseUrl;
      });
    });

    return {
      ...baseConfig,
      search: {
        ...baseConfig.search,
        pinnedListings: [...basePinnedFiltered, ...dynamicPinned],
      },
      filter: {
        ...baseConfig.filter,
        wishlistKeywords: mergedKeywords,
      },
    };
  }

  getActiveCartCycle(): CartCycleState {
    return {
      ...this.state.activeCartCycle,
      cartedKeys: [...this.state.activeCartCycle.cartedKeys],
    };
  }

  getDailyGuardrail(now: Date = new Date()): DailyGuardrailState {
    this.rolloverDailyGuardrailIfNeeded(now);
    return { ...this.state.dailyGuardrail };
  }

  recordCartedItem(params: {
    locationName: string;
    productId: string;
    quantity: number;
    lineTotalInr: number;
    now?: Date;
  }): void {
    const now = params.now ?? new Date();
    this.rolloverDailyGuardrailIfNeeded(now);
    const key = makeItemKey(params.locationName, params.productId);

    this.state.activeCartCycle.locationName = params.locationName;
    if (!this.state.activeCartCycle.cartedKeys.includes(key)) {
      this.state.activeCartCycle.cartedKeys.push(key);
    }
    this.state.activeCartCycle.itemCount += params.quantity;
    this.state.activeCartCycle.spendInr =
      Math.round((this.state.activeCartCycle.spendInr + params.lineTotalInr) * 100) / 100;

    this.state.dailyGuardrail.spendInr =
      Math.round((this.state.dailyGuardrail.spendInr + params.lineTotalInr) * 100) / 100;

    const tracked = this.state.items[key];
    if (tracked) {
      tracked.lastCartedAt = now.toISOString();
    }

    this.save();
  }

  lockCartCycleAtCheckout(locationName: string, pauseBot: boolean): void {
    this.state.activeCartCycle.locationName = locationName;
    this.state.activeCartCycle.lockedAtCheckout = true;
    if (pauseBot) {
      this.state.runtimeOverrides.paused = true;
      this.state.runtimeOverrides.pauseReason = `Cart Cycle locked at checkout (${locationName}) — send /resume after payment`;
    }
    this.save();
  }

  recordCodOrderPlaced(params: {
    actualPayableTotalInr: number;
    batchItemTotalInr: number;
    now?: Date;
  }): void {
    const now = params.now ?? new Date();
    this.rolloverDailyGuardrailIfNeeded(now);

    const feeDelta = Math.max(0, params.actualPayableTotalInr - params.batchItemTotalInr);
    this.state.dailyGuardrail.spendInr =
      Math.round((this.state.dailyGuardrail.spendInr + feeDelta) * 100) / 100;
    this.state.dailyGuardrail.ordersPlaced += 1;

    // Order is complete; start a clean Cart Cycle for future drops.
    this.state.activeCartCycle = createFreshCartCycle();
    this.save();
  }

  resumeAndStartFreshCartCycle(): { wasLockedAtCheckout: boolean } {
    const wasLockedAtCheckout = this.state.activeCartCycle.lockedAtCheckout;
    this.state.runtimeOverrides.paused = false;
    this.state.runtimeOverrides.pauseReason = undefined;
    this.state.activeCartCycle = createFreshCartCycle();
    this.save();
    return { wasLockedAtCheckout };
  }

  reconcileLocationScrape(input: ReconcileScrapeInput): ReconcileScrapeResult {
    const now = input.now ?? new Date();
    const nowIso = now.toISOString();
    const { locationName, observed, searchScrapeFailedOrEmpty, renotifyCooldownMinutes } = input;

    // First successful scrape for this Location establishes its silent Baseline.
    if (!this.isLocationBaselined(locationName)) {
      if (searchScrapeFailedOrEmpty && observed.length === 0) {
        return {
          isBaseline: false,
          baselineInStock: [],
          stockDrops: [],
          reminders: [],
        };
      }

      const baselineInStock: ObservedClassifiedProduct[] = [];
      for (const entry of observed) {
        const key = makeItemKey(locationName, entry.product.id);
        const status = entry.product.inStock ? 'IN_STOCK' : 'OUT_OF_STOCK';
        this.state.items[key] = {
          key,
          locationName,
          productId: entry.product.id,
          name: entry.product.name,
          priceInr: entry.product.priceInr,
          url: entry.product.url,
          lastStatus: status,
          missedScrapes: 0,
          lastSeenAt: nowIso,
          lastNotifiedAt: entry.product.inStock ? nowIso : undefined,
        };
        if (entry.product.inStock && entry.classification.matched) {
          baselineInStock.push(entry);
        }
      }

      this.state.locationBaselines[locationName] = nowIso;
      this.save();
      return {
        isBaseline: true,
        baselineInStock,
        stockDrops: [],
        reminders: [],
      };
    }

    const observedIds = new Set<string>();
    const stockDrops: ObservedClassifiedProduct[] = [];
    const reminders: ObservedClassifiedProduct[] = [];

    for (const entry of observed) {
      const { product, classification } = entry;
      observedIds.add(product.id);
      const key = makeItemKey(locationName, product.id);
      const prev = this.state.items[key];

      if (product.inStock) {
        const isGenuineDrop = !prev || prev.lastStatus === 'OUT_OF_STOCK';
        let isReminder = false;

        if (!isGenuineDrop && prev && renotifyCooldownMinutes > 0 && classification.matched) {
          const lastNotifiedMs = prev.lastNotifiedAt ? Date.parse(prev.lastNotifiedAt) : 0;
          const elapsedMs = now.getTime() - lastNotifiedMs;
          if (elapsedMs >= renotifyCooldownMinutes * 60_000) {
            isReminder = true;
          }
        }

        const updated: TrackedItemState = {
          key,
          locationName,
          productId: product.id,
          name: product.name,
          priceInr: product.priceInr,
          url: product.url,
          lastStatus: 'IN_STOCK',
          missedScrapes: 0,
          lastSeenAt: nowIso,
          lastNotifiedAt: prev?.lastNotifiedAt,
          lastCartedAt: prev?.lastCartedAt,
        };
        this.state.items[key] = updated;

        if (classification.matched) {
          if (isGenuineDrop) {
            stockDrops.push(entry);
          } else if (isReminder) {
            reminders.push(entry);
          }
        }
      } else {
        // Explicit inStock: false from Blinkit immediately marks OUT_OF_STOCK.
        this.state.items[key] = {
          key,
          locationName,
          productId: product.id,
          name: product.name,
          priceInr: product.priceInr,
          url: product.url,
          lastStatus: 'OUT_OF_STOCK',
          missedScrapes: 0,
          lastSeenAt: nowIso,
          lastNotifiedAt: prev?.lastNotifiedAt,
          lastCartedAt: prev?.lastCartedAt,
        };
      }
    }

    // Anti-flap OOS for search items absent from this poll:
    // Completely skip when search scrape failed or returned 0 products.
    if (!searchScrapeFailedOrEmpty) {
      for (const item of Object.values(this.state.items)) {
        if (item.locationName !== locationName) continue;
        if (observedIds.has(item.productId)) continue;
        if (item.lastStatus !== 'IN_STOCK') continue;

        item.missedScrapes += 1;
        if (item.missedScrapes >= 2) {
          item.lastStatus = 'OUT_OF_STOCK';
          item.missedScrapes = 0;
        }
      }
    }

    this.save();
    return {
      isBaseline: false,
      baselineInStock: [],
      stockDrops,
      reminders,
    };
  }

  markNotified(locationName: string, productId: string, now: Date = new Date()): void {
    const key = makeItemKey(locationName, productId);
    const item = this.state.items[key];
    if (item) {
      item.lastNotifiedAt = now.toISOString();
      this.save();
    }
  }

  canPlaceGrailCall(cooldownMinutes: number, now: Date = new Date()): boolean {
    if (!this.state.lastGrailCallAt) return true;
    const elapsedMs = now.getTime() - Date.parse(this.state.lastGrailCallAt);
    return elapsedMs >= cooldownMinutes * 60_000;
  }

  markGrailCallSent(now: Date = new Date()): void {
    this.state.lastGrailCallAt = now.toISOString();
    this.save();
  }

  recordLocationSwitchFailure(
    locationName: string,
    now: Date = new Date(),
    alertCooldownMinutes = 30
  ): { consecutiveFailures: number; shouldAlert: boolean } {
    const current = this.state.locationHealth[locationName] ?? {
      consecutiveSwitchFailures: 0,
    };
    current.consecutiveSwitchFailures += 1;

    let shouldAlert = false;
    if (current.consecutiveSwitchFailures >= 3) {
      const lastAlertMs = current.lastSwitchAlertAt
        ? Date.parse(current.lastSwitchAlertAt)
        : 0;
      if (now.getTime() - lastAlertMs >= alertCooldownMinutes * 60_000) {
        shouldAlert = true;
        current.lastSwitchAlertAt = now.toISOString();
      }
    }

    this.state.locationHealth[locationName] = current;
    this.save();
    return {
      consecutiveFailures: current.consecutiveSwitchFailures,
      shouldAlert,
    };
  }

  recordLocationSwitchSuccess(locationName: string): void {
    const current = this.state.locationHealth[locationName];
    if (current && current.consecutiveSwitchFailures > 0) {
      current.consecutiveSwitchFailures = 0;
      this.save();
    }
  }

  getCartRotationNoticeSent(): boolean {
    return this.state.cartRotationNoticeSent;
  }

  setCartRotationNoticeSent(sent: boolean): void {
    if (this.state.cartRotationNoticeSent !== sent) {
      this.state.cartRotationNoticeSent = sent;
      this.save();
    }
  }

  getTelegramLastUpdateId(): number | undefined {
    return this.state.telegramLastUpdateId;
  }

  setTelegramLastUpdateId(updateId: number): void {
    this.state.telegramLastUpdateId = updateId;
    this.save();
  }

  getTrackedItem(locationName: string, productId: string): TrackedItemState | undefined {
    return this.state.items[makeItemKey(locationName, productId)];
  }
}
