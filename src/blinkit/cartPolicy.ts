import type { AppConfig } from '../config/schema.js';
import {
  meetsPriority,
  PRIORITY_RANK,
  type CartCandidate,
  type CartCycleState,
  type ClassificationResult,
  type CleanCartCheckInput,
  type CleanCartCheckResult,
  type DailyGuardrailState,
  type LocationConfig,
  type Product,
} from '../types.js';
import { makeItemKey } from '../state/store.js';

export function isLocationCartAllowed(location: LocationConfig): boolean {
  return location.autoCart === true;
}

export function qualifiesForCart(
  classification: ClassificationResult,
  autoCart: AppConfig['autoCart']
): boolean {
  if (!autoCart.enabled || !classification.matched) {
    return false;
  }

  if (autoCart.fastBuy.enabled && classification.pinnedListing?.fastBuy === true) {
    return true;
  }

  return meetsPriority(classification.priority, autoCart.minPriority);
}

/**
 * Deterministic priority ordering within a Location's poll:
 * 1. Pinned Listing with fastBuy: true
 * 2. WatchPriority descending (GRAIL > WISHLIST > STANDARD)
 * 3. Pinned Listing (non-fast-buy) before search keyword matches
 * 4. Price ascending (deterministic tie-breaker)
 */
export function sortCartCandidates(candidates: CartCandidate[]): CartCandidate[] {
  return [...candidates].sort((a, b) => {
    const aFastBuy = a.classification.pinnedListing?.fastBuy ? 1 : 0;
    const bFastBuy = b.classification.pinnedListing?.fastBuy ? 1 : 0;
    if (aFastBuy !== bFastBuy) return bFastBuy - aFastBuy;

    const aRank = PRIORITY_RANK[a.classification.priority];
    const bRank = PRIORITY_RANK[b.classification.priority];
    if (aRank !== bRank) return bRank - aRank;

    const aPinned = a.classification.pinnedListing ? 1 : 0;
    const bPinned = b.classification.pinnedListing ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;

    if (a.product.priceInr !== b.product.priceInr) {
      return a.product.priceInr - b.product.priceInr;
    }

    return a.product.id.localeCompare(b.product.id);
  });
}

export interface SelectCartBatchInput {
  location: LocationConfig;
  drops: Array<{ product: Product; classification: ClassificationResult }>;
  config: AppConfig;
  activeCartCycle: CartCycleState;
  dailyGuardrail: DailyGuardrailState;
}

export interface SelectCartBatchResult {
  selected: CartCandidate[];
  skippedReasons: Array<{ productId: string; name: string; reason: string }>;
}

