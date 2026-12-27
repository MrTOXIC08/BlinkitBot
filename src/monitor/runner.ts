import type { Page } from 'playwright';
import type { AppConfig, EnvSecrets } from '../config/schema.js';
import {
  meetsPriority,
  type LocationConfig,
  type WatchPriority,
} from '../types.js';
import { classifyProduct } from '../filter/classifier.js';
import { openBrowserSession } from '../browser/session.js';
import {
  readCartBadgeCount,
  readHeaderLocationText,
  switchToLocation,
  verifyHeaderMatchesLocation,
} from '../blinkit/location.js';
import { scrapeLocation } from '../blinkit/scraper.js';
import { selectCartBatch } from '../blinkit/cartPolicy.js';
import { executeCartCycle } from '../blinkit/cart.js';
import { StateStore } from '../state/store.js';
import { TelegramNotifier } from '../notify/telegram.js';
import { CallMeBotClient, formatGrailCallText } from '../notify/callmebot.js';
import { TelegramCommandPoller } from '../notify/telegramCommands.js';
import { logger } from '../utils/logger.js';

export interface RunnerCliOverrides {
  once?: boolean;
  dryRun?: boolean;
  alertsOnly?: boolean;
  alertMinPriorityOverride?: WatchPriority;
}

function getEnabledLocations(config: AppConfig): LocationConfig[] {
  const enabled = config.locations.filter((loc) => loc.enabled);
  if (enabled.length > 0) return enabled;
  return [
    {
      name: 'Default',
      addressMatch: '',
      searchQuery: '',
      enabled: true,
      autoCart: true,
    },
  ];
}

function computeSleepMs(intervalSeconds: number, jitterSeconds: number): number {
  const jitter = jitterSeconds > 0 ? Math.floor(Math.random() * (jitterSeconds + 1)) : 0;
  return (intervalSeconds + jitter) * 1000;
}

