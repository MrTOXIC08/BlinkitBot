import type { Product } from '../types.js';
import { extractBlinkitProductId } from '../filter/classifier.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parsePriceInr(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round(value * 100) / 100;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/,/g, '');
    const match = /(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d{1,2})?)/i.exec(cleaned);
    if (match?.[1]) {
      const parsed = Number.parseFloat(match[1]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.round(parsed * 100) / 100;
      }
    }
    return null;
  }
  if (isRecord(value)) {
    for (const key of ['value', 'amount', 'price', 'text', 'display_text']) {
      if (key in value) {
        const parsed = parsePriceInr(value[key]);
        if (parsed !== null) return parsed;
      }
    }
  }
  return null;
}

function extractString(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
    if (isRecord(val) && typeof val.text === 'string' && val.text.trim().length > 0) {
      return val.text.trim();
    }
  }
  return undefined;
}

function extractNumber(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
      return Number.parseInt(val.trim(), 10);
    }
  }
  return undefined;
}

function extractBoolean(obj: Record<string, unknown>, keys: string[]): boolean | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'boolean') return val;
  }
  return undefined;
}

function buildBlinkitProductUrl(id: string, name: string, rawUrl?: string): string {
  if (rawUrl) {
    if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
    if (rawUrl.startsWith('/')) return `https://blinkit.com${rawUrl}`;
  }
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `https://blinkit.com/prn/${slug || 'item'}/prid/${id}`;
}

