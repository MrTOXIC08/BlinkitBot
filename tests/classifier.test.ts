import { describe, expect, it } from 'vitest';
import { configSchema, type AppConfig } from '../src/config/schema.js';
import { classifyProduct, extractBlinkitProductId } from '../src/filter/classifier.js';
import { meetsPriority, type Product } from '../src/types.js';

function makeConfig(overrides?: {
  includePremiums?: boolean;
  pinnedListings?: AppConfig['search']['pinnedListings'];
  wishlistKeywords?: string[];
  grailKeywords?: string[];
}): AppConfig {
  return configSchema.parse({
    polling: {},
    search: {
      queries: ['hot wheels'],
      pinnedListings: overrides?.pinnedListings ?? [],
    },
    filter: {
      includePremiums: overrides?.includePremiums ?? true,
      minPriceInr: 100,
      maxPriceInr: 599,
      premiumPriceThresholdInr: 250,
      grailKeywords: overrides?.grailKeywords ?? ['ferrari', 'sth', 'f40', 'gt3 rs'],
      wishlistKeywords: overrides?.wishlistKeywords ?? [
        'skyline',
        'gt-r',
        'porsche',
        'supra',
        'f1',
        'fast & furious',
      ],
    },
    notifications: {},
    autoCart: {},
  });
}

function makeProduct(partial: Partial<Product> & { id: string; name: string; priceInr: number }): Product {
  return {
    inStock: true,
    url: `https://blinkit.com/prn/item/prid/${partial.id}`,
    source: 'network',
    ...partial,
  };
}

describe('meetsPriority', () => {
  it('orders GRAIL > WISHLIST > STANDARD', () => {
    expect(meetsPriority('GRAIL', 'GRAIL')).toBe(true);
    expect(meetsPriority('GRAIL', 'WISHLIST')).toBe(true);
    expect(meetsPriority('GRAIL', 'STANDARD')).toBe(true);
    expect(meetsPriority('WISHLIST', 'GRAIL')).toBe(false);
    expect(meetsPriority('WISHLIST', 'WISHLIST')).toBe(true);
    expect(meetsPriority('WISHLIST', 'STANDARD')).toBe(true);
    expect(meetsPriority('STANDARD', 'WISHLIST')).toBe(false);
    expect(meetsPriority('STANDARD', 'STANDARD')).toBe(true);
  });
});

