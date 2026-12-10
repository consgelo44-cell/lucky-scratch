import React, { useEffect, useMemo, useRef, useState } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Draggable } from 'gsap/Draggable';
import { SplitText } from 'gsap/SplitText';
import { CustomEase } from 'gsap/CustomEase';
import { useGSAP } from '@gsap/react';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Gift,
  Pause,
  Play,
  Trophy,
  X,
} from 'lucide-react';
import type { PublicPrizeShowcaseItem } from '../shared/customerGameplay.ts';
import showreelHeroStageImg from '../assets/images/showreel_hero_stage_1796905086555.jpg';
import luckyScratchPrizesImg from '../assets/images/lucky_scratch_prizes_1796905086239.jpg';
import santaWheelPremiumImg from '../assets/images/santa_wheel_premium_1796905087659.jpg';
import scratchSystemFlowImg from '../assets/images/scratch_system_flow_1796905086974.jpg';
import customerKioskPreviewImg from '../assets/images/customer_kiosk_preview_1796905088087.jpg';
import prizeTshirtImg from '../assets/images/prize_tshirt_1796907456110.jpg';
import prizeShoesImg from '../assets/images/prize_shoes_1796907455408.jpg';
import prizeToysImg from '../assets/images/prize_toys_1796907457015.jpg';
import prizeShortImg from '../assets/images/prize_short_1796907786763.jpg';
import prizeMoneyImg from '../assets/images/prize_money_1796907455644.jpg';
import prizeBagImg from '../assets/images/prize_bag_1796907456154.jpg';
import prizeSchoolSuppliesImg from '../assets/images/prize_school_supplies_1796907787488.jpg';
import prizePansImg from '../assets/images/prize_pans_1796907787052.jpg';
import prizePerfumeImg from '../assets/images/prize_perfume_1796907787985.jpg';
import prizeAppliancesImg from '../assets/images/prize_appliances_1796907456355.jpg';

gsap.registerPlugin(ScrollTrigger, Draggable, SplitText, CustomEase, useGSAP);

const SHOWREEL_EASE = 'studioExpo';
try {
  CustomEase.create(SHOWREEL_EASE, 'M0,0 C0.16,1 0.3,1 1,1');
} catch {
  // Ignore duplicate CustomEase registration on HMR
}

export interface ShowreelFrame {
  id: string;
  reelGroup: 'system' | 'lucky' | 'santa';
  year: string;
  tag: string;
  title: string;
  spec: string;
  imageUrl: string;
}

interface FeaturedCatalogPrize {
  id: string;
  name: string;
  poolType: 'MAIN' | 'SANTA_WHEEL';
  tag: string;
  spec: string;
  imageUrl: string;
}

const FEATURED_REWARD_CATALOG: FeaturedCatalogPrize[] = [
  {
    id: 'cat-tshirt',
    name: 'T-shirt',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Cotton Tee · Instant Win',
    imageUrl: prizeTshirtImg,
  },
  {
    id: 'cat-shoes',
    name: 'Shoes',
    poolType: 'SANTA_WHEEL',
    tag: 'Santa Wheel',
    spec: 'Sneakers · Premium Spin',
    imageUrl: prizeShoesImg,
  },
  {
    id: 'cat-toys',
    name: 'Toys',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Collectible Toy · Instant Win',
    imageUrl: prizeToysImg,
  },
  {
    id: 'cat-short',
    name: 'Short',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Casual Shorts · Instant Win',
    imageUrl: prizeShortImg,
  },
  {
    id: 'cat-money',
    name: 'Money',
    poolType: 'SANTA_WHEEL',
    tag: 'Santa Wheel',
    spec: 'Cash Reward · Premium Spin',
    imageUrl: prizeMoneyImg,
  },
  {
    id: 'cat-bag',
    name: 'Bag',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Backpack · Instant Win',
    imageUrl: prizeBagImg,
  },
  {
    id: 'cat-school-supplies',
    name: 'School Supplies',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Study Kit · Instant Win',
    imageUrl: prizeSchoolSuppliesImg,
  },
  {
    id: 'cat-pans',
    name: 'Pans',
    poolType: 'MAIN',
    tag: 'Lucky Scratch',
    spec: 'Cookware Set · Instant Win',
    imageUrl: prizePansImg,
  },
  {
    id: 'cat-perfume',
    name: 'Perfume',
    poolType: 'SANTA_WHEEL',
    tag: 'Santa Wheel',
    spec: 'Signature Scent · Premium Spin',
    imageUrl: prizePerfumeImg,
  },
  {
    id: 'cat-appliances',
    name: 'Appliances',
    poolType: 'SANTA_WHEEL',
    tag: 'Santa Wheel',
    spec: 'Home Appliance · Premium Spin',
    imageUrl: prizeAppliancesImg,
  },
];

