import { describe, expect, it } from 'vitest';
import { configSchema, type AppConfig } from '../src/config/schema.js';
import { classifyProduct } from '../src/filter/classifier.js';
import {
  evaluateCleanCartCheckout,
  selectCartBatch,
} from '../src/blinkit/cartPolicy.js';
import type {
  CartCycleState,
  CartedItemSummary,
  DailyGuardrailState,
  LocationConfig,
  Product,
} from '../src/types.js';

function makeConfig(overrides?: Partial<AppConfig['autoCart']>): AppConfig {
  return configSchema.parse({
    polling: {},
    search: {
      queries: ['hot wheels'],
      pinnedListings: [
        {
          label: 'Pinned FastBuy Grail',
          url: 'https://blinkit.com/prn/pinned-fastbuy/prid/999',
          priority: 'GRAIL',
          maxPriceInr: 599,
          maxQty: 1,
          fastBuy: true,
          enabled: true,
        },
      ],
    },
    filter: {
      grailKeywords: ['ferrari', 'f40'],
      wishlistKeywords: ['porsche', 'supra', 'skyline'],
    },
    notifications: { minPriority: 'STANDARD' },
    autoCart: {
      enabled: true,
      dryRun: false,
      minPriority: 'WISHLIST',
      maxQtyPerItem: 1,
      maxItemsPerCart: 3,
      maxCartBudgetInr: 1200,
      maxSpendPerDayInr: 2400,
      ...overrides,
    },
  });
}

const emptyCycle: CartCycleState = {
  cycleId: 'cycle-1',
  cartedKeys: [],
  itemCount: 0,
  spendInr: 0,
  lockedAtCheckout: false,
};

const emptyDaily: DailyGuardrailState = {
  dateIst: '2026-12-25',
  spendInr: 0,
  ordersPlaced: 0,
};

const homeLoc: LocationConfig = {
  name: 'Home',
  addressMatch: 'Home',
  searchQuery: '',
  enabled: true,
  autoCart: true,
};

const officeLoc: LocationConfig = {
  name: 'Office',
  addressMatch: 'Work',
  searchQuery: '',
  enabled: true,
  autoCart: false,
};

function makeProduct(id: string, name: string, priceInr: number): Product {
  return {
    id,
    name,
    priceInr,
    inStock: true,
    url: `https://blinkit.com/prn/item/prid/${id}`,
    source: 'network',
  };
}

describe('selectCartBatch — Location hard gate, Cart Threshold, priority sorting & caps', () => {
  it('enforces location.autoCart: false as a hard gate even for a fastBuy Pinned Listing', () => {
    const cfg = makeConfig();
    const pinnedFastBuy = makeProduct('999', 'Hot Wheels Ferrari F40', 179);
    const drops = [{ product: pinnedFastBuy, classification: classifyProduct(pinnedFastBuy, cfg) }];

    const atOffice = selectCartBatch({
      location: officeLoc,
      drops,
      config: cfg,
      activeCartCycle: emptyCycle,
      dailyGuardrail: emptyDaily,
    });
    expect(atOffice.selected).toHaveLength(0);
    expect(atOffice.skippedReasons[0]?.reason).toContain('autoCart disabled');

    const atHome = selectCartBatch({
      location: homeLoc,
      drops,
      config: cfg,
      activeCartCycle: emptyCycle,
      dailyGuardrail: emptyDaily,
    });
    expect(atHome.selected).toHaveLength(1);
  });

  it('keeps Cart Threshold independent of Alert Threshold (STANDARD alerts never widen WISHLIST/GRAIL Cart Threshold)', () => {
    const cfg = makeConfig({ minPriority: 'GRAIL' });
    const wishlistCar = makeProduct('10', 'Hot Wheels Toyota Supra', 179);
    const standardCar = makeProduct('11', 'Hot Wheels Bone Shaker', 167);
    const grailCar = makeProduct('12', 'Hot Wheels Ferrari F40', 179);

    const drops = [standardCar, wishlistCar, grailCar].map((product) => ({
      product,
      classification: classifyProduct(product, cfg),
    }));

    const batch = selectCartBatch({
      location: homeLoc,
      drops,
      config: cfg,
      activeCartCycle: emptyCycle,
      dailyGuardrail: emptyDaily,
    });

    expect(batch.selected.map((c) => c.product.id)).toEqual(['12']);
  });

  it('sorts a multi-car case drop (Pinned Fast-Buy -> Grail -> Wishlist) so Grail is always carted ahead of Wishlist', () => {
    const cfg = makeConfig({ maxItemsPerCart: 3 });
    const skyline = makeProduct('1', 'Hot Wheels Nissan Skyline', 179);
    const supra = makeProduct('2', 'Hot Wheels Toyota Supra', 179);
    const porsche = makeProduct('3', 'Hot Wheels Porsche 911', 179);
    const ferrari = makeProduct('4', 'Hot Wheels Ferrari F40', 179);
    const pinnedFastBuy = makeProduct('999', 'Hot Wheels Pinned Grail', 549);

    // Raw Blinkit search order puts Wishlist cars first, Grail last
    const drops = [skyline, supra, porsche, ferrari, pinnedFastBuy].map((product) => ({
      product,
      classification: classifyProduct(product, cfg),
    }));

    const batch = selectCartBatch({
      location: homeLoc,
      drops,
      config: cfg,
      activeCartCycle: emptyCycle,
      dailyGuardrail: emptyDaily,
    });

    expect(batch.selected.map((c) => c.product.id)).toEqual(['999', '4', '1']);
  });

  it('skips an oversized Premium without blocking a fitting Mainline behind it', () => {
    const cfg = makeConfig({ maxCartBudgetInr: 400, maxItemsPerCart: 3 });
    const premiumGrail = makeProduct('100', 'Hot Wheels Car Culture Ferrari F40', 549);
    const mainlineWishlist = makeProduct('101', 'Hot Wheels Toyota Supra', 179);

    const drops = [premiumGrail, mainlineWishlist].map((product) => ({
      product,
      classification: classifyProduct(product, cfg),
    }));

    const batch = selectCartBatch({
      location: homeLoc,
      drops,
      config: cfg,
      activeCartCycle: emptyCycle,
      dailyGuardrail: emptyDaily,
    });

    expect(batch.selected.map((c) => c.product.id)).toEqual(['101']);
  });
});

