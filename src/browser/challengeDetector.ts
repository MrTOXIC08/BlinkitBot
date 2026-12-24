import type { Page } from 'playwright';
import type { ChallengeCheckResult } from '../types.js';

/**
 * Pure read-only inspection for anti-bot challenges, login prompts, or unserviceable location.
 * BlinkitBot NEVER attempts to solve, click through, or bypass CAPTCHAs or auth walls.
 */
export async function detectChallenge(page: Page): Promise<ChallengeCheckResult> {
  const url = page.url().toLowerCase();
  const title = (await page.title().catch(() => '')).toLowerCase();

  // 1. Cloudflare / Turnstile / CAPTCHA detection
  if (
    url.includes('/cdn-cgi/challenge') ||
    title.includes('just a moment') ||
    title.includes('attention required') ||
    title.includes('verify you are human') ||
    title.includes('access denied')
  ) {
    return {
      blocked: true,
      kind: 'CAPTCHA',
      details: `Verification challenge page detected (title: "${title || 'unknown'}"). Please solve it manually in the browser.`,
    };
  }

  const captchaFrameCount = await page
    .locator(
      'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"]'
    )
    .count()
    .catch(() => 0);

  if (captchaFrameCount > 0) {
    return {
      blocked: true,
      kind: 'CAPTCHA',
      details: 'CAPTCHA / Turnstile iframe detected. Please complete verification manually.',
    };
  }

  const bodySnippet = await page
    .evaluate(() => (document.body?.innerText ?? '').slice(0, 2500))
    .catch(() => '');
  const lowerBody = bodySnippet.toLowerCase();

  if (
    lowerBody.includes('verify you are human') ||
    lowerBody.includes('checking your browser') ||
    lowerBody.includes('enable javascript and cookies to continue')
  ) {
    return {
      blocked: true,
      kind: 'CAPTCHA',
      details: 'Human verification prompt detected on Blinkit. Please resolve manually.',
    };
  }

  // 2. Blinkit login / OTP modal detection
  const loginModalVisible = await page
    .locator(
      'text=/log in or sign up/i, text=/enter mobile number/i, text=/otp verification/i'
    )
    .first()
    .isVisible()
    .catch(() => false);

  if (loginModalVisible) {
    return {
      blocked: true,
      kind: 'LOGIN',
      details:
        'Blinkit login / OTP modal is visible. Re-authenticate via `npm run setup` or complete OTP in the open browser.',
    };
  }

  // 3. Unserviceable location detection
  if (
    lowerBody.includes('not available at your location') ||
    lowerBody.includes("we don't deliver here yet") ||
    lowerBody.includes('currently unavailable at your location')
  ) {
    return {
      blocked: true,
      kind: 'LOCATION',
      details: 'Selected Blinkit Location is currently reported as unserviceable.',
    };
  }

  return { blocked: false };
}