const SYSTEM_SHOWREEL_FRAMES: ShowreelFrame[] = [
  ...FEATURED_REWARD_CATALOG.map((item) => ({
    id: `showreel-${item.id}`,
    reelGroup: (item.poolType === 'SANTA_WHEEL' ? 'santa' : 'lucky') as 'lucky' | 'santa',
    year: '2025',
    tag: item.tag,
    title: item.name,
    spec: item.spec,
    imageUrl: item.imageUrl,
  })),
  {
    id: 'stage-2025',
    reelGroup: 'system',
    year: '2025',
    tag: 'Stage',
    title: 'Three Mystery Circles',
    spec: '₱5 Package · Verified Board',
    imageUrl: showreelHeroStageImg,
  },
  {
    id: 'flow-2025',
    reelGroup: 'system',
    year: '2025',
    tag: 'Reveal',
    title: 'Circle 1 to 3 Scratch',
    spec: 'Sequential Foil Reveal',
    imageUrl: scratchSystemFlowImg,
  },
  {
    id: 'lucky-2025',
    reelGroup: 'lucky',
    year: '2025',
    tag: 'Lucky Scratch',
    title: 'Branch Prize Lineup',
    spec: 'Live Stock · Claim Code',
    imageUrl: luckyScratchPrizesImg,
  },
  {
    id: 'santa-2025',
    reelGroup: 'santa',
    year: '2025',
    tag: 'Santa Wheel',
    title: 'Santa Premium Rewards',
    spec: 'Santa Icon · 1 Bonus Spin',
    imageUrl: santaWheelPremiumImg,
  },
  {
    id: 'kiosk-2025',
    reelGroup: 'system',
    year: '2025',
    tag: 'Counter',
    title: 'Fast Claim Release',
    spec: 'Cashier Check · Instant Issue',
    imageUrl: customerKioskPreviewImg,
  },
];

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface DisplayShowcaseCard {
  key: string;
  name: string;
  poolType: 'MAIN' | 'SANTA_WHEEL';
  imageUrl: string;
  metaPrimary: string;
  metaSecondary: string;
}

function buildShowcaseCards(
  livePrizes: PublicPrizeShowcaseItem[],
  poolType: 'MAIN' | 'SANTA_WHEEL'
): DisplayShowcaseCard[] {
  const seenNames = new Set<string>();
  const cards: DisplayShowcaseCard[] = livePrizes.map((p) => {
    seenNames.add(p.name.trim().toLowerCase());
    return {
      key: `live-${poolType}-${p.id}`,
      name: p.name,
      poolType,
      imageUrl: p.imageUrl,
      metaPrimary: `${p.remainingQuantity} left`,
      metaSecondary: poolType === 'SANTA_WHEEL' ? 'Santa Wheel' : 'Lucky Scratch',
    };
  });

  for (const cat of FEATURED_REWARD_CATALOG) {
    if (cat.poolType !== poolType) continue;
    if (seenNames.has(cat.name.trim().toLowerCase())) continue;
    cards.push({
      key: `feat-${cat.id}`,
      name: cat.name,
      poolType,
      imageUrl: cat.imageUrl,
      metaPrimary: 'Featured',
      metaSecondary: cat.tag,
    });
  }

  return cards;
}