async function resolveLocationsForTick(params: {
  page: Page;
  enabledLocations: LocationConfig[];
  store: StateStore;
  notifier: TelegramNotifier;
}): Promise<LocationConfig[]> {
  const { page, enabledLocations, store, notifier } = params;
  if (enabledLocations.length <= 1) {
    return enabledLocations;
  }

  // Personal grocery cart-wipe guard: if Blinkit's cart badge shows pre-existing items,
  // stay on the currently active Location instead of rotating to other dark stores.
  // Ensure we're on the Blinkit homepage so both header location text and cart badge are visible.
  let isHomePage = false;
  try {
    const parsed = new URL(page.url());
    isHomePage = parsed.hostname.includes('blinkit.com') && parsed.pathname === '/';
  } catch {
    isHomePage = false;
  }
  if (!isHomePage) {
    await page.goto('https://blinkit.com/', { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await page.waitForTimeout(1800);
  }

  const cartCount = await readCartBadgeCount(page);
  if (cartCount !== null && cartCount > 0) {
    const currentHeader = await readHeaderLocationText(page);
    const matchingCurrent = enabledLocations.find((loc) =>
      verifyHeaderMatchesLocation(currentHeader, loc)
    );

    if (!store.getCartRotationNoticeSent()) {
      store.setCartRotationNoticeSent(true);
      await notifier
        .notify({
          kind: 'NOTICE',
          title: 'Multi-Location Rotation Paused (Cart Non-Empty)',
          message:
            `Detected ${cartCount} pre-existing item(s) in your Blinkit cart. ` +
            (matchingCurrent
              ? `Staying on ${matchingCurrent.name} and skipping other Locations until your cart is empty so Blinkit does not wipe your cart.`
              : `Skipping Location switching until your cart is empty so Blinkit does not wipe your cart.`),
        })
        .catch(() => undefined);
    }

    return matchingCurrent ? [matchingCurrent] : [];
  }

  if (cartCount === 0 && store.getCartRotationNoticeSent()) {
    store.setCartRotationNoticeSent(false);
  }

  return enabledLocations;
}

export async function runMonitor(
  baseConfig: AppConfig,
  env: EnvSecrets,
  overrides: RunnerCliOverrides = {}
): Promise<void> {
  const config: AppConfig = {
    ...baseConfig,
    autoCart: {
      ...baseConfig.autoCart,
      enabled: overrides.alertsOnly ? false : baseConfig.autoCart.enabled,
      dryRun: overrides.dryRun ? true : baseConfig.autoCart.dryRun,
    },
  };

  const store = new StateStore();
  const notifier = new TelegramNotifier({
    botToken: env.telegramBotToken,
    chatId: env.telegramChatId,
    includeProductImage: config.notifications.includeProductImage,
  });

  const callMeBot =
    config.notifications.grailCall.enabled && env.callMeBotUser
      ? new CallMeBotClient({
          user: env.callMeBotUser,
          lang: config.notifications.grailCall.lang,
          repeat: config.notifications.grailCall.repeat,
        })
      : null;

  let lastPollCompletedAt: Date | null = null;

  const commandPoller =
    config.notifications.enableTelegramCommands && !overrides.once
      ? new TelegramCommandPoller({
          botToken: env.telegramBotToken,
          authorizedChatId: env.telegramChatId,
          store,
          config,
          notifier,
          getLastPollCompletedAt: () => lastPollCompletedAt,
        })
      : null;

  const session = await openBrowserSession({
    browserConfig: config.browser,
    headless: config.polling.headless,
  });

  let shuttingDown = false;
  const handleShutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}; shutting down cleanly`);
    commandPoller?.stop();
    store.save();
    await session.close();
  };

  process.once('SIGINT', () => void handleShutdown('SIGINT'));
  process.once('SIGTERM', () => void handleShutdown('SIGTERM'));

  commandPoller?.start();

  const enabledLocations = getEnabledLocations(config);
  logger.info('BlinkitBot monitor started', {
    locations: enabledLocations.map((l) => l.name),
    alertThreshold:
      overrides.alertMinPriorityOverride ??
      store.getEffectiveAlertMinPriority(config.notifications.minPriority),
    cartThreshold: config.autoCart.minPriority,
    autoCartEnabled: config.autoCart.enabled,
    dryRun: config.autoCart.dryRun,
  });

  try {
    while (!shuttingDown) {
      const runtime = store.getRuntimeOverrides();
      const activeCycle = store.getActiveCartCycle();

      // Global pause across ALL Locations while paused or locked at checkout.
      if (runtime.paused || activeCycle.lockedAtCheckout) {
        logger.debug('Bot is globally paused; skipping poll tick', {
          reason: runtime.pauseReason ?? 'Cart Cycle locked at checkout',
        });
        if (overrides.once) break;
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }

      const tickLocations = await resolveLocationsForTick({
        page: session.page,
        enabledLocations,
        store,
        notifier,
      });

      for (let i = 0; i < tickLocations.length; i++) {
        if (shuttingDown) break;
        if (store.getRuntimeOverrides().paused || store.getActiveCartCycle().lockedAtCheckout) {
          break;
        }

        const location = tickLocations[i]!;

        // Switch Location with fail-closed header verification when rotating or verifying.
        if (config.locations.filter((l) => l.enabled).length > 1 || location.verifyText) {
          const switchRes = await switchToLocation(session.page, location);
          if (!switchRes.switched) {
            logger.warn('Aborting Location pass due to fail-closed switch verification failure', {
              location: location.name,
              reason: switchRes.reason,
            });
            const health = store.recordLocationSwitchFailure(location.name);
            if (health.shouldAlert) {
              await notifier
                .notify({
                  kind: 'NOTICE',
                  title: `Location Switch Failing (${location.name})`,
                  message:
                    `Failed to verify switch to "${location.name}" ${health.consecutiveFailures} consecutive times. ` +
                    `Last reason: ${switchRes.reason ?? 'Header mismatch'}. Skipping this Location until resolved.`,
                })
                .catch(() => undefined);
            }
            continue;
          }
          store.recordLocationSwitchSuccess(location.name);
        }

        const effectiveConfig = store.getEffectiveConfig(config);

        const scrapeRes = await scrapeLocation(session.page, effectiveConfig, {
          locationName: location.name,
        });

        if (scrapeRes.challenge.blocked) {
          const reason =
            scrapeRes.challenge.details ?? 'Blinkit presented a verification or login prompt';
          logger.warn('Challenge detected; persisting global pause', {
            location: location.name,
            kind: scrapeRes.challenge.kind,
          });
          store.setPaused(true, reason);
          await notifier
            .notify({
              kind: 'BOT_PAUSED',
              locationName: location.name,
              challengeKind: scrapeRes.challenge.kind,
              reason,
            })
            .catch(() => undefined);
          break;
        }

        const classified = scrapeRes.products.map((product) => ({
          product,
          classification: classifyProduct(product, effectiveConfig),
        }));

        const reconciled = store.reconcileLocationScrape({
          locationName: location.name,
          observed: classified,
          searchScrapeFailedOrEmpty: scrapeRes.searchScrapeFailedOrEmpty,
          renotifyCooldownMinutes: config.notifications.renotifyCooldownMinutes,
        });

        // Baseline pass: send 1 shelf digest, zero Stock Drop alerts/calls/carting.
        if (reconciled.isBaseline) {
          const highlights = reconciled.baselineInStock.filter((entry) =>
            meetsPriority(entry.classification.priority, 'WISHLIST')
          );
          logger.info('Recorded Location Baseline', {
            location: location.name,
            inStockQualifying: reconciled.baselineInStock.length,
            highlights: highlights.length,
          });
          await notifier
            .notify({
              kind: 'BASELINE_DIGEST',
              locationName: location.name,
              totalInStock: reconciled.baselineInStock.length,
              highlights,
            })
            .catch((err) => {
              logger.warn('Failed to send Baseline Digest', {
                error: err instanceof Error ? err.message : String(err),
              });
            });
        } else {
          const effectiveAlertThreshold =
            overrides.alertMinPriorityOverride ??
            store.getEffectiveAlertMinPriority(config.notifications.minPriority);

          // 1. Fire Telegram alerts (+ CallMeBot Grail calls) for genuine Stock Drops
          for (const drop of reconciled.stockDrops) {
            if (!meetsPriority(drop.classification.priority, effectiveAlertThreshold)) {
              continue;
            }
            await notifier
              .notify({
                kind: 'STOCK_DROP',
                locationName: location.name,
                product: drop.product,
                classification: drop.classification,
              })
              .then(() => store.markNotified(location.name, drop.product.id))
              .catch((err) => {
                logger.warn('Failed to send Stock Drop alert', {
                  product: drop.product.name,
                  error: err instanceof Error ? err.message : String(err),
                });
              });

            if (
              drop.classification.priority === 'GRAIL' &&
              callMeBot &&
              store.canPlaceGrailCall(config.notifications.grailCall.cooldownMinutes)
            ) {
              const callText = formatGrailCallText({
                locationName: location.name,
                productName: drop.product.name,
                priceInr: drop.product.priceInr,
              });
              const callRes = await callMeBot.placeCall(callText);
              if (callRes.ok) {
                store.markGrailCallSent();
              }
            }
          }

          // 2. Optional steady-state reminders (never trigger CallMeBot or auto-cart)
          for (const reminder of reconciled.reminders) {
            if (!meetsPriority(reminder.classification.priority, effectiveAlertThreshold)) {
              continue;
            }
            await notifier
              .notify({
                kind: 'STOCK_DROP',
                locationName: location.name,
                product: reminder.product,
                classification: reminder.classification,
                isReminder: true,
              })
              .then(() => store.markNotified(location.name, reminder.product.id))
              .catch(() => undefined);
          }

          // 3. Priority-sorted Cart Cycle batching (only on genuine Stock Drops)
          if (reconciled.stockDrops.length > 0) {
            const batchPlan = selectCartBatch({
              location,
              drops: reconciled.stockDrops,
              config: effectiveConfig,
              activeCartCycle: store.getActiveCartCycle(),
              dailyGuardrail: store.getDailyGuardrail(),
            });

            if (batchPlan.selected.length > 0) {
              const execRes = await executeCartCycle({
                page: session.page,
                location,
                selected: batchPlan.selected,
                config: effectiveConfig,
                store,
              });

              if (execRes.status === 'CHALLENGE_BLOCKED') {
                store.setPaused(true, execRes.reason);
                await notifier
                  .notify({
                    kind: 'BOT_PAUSED',
                    locationName: location.name,
                    challengeKind: execRes.challenge?.kind,
                    reason: execRes.reason,
                  })
                  .catch(() => undefined);
                break;
              }

              if (
                execRes.status === 'PAUSED_AT_PAYMENT' ||
                execRes.status === 'COD_ORDER_PLACED' ||
                execRes.status === 'DRY_RUN'
              ) {
                const batchItemTotalInr =
                  Math.round(
                    execRes.items.reduce((sum, item) => sum + item.lineTotalInr, 0) * 100
                  ) / 100;
                const daily = store.getDailyGuardrail();
                const remainingDaily = Math.max(
                  0,
                  Math.round((config.autoCart.maxSpendPerDayInr - daily.spendInr) * 100) / 100
                );

                const alertKind =
                  execRes.status === 'COD_ORDER_PLACED'
                    ? 'COD_ORDERED'
                    : execRes.status === 'DRY_RUN'
                      ? 'CART_DRY_RUN'
                      : 'CART_READY';

                await notifier
                  .notify({
                    kind: alertKind,
                    locationName: location.name,
                    items: execRes.items,
                    batchItemTotalInr,
                    payableTotalInr: execRes.payableTotalInr,
                    remainingDailyBudgetInr: remainingDaily,
                    preExistingCartCount: execRes.preExistingCartCount,
                    fallbackNotice: execRes.fallbackNotice,
                    details: execRes.reason,
                  })
                  .catch(() => undefined);

                // Stop rotating to any other Location if this Cart Cycle locked at checkout.
                if (execRes.status === 'PAUSED_AT_PAYMENT' && config.autoCart.pauseAfterCart) {
                  break;
                }
              }
            }
          }
        }

        if (i < tickLocations.length - 1 && !shuttingDown) {
          await new Promise((r) => setTimeout(r, config.polling.locationDelaySeconds * 1000));
        }
      }

      lastPollCompletedAt = new Date();

      if (overrides.once || shuttingDown) {
        break;
      }

      const sleepMs = computeSleepMs(
        config.polling.intervalSeconds,
        config.polling.jitterSeconds
      );
      logger.debug('Sleeping before next poll tick', { sleepMs });
      await new Promise((r) => setTimeout(r, sleepMs));
    }
  } finally {
    commandPoller?.stop();
    store.save();
    await session.close();
  }
}
