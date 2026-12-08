/**
 * Who may connect to which server.
 *
 * - Free server (no price, or price 0): everyone (premiumOnly is checked separately).
 * - Paid server (price > 0): Premium subscribers, or users holding an active
 *   server pass for that server's store productId.
 *
 * Ad-supported unlocks are not handled here yet.
 */

type PricedServer = {
  price?: number | null;
  productId?: string | null;
};

type PassHolder = {
  plan: 'free' | 'premium';
  serverPasses?: { productId: string; expiresAt?: Date | null }[];
};

export function isPaidServer(server: PricedServer): boolean {
  return typeof server.price === 'number' && server.price > 0;
}

/** Google Play subscription ids can arrive as "product:base-plan" — compare the product part. */
export function normalizeProductId(productId: string): string {
  return productId.trim().split(':')[0].toLowerCase();
}

export function activePasses<T extends { expiresAt?: Date | null }>(
  passes: T[] | undefined,
  now = Date.now(),
): T[] {
  return (passes ?? []).filter(
    (p) => !p.expiresAt || new Date(p.expiresAt).getTime() > now,
  );
}

export function hasPassFor(
  user: PassHolder,
  productId: string | null | undefined,
) {
  if (!productId) return false;
  const want = normalizeProductId(productId);
  return activePasses(user.serverPasses).some(
    (p) => normalizeProductId(p.productId) === want,
  );
}

export function canUseServer(user: PassHolder, server: PricedServer): boolean {
  if (!isPaidServer(server)) return true;
  if (user.plan === 'premium') return true;
  return hasPassFor(user, server.productId);
}
