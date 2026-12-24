import fs from 'node:fs';
import path from 'node:path';
import type { Page, Response } from 'playwright';
import type { AppConfig } from '../config/schema.js';
import type { ChallengeCheckResult, PinnedListing, Product } from '../types.js';
import { detectChallenge } from '../browser/challengeDetector.js';
import { extractBlinkitProductId } from '../filter/classifier.js';
import { dedupeProducts, extractProductsFromJson, parsePriceInr } from './parser.js';
import { logger } from '../utils/logger.js';

export interface ScrapeLocationResult {
  products: Product[];
  /**
   * True if every search query failed or yielded 0 raw products before filtering,
   * signaling the state store to skip absence-based OOS transitions (anti-flap).
   */
  searchScrapeFailedOrEmpty: boolean;
  challenge: ChallengeCheckResult;
  capturedEndpoints: string[];
}

async function extractProductsFromDom(page: Page): Promise<Product[]> {
  const rawCards = await page
    .evaluate(() => {
      const results: Array<{
        id: string;
        name: string;
        priceText: string;
        inStock: boolean;
        url: string;
        imageUrl?: string;
      }> = [];

      const anchors = Array.from(document.querySelectorAll('a[href*="/prid/"]'));
      const seen = new Set<string>();

      for (const anchor of anchors) {
        const href = anchor.getAttribute('href') ?? '';
        const match = /\/prid\/(\d+)/i.exec(href);
        const id = match?.[1];
        if (!id || seen.has(id)) continue;
        seen.add(id);

        const card = anchor.closest('div') ?? anchor;
        const text = (card.textContent ?? '').replace(/\s+/g, ' ').trim();
        const priceMatch = /₹\s*\d+(?:\.\d{1,2})?/.exec(text);
        if (!priceMatch) continue;

        const img = card.querySelector('img');
        const imgAlt = img?.getAttribute('alt')?.trim() ?? '';
        const heading =
          card.querySelector('[class*="ProductTitle" i], h3, h4, p')?.textContent?.trim() ?? '';
        const name = (heading.length >= 4 ? heading : imgAlt || text.split('₹')[0] || '').trim();
        if (name.length < 3) continue;

        const lower = text.toLowerCase();
        const inStock =
          !lower.includes('out of stock') &&
          !lower.includes('sold out') &&
          !lower.includes('notify me');

        results.push({
          id,
          name: name.slice(0, 160),
          priceText: priceMatch[0],
          inStock,
          url: href.startsWith('http') ? href : `https://blinkit.com${href}`,
          imageUrl: img?.getAttribute('src') ?? undefined,
        });
      }
      return results;
    })
    .catch(() => []);

  const products: Product[] = [];
  for (const card of rawCards) {
    const priceInr = parsePriceInr(card.priceText);
    if (priceInr === null || priceInr <= 0) continue;
    products.push({
      id: card.id,
      name: card.name,
      priceInr,
      inStock: card.inStock,
      url: card.url,
      imageUrl: card.imageUrl && /^https?:\/\//i.test(card.imageUrl) ? card.imageUrl : undefined,
      source: 'dom',
    });
  }
  return products;
}

