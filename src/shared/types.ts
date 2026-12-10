export type UserRole = 'OWNER' | 'MANAGER' | 'CASHIER';

export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export function formatRoleDisplay(role?: UserRole): string {
  if (role === 'OWNER') return 'Super Admin';
  if (role === 'MANAGER') return 'Manager';
  if (role === 'CASHIER') return 'Cashier';
  return 'Account';
}

export type PaymentMethod = 'CASH' | 'GCASH' | 'OTHER';

export type RedemptionStatus = 'PENDING' | 'REDEEMED' | 'CANCELLED';

export type TransferStatus = 'REQUESTED' | 'APPROVED' | 'DISPATCHED' | 'RECEIVED' | 'REJECTED';

export type BranchStatus = 'ACTIVE' | 'PAUSED' | 'CLOSED';

export type DeviceStatus = 'ACTIVE' | 'INACTIVE' | 'REVOKED';

export type LegalStatus = 'DRAFT' | 'VERIFIED' | 'EXPIRED' | 'REVOKED';

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  approvalStatus: ApprovalStatus;
  approvedAt?: string | null;
  mustChangePassword?: boolean;
  canViewConsolidated: boolean;
  profilePictureUrl?: string | null;
  branchIds: number[];
  createdAt: string;
}

export interface ActiveSessionRecord {
  id: number;
  userId: number;
  userEmail: string;
  userFullName: string;
  userRole: UserRole;
  userAgent: string;
  ipAddress: string;
  lastActiveAt: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface BranchRecord {
  id: number;
  code: string;
  name: string;
  address: string;
  contactPhone: string;
  managerUserId: number | null;
  managerName: string | null;
  openingDate: string;
  status: BranchStatus;
  inventoryModel: 'CENTRAL_AND_BRANCH' | 'BRANCH_ONLY';
  dailyExpenseBudget: number;
  lowCashThreshold: number;
  isOnline: boolean;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface BranchDeviceRecord {
  id: number;
  branchId: number;
  branchName: string;
  deviceCode: string;
  deviceName: string;
  status: DeviceStatus;
  lastOnlineAt: string | null;
  lastActivity: string | null;
  createdAt: string;
}

export interface ProductRecord {
  id: number;
  sku: string;
  name: string;
  category: string;
  purchaseUnit: string;
  purchaseQuantity: number;
  totalPurchaseCost: number;
  sellingUnit: string;
  unitsPerPurchaseUnit: number;
  unitCost: number;
  markupPercent: number;
  suggestedSellingPrice: number;
  sellingPrice: number;
  minimumStockLevel: number;
  supplierName: string;
  lastPurchaseDate?: string | null;
  expirationDate: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface ProductCostHistoryRecord {
  id: number;
  productId: number;
  productName?: string;
  sku?: string;
  category?: string;
  supplierName: string;
  purchaseUnit: string;
  purchaseQuantity: number;
  totalPurchaseCost: number;
  unitCost: number;
  previousUnitCost?: number | null;
  costDelta?: number;
  costDeltaPercent?: number;
  purchaseDate: string;
  notes: string;
  recordedByUserId: number | null;
  recordedByName?: string | null;
  createdAt: string;
}

export interface InventoryRecord {
  id: number;
  locationType: 'WAREHOUSE' | 'BRANCH';
  locationId: number;
  locationName: string;
  productId: number;
  sku: string;
  productName: string;
  category: string;
  sellingUnit: string;
  unitCost: number;
  quantity: number;
  minimumStockLevel: number;
  expirationDate: string | null;
  updatedAt: string;
}

export interface InventoryMovementRecord {
  id: number;
  locationType: 'WAREHOUSE' | 'BRANCH';
  locationId: number;
  locationName: string;
  productId: number;
  productName: string;
  movementType:
    | 'RECEIVED'
    | 'TRANSFERRED_OUT'
    | 'TRANSFERRED_IN'
    | 'PRIZE_USED'
    | 'SOLD'
    | 'DAMAGED'
    | 'EXPIRED'
    | 'ADJUSTMENT'
    | 'RETURNED';
  quantityDelta: number;
  reason: string;
  referenceId: string | null;
  userId: number;
  userName: string;
  createdAt: string;
}

export interface StockTransferRecord {
  id: number;
  referenceNo: string;
  sourceType: 'WAREHOUSE' | 'BRANCH';
  sourceId: number;
  sourceName: string;
  destinationBranchId: number;
  destinationBranchName: string;
  status: TransferStatus;
  notes: string;
  requestedByUserId: number;
  requestedByName: string;
  approvedByUserId: number | null;
  approvedByName: string | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  createdAt: string;
  items: {
    id: number;
    productId: number;
    productName: string;
    sku: string;
    quantity: number;
    receivedQuantity: number | null;
  }[];
}

export interface LegalAuthorizationRecord {
  id: number;
  branchId: number | null;
  branchName: string | null;
  title: string;
  issuingAuthority: string;
  referenceNumber: string;
  validFrom: string;
  validUntil: string;
  approvedRulesSummary: string;
  documentNotes: string;
  status: LegalStatus;
  verifiedByUserId: number | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  createdAt: string;
}

export interface PrizeConfigRecord {
  id: number;
  gameId: number;
  productId: number | null;
  productName: string | null;
  name: string;
  category: string;
  colorHex: string;
  unitCost: number;
  probabilityPercent: number;
  isConsolation: boolean;
  isActive: boolean;
  availableStock: number;
  sortOrder: number;
}

export interface GameConfigRecord {
  id: number;
  branchId: number | null;
  branchName: string | null;
  name: string;
  description: string;
  playPrice: number;
  effectiveDate: string;
  rulesText: string;
  isActive: boolean;
  prizes: PrizeConfigRecord[];
}

export interface WheelAutoAddSettings {
  enabled: boolean;
  targetGameId: number | null;
  defaultProbability: number;
  applyOnNewProduct: boolean;
  applyOnStockReceive: boolean;
  applyOnTransferReceive: boolean;
}

export interface PlayEligibilityResult {
  allowed: boolean;
  reasons: string[];
}

export interface GameSessionRecord {
  id: number;
  sessionCode: string;
  idempotencyKey: string;
  branchId: number;
  branchName: string;
  deviceId: number | null;
  deviceName: string | null;
  cashierUserId: number;
  cashierName: string;
  gameId: number;
  gameName: string;
  playPrice: number;
  paymentId: number;
  paymentMethod: PaymentMethod;
  paymentStatus: 'COMPLETED' | 'REFUNDED' | 'FAILED';
  prizeId: number;
  prizeName: string;
  prizeUnitCost: number;
  isConsolation: boolean;
  sliceIndex: number;
  redemptionId: number;
  redemptionStatus: RedemptionStatus;
  redeemedAt: string | null;
  redeemedByName: string | null;
  createdAt: string;
}

export interface CashSessionRecord {
  id: number;
  branchId: number;
  branchName: string;
  openedByUserId: number;
  openedByName: string;
  closedByUserId: number | null;
  closedByName: string | null;
  openingCash: number;
  cashPaymentsTotal: number;
  gcashPaymentsTotal: number;
  otherPaymentsTotal: number;
  cashExpensesTotal: number;
  cashRefundsTotal: number;
  cashHandoversTotal: number;
  expectedClosingCash: number;
  actualClosingCash: number | null;
  discrepancyAmount: number | null;
  discrepancyReason: string | null;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  closedAt: string | null;
}

export type ExpenseType = 'ONE_TIME' | 'RECURRING' | 'VARIABLE';
export type ExpenseAllocationScope = 'BRANCH' | 'SHARED';
export type ExpenseRecurrenceInterval = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export interface ExpenseRecord {
  id: number;
  branchId: number;
  branchName: string;
  category: string;
  expenseType: ExpenseType;
  allocationScope: ExpenseAllocationScope;
  recurrenceInterval: ExpenseRecurrenceInterval;
  effectiveMonth: string | null;
  description: string;
  amount: number;
  paymentSource: 'CASH_DRAWER' | 'GCASH' | 'OWNER_DIRECT';
  referenceNo: string;
  recordedByUserId: number;
  recordedByName: string;
  createdAt: string;
}

export interface CapitalMovementRecord {
  id: number;
  movementType:
    | 'INITIAL_CAPITAL'
    | 'OWNER_INVESTMENT'
    | 'LOAN_PROCEEDS'
    | 'INVENTORY_PURCHASE'
    | 'OWNER_WITHDRAWAL'
    | 'OTHER_MOVEMENT';
  branchId: number | null;
  branchName: string | null;
  amount: number;
  direction: 'INFLOW' | 'OUTFLOW';
  referenceNo: string;
  notes: string;
  recordedByUserId: number;
  recordedByName: string;
  createdAt: string;
}

export interface NotificationRecord {
  id: number;
  branchId: number | null;
  branchName: string | null;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  userId: number | null;
  userName: string | null;
  branchId: number | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: string;
  createdAt: string;
}

export interface CostIntelligenceReport {
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  activeBranchCount: number;
  allocatedOpexTotal: number;
  branchDirectOpexTotal: number;
  sharedOpexRawTotal: number;
  sharedOpexAllocatedTotal: number;
  byClassification: {
    ONE_TIME: number;
    RECURRING: number;
    VARIABLE: number;
  };
  byCategory: Array<{
    category: string;
    total: number;
    oneTime: number;
    recurring: number;
    variable: number;
    sharedAllocated: number;
  }>;
  inventoryAssetValue: number;
  recentCostChanges: ProductCostHistoryRecord[];
  wholesaleDoubleCountCheck: {
    verifiedZeroDoubleCount: boolean;
    message: string;
  };
}

export type StressScenarioId =
  | 'LOW_SALES'
  | 'EXPECTED_SALES'
  | 'HIGH_SALES'
  | 'HIGH_PRIZE_CLAIMS'
  | 'HIGH_CONSOLATION_CLAIMS'
  | 'UNEXPECTED_EXPENSES'
  | 'REFUNDS'
  | 'PAYMENT_FEES'
  | 'INVENTORY_SHORTAGES';

export interface StressSimulationResult {
  id: StressScenarioId;
  label: string;
  description: string;
  projectedGrossSales: number;
  projectedRewardCost: number;
  projectedOperatingAndFeeCost: number;
  projectedNetProfit: number;
  projectedMarginPercent: number;
  projectedRoicPercent: number;
  endingCashBalance: number;
  capitalPreserved: boolean;
  riskLevel: 'LOW' | 'MODERATE' | 'HIGH';
}

export interface CapitalProtectionAlert {
  code: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  message: string;
}

export interface CapitalProtectionReport {
  periodLabel: string;
  dateFrom: string;
  dateTo: string;
  branchId: number | null;
  targetRoicPercent: number;
  // Invested Capital & Equity
  startingCapital: number;
  additionalInvestments: number;
  loanProceeds: number;
  totalInvestedCapital: number;
  ownerWithdrawals: number;
  // Balance Sheet & Liquidity
  cashBalance: number;
  inventoryAssets: number;
  liabilities: number;
  operatingReserve: number;
  emergencyReserve: number;
  rewardCommitments: number;
  freeWorkingCapital: number;
  // Period Performance: Explicitly separates Net Margin vs ROIC
  grossRevenue: number;
  refundsTotal: number;
  netRevenue: number;
  rewardCost: number;
  operatingExpenses: number;
  netProfit: number;
  actualMarginPercent: number;
  actualRoicPercent: number;
  roicGapPercent: number;
  meetsRoicTarget: boolean;
  // Solvency & Risk
  riskStatus: 'HEALTHY' | 'WATCH' | 'CRITICAL';
  canActivateNewBatch: boolean;
  activationBlockReasons: string[];
  alerts: CapitalProtectionAlert[];
  simulations: StressSimulationResult[];
}

export interface ScratchConfigProposalRecord {
  id: number;
  branchId: number;
  branchName?: string;
  gameSetId: number;
  gameSetName?: string;
  batchId: number | null;
  status: 'PENDING_REVIEW' | 'APPROVED' | 'EDITED_APPROVED' | 'REJECTED' | 'ACTIVATED';
  feasible: boolean;
  targetRoicPercent: number;
  projectedRoicPercent: number;
  projectedMarginPercent: number;
  investedCapital: number;
  allocatedOpex: number;
  feasibilityMessage: string;
  proposal: Record<string, unknown>;
  adminNotes: string;
  createdByUserId: number | null;
  reviewedByUserId: number | null;
  reviewedAt: string | null;
  createdAt: string;
}
