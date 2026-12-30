export type ProductLine = 'MAINLINE' | 'PREMIUM' | 'EXCLUDED';

export type WatchPriority = 'GRAIL' | 'WISHLIST' | 'STANDARD';

export const PRIORITY_RANK: Record<WatchPriority, number> = {
  STANDARD: 1,
  WISHLIST: 2,
  GRAIL: 3,
};

export function meetsPriority(actual: WatchPriority, threshold: WatchPriority): boolean {
  return PRIORITY_RANK[actual] >= PRIORITY_RANK[threshold];
}

export interface Product {
  id: string;
  name: string;
  priceInr: number;
  mrpInr?: number;
  inStock: boolean;
  inventoryCount?: number;
  url: string;
  imageUrl?: string;
  source: 'network' | 'dom' | 'pinned_url';
}

export interface PinnedListing {
  label: string;
  url: string;
  priority: WatchPriority;
  maxPriceInr: number;
  maxQty: number;
  fastBuy: boolean;
  enabled: boolean;
}

export interface ClassificationResult {
  matched: boolean;
  productLine: ProductLine;
  priority: WatchPriority;
  pinnedListing?: PinnedListing;
  matchedTerms: string[];
  reason: string;
}

export interface LocationConfig {
  name: string;
  addressMatch: string;
  searchQuery: string;
  verifyText?: string;
  enabled: boolean;
  autoCart: boolean;
}

export type StockStatus = 'IN_STOCK' | 'OUT_OF_STOCK';

export interface TrackedItemState {
  key: string;
  locationName: string;
  productId: string;
  name: string;
  priceInr: number;
  url: string;
  lastStatus: StockStatus;
  missedScrapes: number;
  lastSeenAt: string;
  lastNotifiedAt?: string;
  lastCartedAt?: string;
}

export interface RuntimeOverrides {
  paused: boolean;
  pauseReason?: string;
  alertMinPriority?: WatchPriority;
}

export interface CartCycleState {
  cycleId: string;
  locationName?: string;
  cartedKeys: string[];
  itemCount: number;
  spendInr: number;
  lockedAtCheckout: boolean;
}

export interface DailyGuardrailState {
  dateIst: string;
  spendInr: number;
  ordersPlaced: number;
}

export interface LocationHealthState {
  consecutiveSwitchFailures: number;
  lastSwitchAlertAt?: string;
}

export interface PersistedState {
  version: 2;
  locationBaselines: Record<string, string>;
  items: Record<string, TrackedItemState>;
  runtimeOverrides: RuntimeOverrides;
  dynamicWishlistKeywords: string[];
  dynamicGrailKeywords?: string[];
  dynamicPinnedListings: PinnedListing[];
  activeCartCycle: CartCycleState;
  dailyGuardrail: DailyGuardrailState;
  locationHealth: Record<string, LocationHealthState>;
  cartRotationNoticeSent: boolean;
  lastGrailCallAt?: string;
  telegramLastUpdateId?: number;
}

export type ChallengeKind = 'CAPTCHA' | 'LOGIN' | 'LOCATION';

export interface ChallengeCheckResult {
  blocked: boolean;
  kind?: ChallengeKind;
  details?: string;
}

export interface LocationSwitchResult {
  switched: boolean;
  observedHeaderText?: string;
  reason?: string;
}

export interface CartCandidate {
  product: Product;
  classification: ClassificationResult;
  effectiveMaxPriceInr: number;
  desiredQty: number;
}

export interface CartedItemSummary {
  product: Product;
  classification: ClassificationResult;
  quantity: number;
  unitPriceInr: number;
  lineTotalInr: number;
}

export interface CleanCartCheckInput {
  fastBuyEnabled: boolean;
  paymentMode: 'pause_at_payment' | 'cod_auto_place';
  items: CartedItemSummary[];
  initialCartItemCount: number | null;
  finalCheckoutItemCount: number | null;
  payableTotalInr: number | null;
  maxCheckoutFeesInr: number;
  dailySpendSoFarInr: number;
  maxSpendPerDayInr: number;
  dailyOrdersPlaced: number;
  maxOrdersPerDay: number;
}

export interface CleanCartCheckResult {
  allowCodAutoPlace: boolean;
  reason: string;
  batchItemTotalInr: number;
  batchQuantity: number;
}

export interface CartCycleExecutionResult {
  status:
    | 'PAUSED_AT_PAYMENT'
    | 'COD_ORDER_PLACED'
    | 'DRY_RUN'
    | 'SKIPPED'
    | 'FAILED'
    | 'CHALLENGE_BLOCKED';
  items: CartedItemSummary[];
  preExistingCartCount: number | null;
  payableTotalInr: number | null;
  fallbackNotice?: string;
  reason: string;
  challenge?: ChallengeCheckResult;
}

export interface BaselineDigestEvent {
  kind: 'BASELINE_DIGEST';
  locationName: string;
  totalInStock: number;
  highlights: Array<{
    product: Product;
    classification: ClassificationResult;
  }>;
}

export interface StockDropAlertEvent {
  kind: 'STOCK_DROP';
  locationName: string;
  product: Product;
  classification: ClassificationResult;
  isReminder?: boolean;
}

export interface CartCycleAlertEvent {
  kind: 'CART_READY' | 'COD_ORDERED' | 'CART_DRY_RUN';
  locationName: string;
  items: CartedItemSummary[];
  batchItemTotalInr: number;
  payableTotalInr?: number | null;
  remainingDailyBudgetInr: number;
  preExistingCartCount?: number | null;
  fallbackNotice?: string;
  details: string;
}

export interface PauseAlertEvent {
  kind: 'BOT_PAUSED';
  locationName?: string;
  reason: string;
  challengeKind?: ChallengeKind;
}

export interface NoticeAlertEvent {
  kind: 'NOTICE';
  title: string;
  message: string;
}

export type AlertEvent =
  | BaselineDigestEvent
  | StockDropAlertEvent
  | CartCycleAlertEvent
  | PauseAlertEvent
  | NoticeAlertEvent;
