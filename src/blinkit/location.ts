import type { Locator, Page } from 'playwright';
import type { LocationConfig, LocationSwitchResult } from '../types.js';
import { detectChallenge } from '../browser/challengeDetector.js';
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

function getLocationSearchInput(page: Page): Locator {
  return page
    .locator(
      'input[name="select-locality"], input[placeholder*="delivery location" i], input[placeholder*="search delivery" i]'
    )
    .first();
}

async function openLocationModal(page: Page): Promise<boolean> {
  const searchInput = getLocationSearchInput(page);
  if (await searchInput.isVisible().catch(() => false)) {
    return true;
  }

  const triggerSelectors = [
    '[class*="LocationBar"]',
    '[data-testid*="location"]',
    'header div:has-text("Delivery in")',
    'header button:has-text("Select Location")',
  ];

  for (let attempt = 0; attempt < 2; attempt++) {
    for (const selector of triggerSelectors) {
      const el = page.locator(selector).first();
      if (await el.isVisible().catch(() => false)) {
        await el.click().catch(() => undefined);
        const appeared = await searchInput
          .waitFor({ state: 'visible', timeout: 3000 })
          .then(() => true)
          .catch(() => false);
        if (appeared) {
          // Wait briefly for Blinkit's "Your saved addresses" API list to finish hydrating
          await page.waitForTimeout(1800);
          return true;
        }
      }
    }
    await page.waitForTimeout(1000);
  }

  return searchInput.isVisible().catch(() => false);
}

/**
 * Uses Playwright's real pointer `.click()` on the first visible text match
 * located OUTSIDE `<header>` (i.e. inside Blinkit's open location modal).
 */
async function clickSavedAddressByText(page: Page, needle: string): Promise<boolean> {
  const clean = needle.trim();
  if (!clean) return false;

  const headerBottom = await page
    .evaluate(() => {
      const header = document.querySelector('header');
      return header ? header.getBoundingClientRect().bottom : 80;
    })
    .catch(() => 80);

  const matches = await page.getByText(clean, { exact: false }).all().catch(() => []);
  for (const candidate of matches) {
    const visible = await candidate.isVisible().catch(() => false);
    if (!visible) continue;

    const box = await candidate.boundingBox().catch(() => null);
    if (!box || box.width < 10 || box.height < 10) continue;
    // Skip matches inside the top header bar itself
    if (box.y + box.height / 2 <= headerBottom) continue;

    await candidate.scrollIntoViewIfNeeded().catch(() => undefined);
    await candidate.click({ timeout: 5000 }).catch(() => undefined);
    return true;
  }

  return false;
}

async function readModalPreviewNearInput(page: Page): Promise<string> {
  return page
    .evaluate(() => {
      const input = document.querySelector<HTMLElement>(
        'input[name="select-locality"], input[placeholder*="delivery location" i]'
      );
      if (!input) return '';
      let container: HTMLElement | null = input.parentElement;
      for (let i = 0; i < 6 && container; i++) {
        const txt = (container.innerText || '').replace(/\s+/g, ' ').trim();
        if (txt.length >= 40) {
          return txt.slice(0, 380);
        }
        container = container.parentElement;
      }
      return '';
    })
    .catch(() => '');
}

