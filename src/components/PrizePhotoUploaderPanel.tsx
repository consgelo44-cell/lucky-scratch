import React, { useCallback, useEffect, useState } from 'react';
import { Gift, ImagePlus, RotateCcw, Trophy, Upload } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import { useLiveSync } from '../lib/liveSync.ts';
import type { BranchRecord } from '../shared/types.ts';

interface PrizePhotoItem {
  prizeId: number;
  batchId: number;
  batchName: string;
  batchStatus: string;
  branchId: number;
  branchName: string;
  branchCode: string;
  poolType: 'MAIN' | 'SANTA_WHEEL';
  productId: number | null;
  name: string;
  colorHex: string;
  remainingQuantity: number;
  totalQuantity: number;
  customImageUrl: string;
  catalogImageUrl: string;
  effectiveImageUrl: string;
}

interface PrizePhotoUploaderPanelProps {
  branches: BranchRecord[];
  selectedBranchId: number | null;
}

async function compressImageFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Select PNG, JPEG, WebP, or SVG');
  }
  const rawResult = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Image read failed'));
    reader.readAsDataURL(file);
  });
  if (!rawResult) throw new Error('Empty image file');
  if (file.type === 'image/svg+xml' || rawResult.length < 180_000) {
    return rawResult;
  }
  return await new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 560 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas resize failed'));
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', 0.84));
    };
    img.onerror = () => reject(new Error('Invalid image file'));
    img.src = rawResult;
  });
}

