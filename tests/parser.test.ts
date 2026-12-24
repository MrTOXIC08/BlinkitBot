import { describe, expect, it } from 'vitest';
import {
  extractProductsFromJson,
  parseCartCountText,
  parsePayableTotalText,
  parsePriceInr,
} from '../src/blinkit/parser.js';
import { verifyHeaderMatchesLocation } from '../src/blinkit/location.js';

describe('Blinkit JSON parser & checkout text helpers', () => {
  it('extracts and deduplicates products from nested Blinkit snippet payloads', () => {
    const samplePayload = {
      response: {
        snippets: [
          {
            widget_type: 'product_card',
            data: {
              product_id: 551001,
              name: { text: 'Hot Wheels Nissan Skyline GT-R' },
              normal_price: { text: '₹179' },
              mrp: { text: '₹179' },
              inventory: 3,
              image: { url: 'https://cdn.grofers.com/app/images/skyline.jpg' },
              url: '/prn/hot-wheels-nissan-skyline/prid/551001',
            },
          },
          {
            widget_type: 'product_card',
            data: {
              product_id: 551002,
              display_name: 'Hot Wheels Car Culture Ferrari F40',
              price: 549,
              mrp: 549,
              is_sold_out: true,
              inventory: 0,
            },
          },
          {
            // Duplicate of 551001 without image
            widget_type: 'product_card',
            data: {
              product_id: 551001,
              name: 'Hot Wheels Nissan Skyline GT-R',
              price: 179,
              inventory: 3,
            },
          },
        ],
      },
    };

    const products = extractProductsFromJson(samplePayload);
    expect(products).toHaveLength(2);

    const skyline = products.find((p) => p.id === '551001');
    expect(skyline?.inStock).toBe(true);
    expect(skyline?.priceInr).toBe(179);
    expect(skyline?.imageUrl).toBe('https://cdn.grofers.com/app/images/skyline.jpg');
    expect(skyline?.url).toBe('https://blinkit.com/prn/hot-wheels-nissan-skyline/prid/551001');

    const f40 = products.find((p) => p.id === '551002');
    expect(f40?.inStock).toBe(false);
    expect(f40?.priceInr).toBe(549);
  });

  it('parses Indian Rupee prices, cart counts, and checkout payable totals accurately', () => {
    expect(parsePriceInr('₹179')).toBe(179);
    expect(parsePriceInr('Rs. 1,299.50')).toBe(1299.5);
    expect(parsePriceInr({ text: '₹ 549' })).toBe(549);

    expect(parseCartCountText('My Cart')).toBe(0);
    expect(parseCartCountText('1 item ₹179')).toBe(1);
    expect(parseCartCountText('11 items ₹2,400')).toBe(11);

    expect(parsePayableTotalText('Item Total ₹179 Delivery ₹25 Grand Total ₹224')).toBe(224);
    expect(parsePayableTotalText('To Pay ₹1,299.50')).toBe(1299.5);
    expect(parsePayableTotalText('No total visible here')).toBeNull();
  });

  it('verifies Blinkit Location header text fail-closed', () => {
    const home = {
      name: 'Home',
      addressMatch: 'Home',
      searchQuery: '',
      verifyText: 'Indiranagar',
      enabled: true,
      autoCart: true,
    };

    expect(verifyHeaderMatchesLocation('Delivery in 8 minutes — Indiranagar, Bengaluru', home)).toBe(true);
    expect(verifyHeaderMatchesLocation('Delivery in 10 minutes — Koramangala, Bengaluru', home)).toBe(false);
    expect(verifyHeaderMatchesLocation(undefined, home)).toBe(false);
  });
});