async function waitForHeaderMatch(
  page: Page,
  location: LocationConfig,
  maxWaitMs = 4000
): Promise<{ matched: boolean; observedHeaderText?: string }> {
  const steps = Math.max(1, Math.ceil(maxWaitMs / 500));
  let afterHeader = await readHeaderLocationText(page);
  for (let i = 0; i < steps; i++) {
    if (verifyHeaderMatchesLocation(afterHeader, location)) {
      return { matched: true, observedHeaderText: afterHeader };
    }
    await page.waitForTimeout(500);
    afterHeader = await readHeaderLocationText(page);
  }
  return { matched: false, observedHeaderText: afterHeader };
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
  // Always navigate back to Blinkit's homepage before switching Locations —
  // search (/s/) and product (/prn/) pages hide Blinkit's delivery location bar.
  let isHomePage = false;
  try {
    const parsed = new URL(page.url());
    isHomePage = parsed.hostname.includes('blinkit.com') && parsed.pathname === '/';
  } catch {
    isHomePage = false;
  }

  if (!isHomePage) {
    await page.goto('https://blinkit.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // Wait up to 12s for Blinkit's SPA header to hydrate (spare Android ARM CPUs can be slow).
    await page
      .locator('[class*="LocationBar"], header div:has-text("Delivery in"), header button:has-text("Select Location"), header')
      .first()
      .waitFor({ state: 'visible', timeout: 12_000 })
      .catch(() => undefined);
    await page.waitForTimeout(1500);
  }

  const challenge = await detectChallenge(page);
  if (challenge.blocked) {
    return {
      switched: false,
      observedHeaderText: undefined,
      reason: `Blocked before Location switch (${challenge.kind}): ${challenge.details}`,
    };
  }

  const currentHeader = await readHeaderLocationText(page);
  if (verifyHeaderMatchesLocation(currentHeader, location)) {
    return {
      switched: true,
      observedHeaderText: currentHeader,
    };
  }

  const modalOpened = await openLocationModal(page);
  if (!modalOpened) {
    const title = await page.title().catch(() => '');
    const snippet = await page
      .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 180))
      .catch(() => '');
    return {
      switched: false,
      observedHeaderText: currentHeader,
      reason: `Could not open Blinkit delivery location modal (url="${page.url()}", title="${title}", body="${snippet}")`,
    };
  }

  // 1. Try selecting a saved Blinkit address card (addressMatch first to pick the exact
  //    saved address card, e.g. "Axis securities", then verifyText as fallback).
  const matchNeedles = Array.from(
    new Set(
      [location.addressMatch.trim(), location.verifyText?.trim()].filter(
        (v): v is string => Boolean(v && v.length > 0)
      )
    )
  );

  for (const needle of matchNeedles) {
    const clicked = await clickSavedAddressByText(page, needle);
    if (!clicked) continue;
    const check = await waitForHeaderMatch(page, location, 3500);
    if (check.matched) {
      logger.info('Verified Blinkit Location switch (saved address)', {
        location: location.name,
        header: check.observedHeaderText,
      });
      return {
        switched: true,
        observedHeaderText: check.observedHeaderText,
      };
    }
    // Re-open modal if clicking closed it without matching verifyText
    await openLocationModal(page);
  }

  // 2. Fallback: type searchQuery into Blinkit's location search input and click top suggestion
  if (location.searchQuery.trim()) {
    const input = getLocationSearchInput(page);
    if (await input.isVisible().catch(() => false)) {
      await input.fill('');
      await input.fill(location.searchQuery.trim());
      await page.waitForTimeout(2000);

      // Click the first suggestion matching verifyText or searchQuery below the input
      const clickedSuggestion =
        (location.verifyText ? await clickSavedAddressByText(page, location.verifyText) : false) ||
        (await page
          .locator('[class*="LocationSearchList" i] > div, [role="option"], [class*="address-suggestion" i]')
          .first()
          .click({ timeout: 3000 })
          .then(() => true)
          .catch(() => false));

      if (clickedSuggestion) {
        const check = await waitForHeaderMatch(page, location, 4000);
        if (check.matched) {
          logger.info('Verified Blinkit Location switch (search suggestion)', {
            location: location.name,
            header: check.observedHeaderText,
          });
          return {
            switched: true,
            observedHeaderText: check.observedHeaderText,
          };
        }
      }
    }
  }

  const modalPreview = await readModalPreviewNearInput(page);
  const afterHeader = await readHeaderLocationText(page);

  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(400);

  const expected = getExpectedVerifyText(location);
  return {
    switched: false,
    observedHeaderText: afterHeader,
    reason:
      `Fail-closed verification failed for "${location.name}": expected header containing "${expected}", observed "${afterHeader ?? '<unreadable>'}"` +
      (modalPreview ? ` | modal preview: "${modalPreview}"` : ''),
  };
}