describe('classifyProduct — orthogonal ProductLine x WatchPriority', () => {
  it('classifies Mainline Wishlist and Standard cars accurately', () => {
    const cfg = makeConfig();

    const skyline = classifyProduct(
      makeProduct({ id: '101', name: 'Hot Wheels Nissan Skyline GT-R', priceInr: 179 }),
      cfg
    );
    expect(skyline.matched).toBe(true);
    expect(skyline.productLine).toBe('MAINLINE');
    expect(skyline.priority).toBe('WISHLIST');

    const boneShaker = classifyProduct(
      makeProduct({ id: '102', name: 'Hot Wheels Bone Shaker', priceInr: 167 }),
      cfg
    );
    expect(boneShaker.matched).toBe(true);
    expect(boneShaker.productLine).toBe('MAINLINE');
    expect(boneShaker.priority).toBe('STANDARD');
  });

  it('classifies Premium Grail and strictly enforces includePremiums: false', () => {
    const f40 = makeProduct({
      id: '201',
      name: 'Hot Wheels Car Culture Ferrari F40',
      priceInr: 549,
    });

    const withPremiums = classifyProduct(f40, makeConfig({ includePremiums: true }));
    expect(withPremiums.matched).toBe(true);
    expect(withPremiums.productLine).toBe('PREMIUM');
    expect(withPremiums.priority).toBe('GRAIL');

    // Strict Product Line gate: turning off Premiums rejects even a Grail Premium from search!
    const withoutPremiums = classifyProduct(f40, makeConfig({ includePremiums: false }));
    expect(withoutPremiums.matched).toBe(false);
    expect(withoutPremiums.productLine).toBe('PREMIUM');

    const popCulture = classifyProduct(
      makeProduct({ id: '202', name: 'Hot Wheels Pop Culture Van', priceInr: 549 }),
      makeConfig({ includePremiums: true })
    );
    expect(popCulture.matched).toBe(true);
    expect(popCulture.productLine).toBe('PREMIUM');
    expect(popCulture.priority).toBe('STANDARD');
  });

  it('excludes Assorted / Blind-SKU listings, multipacks, tracks, monster trucks, and other brands by default', () => {
    const cfg = makeConfig();
    const rejectedNames = [
      'Hot Wheels Basic Car (Assorted)',
      'Hot Wheels Mainline Car — Colour & Design May Vary',
      'Hot Wheels Fast & Furious Assorted',
      'Hot Wheels Random Mystery Car',
      'Hot Wheels 5-Pack Gift Set',
      'Hot Wheels Monster Truck Demo Derby',
      'Hot Wheels Super Loop Track Playset',
      'Majorette Nissan GT-R Die-Cast',
    ];

    for (const [idx, name] of rejectedNames.entries()) {
      const res = classifyProduct(
        makeProduct({ id: `30${idx}`, name, priceInr: 179 }),
        cfg
      );
      expect(res.matched, `Expected "${name}" to be excluded`).toBe(false);
      expect(res.productLine).toBe('EXCLUDED');
    }
  });

  it('rejects listings outside [minPriceInr, maxPriceInr]', () => {
    const cfg = makeConfig();
    const overpriced = classifyProduct(
      makeProduct({ id: '401', name: 'Hot Wheels Ferrari F40', priceInr: 699 }),
      cfg
    );
    expect(overpriced.matched).toBe(false);
  });

  it('respects word-boundary matching so "f1" does not match "of10" and "sth" does not match "fastest"', () => {
    const cfg = makeConfig();

    const falseMatch = classifyProduct(
      makeProduct({ id: '501', name: 'Hot Wheels Fastest Of10 Truck', priceInr: 179 }),
      cfg
    );
    expect(falseMatch.matched).toBe(true);
    expect(falseMatch.priority).toBe('STANDARD');

    const realF1 = classifyProduct(
      makeProduct({ id: '502', name: 'Hot Wheels Oracle Red Bull F1-75', priceInr: 179 }),
      cfg
    );
    expect(realF1.matched).toBe(true);
    expect(realF1.priority).toBe('WISHLIST');
  });

  it('supports unified PinnedListing overrides with explicit priority, fastBuy, and per-listing maxPriceInr', () => {
    const cfg = makeConfig({
      includePremiums: false,
      pinnedListings: [
        {
          label: 'Typo Car Alerts Only',
          url: 'https://blinkit.com/prn/diecast-toy-car/prid/777001',
          priority: 'STANDARD',
          maxPriceInr: 199,
          maxQty: 1,
          fastBuy: false,
          enabled: true,
        },
        {
          label: 'Pinned Premium F40',
          url: 'https://blinkit.com/prn/hw-cc-f40/prid/777002',
          priority: 'GRAIL',
          maxPriceInr: 599,
          maxQty: 1,
          fastBuy: true,
          enabled: true,
        },
      ],
    });

    // Typo'd title without "Hot Wheels" brand matches via PinnedListing at STANDARD (no Grail call / no Fast-Buy)
    const typoCar = classifyProduct(
      makeProduct({
        id: '777001',
        name: 'Diecast Racing Toy Car',
        priceInr: 179,
        url: 'https://blinkit.com/prn/diecast-toy-car/prid/777001',
      }),
      cfg
    );
    expect(typoCar.matched).toBe(true);
    expect(typoCar.priority).toBe('STANDARD');
    expect(typoCar.pinnedListing?.fastBuy).toBe(false);

    // Pinned Premium F40 overrides includePremiums: false when within its own maxPriceInr
    const pinnedF40 = classifyProduct(
      makeProduct({
        id: '777002',
        name: 'Hot Wheels Car Culture Ferrari F40',
        priceInr: 549,
        url: 'https://blinkit.com/prn/hw-cc-f40/prid/777002',
      }),
      cfg
    );
    expect(pinnedF40.matched).toBe(true);
    expect(pinnedF40.productLine).toBe('PREMIUM');
    expect(pinnedF40.priority).toBe('GRAIL');
    expect(pinnedF40.pinnedListing?.fastBuy).toBe(true);

    // Still enforces its own per-listing maxPriceInr
    const tooExpensivePinned = classifyProduct(
      makeProduct({
        id: '777002',
        name: 'Hot Wheels Car Culture Ferrari F40',
        priceInr: 650,
        url: 'https://blinkit.com/prn/hw-cc-f40/prid/777002',
      }),
      cfg
    );
    expect(tooExpensivePinned.matched).toBe(false);
  });

  it('extracts Blinkit product IDs from /prid/ URLs', () => {
    expect(
      extractBlinkitProductId('https://blinkit.com/prn/hot-wheels-supra/prid/987654')
    ).toBe('987654');
    expect(extractBlinkitProductId('https://blinkit.com/?product_id=12345')).toBe('12345');
  });
});
