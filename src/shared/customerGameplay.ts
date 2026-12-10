/**
 * Pure domain types, state machine guards, disclosures, and validation helpers
 * for the Customer Experience & QR Gameplay Module (₱5 Three-Circle Package).
 * Safe for both browser and Node.js runtimes.
 */

export const CUSTOMER_PACKAGE_PRICE_PESOS = 5;
export const CUSTOMER_PACKAGE_PRICE_CENTAVOS = 500;
export const CUSTOMER_PACKAGE_CIRCLES_COUNT = 3;
export const MAX_CIRCLES_PER_BATCH = 3000;

export const CUSTOMER_DISCLOSURE_VERBATIM =
  'Each ₱5 package includes three scratch circles. Prizes are awarded only when the revealed results qualify under the approved game rules. Losing results do not receive consolation rewards.';

export const CUSTOMER_LOSING_MESSAGE = 'Thank you for playing! Better luck next time.';

export type CustomerSessionState =
  | 'PENDING_PAYMENT'
  | 'PAYMENT_VERIFIED'
  | 'AUTHORIZED'
  | 'CIRCLE_SELECTION'
  | 'CIRCLE_SELECTION_CONFIRMED'
  | 'SCRATCH_STAGE_1'
  | 'SCRATCH_STAGE_2'
  | 'SCRATCH_STAGE_3'
  | 'SANTA_BONUS_PENDING'
  | 'SANTA_BONUS_COMPLETED'
  | 'COMPLETED'
  | 'EXPIRED'
  | 'REFUNDED'
  | 'REVERSED';

export type CustomerPaymentChannel = 'ONLINE_PAYMONGO' | 'CASHIER_CASH';

export interface PublicPrizeShowcaseItem {
  id: number;
  productId: number | null;
  name: string;
  description: string;
  imageUrl: string;
  colorHex: string;
  remainingQuantity: number;
  totalQuantity: number;
  poolType: 'MAIN' | 'SANTA_WHEEL';
}

export interface PublicBranchGameplayInfo {
  branch: {
    id: number;
    code: string;
    name: string;
    address: string;
    status: 'ACTIVE' | 'PAUSED' | 'CLOSED';
  };
  businessName: string;
  emergencyPaused: boolean;
  emergencyPauseReason: string;
  playable: boolean;
  unavailableReason: string | null;
  activeBoard: {
    batchId: number;
    batchName: string;
    category: 'ADULT' | 'YOUTH';
    totalCircles: number;
    availableCircles: number;
    packagePricePesos: number;
    circlesPerPackage: number;
    revealThresholdPercent: number;
    santaBonusEnabled: boolean;
    publishedRulesText: string;
  } | null;
  standardPrizes: PublicPrizeShowcaseItem[];
  santaBonusPrizes: PublicPrizeShowcaseItem[];
  santaWheelSlices: Array<{
    id: number;
    name: string;
    colorHex: string;
    remainingQuantity: number;
    imageUrl: string;
  }>;
  disclosureText: string;
  instructions: Array<{ step: number; title: string; detail: string }>;
  paymentCapabilities: {
    onlinePaymongoEnabled: boolean;
    cashierCounterEnabled: boolean;
  };
}

export interface CustomerCircleSlotView {
  circleToken: string;
  status: 'AVAILABLE' | 'TAKEN';
}

export interface CustomerSelectedStageView {
  slotIndex: 0 | 1 | 2;
  stageNumber: 1 | 2 | 3;
  circleToken: string;
  unlocked: boolean;
  isRevealed: boolean;
  scratchProgress: number;
  displayOutcome: 'WIN' | 'SANTA_BONUS' | 'LOSS' | null;
  displayLabel: string | null;
  rewardImageUrl: string | null;
}

export interface CustomerSantaSpinView {
  id: number;
  spinCode: string;
  prizeId: number | null;
  prizeName: string;
  prizeImageUrl: string;
  colorHex: string;
  status: 'SPUN' | 'CLAIMED';
  spunAt: string;
  claimedAt: string | null;
}

