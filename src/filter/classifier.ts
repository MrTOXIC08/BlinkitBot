import type { AppConfig } from '../config/schema.js';
import type {
  ClassificationResult,
  PinnedListing,
  Product,
  ProductLine,
  WatchPriority,
} from '../types.js';

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function matchesKeyword(normalizedTitle: string, rawKeyword: string): boolean {
  const keyword = normalizeText(rawKeyword);
  if (!keyword) return false;
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(keyword)}(?![a-z0-9])`, 'i');
  return pattern.test(normalizedTitle);
}

export function extractBlinkitProductId(url: string): string | null {
  if (!url) return null;
  const pridMatch = /\/prid\/(\d+)/i.exec(url);
  if (pridMatch?.[1]) return pridMatch[1];

  const queryMatch = /[?&](?:product_id|prid)=(\d+)/i.exec(url);
  if (queryMatch?.[1]) return queryMatch[1];

  return null;
}

export function normalizeBlinkitUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${parsed.host.toLowerCase()}${cleanPath}`;
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, '');
  }
}

export function findMatchingPinnedListing(
  product: Product,
  pinnedListings: PinnedListing[]
): PinnedListing | undefined {
  const enabled = pinnedListings.filter((entry) => entry.enabled);
  if (enabled.length === 0) return undefined;

  const productUrlPrid = extractBlinkitProductId(product.url);
  const productNormalizedUrl = product.url ? normalizeBlinkitUrl(product.url) : '';

  for (const entry of enabled) {
    const entryPrid = extractBlinkitProductId(entry.url);
    if (entryPrid && (product.id === entryPrid || productUrlPrid === entryPrid)) {
      return entry;
    }
    if (productNormalizedUrl && normalizeBlinkitUrl(entry.url) === productNormalizedUrl) {
      return entry;
    }
  }

  return undefined;
}

export function detectProductLine(
  product: Product,
  filter: AppConfig['filter']
): { productLine: ProductLine; excludedReason?: string } {
  const title = normalizeText(product.name);

  const hasBrand =
    filter.mustIncludeBrand.length === 0 ||
    filter.mustIncludeBrand.some((brand) => matchesKeyword(title, brand));

  if (!hasBrand) {
    return {
      productLine: 'EXCLUDED',
      excludedReason: `Missing required brand (${filter.mustIncludeBrand.join(' / ')})`,
    };
  }

  for (const term of filter.excludeKeywords) {
    if (matchesKeyword(title, term)) {
      return {
        productLine: 'EXCLUDED',
        excludedReason: `Excluded by keyword "${term}"`,
      };
    }
  }

  const matchesPremiumKeyword = filter.premiumKeywords.some((term) =>
    matchesKeyword(title, term)
  );
  if (matchesPremiumKeyword || product.priceInr >= filter.premiumPriceThresholdInr) {
    return { productLine: 'PREMIUM' };
  }

  return { productLine: 'MAINLINE' };
}

export function classifyProduct(
  product: Product,
  config: AppConfig
): ClassificationResult {
  const { filter, search } = config;
  const title = normalizeText(product.name);

  // 1. Always compute Product Line independently of Watch Priority.
  const { productLine, excludedReason } = detectProductLine(product, filter);

  // 2. Pinned Listing override: bypasses search brand/exclusion/includePremiums gates,
  //    enforcing only its own maxPriceInr and explicit Watch Priority.
  const pinned = findMatchingPinnedListing(product, search.pinnedListings);
  if (pinned) {
    if (product.priceInr <= 0 || product.priceInr > pinned.maxPriceInr) {
      return {
        matched: false,
        productLine,
        priority: pinned.priority,
        pinnedListing: pinned,
        matchedTerms: [pinned.label],
        reason: `Pinned Listing "${pinned.label}" price ₹${product.priceInr} exceeds maxPriceInr ₹${pinned.maxPriceInr}`,
      };
    }
    return {
      matched: true,
      productLine,
      priority: pinned.priority,
      pinnedListing: pinned,
      matchedTerms: [pinned.label],
      reason: `Matched Pinned Listing "${pinned.label}" (${pinned.priority})`,
    };
  }

  // 3. Standard search filtering: Product Line & price gates run strictly before Watch Priority.
  if (productLine === 'EXCLUDED') {
    return {
      matched: false,
      productLine,
      priority: 'STANDARD',
      matchedTerms: [],
      reason: excludedReason ?? 'Excluded Product Line',
    };
  }

  if (!filter.includePremiums && productLine === 'PREMIUM') {
    return {
      matched: false,
      productLine,
      priority: 'STANDARD',
      matchedTerms: [],
      reason: 'Rejected Premium Product Line (includePremiums is false)',
    };
  }

  if (product.priceInr < filter.minPriceInr || product.priceInr > filter.maxPriceInr) {
    return {
      matched: false,
      productLine,
      priority: 'STANDARD',
      matchedTerms: [],
      reason: `Price ₹${product.priceInr} outside [₹${filter.minPriceInr}, ₹${filter.maxPriceInr}]`,
    };
  }

  // 4. Watch Priority assignment (orthogonal to Product Line).
  const matchedGrail = filter.grailKeywords.filter((term) => matchesKeyword(title, term));
  if (matchedGrail.length > 0) {
    return {
      matched: true,
      productLine,
      priority: 'GRAIL',
      matchedTerms: matchedGrail,
      reason: `Matched Grail keyword(s): ${matchedGrail.join(', ')}`,
    };
  }

  const matchedWishlist = filter.wishlistKeywords.filter((term) =>
    matchesKeyword(title, term)
  );
  if (matchedWishlist.length > 0) {
    return {
      matched: true,
      productLine,
      priority: 'WISHLIST',
      matchedTerms: matchedWishlist,
      reason: `Matched Wishlist keyword(s): ${matchedWishlist.join(', ')}`,
    };
  }

  const priority: WatchPriority = 'STANDARD';
  return {
    matched: true,
    productLine,
    priority,
    matchedTerms: [],
    reason: `Qualifying ${productLine} listing`,
  };
}
