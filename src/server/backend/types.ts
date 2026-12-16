import type { GroupingInput } from "@/lib/domain/admin-schemas";
import type { AdminReview, Review, ReviewStatus } from "@/lib/domain/reviews";
import type { NewOrder } from "@/lib/domain/checkout";
import type { DiscountCode, DiscountInput } from "@/lib/domain/discounts";
import type { Customer, RewardEvent } from "@/lib/domain/rewards";
import type { StoreSettings } from "@/lib/domain/settings";
import type {
  CatalogData,
  Grouping,
  Order,
  OrderStatus,
  PaymentStatus,
  Product,
} from "@/lib/domain/types";

/**
 * ===========================================================================
 *  BACKEND CONTRACT
 * ===========================================================================
 *
 *  The two backends (Supabase, local file) implement exactly this. Business
 *  rules — validation, pricing, the order lifecycle, what counts as stock —
 *  live in `src/lib/domain` and are shared; a backend only stores and fetches.
 *
 *  `PublicApi` needs no session and is what the storefront uses. `AdminApi` is
 *  created per request for a signed-in admin; the Supabase implementation
 *  runs every query *as that user*, so database row-level security checks the
 *  admin role a second time, independently of this code.
 */

export type AdminUser = { id: string; email: string };

export type GroupingKind = "category" | "collection";

export type OrderListFilter = {
  statuses?: OrderStatus[];
  /** Matches the order number or the customer's name, phone or email. */
  search?: string;
  limit: number;
  offset: number;
};

export type MediaUpload = {
  bytes: Uint8Array;
  contentType: "image/jpeg" | "image/png" | "image/webp" | "image/avif";
  extension: "jpg" | "png" | "webp" | "avif";
};

export type StoredOrder = Order & { accessTokenHash: string };

export interface PublicApi {
  loadSettings(): Promise<StoreSettings>;
  /** Active and archived products, visible and hidden groupings. */
  loadCatalog(): Promise<CatalogData>;
  createOrder(order: NewOrder, accessTokenHash: string): Promise<{ id: string; number: number }>;
  /** A shopper's own order, only with the secret from their confirmation link. */
  findCustomerOrder(id: string, accessTokenHash: string): Promise<Order | null>;
  /** Records the tap on "Open WhatsApp" — never more than "opened". */
  markWhatsAppOpened(id: string, accessTokenHash: string): Promise<boolean>;
  /** Discount codes (read on the server only; absent when the backend has none). */
  discounts?: DiscountLookup;
  /** Optional: approved product reviews. */
  reviews?: {
    /** All approved ratings for a product, and the newest approved reviews. */
    forProduct(productId: string, limit: number): Promise<{ ratings: number[]; reviews: Review[] }>;
  };
  /** Optional: how full each delivery window is (time slot limits). */
  slotBookings?: SlotBookings;
}

export interface DiscountLookup {
  /** The code as stored (upper case), or null. Never exposed to the browser as is. */
  find(code: string): Promise<DiscountCode | null>;
  /** Whether any of these customer keys already used the code (see customerKeys). */
  usedBy(codeId: string, keys: string[]): Promise<boolean>;
  /** Whether any code is switched on (the checkout shows the code field only then). */
  anyActive(): Promise<boolean>;
  /** The account a refer-a-friend code belongs to. */
  findReferral(code: string): Promise<{ customerId: string; email: string } | null>;
  /** Whether someone with any of these keys has an order (cancelled ones aside). */
  hasOrdered(keys: string[]): Promise<boolean>;
}

/** Orders per delivery window from `from` on, keyed by the window's start (ISO). */
export type SlotBookings = (from: string) => Promise<Record<string, number>>;

export interface AdminApi {
  readonly user: AdminUser;
  /** The read-only dashboard preview of a public demo (see src/server/demo). */
  readonly preview?: boolean;

  loadSettings(): Promise<StoreSettings>;
  saveSettings(settings: StoreSettings): Promise<void>;

  /** Everything, including drafts and hidden groupings. */
  loadCatalog(): Promise<CatalogData>;

  /** Insert or replace; the caller has already validated and normalised it. */
  writeProduct(product: Product, expectedUpdatedAt: string | null): Promise<Product>;
  deleteProduct(id: string): Promise<void>;

  writeGrouping(kind: GroupingKind, input: GroupingInput): Promise<Grouping>;
  deleteGrouping(kind: GroupingKind, id: string): Promise<void>;
  reorderGroupings(kind: GroupingKind, orderedIds: string[]): Promise<void>;
  /** Replaces which products belong to a collection. */
  setCollectionProducts(collectionId: string, productIds: string[]): Promise<void>;

  listOrders(filter: OrderListFilter): Promise<{ orders: Order[]; total: number }>;
  ordersSince(isoDate: string): Promise<Order[]>;
  /** Counts per status across all time, for the order tabs. */
  orderStatusCounts(): Promise<Record<OrderStatus, number>>;
  getOrder(id: string): Promise<Order | null>;
  /**
   * Moves an order from `from` to `to` atomically: fails if the order is no
   * longer in `from` (someone else acted), and applies `stockDelta` (+1 take
   * units, -1 return them) to tracked variants in the same step.
   */
  transitionOrder(input: {
    id: string;
    from: OrderStatus;
    to: OrderStatus;
    stockDelta: -1 | 0 | 1;
    note: string;
  }): Promise<Order>;
  updateOrder(
    id: string,
    patch: { paymentStatus?: PaymentStatus; internalNote?: string },
  ): Promise<Order>;
  deleteOrder(id: string): Promise<void>;

