import React, { useEffect, useMemo, useState } from 'react';
import {
  Package,
  ArrowRightLeft,
  Calculator,
  ClipboardList,
  Zap,
  RefreshCw,
  Plus,
  Check,
  Pencil,
  Trash2,
  X,
  BarChart3,
  ImagePlus,
} from 'lucide-react';
import { apiRequest, formatPeso } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import { calculateUnitEconomics } from '../shared/businessLogic.ts';
import type {
  AuthUser,
  BranchRecord,
  GameConfigRecord,
  InventoryMovementRecord,
  InventoryRecord,
  ProductRecord,
  StockTransferRecord,
  WheelAutoAddSettings,
} from '../shared/types.ts';
import { InventoryIntelligencePanel } from './InventoryIntelligencePanel.tsx';
import { PrizePhotoUploaderPanel } from './PrizePhotoUploaderPanel.tsx';

interface WarehouseRecord {
  id: number;
  code: string;
  name: string;
}

interface InventoryWarehouseViewProps {
  user: AuthUser;
  branches: BranchRecord[];
  selectedBranchId: number | null;
}

const PURCHASE_UNITS = ['Piece', 'Pack', 'Box', 'Dozen', 'Bundle', 'Kilogram'];

export function InventoryWarehouseView({
  user,
  branches,
  selectedBranchId,
}: InventoryWarehouseViewProps) {
  const [tab, setTab] = useState<'stock' | 'photos' | 'intelligence' | 'calculator' | 'transfers' | 'movements'>('stock');
  const [warehouses, setWarehouses] = useState<WarehouseRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [inventory, setInventory] = useState<InventoryRecord[]>([]);
  const [transfers, setTransfers] = useState<StockTransferRecord[]>([]);
  const [movements, setMovements] = useState<InventoryMovementRecord[]>([]);
  const [locationFilter, setLocationFilter] = useState<string>('ALL');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Add Product + Cost Calculator State
  const [sku, setSku] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodDescription, setProdDescription] = useState('');
  const [prodImageUrl, setProdImageUrl] = useState('');
  const [category, setCategory] = useState('Small Prize');
  const [purchaseUnit, setPurchaseUnit] = useState('Pack');
  const [purchaseQuantity, setPurchaseQuantity] = useState(1);
  const [totalPurchaseCost, setTotalPurchaseCost] = useState(100);
  const [sellingUnit, setSellingUnit] = useState('Piece');
  const [unitsPerPurchaseUnit, setUnitsPerPurchaseUnit] = useState(20);
  const [markupPercent, setMarkupPercent] = useState(40);
  const [minStock, setMinStock] = useState(15);
  const [supplierName, setSupplierName] = useState('');
  const [initLocation, setInitLocation] = useState<string>(
    branches[0]?.id ? `BRANCH:${branches[0].id}` : 'WAREHOUSE:1'
  );

  // Auto-Add to Roleta Spin Wheel State
  const [games, setGames] = useState<GameConfigRecord[]>([]);
  const [autoAddSettings, setAutoAddSettings] = useState<WheelAutoAddSettings | null>(null);
  const [savingAutoAdd, setSavingAutoAdd] = useState(false);
  const [syncingWheel, setSyncingWheel] = useState(false);
  const [addingProductId, setAddingProductId] = useState<number | null>(null);
  const [autoAddToWheel, setAutoAddToWheel] = useState<boolean>(user.role === 'OWNER');
  const [wheelGameId, setWheelGameId] = useState<number>(0);
  const [wheelProbability, setWheelProbability] = useState<number>(5);
  const [wheelColor, setWheelColor] = useState<string>('#7C3AED');
  const [wheelIsConsolation, setWheelIsConsolation] = useState<boolean>(false);

  // Edit / Delete Product & Pending Transfer CRUD State
  const [editingProduct, setEditingProduct] = useState<{
    id: number;
    sku: string;
    name: string;
    description: string;
    imageUrl: string;
    category: string;
    sellingUnit: string;
    unitCost: number;
    markupPercent: number;
    minimumStockLevel: number;
    supplierName: string;
  } | null>(null);
  const [savingProductEdit, setSavingProductEdit] = useState(false);
  const [confirmDeleteProductId, setConfirmDeleteProductId] = useState<number | null>(null);
  const [confirmDeleteTransferId, setConfirmDeleteTransferId] = useState<number | null>(null);

  // Stock Adjustment State
  const [adjLocation, setAdjLocation] = useState<string>(
    user.role === 'OWNER' ? 'WAREHOUSE:1' : `BRANCH:${branches[0]?.id ?? 1}`
  );
  const [adjProductId, setAdjProductId] = useState<number>(1);
  const [adjType, setAdjType] = useState<
    'RECEIVED' | 'SOLD' | 'DAMAGED' | 'EXPIRED' | 'ADJUSTMENT' | 'RETURNED'
  >('RECEIVED');
  const [adjQty, setAdjQty] = useState(20);
  const [adjReason, setAdjReason] = useState('');

  // Stock Transfer Request State
  const [trfSource, setTrfSource] = useState<string>('WAREHOUSE:1');
  const [trfDestBranchId, setTrfDestBranchId] = useState<number>(branches[0]?.id ?? 1);
  const [trfProductId, setTrfProductId] = useState<number>(1);
  const [trfQty, setTrfQty] = useState(25);
  const [trfNotes, setTrfNotes] = useState('');

  async function loadInventoryData() {
    setError(null);
    try {
      const [whRes, prRes, invRes, trfRes, movRes, gmRes, autoRes] = await Promise.all([
        apiRequest<{ warehouses: WarehouseRecord[] }>('/api/warehouses'),
        apiRequest<{ products: ProductRecord[] }>('/api/products'),
        apiRequest<{ inventory: InventoryRecord[] }>('/api/inventory'),
        apiRequest<{ transfers: StockTransferRecord[] }>('/api/transfers'),
        apiRequest<{ movements: InventoryMovementRecord[] }>('/api/inventory/movements'),
        apiRequest<{ games: GameConfigRecord[] }>('/api/games'),
        apiRequest<{ settings: WheelAutoAddSettings }>('/api/games/auto-add-settings'),
      ]);
      setWarehouses(whRes.warehouses);
      setProducts(prRes.products);
      setInventory(invRes.inventory);
      setTransfers(trfRes.transfers);
      setMovements(movRes.movements);
      setAutoAddSettings(autoRes.settings);
      const activeGames = gmRes.games.filter((g) => g.isActive);
      setGames(activeGames);
      if (activeGames.length > 0 && !activeGames.some((g) => g.id === wheelGameId)) {
        setWheelGameId(activeGames[0].id);
        if (activeGames[0].branchId) {
          setInitLocation(`BRANCH:${activeGames[0].branchId}`);
        }
      }
      if (prRes.products.length > 0 && !prRes.products.some((p) => p.id === adjProductId)) {
        setAdjProductId(prRes.products[0].id);
        setTrfProductId(prRes.products[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load inventory data.');
    }
  }

  useEffect(() => {
    loadInventoryData();
  }, [selectedBranchId]);

  useLiveSync(['inventory', 'games', 'play', 'system'], () => {
    void loadInventoryData();
  });

  const liveEcon = useMemo(() => {
    try {
      return calculateUnitEconomics({
        purchaseQuantity,
        unitsPerPurchaseUnit,
        totalPurchaseCost,
        markupPercent,
      });
    } catch {
      return null;
    }
  }, [purchaseQuantity, unitsPerPurchaseUnit, totalPurchaseCost, markupPercent]);

  const filteredInventory = inventory.filter((item) => {
    if (selectedBranchId && item.locationType === 'BRANCH' && item.locationId !== selectedBranchId) {
      return false;
    }
    if (locationFilter === 'ALL') return true;
    const [lt, lid] = locationFilter.split(':');
    return item.locationType === lt && item.locationId === Number(lid);
  });

  const activeWheelProductIds = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const g of games) {
      for (const p of g.prizes) {
        if (!p.isActive || p.productId === null) continue;
        const list = map.get(p.productId) ?? [];
        if (!list.includes(g.name)) list.push(g.name);
        map.set(p.productId, list);
      }
    }
    return map;
  }, [games]);

  const missingWheelProductCount = useMemo(() => {
    const stockedIds = new Set(inventory.filter((i) => i.quantity > 0).map((i) => i.productId));
    let missing = 0;
    for (const pid of stockedIds) {
      if (!activeWheelProductIds.has(pid)) missing += 1;
    }
    return missing;
  }, [inventory, activeWheelProductIds]);

  async function handleUpdateAutoAdd(patch: Partial<WheelAutoAddSettings>) {
    if (!autoAddSettings) return;
    setSavingAutoAdd(true);
    setError(null);
    try {
      const res = await apiRequest<{ settings: WheelAutoAddSettings }>(
        '/api/games/auto-add-settings',
        {
          method: 'PATCH',
          body: patch,
        }
      );
      setAutoAddSettings(res.settings);
      setWheelProbability(res.settings.defaultProbability);
      setFeedback(
        res.settings.enabled
          ? 'Spin wheel auto-add automation updated and active.'
          : 'Spin wheel auto-add automation paused.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update wheel automation settings.');
    } finally {
      setSavingAutoAdd(false);
    }
  }

  async function handleSyncWheelItems(productId?: number) {
    if (productId) {
      setAddingProductId(productId);
    } else {
      setSyncingWheel(true);
    }
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ addedCount: number; touchedGames: string[] }>(
        '/api/games/auto-add-sync',
        {
          method: 'POST',
          body: productId ? { productId } : {},
        }
      );
      if (res.addedCount > 0) {
        setFeedback(
          `Added ${res.addedCount} new wheel slice${res.addedCount === 1 ? '' : 's'} to ${res.touchedGames.join(', ')} and balanced odds to 100.00%.`
        );
      } else {
        setFeedback('All stocked Inventory & Warehouse items are already on the active spin wheel.');
      }
      await loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sync items to spin wheel.');
    } finally {
      setSyncingWheel(false);
      setAddingProductId(null);
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const [lt, lid] = initLocation.split(':');
      const res = await apiRequest<{
        id: number;
        addedToGameName: string | null;
        addedToGames?: string[];
      }>('/api/products', {
        method: 'POST',
        body: {
          sku,
          name: prodName,
          description: prodDescription,
          imageUrl: prodImageUrl,
          category,
          purchaseUnit,
          purchaseQuantity,
          totalPurchaseCost,
          sellingUnit,
          unitsPerPurchaseUnit,
          markupPercent,
          minimumStockLevel: minStock,
          supplierName,
          initialLocationType: lt as 'WAREHOUSE' | 'BRANCH',
          initialLocationId: Number(lid),
          ...(user.role === 'OWNER' && autoAddToWheel && wheelGameId > 0
            ? {
                autoAddToWheel: {
                  gameId: wheelGameId,
                  probabilityPercent: wheelProbability,
                  colorHex: wheelColor,
                  isConsolation: wheelIsConsolation,
                },
              }
            : {}),
        },
      });
      setSku('');
      setProdName('');
      setProdDescription('');
      setProdImageUrl('');
      setSupplierName('');
      const autoList =
        res.addedToGames && res.addedToGames.length > 0
          ? res.addedToGames
          : res.addedToGameName
          ? [res.addedToGameName]
          : [];
      setFeedback(
        autoList.length > 0
          ? `Product saved with initial stock and automatically added to spin wheel: ${autoList.join(', ')}.`
          : 'Product saved with calculated unit cost and initial stock.'
      );
      loadInventoryData();
      setTab('stock');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create product.');
    }
  }

  async function handleAdjustStock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const [lt, lid] = adjLocation.split(':');
      const signedDelta = ['SOLD', 'DAMAGED', 'EXPIRED'].includes(adjType)
        ? -Math.abs(adjQty)
        : adjQty;
      const res = await apiRequest<{ ok: boolean; quantity: number; addedToGames?: string[] }>(
        '/api/inventory/adjust',
        {
          method: 'POST',
          body: {
            locationType: lt,
            locationId: Number(lid),
            productId: adjProductId,
            movementType: adjType,
            quantityDelta: signedDelta,
            reason: adjReason,
          },
        }
      );
      setAdjReason('');
      setFeedback(
        res.addedToGames && res.addedToGames.length > 0
          ? `Inventory adjustment recorded and item auto-added to spin wheel: ${res.addedToGames.join(', ')}.`
          : 'Inventory adjustment recorded in immutable audit ledger.'
      );
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to adjust inventory.');
    }
  }

  async function handleCreateTransfer(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const [st, sid] = trfSource.split(':');
      await apiRequest('/api/transfers', {
        method: 'POST',
        body: {
          sourceType: st,
          sourceId: Number(sid),
          destinationBranchId: trfDestBranchId,
          notes: trfNotes,
          items: [{ productId: trfProductId, quantity: trfQty }],
        },
      });
      setTrfNotes('');
      setFeedback('Stock transfer request created.');
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request transfer.');
    }
  }

  async function handleTransferAction(id: number, action: 'approve' | 'dispatch' | 'receive') {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; addedToGames?: string[] }>(
        `/api/transfers/${id}/${action}`,
        {
          method: 'POST',
          body: action === 'approve' ? { approve: true } : {},
        }
      );
      setFeedback(
        action === 'receive' && res.addedToGames && res.addedToGames.length > 0
          ? `Transfer #${id} received and new items auto-added to spin wheel: ${res.addedToGames.join(', ')}.`
          : `Transfer #${id} ${action}d successfully.`
      );
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to ${action} transfer.`);
    }
  }

  function handleResizeImageUpload(
    file: File | undefined,
    onDone: (dataUri: string) => void
  ) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please upload a PNG, JPEG, WebP, or SVG image.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const rawResult = typeof reader.result === 'string' ? reader.result : '';
      if (!rawResult) return;
      if (file.type === 'image/svg+xml' || rawResult.length < 180_000) {
        onDone(rawResult);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 480 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        onDone(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = rawResult;
    };
    reader.readAsDataURL(file);
  }

  function openEditProduct(productId: number) {
    const prod = products.find((p) => p.id === productId);
    if (!prod) return;
    setEditingProduct({
      id: prod.id,
      sku: prod.sku,
      name: prod.name,
      description: prod.description || '',
      imageUrl: prod.imageUrl || '',
      category: prod.category,
      sellingUnit: prod.sellingUnit,
      unitCost: prod.unitCost,
      markupPercent: prod.markupPercent,
      minimumStockLevel: prod.minimumStockLevel,
      supplierName: prod.supplierName,
    });
    setConfirmDeleteProductId(null);
  }

  async function handleSaveProductEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingProduct) return;
    setSavingProductEdit(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/products/${editingProduct.id}`, {
        method: 'PATCH',
        body: {
          sku: editingProduct.sku,
          name: editingProduct.name,
          description: editingProduct.description,
          imageUrl: editingProduct.imageUrl,
          category: editingProduct.category,
          sellingUnit: editingProduct.sellingUnit,
          unitCost: editingProduct.unitCost,
          markupPercent: editingProduct.markupPercent,
          minimumStockLevel: editingProduct.minimumStockLevel,
          supplierName: editingProduct.supplierName,
        },
      });
      setFeedback(`Updated "${editingProduct.name}" and synced linked spin wheel slices.`);
      setEditingProduct(null);
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update product.');
    } finally {
      setSavingProductEdit(false);
    }
  }

  async function handleDeleteProduct(productId: number) {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message?: string }>(`/api/products/${productId}`, {
        method: 'DELETE',
      });
      setConfirmDeleteProductId(null);
      setFeedback(res.message || 'Product removed from catalog.');
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete product.');
    }
  }

  async function handleDeleteTransfer(transferId: number) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/transfers/${transferId}`, { method: 'DELETE' });
      setConfirmDeleteTransferId(null);
      setFeedback(`Transfer #${transferId} cancelled and removed.`);
      loadInventoryData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete transfer.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Central Warehouse &amp; Branch Inventory
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Track product unit costs, stock movements, and warehouse-to-branch transfers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-lg">
          {[
            { id: 'stock', label: 'Stock Levels', icon: Package },
            { id: 'photos', label: 'Prize Photos', icon: ImagePlus },
            ...(user.role !== 'CASHIER'
              ? [{ id: 'intelligence', label: 'Intelligence & Loss', icon: BarChart3 }]
              : []),
            { id: 'calculator', label: 'Add Product & Cost Calc', icon: Calculator },
            { id: 'transfers', label: 'Stock Transfers', icon: ArrowRightLeft },
            { id: 'movements', label: 'Movement Ledger', icon: ClipboardList },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as typeof tab)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  tab === item.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-red-200 bg-red-50 text-red-800 text-sm">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="p-3 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-sm">
          {feedback}
        </div>
      )}

      {user.role === 'OWNER' && autoAddSettings && games.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div
                className={`mt-0.5 p-1.5 rounded-lg ${
                  autoAddSettings.enabled
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                <Zap className="w-4 h-4" />
              </div>
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  Spin Wheel Auto-Add Automation
                </h2>
                <p className="text-xs text-slate-500">
                  Automatically add new Inventory &amp; Warehouse items onto the active Roleta wheel and rebalance odds to 100.00%.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={syncingWheel}
                onClick={() => handleSyncWheelItems()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingWheel ? 'animate-spin' : ''}`} />
                <span>
                  {syncingWheel
                    ? 'Syncing...'
                    : missingWheelProductCount > 0
                    ? `Sync Missing to Wheel (${missingWheelProductCount})`
                    : 'Sync All to Wheel'}
                </span>
              </button>
              <button
                type="button"
                disabled={savingAutoAdd}
                onClick={() => handleUpdateAutoAdd({ enabled: !autoAddSettings.enabled })}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 ${
                  autoAddSettings.enabled
                    ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                    : 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                }`}
              >
                {autoAddSettings.enabled ? 'Auto-Add: ON' : 'Auto-Add: OFF'}
              </button>
            </div>
          </div>

          {autoAddSettings.enabled && (
            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="font-medium">Target:</span>
                  <select
                    aria-label="Default auto-add target wheel"
                    value={autoAddSettings.targetGameId ?? ''}
                    disabled={savingAutoAdd}
                    onChange={(e) =>
                      handleUpdateAutoAdd({
                        targetGameId: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className="border border-slate-200 rounded-md px-2 py-1 text-xs bg-white"
                  >
                    <option value="">Matching Active Wheels (Auto)</option>
                    {games.map((g) => (
                      <option key={`auto-g-${g.id}`} value={g.id}>
                        {g.name} ({g.branchName || 'All Branches'})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="inline-flex items-center gap-1.5 text-slate-700">
                  <span className="font-medium">Default Odds:</span>
                  <input
                    aria-label="Default auto-add odds percent"
                    type="number"
                    min={0.5}
                    max={50}
                    step={0.5}
                    disabled={savingAutoAdd}
                    value={autoAddSettings.defaultProbability}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0.5 && val <= 50) {
                        setAutoAddSettings((prev) =>
                          prev ? { ...prev, defaultProbability: val } : prev
                        );
                      }
                    }}
                    onBlur={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0.5 && val <= 50) {
                        void handleUpdateAutoAdd({ defaultProbability: val });
                      }
                    }}
                    className="w-16 border border-slate-200 rounded-md px-2 py-1 text-xs tabular-nums bg-white"
                  />
                  <span>%</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-slate-700">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={savingAutoAdd}
                    checked={autoAddSettings.applyOnNewProduct}
                    onChange={(e) =>
                      handleUpdateAutoAdd({ applyOnNewProduct: e.target.checked })
                    }
                  />
                  <span>On new item</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={savingAutoAdd}
                    checked={autoAddSettings.applyOnStockReceive}
                    onChange={(e) =>
                      handleUpdateAutoAdd({ applyOnStockReceive: e.target.checked })
                    }
                  />
                  <span>On stock received</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={savingAutoAdd}
                    checked={autoAddSettings.applyOnTransferReceive}
                    onChange={(e) =>
                      handleUpdateAutoAdd({ applyOnTransferReceive: e.target.checked })
                    }
                  />
                  <span>On transfer received</span>
                </label>
              </div>
            </div>
          )}
        </section>
      )}

      {tab === 'stock' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Inventory by Location
              </h2>
              <select
                aria-label="Filter inventory by location"
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
              >
                <option value="ALL">All Accessible Locations</option>
                {warehouses.map((w) => (
                  <option key={`WH-${w.id}`} value={`WAREHOUSE:${w.id}`}>
                    {w.name} (Warehouse)
                  </option>
                ))}
                {branches.map((b) => (
                  <option key={`BR-${b.id}`} value={`BRANCH:${b.id}`}>
                    {b.name} (Branch)
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                    <th className="py-2.5 px-2.5">Location</th>
                    <th className="py-2.5 px-2.5">Product</th>
                    <th className="py-2.5 px-2.5">Category</th>
                    <th className="py-2.5 px-2.5 text-right">Unit Cost</th>
                    <th className="py-2.5 px-2.5 text-right">Qty</th>
                    <th className="py-2.5 px-2.5 text-right">Value</th>
                    <th className="py-2.5 px-2.5">Status</th>
                    <th className="py-2.5 px-2.5">Wheel</th>
                    {(user.role === 'OWNER' || user.role === 'MANAGER') && (
                      <th className="py-2.5 px-2.5 text-right">Actions</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredInventory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center text-slate-500">
                        No inventory items found for this filter.
                      </td>
                    </tr>
                  ) : (
                    filteredInventory.map((item) => {
                      const isLow = item.quantity <= item.minimumStockLevel;
                      const linkedWheels = activeWheelProductIds.get(item.productId) ?? [];
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-2.5 text-slate-600">
                            {item.locationName}
                          </td>
                          <td className="py-2.5 px-2.5">
                            <div className="font-medium text-slate-900 text-sm leading-tight">{item.productName}</div>
                            <div className="text-[11px] font-mono text-slate-400">{item.sku}</div>
                          </td>
                          <td className="py-2.5 px-2.5 text-slate-600">{item.category}</td>
                          <td className="py-2.5 px-2.5 text-right tabular-nums whitespace-nowrap">
                            {formatPeso(item.unitCost)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right tabular-nums font-semibold whitespace-nowrap">
                            {item.quantity} {item.sellingUnit}
                          </td>
                          <td className="py-2.5 px-2.5 text-right tabular-nums whitespace-nowrap">
                            {formatPeso(item.quantity * item.unitCost)}
                          </td>
                          <td className="py-2.5 px-2.5 font-medium whitespace-nowrap">
                            <span
                              className={
                                item.quantity === 0
                                  ? 'text-red-700'
                                  : isLow
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                              }
                            >
                              {item.quantity === 0 ? 'Depleted' : isLow ? 'Low Stock' : 'Nominal'}
                            </span>
                          </td>
                          <td className="py-2.5 px-2.5 whitespace-nowrap">
                            {linkedWheels.length > 0 ? (
                              <span
                                title={`Active on: ${linkedWheels.join(', ')}`}
                                className="inline-flex items-center gap-1 font-medium text-teal-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>On Wheel</span>
                              </span>
                            ) : user.role === 'OWNER' && games.length > 0 ? (
                              <button
                                type="button"
                                disabled={addingProductId === item.productId}
                                onClick={() => handleSyncWheelItems(item.productId)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium disabled:opacity-50"
                              >
                                <Plus className="w-3 h-3" />
                                <span>
                                  {addingProductId === item.productId ? 'Adding...' : 'Add'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          {(user.role === 'OWNER' || user.role === 'MANAGER') && (
                            <td className="py-2.5 px-2.5 text-right whitespace-nowrap">
                              {confirmDeleteProductId === item.productId ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteProduct(item.productId)}
                                    className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Cancel delete"
                                    onClick={() => setConfirmDeleteProductId(null)}
                                    className="p-1 rounded border border-slate-200 hover:bg-slate-100 text-slate-600"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    title="Edit product details"
                                    aria-label={`Edit ${item.productName}`}
                                    onClick={() => openEditProduct(item.productId)}
                                    className="p-1.5 rounded border border-slate-200 hover:bg-slate-100 text-slate-600"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  {user.role === 'OWNER' && (
                                    <button
                                      type="button"
                                      title="Delete or archive product"
                                      aria-label={`Delete ${item.productName}`}
                                      onClick={() => setConfirmDeleteProductId(item.productId)}
                                      className="p-1.5 rounded border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Stock Adjustment / Receipt Form */}
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-1">
              Record Stock Movement
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              All additions, damages, expirations, and adjustments require a documented reason.
            </p>
            <form onSubmit={handleAdjustStock} className="space-y-3">
              <div>
                <label htmlFor="adj-loc" className="block text-xs font-medium text-slate-700 mb-1">
                  Location
                </label>
                <select
                  id="adj-loc"
                  value={adjLocation}
                  onChange={(e) => setAdjLocation(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {user.role === 'OWNER' &&
                    warehouses.map((w) => (
                      <option key={`adj-w-${w.id}`} value={`WAREHOUSE:${w.id}`}>
                        {w.name}
                      </option>
                    ))}
                  {branches.map((b) => (
                    <option key={`adj-b-${b.id}`} value={`BRANCH:${b.id}`}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="adj-prod" className="block text-xs font-medium text-slate-700 mb-1">
                  Product
                </label>
                <select
                  id="adj-prod"
                  value={adjProductId}
                  onChange={(e) => setAdjProductId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.sku})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="adj-type" className="block text-xs font-medium text-slate-700 mb-1">
                    Movement Type
                  </label>
                  <select
                    id="adj-type"
                    value={adjType}
                    onChange={(e) => setAdjType(e.target.value as typeof adjType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    <option value="RECEIVED">Stock Received (+)</option>
                    <option value="RETURNED">Returned (+)</option>
                    <option value="SOLD">Direct Sale (-)</option>
                    <option value="DAMAGED">Damaged (-)</option>
                    <option value="EXPIRED">Expired (-)</option>
                    <option value="ADJUSTMENT">Manual Adjustment (+/-)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="adj-qty" className="block text-xs font-medium text-slate-700 mb-1">
                    Quantity (Units)
                  </label>
                  <input
                    id="adj-qty"
                    type="number"
                    required
                    value={adjQty}
                    onChange={(e) => setAdjQty(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="adj-reason" className="block text-xs font-medium text-slate-700 mb-1">
                  Reason / Reference
                </label>
                <input
                  id="adj-reason"
                  required
                  minLength={3}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="e.g., Supplier delivery DR-1042"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                Save Movement
              </button>
            </form>
          </section>
        </div>
      )}

      {tab === 'calculator' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
            <h2 className="font-display text-lg font-semibold text-slate-900 mb-1">
              Add Product &amp; Purchase Unit Conversion
            </h2>
            <p className="text-xs text-slate-500 mb-5">
              Enter bulk purchase details to automatically compute per-piece cost and suggested retail pricing.
            </p>
            <form onSubmit={handleCreateProduct} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="p-sku" className="block text-xs font-medium text-slate-700 mb-1">
                    SKU / Code
                  </label>
                  <input
                    id="p-sku"
                    required
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="PRZ-TOY-05"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="p-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Product Name
                  </label>
                  <input
                    id="p-name"
                    required
                    value={prodName}
                    onChange={(e) => setProdName(e.target.value)}
                    placeholder="Assorted Keychain Toy"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="p-cat" className="block text-xs font-medium text-slate-700 mb-1">
                    Category
                  </label>
                  <input
                    id="p-cat"
                    required
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="p-sup" className="block text-xs font-medium text-slate-700 mb-1">
                    Supplier
                  </label>
                  <input
                    id="p-sup"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="Divisoria Wholesale"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="p-min" className="block text-xs font-medium text-slate-700 mb-1">
                    Minimum Stock Alert
                  </label>
                  <input
                    id="p-min"
                    type="number"
                    min={0}
                    value={minStock}
                    onChange={(e) => setMinStock(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label htmlFor="p-desc" className="block text-xs font-medium text-slate-700 mb-1">
                    Customer Showcase Description
                  </label>
                  <input
                    id="p-desc"
                    maxLength={400}
                    value={prodDescription}
                    onChange={(e) => setProdDescription(e.target.value)}
                    placeholder="Shown on branch QR prize showcase"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="p-img" className="block text-xs font-medium text-slate-700 mb-1">
                    Prize Image URL or Upload Photo
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="p-img"
                      value={prodImageUrl}
                      onChange={(e) => setProdImageUrl(e.target.value)}
                      placeholder="https://... or choose file"
                      className="flex-1 min-w-0 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                    />
                    <label className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                      Upload
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="sr-only"
                        onChange={(e) =>
                          handleResizeImageUpload(e.target.files?.[0], setProdImageUrl)
                        }
                      />
                    </label>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label htmlFor="p-pqty" className="block text-xs font-medium text-slate-700 mb-1">
                    Purchase Qty
                  </label>
                  <input
                    id="p-pqty"
                    type="number"
                    step="any"
                    min={0.01}
                    required
                    value={purchaseQuantity}
                    onChange={(e) => setPurchaseQuantity(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="p-punit" className="block text-xs font-medium text-slate-700 mb-1">
                    Purchase Unit
                  </label>
                  <select
                    id="p-punit"
                    value={purchaseUnit}
                    onChange={(e) => setPurchaseUnit(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {PURCHASE_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="p-cost" className="block text-xs font-medium text-slate-700 mb-1">
                    Total Purchase Cost (₱)
                  </label>
                  <input
                    id="p-cost"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={totalPurchaseCost}
                    onChange={(e) => setTotalPurchaseCost(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="p-sunit" className="block text-xs font-medium text-slate-700 mb-1">
                    Selling / Prize Unit
                  </label>
                  <select
                    id="p-sunit"
                    value={sellingUnit}
                    onChange={(e) => setSellingUnit(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {PURCHASE_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="p-conv" className="block text-xs font-medium text-slate-700 mb-1">
                    {sellingUnit}s per {purchaseUnit}
                  </label>
                  <input
                    id="p-conv"
                    type="number"
                    step="any"
                    min={1}
                    required
                    value={unitsPerPurchaseUnit}
                    onChange={(e) => setUnitsPerPurchaseUnit(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="p-markup" className="block text-xs font-medium text-slate-700 mb-1">
                    Target Markup (%)
                  </label>
                  <input
                    id="p-markup"
                    type="number"
                    step="0.1"
                    min={0}
                    required
                    value={markupPercent}
                    onChange={(e) => setMarkupPercent(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="p-loc" className="block text-xs font-medium text-slate-700 mb-1">
                    Receive Into Location
                  </label>
                  <select
                    id="p-loc"
                    value={initLocation}
                    onChange={(e) => setInitLocation(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {warehouses.map((w) => (
                      <option key={`init-w-${w.id}`} value={`WAREHOUSE:${w.id}`}>
                        {w.name}
                      </option>
                    ))}
                    {branches.map((b) => (
                      <option key={`init-b-${b.id}`} value={`BRANCH:${b.id}`}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {user.role === 'OWNER' && games.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoAddToWheel}
                      onChange={(e) => setAutoAddToWheel(e.target.checked)}
                    />
                    <span>Automatically add this item to a Roleta spin wheel</span>
                  </label>

                  {autoAddToWheel && (
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-lg p-3">
                      <div className="sm:col-span-2">
                        <label htmlFor="p-wheel-game" className="block text-xs font-medium text-slate-700 mb-1">
                          Target Roleta Wheel
                        </label>
                        <select
                          id="p-wheel-game"
                          value={wheelGameId}
                          onChange={(e) => {
                            const nextGid = Number(e.target.value);
                            setWheelGameId(nextGid);
                            const g = games.find((item) => item.id === nextGid);
                            if (g?.branchId) {
                              setInitLocation(`BRANCH:${g.branchId}`);
                            }
                          }}
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-xs bg-white"
                        >
                          {games.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name} ({g.branchName || 'All Branches'})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="p-wheel-prob" className="block text-xs font-medium text-slate-700 mb-1">
                          Win Odds (%)
                        </label>
                        <input
                          id="p-wheel-prob"
                          type="number"
                          step="0.5"
                          min={0.5}
                          max={90}
                          value={wheelProbability}
                          onChange={(e) => setWheelProbability(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md text-xs tabular-nums bg-white"
                        />
                      </div>
                      <div className="flex items-end gap-3">
                        <div>
                          <label htmlFor="p-wheel-color" className="block text-xs font-medium text-slate-700 mb-1">
                            Color
                          </label>
                          <input
                            id="p-wheel-color"
                            type="color"
                            value={wheelColor}
                            onChange={(e) => setWheelColor(e.target.value)}
                            className="w-10 h-8 p-0.5 border border-slate-300 rounded cursor-pointer bg-white"
                          />
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 pb-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={wheelIsConsolation}
                            onChange={(e) => setWheelIsConsolation(e.target.checked)}
                          />
                          <span>Consolation</span>
                        </label>
                      </div>
                      <p className="sm:col-span-4 text-[11px] text-slate-500">
                        Automatically deducts {wheelProbability}% from the wheel&apos;s largest slice so total odds remain 100.00%.
                      </p>
                    </div>
                  )}
                </div>
              )}

              <button
                type="submit"
                className="px-5 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                Save Product &amp; Receive Initial Stock
              </button>
            </form>
          </section>

          <section className="lg:col-span-5 bg-slate-900 text-slate-100 rounded-xl p-6 flex flex-col justify-between">
            <div>
              <h3 className="font-display text-base font-semibold text-white mb-1">
                Live Purchase Cost &amp; Profit Preview
              </h3>
              <p className="text-xs text-slate-400 mb-6">
                Calculated automatically from your purchase quantity and unit conversion.
              </p>

              {liveEcon ? (
                <div className="space-y-4">
                  <div className="flex justify-between items-baseline border-b border-slate-800 pb-3">
                    <span className="text-sm text-slate-300">Total {sellingUnit}s Received</span>
                    <span className="font-mono text-lg font-semibold text-white tabular-nums">
                      {liveEcon.totalSellingUnits}
                    </span>
                  </div>
                  <div className="flex justify-between items-baseline border-b border-slate-800 pb-3">
                    <span className="text-sm text-slate-300">Cost per {sellingUnit}</span>
                    <span className="font-mono text-xl font-bold text-teal-400 tabular-nums">
                      {formatPeso(liveEcon.costPerSellingUnit)}
                    </span>
                  </div>
                  <div className="flex justify-between items-baseline border-b border-slate-800 pb-3">
                    <span className="text-sm text-slate-300">Suggested Selling Price</span>
                    <span className="font-mono text-lg font-semibold text-white tabular-nums">
                      {formatPeso(liveEcon.suggestedSellingPrice)}
                    </span>
                  </div>
                  <div className="flex justify-between items-baseline border-b border-slate-800 pb-3">
                    <span className="text-sm text-slate-300">Expected Profit per {sellingUnit}</span>
                    <span className="font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                      {formatPeso(liveEcon.expectedProfitPerUnit)}
                    </span>
                  </div>
                  <div className="flex justify-between items-baseline">
                    <span className="text-sm text-slate-300">Expected Gross Margin</span>
                    <span className="font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                      {liveEcon.expectedMarginPercent.toFixed(2)}%
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-sm text-amber-300">
                  Enter valid positive quantities to preview unit economics.
                </div>
              )}
            </div>

            <div className="mt-6 pt-4 border-t border-slate-800 text-xs text-slate-400">
              Example: 1 Pack of 20 pieces at ₱100 = ₱5.00 cost per piece.
            </div>
          </section>
        </div>
      )}

      {tab === 'transfers' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5">
            <h2 className="font-display text-base font-semibold text-slate-900 mb-1">
              Request Stock Transfer
            </h2>
            <p className="text-xs text-slate-500 mb-4">
              Transfers move stock across locations without recording sales revenue or expenses.
            </p>
            <form onSubmit={handleCreateTransfer} className="space-y-3">
              <div>
                <label htmlFor="trf-src" className="block text-xs font-medium text-slate-700 mb-1">
                  Source Location
                </label>
                <select
                  id="trf-src"
                  value={trfSource}
                  onChange={(e) => setTrfSource(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {warehouses.map((w) => (
                    <option key={`src-w-${w.id}`} value={`WAREHOUSE:${w.id}`}>
                      {w.name}
                    </option>
                  ))}
                  {branches.map((b) => (
                    <option key={`src-b-${b.id}`} value={`BRANCH:${b.id}`}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="trf-dst" className="block text-xs font-medium text-slate-700 mb-1">
                  Destination Branch
                </label>
                <select
                  id="trf-dst"
                  value={trfDestBranchId}
                  onChange={(e) => setTrfDestBranchId(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label htmlFor="trf-prod" className="block text-xs font-medium text-slate-700 mb-1">
                    Product
                  </label>
                  <select
                    id="trf-prod"
                    value={trfProductId}
                    onChange={(e) => setTrfProductId(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="trf-qty" className="block text-xs font-medium text-slate-700 mb-1">
                    Qty
                  </label>
                  <input
                    id="trf-qty"
                    type="number"
                    min={1}
                    required
                    value={trfQty}
                    onChange={(e) => setTrfQty(Number(e.target.value))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="trf-notes" className="block text-xs font-medium text-slate-700 mb-1">
                  Notes
                </label>
                <input
                  id="trf-notes"
                  value={trfNotes}
                  onChange={(e) => setTrfNotes(e.target.value)}
                  placeholder="Weekly replenishment"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full py-2 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium"
              >
                Submit Transfer Request
              </button>
            </form>
          </section>

          <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Stock Transfer Workflow ({transfers.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100">
              {transfers.length === 0 ? (
                <div className="p-6 text-sm text-slate-500 text-center">No stock transfers recorded.</div>
              ) : (
                transfers.map((t) => (
                  <div key={t.id} className="p-4 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-sm">
                        <span className="font-mono font-semibold text-slate-900">{t.referenceNo}</span>
                        <span className="text-slate-300">·</span>
                        <span className="font-medium text-teal-700">{t.status}</span>
                      </div>
                      <div className="text-xs text-slate-600 mt-1">
                        {t.sourceName} → {t.destinationBranchName} · Requested by {t.requestedByName}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">
                        Items:{' '}
                        {t.items.map((i) => `${i.productName} (${i.quantity})`).join(', ')}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {t.status === 'REQUESTED' && user.role === 'OWNER' && (
                        <button
                          type="button"
                          onClick={() => handleTransferAction(t.id, 'approve')}
                          className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium"
                        >
                          Approve
                        </button>
                      )}
                      {t.status === 'APPROVED' && (
                        <button
                          type="button"
                          onClick={() => handleTransferAction(t.id, 'dispatch')}
                          className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
                        >
                          Dispatch Stock
                        </button>
                      )}
                      {t.status === 'DISPATCHED' && (
                        <button
                          type="button"
                          onClick={() => handleTransferAction(t.id, 'receive')}
                          className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium"
                        >
                          Confirm Receipt
                        </button>
                      )}
                      {['REQUESTED', 'APPROVED', 'REJECTED'].includes(t.status) &&
                        (user.role === 'OWNER' || user.role === 'MANAGER') && (
                          confirmDeleteTransferId === t.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteTransfer(t.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium"
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteTransferId(null)}
                                className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 hover:bg-slate-50"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              title="Cancel and delete pending transfer"
                              aria-label={`Delete transfer ${t.referenceNo}`}
                              onClick={() => setConfirmDeleteTransferId(t.id)}
                              className="p-1.5 rounded-lg border border-slate-200 hover:bg-red-50 hover:border-red-200 text-red-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {tab === 'intelligence' && user.role !== 'CASHIER' && (
        <InventoryIntelligencePanel
          selectedBranchId={selectedBranchId}
          isOwner={user.role === 'OWNER'}
          onError={setError}
        />
      )}

      {tab === 'movements' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="font-display text-base font-semibold text-slate-900">
              Immutable Inventory Movement Audit Ledger
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-4">Location</th>
                  <th className="py-2.5 px-4">Product</th>
                  <th className="py-2.5 px-4">Movement</th>
                  <th className="py-2.5 px-4 text-right">Delta</th>
                  <th className="py-2.5 px-4">Reason</th>
                  <th className="py-2.5 px-4">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-500">{m.createdAt}</td>
                    <td className="py-2.5 px-4 text-xs text-slate-700">{m.locationName}</td>
                    <td className="py-2.5 px-4 text-slate-900">{m.productName}</td>
                    <td className="py-2.5 px-4 text-xs font-medium text-slate-700">{m.movementType}</td>
                    <td
                      className={`py-2.5 px-4 text-right font-mono tabular-nums font-semibold ${
                        m.quantityDelta >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">{m.reason}</td>
                    <td className="py-2.5 px-4 text-xs text-slate-600">{m.userName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {tab === 'photos' && (
        <PrizePhotoUploaderPanel branches={branches} selectedBranchId={selectedBranchId} />
      )}
      {editingProduct && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit Product"
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Edit Product Details
                </h3>
                <p className="text-xs text-slate-500">
                  Linked active Roleta wheel slices update automatically when saved.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setEditingProduct(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveProductEdit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ep-sku" className="block text-xs font-medium text-slate-700 mb-1">
                    SKU
                  </label>
                  <input
                    id="ep-sku"
                    required
                    value={editingProduct.sku}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, sku: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="ep-cat" className="block text-xs font-medium text-slate-700 mb-1">
                    Category
                  </label>
                  <input
                    id="ep-cat"
                    required
                    value={editingProduct.category}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, category: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="ep-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Product Name
                </label>
                <input
                  id="ep-name"
                  required
                  value={editingProduct.name}
                  onChange={(e) =>
                    setEditingProduct({ ...editingProduct, name: e.target.value })
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="ep-desc" className="block text-xs font-medium text-slate-700 mb-1">
                  Showcase Description
                </label>
                <input
                  id="ep-desc"
                  maxLength={400}
                  value={editingProduct.description}
                  onChange={(e) =>
                    setEditingProduct({ ...editingProduct, description: e.target.value })
                  }
                  placeholder="Short description for Customer Showcase"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
              <div>
                <label htmlFor="ep-img" className="block text-xs font-medium text-slate-700 mb-1">
                  Prize Photo URL or File
                </label>
                <div className="flex items-center gap-2">
                  {editingProduct.imageUrl && (
                    <img
                      src={editingProduct.imageUrl}
                      alt={editingProduct.name}
                      className="w-10 h-10 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  )}
                  <input
                    id="ep-img"
                    value={editingProduct.imageUrl}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, imageUrl: e.target.value })
                    }
                    placeholder="https://... or upload"
                    className="flex-1 min-w-0 px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                  <label className="px-2.5 py-2 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer shrink-0">
                    Upload
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="sr-only"
                      onChange={(e) =>
                        handleResizeImageUpload(e.target.files?.[0], (url) =>
                          setEditingProduct({ ...editingProduct, imageUrl: url })
                        )
                      }
                    />
                  </label>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="ep-cost" className="block text-xs font-medium text-slate-700 mb-1">
                    Unit Cost (₱)
                  </label>
                  <input
                    id="ep-cost"
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={editingProduct.unitCost}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, unitCost: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="ep-markup" className="block text-xs font-medium text-slate-700 mb-1">
                    Markup (%)
                  </label>
                  <input
                    id="ep-markup"
                    type="number"
                    step="1"
                    min={0}
                    max={500}
                    required
                    value={editingProduct.markupPercent}
                    onChange={(e) =>
                      setEditingProduct({
                        ...editingProduct,
                        markupPercent: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="ep-min" className="block text-xs font-medium text-slate-700 mb-1">
                    Min Stock Alert
                  </label>
                  <input
                    id="ep-min"
                    type="number"
                    min={0}
                    required
                    value={editingProduct.minimumStockLevel}
                    onChange={(e) =>
                      setEditingProduct({
                        ...editingProduct,
                        minimumStockLevel: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ep-unit" className="block text-xs font-medium text-slate-700 mb-1">
                    Selling Unit
                  </label>
                  <input
                    id="ep-unit"
                    required
                    value={editingProduct.sellingUnit}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, sellingUnit: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="ep-sup" className="block text-xs font-medium text-slate-700 mb-1">
                    Supplier
                  </label>
                  <input
                    id="ep-sup"
                    value={editingProduct.supplierName}
                    onChange={(e) =>
                      setEditingProduct({ ...editingProduct, supplierName: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  />
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingProduct(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProductEdit}
                  className="px-4 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium disabled:opacity-50"
                >
                  {savingProductEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