async function scrapePinnedListingPage(
  page: Page,
  entry: PinnedListing
): Promise<{ product: Product | null; challenge: ChallengeCheckResult }> {
  const intercepted: Product[] = [];

  const onResponse = async (response: Response) => {
    try {
      const url = response.url();
      if (!url.includes('blinkit.com')) return;
      const contentType = response.headers()['content-type'] ?? '';
      if (!contentType.includes('application/json')) return;
      const json = await response.json();
      intercepted.push(...extractProductsFromJson(json));
    } catch {
      // ignore unreadable responses
    }
  };

  page.on('response', onResponse);
  try {
    await page.goto(entry.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    await page.waitForTimeout(2500);
  } catch (err) {
    logger.warn('Failed to navigate to Pinned Listing URL', {
      label: entry.label,
      url: entry.url,
      error: err instanceof Error ? err.message : String(err),
    });
    return { product: null, challenge: { blocked: false } };
  } finally {
    page.off('response', onResponse);
  }

  const challenge = await detectChallenge(page);
  if (challenge.blocked) {
    return { product: null, challenge };
  }

  const targetPrid = extractBlinkitProductId(entry.url);
  const matchedIntercepted = intercepted.find(
    (p) => (targetPrid && p.id === targetPrid) || p.url === entry.url
  );
  if (matchedIntercepted) {
    return {
      product: { ...matchedIntercepted, url: entry.url, source: 'pinned_url' },
      challenge,
    };
  }

  // Fallback: inspect product detail DOM directly
  const detail = await page
    .evaluate(() => {
      const h1 = document.querySelector('h1')?.textContent?.trim() ?? '';
      const bodyText = (document.body?.innerText ?? '').replace(/\s+/g, ' ');
      const priceMatch = /₹\s*\d+(?:\.\d{1,2})?/.exec(bodyText);
      const lower = bodyText.toLowerCase();
      const hasAdd = Array.from(document.querySelectorAll('button, div[role="button"]')).some(
        (el) => /^(add|add to cart)$/i.test((el.textContent ?? '').trim())
      );
      const explicitOos =
        lower.includes('out of stock') ||
        lower.includes('currently unavailable') ||
        lower.includes('notify me');
      const img = document.querySelector('img[src*="cdn.grofers"], img[src*="blinkit"]')?.getAttribute('src') ?? undefined;
      return {
        name: h1,
        priceText: priceMatch?.[0] ?? '',
        inStock: explicitOos ? false : hasAdd,
        imageUrl: img,
      };
    })
    .catch(() => null);

  if (!detail || !detail.name) {
    return { product: null, challenge };
  }

  const priceInr = parsePriceInr(detail.priceText);
  if (priceInr === null || priceInr <= 0) {
    return { product: null, challenge };
  }

  return {
    product: {
      id: targetPrid ?? `pinned-${entry.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: detail.name,
      priceInr,
      inStock: detail.inStock,
      url: entry.url,
      imageUrl: detail.imageUrl,
      source: 'pinned_url',
    },
    challenge,
  };
}

export async function scrapeLocation(
  page: Page,
  config: AppConfig,
  options?: { saveDebugSnapshot?: boolean; locationName?: string }
): Promise<ScrapeLocationResult> {
  const allProducts: Product[] = [];
  const capturedEndpoints: string[] = [];
  let rawSearchProductCount = 0;
  let hadSuccessfulSearchQuery = false;

  for (const query of config.search.queries) {
    const queryIntercepted: Product[] = [];

    const onResponse = async (response: Response) => {
      try {
        const url = response.url();
        if (!url.includes('blinkit.com')) return;
        const contentType = response.headers()['content-type'] ?? '';
        if (!contentType.includes('application/json')) return;
        const json = await response.json();
        const extracted = extractProductsFromJson(json);
        if (extracted.length > 0) {
          capturedEndpoints.push(url);
          queryIntercepted.push(...extracted);
        }
      } catch {
        // ignore non-JSON or aborted responses
      }
    };

    page.on('response', onResponse);
    try {
      const searchUrl = `https://blinkit.com/s/?q=${encodeURIComponent(query)}`;
      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await page.waitForTimeout(3000);
      hadSuccessfulSearchQuery = true;
    } catch (err) {
      logger.warn('Blinkit search navigation failed', {
        query,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      page.off('response', onResponse);
    }

    const challenge = await detectChallenge(page);
    if (challenge.blocked) {
      return {
        products: [],
        searchScrapeFailedOrEmpty: true,
        challenge,
        capturedEndpoints,
      };
    }

    let queryProducts = dedupeProducts(queryIntercepted);
    if (queryProducts.length === 0) {
      logger.debug('Network interception returned 0 products; trying semantic DOM fallback', {
        query,
      });
      queryProducts = await extractProductsFromDom(page);
    }

    rawSearchProductCount += queryProducts.length;
    allProducts.push(...queryProducts);
  }

  // Visit each enabled Pinned Listing directly so typo'd/unindexed listings are always checked.
  const enabledPinned = config.search.pinnedListings.filter((entry) => entry.enabled);
  for (const pinned of enabledPinned) {
    const { product, challenge } = await scrapePinnedListingPage(page, pinned);
    if (challenge.blocked) {
      return {
        products: dedupeProducts(allProducts),
        searchScrapeFailedOrEmpty: !hadSuccessfulSearchQuery || rawSearchProductCount === 0,
        challenge,
        capturedEndpoints,
      };
    }
    if (product) {
      allProducts.push(product);
    }
  }

  const deduped = dedupeProducts(allProducts);
  const searchScrapeFailedOrEmpty = !hadSuccessfulSearchQuery || rawSearchProductCount === 0;

  if (options?.saveDebugSnapshot) {
    const debugDir = path.resolve(process.cwd(), 'debug');
    fs.mkdirSync(debugDir, { recursive: true });
    const safeLoc = (options.locationName ?? 'default').replace(/[^a-z0-9_-]/gi, '_');
    const outPath = path.join(debugDir, `inspect-${safeLoc}-${Date.now()}.json`);
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          capturedAt: new Date().toISOString(),
          locationName: options.locationName ?? 'default',
          capturedEndpoints: Array.from(new Set(capturedEndpoints)),
          searchScrapeFailedOrEmpty,
          productCount: deduped.length,
          products: deduped,
        },
        null,
        2
      ),
      'utf8'
    );
    logger.info('Saved inspect debug snapshot', { outPath });
  }

  return {
    products: deduped,
    searchScrapeFailedOrEmpty,
    challenge: { blocked: false },
    capturedEndpoints: Array.from(new Set(capturedEndpoints)),
  };
}