export function selectCartBatch(input: SelectCartBatchInput): SelectCartBatchResult {
  const { location, drops, config, activeCartCycle, dailyGuardrail } = input;
  const skippedReasons: Array<{ productId: string; name: string; reason: string }> = [];

  if (!config.autoCart.enabled) {
    return { selected: [], skippedReasons };
  }

  // Location autoCart: false is an absolute hard gate (even for fastBuy Pinned Listings).
  if (!isLocationCartAllowed(location)) {
    for (const drop of drops) {
      skippedReasons.push({
        productId: drop.product.id,
        name: drop.product.name,
        reason: `Location "${location.name}" has autoCart disabled`,
      });
    }
    return { selected: [], skippedReasons };
  }

  if (activeCartCycle.lockedAtCheckout) {
    for (const drop of drops) {
      skippedReasons.push({
        productId: drop.product.id,
        name: drop.product.name,
        reason: 'Active Cart Cycle is already locked at checkout',
      });
    }
    return { selected: [], skippedReasons };
  }

  const qualifying: CartCandidate[] = [];
  for (const drop of drops) {
    if (!drop.product.inStock) continue;
    if (!qualifiesForCart(drop.classification, config.autoCart)) {
      skippedReasons.push({
        productId: drop.product.id,
        name: drop.product.name,
        reason: `Priority ${drop.classification.priority} below Cart Threshold ${config.autoCart.minPriority}`,
      });
      continue;
    }

    const key = makeItemKey(location.name, drop.product.id);
    if (activeCartCycle.cartedKeys.includes(key)) {
      skippedReasons.push({
        productId: drop.product.id,
        name: drop.product.name,
        reason: 'Already carted in current Cart Cycle',
      });
      continue;
    }

    const effectiveMaxPriceInr =
      drop.classification.pinnedListing?.maxPriceInr ?? config.filter.maxPriceInr;
    const desiredQty =
      drop.classification.pinnedListing?.maxQty ?? config.autoCart.maxQtyPerItem;

    qualifying.push({
      product: drop.product,
      classification: drop.classification,
      effectiveMaxPriceInr,
      desiredQty,
    });
  }

  const sorted = sortCartCandidates(qualifying);
  const selected: CartCandidate[] = [];

  let remainingItems = Math.max(
    0,
    config.autoCart.maxItemsPerCart - activeCartCycle.itemCount
  );
  let remainingCartBudget = Math.max(
    0,
    config.autoCart.maxCartBudgetInr - activeCartCycle.spendInr
  );
  let remainingDailyBudget = Math.max(
    0,
    config.autoCart.maxSpendPerDayInr - dailyGuardrail.spendInr
  );

  for (const candidate of sorted) {
    if (remainingItems <= 0) {
      skippedReasons.push({
        productId: candidate.product.id,
        name: candidate.product.name,
        reason: `Reached maxItemsPerCart (${config.autoCart.maxItemsPerCart})`,
      });
      continue;
    }

    if (candidate.product.priceInr > candidate.effectiveMaxPriceInr) {
      skippedReasons.push({
        productId: candidate.product.id,
        name: candidate.product.name,
        reason: `Price ₹${candidate.product.priceInr} exceeds max ₹${candidate.effectiveMaxPriceInr}`,
      });
      continue;
    }

    const maxQtyByItems = Math.min(candidate.desiredQty, remainingItems);
    const maxQtyByCartBudget = Math.floor(remainingCartBudget / candidate.product.priceInr);
    const maxQtyByDailyBudget = Math.floor(remainingDailyBudget / candidate.product.priceInr);
    const fitQty = Math.min(maxQtyByItems, maxQtyByCartBudget, maxQtyByDailyBudget);

    if (fitQty < 1) {
      skippedReasons.push({
        productId: candidate.product.id,
        name: candidate.product.name,
        reason: `Exceeds remaining Cart Cycle budget (₹${remainingCartBudget}) or Daily Guardrail (₹${remainingDailyBudget})`,
      });
      // Continue checking smaller/cheaper items behind it!
      continue;
    }

    const lineTotal = Math.round(candidate.product.priceInr * fitQty * 100) / 100;
    selected.push({
      ...candidate,
      desiredQty: fitQty,
    });

    remainingItems -= fitQty;
    remainingCartBudget = Math.round((remainingCartBudget - lineTotal) * 100) / 100;
    remainingDailyBudget = Math.round((remainingDailyBudget - lineTotal) * 100) / 100;
  }

  return { selected, skippedReasons };
}

/**
 * Fail-closed Clean Cart + Payable Total Verification for opt-in COD Fast-Buy.
 * If ANY condition cannot be proven with certainty, returns allowCodAutoPlace: false
 * so the executor falls back safely to pause_at_payment.
 */
