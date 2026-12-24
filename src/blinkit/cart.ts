import type { Page } from 'playwright';
import type { AppConfig } from '../config/schema.js';
import type { StateStore } from '../state/store.js';
import type {
  CartCandidate,
  CartCycleExecutionResult,
  CartedItemSummary,
  LocationConfig,
} from '../types.js';
import { detectChallenge } from '../browser/challengeDetector.js';
import { evaluateCleanCartCheckout } from './cartPolicy.js';
import { readCartBadgeCount } from './location.js';
import { parseCartCountText, parsePayableTotalText, parsePriceInr } from './parser.js';
import { logger } from '../utils/logger.js';

async function verifyVisibleProductPrice(page: Page, maxPriceInr: number): Promise<number | null> {
  const priceText = await page
    .evaluate(() => {
      const text = (document.body?.innerText ?? '').slice(0, 1500);
      const match = /₹\s*\d+(?:\.\d{1,2})?/.exec(text);
      return match?.[0] ?? '';
    })
    .catch(() => '');

  const parsed = parsePriceInr(priceText);
  if (parsed !== null && parsed > maxPriceInr) {
    return parsed;
  }
  return null;
}

async function addSingleItemToCart(page: Page, candidate: CartCandidate): Promise<number> {
  await page.goto(candidate.product.url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
  await page.waitForTimeout(2000);

  const overCapPrice = await verifyVisibleProductPrice(page, candidate.effectiveMaxPriceInr);
  if (overCapPrice !== null) {
    logger.warn('Aborted cart add: live page price exceeded cap', {
      product: candidate.product.name,
      observedPrice: overCapPrice,
      cap: candidate.effectiveMaxPriceInr,
    });
    return 0;
  }

  const addButton = page
    .locator('button, div[role="button"]')
    .filter({ hasText: /^(add|add to cart)$/i })
    .first();

  if (!(await addButton.isVisible().catch(() => false))) {
    logger.warn('ADD button not visible on product page', {
      product: candidate.product.name,
      url: candidate.product.url,
    });
    return 0;
  }

  await addButton.click();
  await page.waitForTimeout(1500);

  // Verify ADD transitioned to a stepper ("1") or cart badge incremented.
  const stepperVisible = await page
    .locator('button:has-text("+"), div[role="button"]:has-text("+")')
    .first()
    .isVisible()
    .catch(() => false);

  if (!stepperVisible) {
    logger.warn('Could not confirm ADD button transitioned to quantity stepper', {
      product: candidate.product.name,
    });
    return 0;
  }

  let addedQty = 1;
  while (addedQty < candidate.desiredQty) {
    const plusButton = page
      .locator('button:has-text("+"), div[role="button"]:has-text("+")')
      .first();
    if (!(await plusButton.isVisible().catch(() => false))) break;
    await plusButton.click();
    await page.waitForTimeout(800);
    addedQty += 1;
  }

  return addedQty;
}

async function openCartAndReadCheckoutSummary(page: Page): Promise<{
  finalCheckoutItemCount: number | null;
  payableTotalInr: number | null;
}> {
  const cartTrigger = page
    .locator(
      '[class*="CartButton"], [data-testid*="cart"], header button:has-text("item"), header div[role="button"]:has-text("item")'
    )
    .first();

  if (await cartTrigger.isVisible().catch(() => false)) {
    await cartTrigger.click().catch(() => undefined);
    await page.waitForTimeout(1800);
  }

  const drawerText = await page
    .evaluate(() => (document.body?.innerText ?? '').slice(0, 6000))
    .catch(() => '');

  const badgeCount = await readCartBadgeCount(page);
  const finalCheckoutItemCount = badgeCount ?? parseCartCountText(drawerText);
  const payableTotalInr = parsePayableTotalText(drawerText);

  // Click Proceed / Proceed to Pay to open Blinkit's payment screen (stopping before payment).
  const proceedButton = page
    .locator('button, div[role="button"]')
    .filter({ hasText: /proceed/i })
    .first();
  if (await proceedButton.isVisible().catch(() => false)) {
    await proceedButton.click().catch(() => undefined);
    await page.waitForTimeout(2000);
  }

  const paymentScreenText = await page
    .evaluate(() => (document.body?.innerText ?? '').slice(0, 6000))
    .catch(() => '');
  const paymentTotal = parsePayableTotalText(paymentScreenText) ?? payableTotalInr;

  return {
    finalCheckoutItemCount,
    payableTotalInr: paymentTotal,
  };
}

async function attemptCodOrderPlacement(page: Page): Promise<boolean> {
  const codOption = page
    .locator('div, label, button, span')
    .filter({ hasText: /cash on delivery|pay on delivery/i })
    .first();

  if (!(await codOption.isVisible().catch(() => false))) {
    return false;
  }

  await codOption.click().catch(() => undefined);
  await page.waitForTimeout(1200);

  const placeOrderButton = page
    .locator('button, div[role="button"]')
    .filter({ hasText: /place order|pay on delivery|confirm order/i })
    .first();

  if (!(await placeOrderButton.isVisible().catch(() => false))) {
    return false;
  }

  await placeOrderButton.click();
  await page.waitForTimeout(2500);
  return true;
}

export async function executeCartCycle(params: {
  page: Page;
  location: LocationConfig;
  selected: CartCandidate[];
  config: AppConfig;
  store: StateStore;
}): Promise<CartCycleExecutionResult> {
  const { page, location, selected, config, store } = params;

  if (selected.length === 0) {
    return {
      status: 'SKIPPED',
      items: [],
      preExistingCartCount: null,
      payableTotalInr: null,
      reason: 'No qualifying items selected for Cart Cycle',
    };
  }

  const initialCartItemCount = await readCartBadgeCount(page);

  if (config.autoCart.dryRun) {
    const plannedItems: CartedItemSummary[] = selected.map((c) => ({
      product: c.product,
      classification: c.classification,
      quantity: c.desiredQty,
      unitPriceInr: c.product.priceInr,
      lineTotalInr: Math.round(c.product.priceInr * c.desiredQty * 100) / 100,
    }));
    return {
      status: 'DRY_RUN',
      items: plannedItems,
      preExistingCartCount: initialCartItemCount,
      payableTotalInr: null,
      reason: 'autoCart.dryRun is true — no live cart clicks performed',
    };
  }

  const addedItems: CartedItemSummary[] = [];

  for (const candidate of selected) {
    const preChallenge = await detectChallenge(page);
    if (preChallenge.blocked) {
      return {
        status: 'CHALLENGE_BLOCKED',
        items: addedItems,
        preExistingCartCount: initialCartItemCount,
        payableTotalInr: null,
        reason: preChallenge.details ?? 'Blocked by Blinkit challenge',
        challenge: preChallenge,
      };
    }

    const qtyAdded = await addSingleItemToCart(page, candidate);
    if (qtyAdded <= 0) continue;

    const lineTotalInr = Math.round(candidate.product.priceInr * qtyAdded * 100) / 100;
    store.recordCartedItem({
      locationName: location.name,
      productId: candidate.product.id,
      quantity: qtyAdded,
      lineTotalInr,
    });

    addedItems.push({
      product: candidate.product,
      classification: candidate.classification,
      quantity: qtyAdded,
      unitPriceInr: candidate.product.priceInr,
      lineTotalInr,
    });
  }

  if (addedItems.length === 0) {
    return {
      status: 'FAILED',
      items: [],
      preExistingCartCount: initialCartItemCount,
      payableTotalInr: null,
      reason: 'Failed to confirm ADD on any selected item in this Cart Cycle',
    };
  }

  let finalCheckoutItemCount: number | null = null;
  let payableTotalInr: number | null = null;

  if (config.autoCart.openCheckoutOnAdd) {
    const summary = await openCartAndReadCheckoutSummary(page);
    finalCheckoutItemCount = summary.finalCheckoutItemCount;
    payableTotalInr = summary.payableTotalInr;
    await page.bringToFront().catch(() => undefined);
  }

  const postChallenge = await detectChallenge(page);
  if (postChallenge.blocked) {
    store.lockCartCycleAtCheckout(location.name, true);
    return {
      status: 'CHALLENGE_BLOCKED',
      items: addedItems,
      preExistingCartCount: initialCartItemCount,
      payableTotalInr,
      reason: postChallenge.details ?? 'Challenge appeared on checkout screen',
      challenge: postChallenge,
    };
  }

  const daily = store.getDailyGuardrail();
  const cleanCartCheck = evaluateCleanCartCheckout({
    fastBuyEnabled: config.autoCart.fastBuy.enabled,
    paymentMode: config.autoCart.fastBuy.paymentMode,
    items: addedItems,
    initialCartItemCount,
    finalCheckoutItemCount,
    payableTotalInr,
    maxCheckoutFeesInr: config.autoCart.fastBuy.maxCheckoutFeesInr,
    dailySpendSoFarInr: daily.spendInr,
    maxSpendPerDayInr: config.autoCart.maxSpendPerDayInr,
    dailyOrdersPlaced: daily.ordersPlaced,
    maxOrdersPerDay: config.autoCart.fastBuy.maxOrdersPerDay,
  });

  if (cleanCartCheck.allowCodAutoPlace && payableTotalInr !== null) {
    const placed = await attemptCodOrderPlacement(page);
    if (placed) {
      store.recordCodOrderPlaced({
        actualPayableTotalInr: payableTotalInr,
        batchItemTotalInr: cleanCartCheck.batchItemTotalInr,
      });
      return {
        status: 'COD_ORDER_PLACED',
        items: addedItems,
        preExistingCartCount: initialCartItemCount,
        payableTotalInr,
        reason: cleanCartCheck.reason,
      };
    }

    // COD button unavailable — fail closed back to pause_at_payment
    store.lockCartCycleAtCheckout(location.name, config.autoCart.pauseAfterCart);
    return {
      status: 'PAUSED_AT_PAYMENT',
      items: addedItems,
      preExistingCartCount: initialCartItemCount,
      payableTotalInr,
      fallbackNotice:
        'Cash on Delivery option was unavailable on Blinkit checkout — paused cleanly at payment screen.',
      reason: 'COD option unavailable; fell back to pause_at_payment',
    };
  }

  const fallbackNotice =
    config.autoCart.fastBuy.paymentMode === 'cod_auto_place'
      ? cleanCartCheck.reason
      : undefined;

  store.lockCartCycleAtCheckout(location.name, config.autoCart.pauseAfterCart);
  return {
    status: 'PAUSED_AT_PAYMENT',
    items: addedItems,
    preExistingCartCount: initialCartItemCount,
    payableTotalInr,
    fallbackNotice,
    reason: 'Items added to cart and paused cleanly on Blinkit payment screen',
  };
}