export interface CustomerPlaySessionView {
  sessionToken: string;
  branchId: number;
  branchCode: string;
  branchName: string;
  batchId: number;
  state: CustomerSessionState;
  paymentChannel: CustomerPaymentChannel;
  paymentReference: string;
  providerCheckoutUrl: string | null;
  amountPesos: number;
  revealThresholdPercent: number;
  selectedSlots: CustomerSelectedStageView[];
  outcomeSummary: {
    outcomeType: 'WIN' | 'SANTA_BONUS' | 'LOSS_NO_REWARD' | null;
    rewardName: string | null;
    rewardImageUrl: string | null;
    claimCode: string | null;
    claimedAt: string | null;
    message: string | null;
  } | null;
  santaBonus: {
    triggered: boolean;
    pendingSpin: boolean;
    spin: CustomerSantaSpinView | null;
  };
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

const VALID_STATE_TRANSITIONS: Record<CustomerSessionState, readonly CustomerSessionState[]> = {
  PENDING_PAYMENT: ['PAYMENT_VERIFIED', 'AUTHORIZED', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  PAYMENT_VERIFIED: ['AUTHORIZED', 'CIRCLE_SELECTION', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  AUTHORIZED: ['CIRCLE_SELECTION', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  CIRCLE_SELECTION: ['CIRCLE_SELECTION_CONFIRMED', 'SCRATCH_STAGE_1', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  CIRCLE_SELECTION_CONFIRMED: ['SCRATCH_STAGE_1', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  SCRATCH_STAGE_1: ['SCRATCH_STAGE_2', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  SCRATCH_STAGE_2: ['SCRATCH_STAGE_3', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  SCRATCH_STAGE_3: ['SANTA_BONUS_PENDING', 'COMPLETED', 'EXPIRED', 'REFUNDED', 'REVERSED'],
  SANTA_BONUS_PENDING: ['SANTA_BONUS_COMPLETED', 'COMPLETED', 'REFUNDED', 'REVERSED'],
  SANTA_BONUS_COMPLETED: ['COMPLETED', 'REFUNDED', 'REVERSED'],
  COMPLETED: ['REFUNDED', 'REVERSED'],
  EXPIRED: [],
  REFUNDED: [],
  REVERSED: [],
};

export function canCustomerTransition(
  fromState: CustomerSessionState,
  toState: CustomerSessionState
): boolean {
  if (fromState === toState) return true;
  return (VALID_STATE_TRANSITIONS[fromState] ?? []).includes(toState);
}

/**
 * Strictly enforces sequential Scratch 1 -> Scratch 2 -> Scratch 3 execution.
 * Rejects out-of-order requests or un-authorized states cleanly.
 */
export function validateCustomerScratchStage(
  state: CustomerSessionState,
  stageCompleted: number,
  requestedSlotIndex: number
):
  | { ok: true; nextExpectedSlot: 0 | 1 | 2; isAlreadyRevealedReplay: false }
  | { ok: true; isAlreadyRevealedReplay: true }
  | { ok: false; status: number; error: string } {
  if (state === 'EXPIRED' || state === 'REFUNDED' || state === 'REVERSED') {
    return { ok: false, status: 409, error: `This session cannot be scratched (${state}).` };
  }
  if (state === 'PENDING_PAYMENT' || state === 'PAYMENT_VERIFIED' || state === 'AUTHORIZED') {
    return {
      ok: false,
      status: 403,
      error: 'Payment must be verified and 3 circles selected before scratching.',
    };
  }
  if (state === 'CIRCLE_SELECTION') {
    return {
      ok: false,
      status: 409,
      error: 'Please choose and confirm your 3 circles first.',
    };
  }
  if (!Number.isInteger(requestedSlotIndex) || requestedSlotIndex < 0 || requestedSlotIndex > 2) {
    return { ok: false, status: 400, error: 'Invalid circle slot index (must be 0, 1, or 2).' };
  }

  // Idempotent read-back if customer already revealed this slot before a refresh/retry
  if (requestedSlotIndex < stageCompleted) {
    return { ok: true, isAlreadyRevealedReplay: true };
  }

  if (requestedSlotIndex > stageCompleted) {
    return {
      ok: false,
      status: 409,
      error: `Please finish scratching Circle ${stageCompleted + 1} before unlocking Circle ${requestedSlotIndex + 1}.`,
    };
  }

  const expectedStateMap: Record<number, CustomerSessionState[]> = {
    0: ['CIRCLE_SELECTION_CONFIRMED', 'SCRATCH_STAGE_1'],
    1: ['SCRATCH_STAGE_2'],
    2: ['SCRATCH_STAGE_3'],
  };
  if (!(expectedStateMap[requestedSlotIndex] ?? []).includes(state)) {
    return {
      ok: false,
      status: 409,
      error: `Session state (${state}) does not permit scratching Circle ${requestedSlotIndex + 1}.`,
    };
  }

  return {
    ok: true,
    nextExpectedSlot: requestedSlotIndex as 0 | 1 | 2,
    isAlreadyRevealedReplay: false,
  };
}

/**
 * Validates product/prize image URLs strictly to block XSS (`javascript:`, HTML data URIs,
 * or embedded SVG scripts) while allowing clean HTTPS URLs and compact base64 data URIs.
 */
export function validateSafeImageUrl(
  rawUrl?: string | null
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }

  if (trimmed.length > 550_000) {
    return { ok: false, error: 'Prize image data is too large (maximum ~400KB image).' };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { ok: false, error: 'Only http:// or https:// image URLs are allowed.' };
      }
      return { ok: true, value: trimmed };
    } catch {
      return { ok: false, error: 'Invalid prize image URL format.' };
    }
  }

  const dataUriMatch = /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,([A-Za-z0-9+/=]+)$/i.exec(
    trimmed
  );
  if (dataUriMatch) {
    if (dataUriMatch[1].toLowerCase() === 'svg+xml') {
      // Check decoded ASCII for <script or on* event handlers safely without Node-only APIs
      try {
        const decoded =
          typeof atob === 'function'
            ? atob(dataUriMatch[2])
            : Buffer.from(dataUriMatch[2], 'base64').toString('utf8');
        if (/<script|\bon\w+\s*=|javascript:/i.test(decoded)) {
          return { ok: false, error: 'Unsafe SVG script content is not allowed in prize images.' };
        }
      } catch {
        return { ok: false, error: 'Malformed base64 SVG prize image.' };
      }
    }
    return { ok: true, value: trimmed };
  }

  return {
    ok: false,
    error: 'Prize image must be an https:// URL or a PNG/JPEG/WebP/GIF/SVG image upload.',
  };
}

export function buildPrizeArtworkSvgUri(options: {
  title: string;
  subtitle: string;
  bgStart: string;
  bgEnd: string;
  badgeText: string;
}): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .slice(0, 32);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid meet">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${esc(options.bgStart)}"/>
      <stop offset="100%" stop-color="${esc(options.bgEnd)}"/>
    </linearGradient>
  </defs>
  <rect width="400" height="300" fill="url(#g)"/>
  <circle cx="338" cy="54" r="68" fill="rgba(255,255,255,0.12)"/>
  <circle cx="62" cy="252" r="58" fill="rgba(255,255,255,0.1)"/>
  <rect x="28" y="30" width="124" height="30" rx="15" fill="rgba(255,255,255,0.22)"/>
  <text x="90" y="49" font-family="system-ui,-apple-system,sans-serif" font-size="12" font-weight="800" fill="#ffffff" text-anchor="middle">${esc(options.badgeText)}</text>
  <text x="28" y="168" font-family="system-ui,-apple-system,sans-serif" font-size="28" font-weight="800" fill="#ffffff">${esc(options.title)}</text>
  <text x="28" y="204" font-family="system-ui,-apple-system,sans-serif" font-size="15" font-weight="600" fill="rgba(255,255,255,0.9)">${esc(options.subtitle)}</text>
</svg>`;

  if (typeof Buffer !== 'undefined') {
    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  }
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

export const CUSTOMER_DEFAULT_INSTRUCTIONS: Array<{ step: number; title: string; detail: string }> = [
  {
    step: 1,
    title: 'Tap Pay ₱5 to Play',
    detail: 'Pay ₱5 online or show your payment code at the branch cashier counter.',
  },
  {
    step: 2,
    title: 'Choose Any 3 Circles',
    detail: 'Swipe through the mystery circles and tap any 3 circles to lock your set.',
  },
  {
    step: 3,
    title: 'Scratch One by One',
    detail: 'Scratch Circle 1, then Circle 2, then Circle 3 to reveal your verified result.',
  },
  {
    step: 4,
    title: 'Bonus Wheel & Claim',
    detail: 'A qualifying Santa symbol unlocks 1 Santa Bonus spin. Claim prizes at the counter.',
  },
];