export function evaluateCleanCartCheckout(
  input: CleanCartCheckInput
): CleanCartCheckResult {
  const batchQuantity = input.items.reduce((sum, item) => sum + item.quantity, 0);
  const batchItemTotalInr =
    Math.round(input.items.reduce((sum, item) => sum + item.lineTotalInr, 0) * 100) / 100;

  if (input.paymentMode !== 'cod_auto_place') {
    return {
      allowCodAutoPlace: false,
      reason: 'Payment mode is pause_at_payment',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (!input.fastBuyEnabled) {
    return {
      allowCodAutoPlace: false,
      reason: 'Fast-Buy is disabled in config',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.items.length === 0 || batchQuantity <= 0) {
    return {
      allowCodAutoPlace: false,
      reason: 'No items in Cart Cycle batch',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  const hasNonFastBuyItem = input.items.some(
    (item) => item.classification.pinnedListing?.fastBuy !== true
  );
  if (hasNonFastBuyItem) {
    return {
      allowCodAutoPlace: false,
      reason:
        'Cart Cycle contains non-Fast-Buy item(s) — pausing at payment so non-Fast-Buy cars are never auto-ordered',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.dailyOrdersPlaced >= input.maxOrdersPerDay) {
    return {
      allowCodAutoPlace: false,
      reason: `Daily Guardrail reached (${input.dailyOrdersPlaced}/${input.maxOrdersPerDay} COD orders today)`,
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.initialCartItemCount === null) {
    return {
      allowCodAutoPlace: false,
      reason:
        'Could not verify pre-add cart count with certainty — aborting COD auto-place (fail-closed)',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.initialCartItemCount > 0) {
    return {
      allowCodAutoPlace: false,
      reason: `Detected ${input.initialCartItemCount} pre-existing item(s) in Blinkit cart — aborting COD auto-place`,
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.finalCheckoutItemCount === null) {
    return {
      allowCodAutoPlace: false,
      reason:
        'Could not verify checkout item count with certainty — aborting COD auto-place (fail-closed)',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (input.finalCheckoutItemCount !== batchQuantity) {
    return {
      allowCodAutoPlace: false,
      reason: `Checkout item count (${input.finalCheckoutItemCount}) does not match batch quantity (${batchQuantity}) — aborting COD auto-place`,
      batchItemTotalInr,
      batchQuantity,
    };
  }

  if (
    input.payableTotalInr === null ||
    !Number.isFinite(input.payableTotalInr) ||
    input.payableTotalInr <= 0
  ) {
    return {
      allowCodAutoPlace: false,
      reason:
        'Could not parse Blinkit checkout payable total with certainty — aborting COD auto-place (fail-closed)',
      batchItemTotalInr,
      batchQuantity,
    };
  }

  const maxAllowedTotal =
    Math.round((batchItemTotalInr + input.maxCheckoutFeesInr) * 100) / 100;
  if (input.payableTotalInr > maxAllowedTotal) {
    return {
      allowCodAutoPlace: false,
      reason: `Checkout payable total ₹${input.payableTotalInr} exceeds ₹${batchItemTotalInr} + ₹${input.maxCheckoutFeesInr} fee cap (max ₹${maxAllowedTotal})`,
      batchItemTotalInr,
      batchQuantity,
    };
  }

  // Note: dailySpendSoFarInr already includes batchItemTotalInr from recordCartedItem();
  // ensure any checkout fees don't push total daily spend over maxSpendPerDayInr.
  const feeDelta = Math.max(0, input.payableTotalInr - batchItemTotalInr);
  const projectedDailySpend =
    Math.round((input.dailySpendSoFarInr + feeDelta) * 100) / 100;
  if (projectedDailySpend > input.maxSpendPerDayInr) {
    return {
      allowCodAutoPlace: false,
      reason: `Payable total with fees would bring daily spend to ₹${projectedDailySpend}, exceeding Daily Guardrail ₹${input.maxSpendPerDayInr}`,
      batchItemTotalInr,
      batchQuantity,
    };
  }

  return {
    allowCodAutoPlace: true,
    reason: `Clean Cart verified (${batchQuantity} item(s), payable ₹${input.payableTotalInr} <= ₹${maxAllowedTotal})`,
    batchItemTotalInr,
    batchQuantity,
  };
}