describe('evaluateCleanCartCheckout — fail-closed Clean Cart & Payable Total Verification', () => {
  const cfg = makeConfig();
  const fastBuyProduct = makeProduct('999', 'Hot Wheels Ferrari F40', 179);
  const fastBuySummary: CartedItemSummary = {
    product: fastBuyProduct,
    classification: classifyProduct(fastBuyProduct, cfg),
    quantity: 1,
    unitPriceInr: 179,
    lineTotalInr: 179,
  };

  const normalWishlistProduct = makeProduct('200', 'Hot Wheels Toyota Supra', 179);
  const normalSummary: CartedItemSummary = {
    product: normalWishlistProduct,
    classification: classifyProduct(normalWishlistProduct, cfg),
    quantity: 1,
    unitPriceInr: 179,
    lineTotalInr: 179,
  };

  it('allows COD auto-place only when cart started empty, item counts match, all items are fastBuy, and payableTotal <= batchTotal + maxCheckoutFeesInr', () => {
    const res = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary],
      initialCartItemCount: 0,
      finalCheckoutItemCount: 1,
      payableTotalInr: 224, // ₹179 item + ₹45 handling/small-cart fee <= ₹279
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 179,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(res.allowCodAutoPlace).toBe(true);
  });

  it('blocks COD auto-place when household groceries are already in the cart (dirty cart)', () => {
    const res = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary],
      initialCartItemCount: 11,
      finalCheckoutItemCount: 12,
      payableTotalInr: 2579,
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 179,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(res.allowCodAutoPlace).toBe(false);
    expect(res.reason).toContain('11 pre-existing item(s)');
  });

  it('blocks COD auto-place when checkout fees/surge exceed maxCheckoutFeesInr', () => {
    const res = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary],
      initialCartItemCount: 0,
      finalCheckoutItemCount: 1,
      payableTotalInr: 309, // ₹179 + ₹130 surge fee > ₹279
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 179,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(res.allowCodAutoPlace).toBe(false);
    expect(res.reason).toContain('exceeds');
  });

  it('fails closed when checkout total or pre-add cart count cannot be parsed', () => {
    const nullTotal = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary],
      initialCartItemCount: 0,
      finalCheckoutItemCount: 1,
      payableTotalInr: null,
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 179,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(nullTotal.allowCodAutoPlace).toBe(false);

    const nullInitial = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary],
      initialCartItemCount: null,
      finalCheckoutItemCount: 1,
      payableTotalInr: 210,
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 179,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(nullInitial.allowCodAutoPlace).toBe(false);
  });

  it('never auto-places COD if the Cart Cycle contains any non-Fast-Buy item', () => {
    const mixed = evaluateCleanCartCheckout({
      fastBuyEnabled: true,
      paymentMode: 'cod_auto_place',
      items: [fastBuySummary, normalSummary],
      initialCartItemCount: 0,
      finalCheckoutItemCount: 2,
      payableTotalInr: 398,
      maxCheckoutFeesInr: 100,
      dailySpendSoFarInr: 358,
      maxSpendPerDayInr: 2400,
      dailyOrdersPlaced: 0,
      maxOrdersPerDay: 2,
    });
    expect(mixed.allowCodAutoPlace).toBe(false);
    expect(mixed.reason).toContain('non-Fast-Buy');
  });
});