  uploadMedia(file: MediaUpload): Promise<{ url: string }>;
  /** Deletes files this store uploaded; other URLs are ignored. */
  deleteMedia(urls: string[]): Promise<void>;

  /** Inserts or refreshes the demo catalog, keyed by stable ids. */
  importCatalog(catalog: CatalogData): Promise<void>;
  /** Removes every record flagged `isDemo`. Orders are never touched. */
  removeDemoContent(): Promise<{ products: number; categories: number; collections: number }>;

  changePassword(currentPassword: string, newPassword: string): Promise<void>;

  /** Shopper accounts and their points, newest first; absent without accounts. */
  listCustomers?(filter: { search?: string; limit: number; offset: number }): Promise<{ customers: CustomerSummary[]; total: number }>;
  /** Discount codes, newest first; absent when the backend has none. */
  listDiscounts?(): Promise<DiscountCode[]>;
  /** Creates (id null) or updates a code; ConflictError when the code is taken. */
  saveDiscount?(id: string | null, input: DiscountInput): Promise<DiscountCode>;
  deleteDiscount?(id: string): Promise<void>;
  /** Optional: reviews to moderate, newest first, with the count per status. */
  listReviews?(options: { status: ReviewStatus; limit: number; offset: number }): Promise<{
    reviews: AdminReview[];
    total: number;
    counts: Record<ReviewStatus, number>;
  }>;
  setReviewStatus?(id: string, status: ReviewStatus): Promise<void>;
  deleteReview?(id: string): Promise<void>;
  /** How many shopper accounts saved each product (product id → count); absent without accounts. */
  wishlistCounts?(): Promise<Record<string, number>>;
}

export type SetupState =
  /** Ready: an owner exists and can sign in. */
  | { kind: "ready" }
  /** Local store without an owner yet; `tokenRequired` in production. */
  | { kind: "needs-owner"; tokenRequired: boolean; setupAllowed: boolean }
  /** Supabase is selected but not usable; `reason` says why. */
  | { kind: "misconfigured"; reason: string };

export interface AuthApi {
  currentAdmin(): Promise<AdminUser | null>;
  signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; reason: "invalid" | "not-admin" | "unavailable" }>;
  signOut(): Promise<void>;
  setupState(): Promise<SetupState>;
  /** First-run owner account (local backend only). */
  createOwner(email: string, password: string): Promise<void>;
}

/** A past order, as its customer sees it in their account. */
export type CustomerOrder = Pick<
  Order,
  "id" | "number" | "status" | "currency" | "total" | "createdAt" | "rewards"
> & { itemCount: number };

export type CustomerSignUpResult =
  | { ok: true; needsConfirmation: boolean }
  | { ok: false; reason: "exists" | "weak-password" | "closed" | "unavailable" };

/**
 * Shopper accounts. Only the Supabase backend has them; without it the
 * storefront simply offers no sign-up. Every method works from the current
 * request's session cookies, and the database's row-level security limits a
 * shopper to their own account and history.
 */
export interface CustomerApi {
  /** The signed-in shopper, creating their account row on first visit. */
  current(): Promise<Customer | null>;
  signUp(input: { email: string; password: string; name: string; bonus: number }): Promise<CustomerSignUpResult>;
  signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; reason: "invalid" | "unconfirmed" | "unavailable" }>;
  signOut(): Promise<void>;
  /** A shopper's points history, newest first. */
  history(customerId: string, limit: number): Promise<RewardEvent[]>;
  /** The current shopper's orders, newest first (read on the server only). */
  orders(customerId: string, limit: number): Promise<CustomerOrder[]>;
  /**
   * A one-time password-reset token for a shopper's account, without sending
   * anything (the store emails it itself). Null when there is no such shopper
   * — dashboard accounts are never reset from the shop.
   */
  passwordResetToken(email: string): Promise<{ tokenHash: string; email: string; name: string } | null>;
  /** Uses a reset token: signs the shopper in and sets their new password. */
  resetPassword(tokenHash: string, password: string): Promise<{ ok: true } | { ok: false; reason: "expired" | "weak_password" | "unavailable" }>;
  /** The signed-in shopper's saved products (ids), newest first. */
  savedProducts(customerId: string): Promise<string[]>;
  /** Saves products for the signed-in shopper; drafts, unknown ids and repeats are skipped. */
  saveProducts(customerId: string, productIds: string[]): Promise<void>;
  unsaveProduct(customerId: string, productId: string): Promise<void>;
  /** Optional: whether the shopper may review a product, and their review of it. */
  myReview?(customerId: string, productId: string): Promise<{ eligible: boolean; review: Review | null }>;
  /** Optional: writes (or replaces) the shopper's review; it waits for approval. */
  submitReview?(productId: string, rating: number, body: string): Promise<Review>;
}

/** A shopper account, as the dashboard lists it. */
export type CustomerSummary = Customer & { createdAt: string };

export interface Backend {
  readonly kind: "local" | "supabase";
  readonly public: PublicApi;
  readonly auth: AuthApi;
  /** Shopper accounts; absent when the backend has none. */
  readonly customers?: CustomerApi;
  admin(user: AdminUser): Promise<AdminApi>;
}

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}