function PrizePhotoRowCard({
  item,
  accent,
  saving,
  savedNotice,
  onSaveUrl,
}: {
  item: PrizePhotoItem;
  accent: 'mint' | 'santa';
  saving: boolean;
  savedNotice: boolean;
  onSaveUrl: (prizeId: number, imageUrl: string) => Promise<void>;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [urlInput, setUrlInput] = useState(item.customImageUrl);
  const [imgFailed, setImgFailed] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setUrlInput(item.customImageUrl);
    setImgFailed(false);
  }, [item.customImageUrl, item.effectiveImageUrl]);

  async function processFile(file: File | undefined) {
    if (!file) return;
    setLocalError(null);
    try {
      const dataUri = await compressImageFile(file);
      await onSaveUrl(item.prizeId, dataUri);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Upload failed');
    }
  }

  const isSanta = accent === 'santa';
  const inputId = `prize-photo-input-${item.prizeId}`;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        void processFile(file);
      }}
      className={`rounded-xl border p-3.5 transition-colors bg-white dark:bg-[#161618] ${
        dragOver
          ? isSanta
            ? 'border-rose-500 bg-rose-50/40 dark:bg-rose-950/20'
            : 'border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20'
          : 'border-slate-200 dark:border-[#262626]'
      }`}
    >
      <div className="flex flex-col sm:flex-row gap-3.5 items-start">
        {/* 4:3 Preview Box */}
        <label
          htmlFor={inputId}
          className="relative w-full sm:w-32 aspect-[4/3] rounded-lg overflow-hidden border border-slate-200 dark:border-[#262626] bg-slate-100 dark:bg-[#121212] shrink-0 flex items-center justify-center cursor-pointer group"
        >
          {item.effectiveImageUrl && !imgFailed ? (
            <img
              src={item.effectiveImageUrl}
              alt={item.name}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-1 text-slate-400">
              <ImagePlus className="w-5 h-5" />
              <span className="text-[11px] font-medium">Drop Photo</span>
            </div>
          )}
          <span className="sr-only">Upload image for {item.name}</span>
        </label>

        {/* Details & Direct Upload Controls */}
        <div className="flex-1 min-w-0 w-full space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h4 className="font-display text-sm font-bold text-slate-900 dark:text-[#FAFAFA] truncate">
                {item.name}
              </h4>
              <div className="text-xs text-slate-500 dark:text-[#A1A1AA] truncate mt-0.5 tabular-nums">
                <span>{item.branchCode}</span>
                <span aria-hidden="true"> · </span>
                <span>{item.batchStatus}</span>
                <span aria-hidden="true"> · </span>
                <span>{item.remainingQuantity}/{item.totalQuantity} left</span>
              </div>
            </div>
            <span
              className={`text-[11px] font-semibold shrink-0 ${
                savedNotice
                  ? 'text-emerald-600 dark:text-[#4ADE80]'
                  : item.customImageUrl
                    ? isSanta
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-[#4ADE80]'
                    : 'text-slate-400 dark:text-[#71717A]'
              }`}
            >
              {savedNotice
                ? 'Saved'
                : item.customImageUrl
                  ? 'Custom Photo'
                  : item.catalogImageUrl
                    ? 'Catalog Photo'
                    : 'Default Art'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              id={inputId}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              disabled={saving}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.currentTarget.value = '';
                void processFile(file);
              }}
              className="sr-only"
            />
            <label
              htmlFor={inputId}
              className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                saving ? 'opacity-50 pointer-events-none' : ''
              } ${
                isSanta
                  ? 'bg-rose-600 hover:bg-rose-500 text-white'
                  : 'bg-slate-900 hover:bg-slate-800 text-white dark:bg-[#FAFAFA] dark:hover:bg-zinc-200 dark:text-[#0A0A0A]'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{saving ? 'Uploading...' : item.customImageUrl ? 'Replace Photo' : 'Upload Photo'}</span>
            </label>

            {item.customImageUrl && (
              <button
                type="button"
                disabled={saving}
                aria-label={`Reset photo for ${item.name}`}
                onClick={() => void onSaveUrl(item.prizeId, '')}
                className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-200 dark:border-[#262626] text-xs font-medium text-slate-600 dark:text-[#A1A1AA] hover:text-slate-900 dark:hover:text-white inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="url"
              aria-label={`Image URL for ${item.name}`}
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="Paste image URL"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#262626] bg-white dark:bg-[#121212] text-xs text-slate-900 dark:text-[#FAFAFA]"
            />
            <button
              type="button"
              disabled={saving || urlInput.trim() === item.customImageUrl}
              onClick={() => void onSaveUrl(item.prizeId, urlInput.trim())}
              className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-200 dark:border-[#262626] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-[#1C1C1E] disabled:opacity-40 whitespace-nowrap cursor-pointer"
            >
              Apply URL
            </button>
          </div>

          {localError && (
            <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">{localError}</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function PrizePhotoUploaderPanel({
  branches,
  selectedBranchId,
}: PrizePhotoUploaderPanelProps) {
  const [branchFilter, setBranchFilter] = useState<string>(
    selectedBranchId ? String(selectedBranchId) : 'ALL'
  );
  const [luckyScratch, setLuckyScratch] = useState<PrizePhotoItem[]>([]);
  const [santaWheel, setSantaWheel] = useState<PrizePhotoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedBranchId) {
      setBranchFilter(String(selectedBranchId));
    }
  }, [selectedBranchId]);

  const loadPrizePhotos = useCallback(async () => {
    setError(null);
    try {
      const qs = branchFilter !== 'ALL' ? `?branchId=${encodeURIComponent(branchFilter)}` : '';
      const res = await apiRequest<{
        luckyScratch: PrizePhotoItem[];
        santaWheel: PrizePhotoItem[];
      }>(`/api/scratch/prize-photos${qs}`);
      setLuckyScratch(res.luckyScratch);
      setSantaWheel(res.santaWheel);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load prize photos.');
    } finally {
      setLoading(false);
    }
  }, [branchFilter]);

  useEffect(() => {
    void loadPrizePhotos();
  }, [loadPrizePhotos]);

  useLiveSync(['games', 'inventory'], () => {
    void loadPrizePhotos();
  });

  async function handleSaveUrl(prizeId: number, imageUrl: string) {
    setSavingId(prizeId);
    setError(null);
    try {
      await apiRequest(`/api/scratch/prize-photos/${prizeId}`, {
        method: 'PATCH',
        body: { imageUrl },
      });
      setSavedId(prizeId);
      await loadPrizePhotos();
      window.setTimeout(() => {
        setSavedId((prev) => (prev === prizeId ? null : prev));
      }, 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save photo.');
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#262626] rounded-xl p-4">
        <div>
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-[#FAFAFA]">
            Customer Prize Showcase Photos
          </h2>
          <div className="text-xs text-slate-500 dark:text-[#A1A1AA] mt-0.5">
            Separate uploads · Instant customer page sync
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="prize-photo-branch-filter" className="text-xs font-medium text-slate-600 dark:text-[#A1A1AA]">
            Branch
          </label>
          <select
            id="prize-photo-branch-filter"
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#262626] text-xs font-medium bg-white dark:bg-[#161618] text-slate-900 dark:text-[#FAFAFA]"
          >
            <option value="ALL">All Branches</option>
            {branches.map((b) => (
              <option key={b.id} value={String(b.id)}>
                {b.name} ({b.code})
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-medium">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center text-xs text-slate-500 dark:text-[#A1A1AA]">
          Loading prize slots...
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
          {/* POOL 1: LUCKY SCRATCH PRIZES */}
          <section
            aria-label="Lucky Scratch Prizes Upload"
            className="bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#262626] rounded-xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262626] bg-slate-50 dark:bg-[#161618] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-emerald-600 dark:text-[#4ADE80]" />
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-[#FAFAFA]">
                  Lucky Scratch Prizes
                </h3>
              </div>
              <span className="text-xs font-semibold text-emerald-700 dark:text-[#4ADE80] tabular-nums">
                {luckyScratch.length} items
              </span>
            </div>

            <div className="p-4 space-y-3">
              {luckyScratch.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-[#A1A1AA]">
                  No Lucky Scratch prizes found
                </div>
              ) : (
                luckyScratch.map((item) => (
                  <PrizePhotoRowCard
                    key={item.prizeId}
                    item={item}
                    accent="mint"
                    saving={savingId === item.prizeId}
                    savedNotice={savedId === item.prizeId}
                    onSaveUrl={handleSaveUrl}
                  />
                ))
              )}
            </div>
          </section>

          {/* POOL 2: SANTA BONUS WHEEL PREMIUM PRIZES */}
          <section
            aria-label="Santa Bonus Wheel Premium Prizes Upload"
            className="bg-white dark:bg-[#121212] border border-rose-200 dark:border-rose-500/35 rounded-xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-rose-200 dark:border-rose-500/25 bg-rose-50/70 dark:bg-[#181416] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gift className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-[#FAFAFA]">
                  Santa Bonus Wheel Premium Prizes
                </h3>
              </div>
              <span className="text-xs font-semibold text-rose-700 dark:text-rose-400 tabular-nums">
                {santaWheel.length} items
              </span>
            </div>

            <div className="p-4 space-y-3">
              {santaWheel.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-[#A1A1AA]">
                  No Santa Bonus Wheel prizes found
                </div>
              ) : (
                santaWheel.map((item) => (
                  <PrizePhotoRowCard
                    key={item.prizeId}
                    item={item}
                    accent="santa"
                    saving={savingId === item.prizeId}
                    savedNotice={savedId === item.prizeId}
                    onSaveUrl={handleSaveUrl}
                  />
                ))
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
