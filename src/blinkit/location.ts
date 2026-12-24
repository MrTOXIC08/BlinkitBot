import type { Page } from 'playwright';
import type { LocationConfig, LocationSwitchResult } from '../types.js';
import { parseCartCountText } from './parser.js';
import { logger } from '../utils/logger.js';

export function getExpectedVerifyText(location: LocationConfig): string {
  return (
    location.verifyText?.trim() ||
    location.addressMatch.trim() ||
    location.searchQuery.trim() ||
    location.name.trim()
  );
}

export function verifyHeaderMatchesLocation(
  observedHeaderText: string | undefined,
  location: LocationConfig
): boolean {
  if (!observedHeaderText) return false;
  const expected = getExpectedVerifyText(location).toLowerCase();
  if (!expected) return true;
  return observedHeaderText.toLowerCase().includes(expected);
}

export async function readHeaderLocationText(page: Page): Promise<string | undefined> {
  const candidates = [
    '[class*="LocationBar"]',
    '[class*="location-bar"]',
    '[data-testid*="location"]',
    'header [class*="address" i]',
    'header button:has-text("Delivery")',
    'header div:has-text("Delivery in")',
  ];

  for (const selector of candidates) {
    const loc = page.locator(selector).first();
    const visible = await loc.isVisible().catch(() => false);
    if (!visible) continue;
    const text = (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (text.length >= 3) {
      return text.slice(0, 180);
    }
  }

  // Fallback: inspect top-of-page header text
  const fallback = await page
    .evaluate(() => {
      const header = document.querySelector('header');
      return header ? header.innerText.replace(/\s+/g, ' ').trim().slice(0, 220) : '';
    })
    .catch(() => '');

  return fallback.length > 0 ? fallback : undefined;
}

export async function readCartBadgeCount(page: Page): Promise<number | null> {
  const selectors = [
    '[class*="CartButton"]',
    '[data-testid*="cart"]',
    'header button:has-text("Cart")',
    'header button:has-text("item")',
    'header div[role="button"]:has-text("Cart")',
    'header div[role="button"]:has-text("item")',
  ];

  for (const selector of selectors) {
    const el = page.locator(selector).first();
    const visible = await el.isVisible().catch(() => false);
    if (!visible) continue;
    const text = (await el.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const count = parseCartCountText(text);
    if (count !== null) {
      return count;
    }
  }

  return null;
}

/**
 * Switches Blinkit's active delivery Location and enforces FAIL-CLOSED header verification.
 * If Blinkit's header does not confirm the requested Location, returns switched: false
 * so the caller aborts scraping instead of cross-contaminating another Location's Baseline.
 */
export async function switchToLocation(
  page: Page,
  location: LocationConfig
): Promise<LocationSwitchResult> {
  if (!page.url().includes('blinkit.com')) {
    await page.goto('https://blinkit.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
  }

  const currentHeader = await readHeaderLocationText(page);
  if (verifyHeaderMatchesLocation(currentHeader, location)) {
    return {
      switched: true,
      observedHeaderText: currentHeader,
    };
  }

  const triggerSelectors = [
    '[class*="LocationBar"]',
    '[data-testid*="location"]',
    'header div:has-text("Delivery in")',
    'header button:has-text("Select Location")',
  ];

  let opened = false;
  for (const selector of triggerSelectors) {
    const el = page.locator(selector).first();
    if (await el.isVisible().catch(() => false)) {
      await el.click().catch(() => undefined);
      await page.waitForTimeout(1000);
      opened = true;
      break;
    }
  }

  if (!opened) {
    return {
      switched: false,
      observedHeaderText: currentHeader,
      reason: 'Could not locate Blinkit delivery location header trigger',
    };
  }

  // Try selecting a saved Blinkit address first when addressMatch is configured.
  let clickedAddress = false;
  if (location.addressMatch.trim()) {
    const savedAddress = page
      .locator(`div[role="button"], li, button, div[class*="Address" i]`)
      .filter({ hasText: new RegExp(location.addressMatch.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') })
      .first();

    if (await savedAddress.isVisible().catch(() => false)) {
      await savedAddress.click().catch(() => undefined);
      clickedAddress = true;
      await page.waitForTimeout(1800);
    }
  }

  // Otherwise type searchQuery into Blinkit's location search input and pick the top match.
  if (!clickedAddress && location.searchQuery.trim()) {
    const input = page
      .locator(
        'input[name="select-locality"], input[placeholder*="delivery location" i], input[placeholder*="search" i]'
      )
      .first();

    if (await input.isVisible().catch(() => false)) {
      await input.fill(location.searchQuery.trim());
      await page.waitForTimeout(1500);

      const suggestion = page
        .locator('[class*="LocationSearchList" i] > div, [role="option"], [class*="address-suggestion" i]')
        .first();
      if (await suggestion.isVisible().catch(() => false)) {
        await suggestion.click().catch(() => undefined);
        clickedAddress = true;
        await page.waitForTimeout(2000);
      }
    }
  }

  // Close modal if it lingered so header is readable
  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(800);

  const afterHeader = await readHeaderLocationText(page);
  if (verifyHeaderMatchesLocation(afterHeader, location)) {
    logger.info('Verified Blinkit Location switch', {
      location: location.name,
      header: afterHeader,
    });
    return {
      switched: true,
      observedHeaderText: afterHeader,
    };
  }

  const expected = getExpectedVerifyText(location);
  return {
    switched: false,
    observedHeaderText: afterHeader,
    reason: `Fail-closed verification failed for "${location.name}": expected header containing "${expected}", observed "${afterHeader ?? '<unreadable>'}"`,
  };
}
