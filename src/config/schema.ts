import { z } from 'zod';

export const watchPrioritySchema = z.enum(['GRAIL', 'WISHLIST', 'STANDARD']);

const locationSchema = z.object({
  name: z.string().min(1),
  addressMatch: z.string().default(''),
  searchQuery: z.string().default(''),
  verifyText: z.string().optional(),
  enabled: z.boolean().default(true),
  autoCart: z.boolean().default(true),
});

const pinnedListingSchema = z.object({
  label: z.string().min(1),
  url: z.string().url(),
  priority: watchPrioritySchema.default('GRAIL'),
  maxPriceInr: z.number().positive().default(599),
  maxQty: z.number().int().min(1).max(10).default(1),
  fastBuy: z.boolean().default(false),
  enabled: z.boolean().default(true),
});

export const DEFAULT_EXCLUDE_KEYWORDS = [
  'assorted',
  'color may vary',
  'colour may vary',
  'design may vary',
  'styles may vary',
  'random',
  'mystery',
  '5-pack',
  '5 pack',
  '3-pack',
  '3 pack',
  '2-pack',
  '2 pack',
  '10-pack',
  '20-pack',
  'multipack',
  'gift pack',
  'monster truck',
  'track',
  'playset',
  'launcher',
  'booster',
  'skate',
  'pull-back',
  'pull back',
  'color shifter',
  'colour shifter',
  'team transport',
  'mario kart',
  'remote control',
  'rc car',
];

export const configSchema = z.object({
  polling: z.object({
    intervalSeconds: z.number().int().min(10).default(45),
    jitterSeconds: z.number().int().min(0).default(20),
    locationDelaySeconds: z.number().int().min(1).default(5),
    headless: z.boolean().default(false),
  }),
  browser: z
    .object({
      profileDir: z.string().min(1).default('.blinkit-profile'),
      executablePath: z.string().min(1).nullable().default(null),
    })
    .default({ profileDir: '.blinkit-profile', executablePath: null }),
  locations: z.array(locationSchema).default([]),
  search: z.object({
    queries: z.array(z.string().min(1)).min(1).default(['hot wheels']),
    pinnedListings: z.array(pinnedListingSchema).default([]),
  }),
  filter: z.object({
    includePremiums: z.boolean().default(true),
    minPriceInr: z.number().min(0).default(100),
    maxPriceInr: z.number().positive().default(599),
    premiumPriceThresholdInr: z.number().positive().default(250),
    mustIncludeBrand: z.array(z.string().min(1)).default(['hot wheels']),
    premiumKeywords: z
      .array(z.string().min(1))
      .default([
        'premium',
        'car culture',
        'pop culture',
        'boulevard',
        'fast & furious premium',
        'real riders',
        'retro entertainment',
      ]),
    excludeKeywords: z.array(z.string().min(1)).default(DEFAULT_EXCLUDE_KEYWORDS),
    grailKeywords: z.array(z.string().min(1)).default([]),
    wishlistKeywords: z.array(z.string().min(1)).default([]),
  }),
  notifications: z.object({
    minPriority: watchPrioritySchema.default('STANDARD'),
    renotifyCooldownMinutes: z.number().min(0).default(30),
    includeProductImage: z.boolean().default(true),
    enableTelegramCommands: z.boolean().default(true),
    grailCall: z
      .object({
        enabled: z.boolean().default(true),
        lang: z.string().min(1).default('en-GB-Standard-B'),
        repeat: z.number().int().min(1).max(5).default(2),
        cooldownMinutes: z.number().min(1).default(10),
      })
      .default({
        enabled: true,
        lang: 'en-GB-Standard-B',
        repeat: 2,
        cooldownMinutes: 10,
      }),
  }),
  autoCart: z.object({
    enabled: z.boolean().default(true),
    dryRun: z.boolean().default(true),
    minPriority: watchPrioritySchema.default('WISHLIST'),
    maxQtyPerItem: z.number().int().min(1).max(10).default(1),
    maxItemsPerCart: z.number().int().min(1).max(20).default(3),
    maxCartBudgetInr: z.number().positive().default(1200),
    maxSpendPerDayInr: z.number().positive().default(2400),
    openCheckoutOnAdd: z.boolean().default(true),
    pauseAfterCart: z.boolean().default(true),
    fastBuy: z
      .object({
        enabled: z.boolean().default(true),
        paymentMode: z
          .enum(['pause_at_payment', 'cod_auto_place'])
          .default('pause_at_payment'),
        maxOrdersPerDay: z.number().int().min(1).max(10).default(2),
        maxCheckoutFeesInr: z.number().min(0).default(100),
      })
      .default({
        enabled: true,
        paymentMode: 'pause_at_payment',
        maxOrdersPerDay: 2,
        maxCheckoutFeesInr: 100,
      }),
  }),
});

export type AppConfig = z.infer<typeof configSchema>;

export interface EnvSecrets {
  telegramBotToken: string;
  telegramChatId: string;
  callMeBotUser?: string;
}