function extractImageUrl(obj: Record<string, unknown>): string | undefined {
  const direct = extractString(obj, ['image_url', 'imageUrl', 'thumbnail', 'thumb']);
  if (direct && /^https?:\/\//i.test(direct)) return direct;

  const image = obj.image;
  if (typeof image === 'string' && /^https?:\/\//i.test(image)) return image;
  if (isRecord(image)) {
    const nested = extractString(image, ['url', 'src', 'image_url']);
    if (nested && /^https?:\/\//i.test(nested)) return nested;
  }
  if (Array.isArray(obj.images) && obj.images.length > 0) {
    const first = obj.images[0];
    if (typeof first === 'string' && /^https?:\/\//i.test(first)) return first;
    if (isRecord(first)) {
      const nested = extractString(first, ['url', 'src', 'image_url']);
      if (nested && /^https?:\/\//i.test(nested)) return nested;
    }
  }
  return undefined;
}

function inferInStock(obj: Record<string, unknown>): {
  inStock: boolean;
  inventoryCount?: number;
} {
  const inventory = extractNumber(obj, ['inventory', 'inventory_count', 'stock', 'available_stock']);
  const soldOut = extractBoolean(obj, ['is_sold_out', 'sold_out', 'out_of_stock', 'isOutOfStock']);
  const explicitInStock = extractBoolean(obj, ['in_stock', 'inStock', 'is_available', 'available']);
  const productState = extractString(obj, ['product_state', 'availability_state', 'status'])?.toLowerCase();

  if (soldOut === true) return { inStock: false, inventoryCount: inventory ?? 0 };
  if (explicitInStock === false) return { inStock: false, inventoryCount: inventory ?? 0 };
  if (
    productState &&
    (productState.includes('out_of_stock') ||
      productState.includes('sold_out') ||
      productState.includes('unavailable'))
  ) {
    return { inStock: false, inventoryCount: inventory ?? 0 };
  }
  if (typeof inventory === 'number') {
    return { inStock: inventory > 0, inventoryCount: inventory };
  }
  if (explicitInStock === true || soldOut === false) {
    return { inStock: true };
  }

  // Check CTA text if Blinkit encodes button labels inside snippet data
  const ctaText = extractString(obj, ['cta_text', 'button_text'])?.toLowerCase();
  if (ctaText && (ctaText.includes('notify') || ctaText.includes('out of stock'))) {
    return { inStock: false, inventoryCount: 0 };
  }

  return { inStock: true };
}

function tryExtractProductFromRecord(obj: Record<string, unknown>): Product | null {
  const name = extractString(obj, ['name', 'display_name', 'product_name', 'title']);
  if (!name || name.length < 3) return null;

  const price =
    parsePriceInr(obj.price) ??
    parsePriceInr(obj.normal_price) ??
    parsePriceInr(obj.offer_price) ??
    parsePriceInr(obj.selling_price) ??
    parsePriceInr(obj.discounted_price);

  if (price === null || price <= 0) return null;

  let id =
    extractString(obj, ['product_id', 'productId', 'prid']) ??
    (typeof obj.product_id === 'number' ? String(obj.product_id) : undefined) ??
    (typeof obj.id === 'number' ? String(obj.id) : undefined) ??
    (typeof obj.id === 'string' && /^\d{4,}$/.test(obj.id.trim()) ? obj.id.trim() : undefined);

  if (!id && isRecord(obj.identity)) {
    const identityId = obj.identity.id;
    if (typeof identityId === 'string' && identityId.trim()) id = identityId.trim();
    if (typeof identityId === 'number') id = String(identityId);
  }

  const rawUrl = extractString(obj, ['url', 'product_url', 'web_url', 'slug']);
  if (!id && rawUrl) {
    id = extractBlinkitProductId(rawUrl) ?? undefined;
  }

  // Require an identifiable numeric/Blinkit product ID so we don't pick up banners or pricing widgets
  if (!id) return null;

  const hasProductSignals =
    'product_id' in obj ||
    'productId' in obj ||
    'inventory' in obj ||
    'is_sold_out' in obj ||
    'in_stock' in obj ||
    'mrp' in obj ||
    'normal_price' in obj ||
    'product_state' in obj ||
    Boolean(extractImageUrl(obj)) ||
    Boolean(rawUrl && /\/prid\//i.test(rawUrl));

  if (!hasProductSignals) return null;

  const mrp = parsePriceInr(obj.mrp) ?? parsePriceInr(obj.mrp_price) ?? undefined;
  const { inStock, inventoryCount } = inferInStock(obj);

  return {
    id,
    name,
    priceInr: price,
    mrpInr: mrp,
    inStock,
    inventoryCount,
    url: buildBlinkitProductUrl(id, name, rawUrl),
    imageUrl: extractImageUrl(obj),
    source: 'network',
  };
}

export function extractProductsFromJson(payload: unknown): Product[] {
  const found: Product[] = [];
  const visited = new Set<unknown>();

  function walk(node: unknown, depth: number): void {
    if (depth > 16 || node === null || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item, depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    const candidate = tryExtractProductFromRecord(record);
    if (candidate) {
      found.push(candidate);
    }

    for (const value of Object.values(record)) {
      if (value !== null && typeof value === 'object') {
        walk(value, depth + 1);
      }
    }
  }

  walk(payload, 0);
  return dedupeProducts(found);
}

const SOURCE_PRIORITY: Record<Product['source'], number> = {
  pinned_url: 3,
  network: 2,
  dom: 1,
};

export function dedupeProducts(products: Product[]): Product[] {
  const byId = new Map<string, Product>();

  for (const product of products) {
    const existing = byId.get(product.id);
    if (!existing) {
      byId.set(product.id, product);
      continue;
    }

    const preferNew =
      SOURCE_PRIORITY[product.source] > SOURCE_PRIORITY[existing.source] ||
      (SOURCE_PRIORITY[product.source] === SOURCE_PRIORITY[existing.source] &&
        Boolean(product.imageUrl) &&
        !existing.imageUrl);

    if (preferNew) {
      byId.set(product.id, {
        ...existing,
        ...product,
        imageUrl: product.imageUrl ?? existing.imageUrl,
        mrpInr: product.mrpInr ?? existing.mrpInr,
      });
    } else {
      byId.set(product.id, {
        ...product,
        ...existing,
        imageUrl: existing.imageUrl ?? product.imageUrl,
        mrpInr: existing.mrpInr ?? product.mrpInr,
      });
    }
  }

  return Array.from(byId.values());
}

export function parseCartCountText(text: string): number | null {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (/my\s+cart/i.test(normalized) && !/\d+/.test(normalized)) {
    return 0;
  }
  const itemMatch = /(\d+)\s*items?/i.exec(normalized);
  if (itemMatch?.[1]) {
    return Number.parseInt(itemMatch[1], 10);
  }
  if (/^\d+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }
  return null;
}

export function parsePayableTotalText(text: string): number | null {
  const normalized = text.replace(/,/g, '').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;

  const labeledPatterns = [
    /(?:grand\s*total|to\s*pay|total\s*payable|bill\s*total|net\s*payable)[^\d₹]*₹?\s*(\d+(?:\.\d{1,2})?)/i,
    /₹\s*(\d+(?:\.\d{1,2})?)\s*(?:total|to\s*pay|proceed)/i,
  ];
  for (const pattern of labeledPatterns) {
    const match = pattern.exec(normalized);
    if (match?.[1]) {
      const parsed = Number.parseFloat(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.round(parsed * 100) / 100;
      }
    }
  }

  const standalone = /^₹\s*(\d+(?:\.\d{1,2})?)$/.exec(normalized);
  if (standalone?.[1]) {
    const parsed = Number.parseFloat(standalone[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed * 100) / 100;
    }
  }

  return null;
}