function PrizeVisualThumb({
  src,
  alt,
  isSanta,
  className = '',
}: {
  src: string;
  alt: string;
  isSanta: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`w-full h-full flex flex-col items-center justify-center gap-1.5 bg-[#161618] p-3 ${className}`}
      >
        {isSanta ? (
          <Gift className="w-6 h-6 text-rose-400" />
        ) : (
          <Trophy className="w-6 h-6 text-[#FBBF24]" />
        )}
        <span className="text-[11px] font-medium text-[#A1A1AA] truncate max-w-[140px]">
          {alt}
        </span>
      </div>
    );
  }

  const isSvgFallback = src.startsWith('data:image/svg+xml');
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(true)}
      className={`w-full h-full ${isSvgFallback ? 'object-contain bg-[#121212]' : 'object-cover'} ${className}`}
    />
  );
}

/**
 * GSAP ScrollTrigger + Draggable + SplitText + CustomEase + useGSAP Prize Rail
 */
function DraggablePrizeRail({
  title,
  kicker,
  cards,
  accent,
  emptyLabel,
}: {
  title: string;
  kicker: string;
  cards: DisplayShowcaseCard[];
  accent: 'mint' | 'santa';
  emptyLabel: string;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const isSanta = accent === 'santa';

  useGSAP(
    () => {
      const sectionEl = sectionRef.current;
      const viewportEl = viewportRef.current;
      const trackEl = trackRef.current;
      const headingEl = titleRef.current;
      if (!sectionEl || !viewportEl || !trackEl) return;

      const reduced = prefersReducedMotion();

      let split: SplitText | null = null;
      if (!reduced && headingEl) {
        try {
          split = SplitText.create(headingEl, { type: 'words' });
          gsap.from(split.words, {
            y: 12,
            duration: 0.45,
            stagger: 0.04,
            ease: SHOWREEL_EASE,
            scrollTrigger: {
              trigger: sectionEl,
              start: 'top 94%',
              once: true,
            },
          });
        } catch {
          // Graceful text fallback
        }
      }

      if (!reduced) {
        const cardEls = trackEl.querySelectorAll('.rs-showcase-card');
        if (cardEls.length > 0) {
          gsap.from(cardEls, {
            y: 14,
            scale: 0.98,
            duration: 0.45,
            stagger: 0.045,
            ease: SHOWREEL_EASE,
            scrollTrigger: {
              trigger: sectionEl,
              start: 'top 92%',
              once: true,
            },
          });
        }
      }

      const computeBounds = () => {
        const minX = Math.min(0, viewportEl.clientWidth - trackEl.scrollWidth);
        return { minX, maxX: 0 };
      };

      const draggables = Draggable.create(trackEl, {
        type: 'x',
        bounds: computeBounds(),
        edgeResistance: 0.72,
        dragClickables: false,
        allowNativeTouchScrolling: true,
      });

      const ro =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => {
              const b = computeBounds();
              draggables[0]?.applyBounds(b);
              const curX = Number(gsap.getProperty(trackEl, 'x')) || 0;
              if (curX < b.minX) gsap.set(trackEl, { x: b.minX });
            })
          : null;
      ro?.observe(viewportEl);
      ro?.observe(trackEl);

      return () => {
        ro?.disconnect();
        draggables.forEach((d) => d.kill());
        split?.revert();
      };
    },
    { scope: sectionRef, dependencies: [cards.length] }
  );

  function nudgeRail(dir: -1 | 1) {
    const viewportEl = viewportRef.current;
    const trackEl = trackRef.current;
    if (!viewportEl || !trackEl) return;
    const minX = Math.min(0, viewportEl.clientWidth - trackEl.scrollWidth);
    const curX = Number(gsap.getProperty(trackEl, 'x')) || 0;
    const step = Math.max(220, Math.round(viewportEl.clientWidth * 0.65));
    const nextX = Math.max(minX, Math.min(0, curX - dir * step));
    gsap.to(trackEl, {
      x: nextX,
      duration: 0.35,
      ease: SHOWREEL_EASE,
    });
  }

  return (
    <section
      ref={sectionRef}
      aria-label={title}
      className={`rounded-2xl border bg-[#121212] overflow-hidden ${
        isSanta ? 'border-rose-500/35' : 'border-[#262626]'
      }`}
    >
      <div
        className={`px-4 py-3 border-b flex items-center justify-between gap-3 ${
          isSanta
            ? 'bg-[#181416] border-rose-500/25'
            : 'bg-[#161618] border-[#262626]'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {isSanta ? (
              <Gift className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <Trophy className="w-4 h-4 text-[#4ADE80] shrink-0" />
            )}
            <h2
              ref={titleRef}
              className="font-display text-sm sm:text-base font-bold text-[#FAFAFA] truncate"
            >
              {title}
            </h2>
          </div>
          <div className="text-xs text-[#A1A1AA] truncate mt-0.5">{kicker}</div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-label={`Scroll ${title} left`}
            onClick={() => nudgeRail(-1)}
            className="w-10 h-10 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-zinc-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            aria-label={`Scroll ${title} right`}
            onClick={() => nudgeRail(1)}
            className="w-10 h-10 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-zinc-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {cards.length === 0 ? (
        <div className="p-6 text-center text-xs text-[#A1A1AA]">{emptyLabel}</div>
      ) : (
        <div ref={viewportRef} className="overflow-hidden p-4 select-none cursor-grab active:cursor-grabbing">
          <div ref={trackRef} className="flex gap-3 w-max will-change-transform">
            {cards.map((p) => (
              <article
                key={p.key}
                className={`rs-showcase-card w-56 sm:w-60 shrink-0 rounded-xl border overflow-hidden bg-[#161618] ${
                  isSanta ? 'border-rose-500/30' : 'border-[#262626]'
                }`}
              >
                <div className="aspect-[4/3] w-full overflow-hidden border-b border-[#262626] bg-[#0A0A0A]">
                  <PrizeVisualThumb src={p.imageUrl} alt={p.name} isSanta={isSanta} />
                </div>
                <div className="p-3 space-y-1">
                  <h3 className="font-display text-sm font-bold text-[#FAFAFA] truncate">
                    {p.name}
                  </h3>
                  <div className="text-xs text-[#A1A1AA] tabular-nums truncate">
                    <span className={isSanta ? 'text-rose-400 font-semibold' : 'text-[#4ADE80] font-semibold'}>
                      {p.metaPrimary}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span>{p.metaSecondary}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Interactive GSAP Showreel 2025 Modal ("Watch Previous Showreels")
 */
export function ShowreelModal({
  open,
  onClose,
  standardPrizes,
  santaBonusPrizes,
  branchName,
}: {
  open: boolean;
  onClose: () => void;
  standardPrizes: PublicPrizeShowcaseItem[];
  santaBonusPrizes: PublicPrizeShowcaseItem[];
  branchName: string;
}) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [reelFilter, setReelFilter] = useState<'all' | 'lucky' | 'santa' | 'system'>('all');
  const [playing, setPlaying] = useState(true);
  const [activeIdx, setActiveIdx] = useState(0);

  const slides = useMemo(() => {
    const merged: ShowreelFrame[] = [];
    for (const p of standardPrizes) {
      merged.push({
        id: `live-lucky-${p.id}`,
        reelGroup: 'lucky',
        year: 'Live',
        tag: 'Lucky Scratch',
        title: p.name,
        spec: `${p.remainingQuantity} left · ${branchName}`,
        imageUrl: p.imageUrl,
      });
    }
    for (const p of santaBonusPrizes) {
      merged.push({
        id: `live-santa-${p.id}`,
        reelGroup: 'santa',
        year: 'Live',
        tag: 'Santa Wheel',
        title: p.name,
        spec: `${p.remainingQuantity} left · Santa Spin`,
        imageUrl: p.imageUrl,
      });
    }
    merged.push(...SYSTEM_SHOWREEL_FRAMES);
    return reelFilter === 'all' ? merged : merged.filter((m) => m.reelGroup === reelFilter);
  }, [reelFilter, standardPrizes, santaBonusPrizes, branchName]);

  useEffect(() => {
    setActiveIdx(0);
  }, [reelFilter, open]);

  useEffect(() => {
    if (!open || !playing || slides.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % slides.length);
    }, 3400);
    return () => window.clearInterval(timer);
  }, [open, playing, slides.length]);

  useGSAP(
    () => {
      if (!open) return;
      const reduced = prefersReducedMotion();
      if (frameRef.current && !reduced) {
        gsap.fromTo(
          frameRef.current,
          { scale: 0.985, opacity: 0.75 },
          { scale: 1, opacity: 1, duration: 0.45, ease: SHOWREEL_EASE }
        );
      }
      if (progressRef.current) {
        gsap.killTweensOf(progressRef.current);
        if (playing && !reduced) {
          gsap.fromTo(
            progressRef.current,
            { scaleX: 0 },
            { scaleX: 1, duration: 3.35, ease: 'none', transformOrigin: 'left center' }
          );
        } else {
          gsap.set(progressRef.current, { scaleX: 1 });
        }
      }
    },
    { scope: modalRef, dependencies: [open, activeIdx, playing, reelFilter] }
  );

  if (!open) return null;

  const current = slides[activeIdx] ?? slides[0];

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="GSAP Showreel 2025"
      className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl rounded-2xl border border-[#262626] bg-[#0A0A0A] overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#262626] flex flex-wrap items-center justify-between gap-2 bg-[#121212]">
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4 text-[#FBBF24]" />
            <h2 className="font-display text-sm sm:text-base font-bold text-[#FAFAFA]">
              Showreel 2025
            </h2>
            <span className="text-xs text-[#A1A1AA]">
              · {branchName}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All Reels' },
                { id: 'lucky', label: 'Lucky Scratch' },
                { id: 'santa', label: 'Santa Wheel' },
                { id: 'system', label: 'System 2025' },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setReelFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  reelFilter === f.id
                    ? 'bg-[#FAFAFA] text-[#0A0A0A]'
                    : 'text-[#A1A1AA] hover:text-white bg-[#161618]'
                }`}
              >
                {f.label}
              </button>
            ))}

            <button
              type="button"
              aria-label="Close showreel"
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] ml-1 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-[#1C1C1E] flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Main Animated Frame */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          {current && (
            <div
              ref={frameRef}
              className="relative aspect-[16/9] w-full rounded-xl overflow-hidden border border-[#262626] bg-[#121212]"
            >
              <PrizeVisualThumb
                src={current.imageUrl}
                alt={current.title}
                isSanta={current.reelGroup === 'santa'}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
              <div className="absolute top-3 left-4 text-xs font-medium text-[#FBBF24]">
                {current.year} · {current.tag}
              </div>
              <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h3 className="font-display text-lg sm:text-2xl font-bold text-white">
                    {current.title}
                  </h3>
                  <div className="text-xs sm:text-sm text-zinc-300 mt-0.5">{current.spec}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={playing ? 'Pause showreel' : 'Play showreel'}
                    onClick={() => setPlaying((p) => !p)}
                    className="min-h-[40px] px-3.5 py-2 rounded-lg bg-[#FAFAFA] hover:bg-zinc-200 text-[#0A0A0A] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                  >
                    {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    <span>{playing ? 'Pause' : 'Play'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="Previous showreel frame"
                    onClick={() => setActiveIdx((prev) => (prev - 1 + slides.length) % slides.length)}
                    className="w-10 h-10 rounded-lg border border-white/20 bg-black/60 hover:bg-black/80 text-white flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Next showreel frame"
                    onClick={() => setActiveIdx((prev) => (prev + 1) % slides.length)}
                    className="w-10 h-10 rounded-lg border border-white/20 bg-black/60 hover:bg-black/80 text-white flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/15">
                <div ref={progressRef} className="h-full bg-[#FBBF24] will-change-transform" />
              </div>
            </div>
          )}

          {/* Reel Frame Switcher Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveIdx(idx)}
                className={`text-left rounded-xl border overflow-hidden transition-colors cursor-pointer ${
                  idx === activeIdx
                    ? 'border-[#FBBF24] bg-[#1C1C1E]'
                    : 'border-[#262626] bg-[#121212] hover:bg-[#161618]'
                }`}
              >
                <div className="aspect-[4/3] w-full overflow-hidden bg-[#0A0A0A]">
                  <PrizeVisualThumb src={s.imageUrl} alt={s.title} isSanta={s.reelGroup === 'santa'} />
                </div>
                <div className="p-2">
                  <div className="text-[11px] font-medium text-[#A1A1AA] truncate">{s.tag}</div>
                  <div className="text-xs font-semibold text-[#FAFAFA] truncate">{s.title}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Google AI Studio-Style Highlight Presentation + 10 Reward Categories + Separated GSAP Showcases
 */
export function CustomerHighlightHome({
  branchName,
  availableCircles,
  santaBonusEnabled,
  standardPrizes,
  santaBonusPrizes,
  onOpenShowreel,
  onJumpToJoin,
}: {
  branchName: string;
  availableCircles: number | null;
  santaBonusEnabled: boolean;
  standardPrizes: PublicPrizeShowcaseItem[];
  santaBonusPrizes: PublicPrizeShowcaseItem[];
  onOpenShowreel: () => void;
  onJumpToJoin: () => void;
}) {
  const heroRef = useRef<HTMLDivElement | null>(null);
  const headlineRef = useRef<HTMLHeadingElement | null>(null);
  const stageImgRef = useRef<HTMLDivElement | null>(null);
  const [heroSlideIdx, setHeroSlideIdx] = useState(0);

  const highlightSlides = useMemo(() => {
    return FEATURED_REWARD_CATALOG.map((item) => ({
      id: item.id,
      reelGroup: item.poolType === 'SANTA_WHEEL' ? ('santa' as const) : ('lucky' as const),
      year: '2025',
      tag: item.tag,
      title: item.name,
      spec: item.spec,
      imageUrl: item.imageUrl,
    }));
  }, []);

  const luckyCards = useMemo(
    () => buildShowcaseCards(standardPrizes, 'MAIN'),
    [standardPrizes]
  );

  const santaCards = useMemo(
    () => buildShowcaseCards(santaBonusPrizes, 'SANTA_WHEEL'),
    [santaBonusPrizes]
  );

  useEffect(() => {
    const id = window.setInterval(() => {
      setHeroSlideIdx((prev) => (prev + 1) % highlightSlides.length);
    }, 3800);
    return () => window.clearInterval(id);
  }, [highlightSlides.length]);

  useGSAP(
    () => {
      const reduced = prefersReducedMotion();
      if (reduced) return;

      let split: SplitText | null = null;
      if (headlineRef.current) {
        try {
          split = SplitText.create(headlineRef.current, { type: 'words' });
          gsap.from(split.words, {
            y: 16,
            duration: 0.55,
            stagger: 0.05,
            ease: SHOWREEL_EASE,
          });
        } catch {
          // Safe text render fallback
        }
      }

      return () => {
        split?.revert();
      };
    },
    { scope: heroRef, dependencies: [] }
  );

  useGSAP(
    () => {
      const reduced = prefersReducedMotion();
      if (reduced || !stageImgRef.current) return;
      gsap.fromTo(
        stageImgRef.current,
        { scale: 1.03, opacity: 0.84 },
        { scale: 1, opacity: 1, duration: 0.45, ease: SHOWREEL_EASE }
      );
    },
    { scope: heroRef, dependencies: [heroSlideIdx] }
  );

  const currentFrame = highlightSlides[heroSlideIdx] ?? highlightSlides[0];

  return (
    <div ref={heroRef} className="space-y-5">
      {/* Google AI Studio-Inspired Highlight Presentation Deck */}
      <section
        aria-label="System Highlight Presentation"
        className="rounded-2xl border border-[#262626] bg-[#121212] overflow-hidden"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          {/* Left Narrative Column */}
          <div className="lg:col-span-5 p-5 sm:p-7 flex flex-col justify-between gap-5">
            <div className="space-y-3">
              <div className="text-xs font-medium text-[#FBBF24]">
                {branchName} · Showreel 2025
              </div>
              <h2
                ref={headlineRef}
                className="font-display text-2xl sm:text-3xl font-bold text-[#FAFAFA] tracking-tight leading-tight"
              >
                Scratch 3 Circles. Win Live Prizes.
              </h2>

              <ul className="space-y-2 pt-1 text-xs sm:text-sm text-[#A1A1AA]">
                <li className="flex items-center justify-between border-b border-[#262626] pb-1.5">
                  <span>₱5 Package</span>
                  <span className="font-semibold text-[#FAFAFA] tabular-nums">3 Mystery Circles</span>
                </li>
                <li className="flex items-center justify-between border-b border-[#262626] pb-1.5">
                  <span>Open Circles</span>
                  <span className="font-semibold text-[#4ADE80] tabular-nums">
                    {availableCircles !== null ? availableCircles.toLocaleString() : 'Live'}
                  </span>
                </li>
                <li className="flex items-center justify-between">
                  <span>Bonus Wheel</span>
                  <span className="font-semibold text-rose-400">
                    {santaBonusEnabled ? 'Santa Icon Unlock' : 'Standard Board'}
                  </span>
                </li>
              </ul>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={onJumpToJoin}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FBBF24] hover:bg-amber-300 text-[#0A0A0A] font-display text-sm font-extrabold whitespace-nowrap transition-colors cursor-pointer"
              >
                Play ₱5 Now
              </button>
              <button
                type="button"
                onClick={onOpenShowreel}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#262626] bg-[#161618] hover:bg-[#1C1C1E] text-[#FAFAFA] text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap transition-colors cursor-pointer"
              >
                <Film className="w-4 h-4 text-[#FBBF24]" />
                <span>Watch Previous Showreels</span>
              </button>
            </div>
          </div>

          {/* Right Highlight Visual Deck */}
          <div className="lg:col-span-7 relative min-h-[240px] lg:min-h-[340px] bg-[#0A0A0A] border-t lg:border-t-0 lg:border-l border-[#262626]">
            <div ref={stageImgRef} className="w-full h-full">
              <PrizeVisualThumb
                src={currentFrame.imageUrl}
                alt={currentFrame.title}
                isSanta={currentFrame.reelGroup === 'santa'}
              />
            </div>
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent pointer-events-none" />

            <div className="absolute bottom-3 left-4 right-4 flex flex-wrap items-end justify-between gap-2">
              <div>
                <div className="text-[11px] font-medium text-[#FBBF24]">
                  {currentFrame.year} · {currentFrame.tag}
                </div>
                <div className="font-display text-lg sm:text-xl font-bold text-white">
                  {currentFrame.title}
                </div>
                <div className="text-xs text-zinc-300">{currentFrame.spec}</div>
              </div>

              <div className="text-xs font-mono text-zinc-300 tabular-nums">
                {String(heroSlideIdx + 1).padStart(2, '0')} / {String(highlightSlides.length).padStart(2, '0')}
              </div>
            </div>
          </div>
        </div>

        {/* Interactive 10-Prize Selector Strip */}
        <div className="px-4 py-3 border-t border-[#262626] bg-[#0E0E10] flex items-center gap-2 overflow-x-auto">
          {highlightSlides.map((slide, idx) => {
            const active = idx === heroSlideIdx;
            return (
              <button
                key={slide.id}
                type="button"
                onClick={() => setHeroSlideIdx(idx)}
                className={`min-h-[34px] px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'border-[#FBBF24] bg-[#FBBF24] text-[#0A0A0A] font-bold'
                    : 'border-[#262626] bg-[#161618] text-[#A1A1AA] hover:text-white'
                }`}
              >
                {slide.title}
              </button>
            );
          })}
        </div>
      </section>

      {/* Separated GSAP Draggable + ScrollTrigger Reward Showcases */}
      <DraggablePrizeRail
        title="Lucky Scratch Prizes"
        kicker="Drag or scroll · T-shirt, Toys, Short, Bag, School Supplies, Pans"
        cards={luckyCards}
        accent="mint"
        emptyLabel="No Lucky Scratch prizes"
      />

      {santaBonusEnabled && santaCards.length > 0 && (
        <DraggablePrizeRail
          title="Santa Bonus Wheel Premium Prizes"
          kicker="Santa icon spin · Shoes, Money, Perfume, Appliances"
          cards={santaCards}
          accent="santa"
          emptyLabel="No Santa Bonus prizes"
        />
      )}
    </div>
  );
}

/**
 * Compact Draggable Prize Showcase rendered ABOVE the active game (Stages 2, 3, 4)
 * so customers continuously see prize images above the game board.
 */
export function AboveGameShowcaseStrip({
  standardPrizes,
  santaBonusPrizes,
  santaBonusEnabled,
  onOpenShowreel,
}: {
  standardPrizes: PublicPrizeShowcaseItem[];
  santaBonusPrizes: PublicPrizeShowcaseItem[];
  santaBonusEnabled: boolean;
  onOpenShowreel: () => void;
}) {
  const containerRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const combined = useMemo(() => {
    const lucky = buildShowcaseCards(standardPrizes, 'MAIN');
    const santa = santaBonusEnabled ? buildShowcaseCards(santaBonusPrizes, 'SANTA_WHEEL') : [];
    return [...lucky, ...santa];
  }, [standardPrizes, santaBonusPrizes, santaBonusEnabled]);

  useGSAP(
    () => {
      const viewportEl = viewportRef.current;
      const trackEl = trackRef.current;
      if (!viewportEl || !trackEl || combined.length === 0) return;

      const computeBounds = () => {
        const minX = Math.min(0, viewportEl.clientWidth - trackEl.scrollWidth);
        return { minX, maxX: 0 };
      };

      const draggables = Draggable.create(trackEl, {
        type: 'x',
        bounds: computeBounds(),
        edgeResistance: 0.72,
        dragClickables: false,
        allowNativeTouchScrolling: true,
      });

      const ro =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(() => {
              const b = computeBounds();
              draggables[0]?.applyBounds(b);
              const curX = Number(gsap.getProperty(trackEl, 'x')) || 0;
              if (curX < b.minX) gsap.set(trackEl, { x: b.minX });
            })
          : null;
      ro?.observe(viewportEl);
      ro?.observe(trackEl);

      return () => {
        ro?.disconnect();
        draggables.forEach((d) => d.kill());
      };
    },
    { scope: containerRef, dependencies: [combined.length] }
  );

  if (combined.length === 0) return null;

  return (
    <section
      ref={containerRef}
      aria-label="Live Prize Showcase Above Game"
      data-testid="above-game-prize-showcase"
      className="rounded-2xl border border-[#262626] bg-[#121212] overflow-hidden"
    >
      <div className="px-4 py-2.5 border-b border-[#262626] bg-[#161618] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Trophy className="w-4 h-4 text-[#FBBF24] shrink-0" />
          <h2 className="font-display text-xs sm:text-sm font-bold text-[#FAFAFA] truncate">
            Branch Prizes
          </h2>
          <span className="hidden sm:inline text-xs text-[#A1A1AA] truncate">
            · Lucky Scratch &amp; Santa Wheel
          </span>
        </div>

        <button
          type="button"
          onClick={onOpenShowreel}
          className="min-h-[34px] px-3 py-1 rounded-lg border border-[#262626] bg-[#121212] hover:bg-[#1C1C1E] text-xs font-medium text-[#FAFAFA] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Film className="w-3.5 h-3.5 text-[#FBBF24]" />
          <span>Watch Previous Showreels</span>
        </button>
      </div>

      <div ref={viewportRef} className="overflow-hidden px-4 py-3 select-none cursor-grab active:cursor-grabbing">
        <div ref={trackRef} className="flex gap-2.5 w-max will-change-transform">
          {combined.map((item) => {
            const isSanta = item.poolType === 'SANTA_WHEEL';
            return (
              <div
                key={item.key}
                className={`w-44 shrink-0 rounded-xl border bg-[#161618] overflow-hidden ${
                  isSanta ? 'border-rose-500/35' : 'border-[#262626]'
                }`}
              >
                <div className="aspect-[4/3] w-full overflow-hidden border-b border-[#262626] bg-[#0A0A0A]">
                  <PrizeVisualThumb src={item.imageUrl} alt={item.name} isSanta={isSanta} />
                </div>
                <div className="px-2.5 py-2">
                  <div className="text-xs font-semibold text-[#FAFAFA] truncate">
                    {item.name}
                  </div>
                  <div className="text-[11px] tabular-nums truncate mt-0.5">
                    <span className={isSanta ? 'text-rose-400 font-medium' : 'text-[#4ADE80] font-medium'}>
                      {item.metaSecondary}
                    </span>
                    <span className="text-[#71717A]" aria-hidden="true"> · </span>
                    <span className="text-[#A1A1AA]">{item.metaPrimary}</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
