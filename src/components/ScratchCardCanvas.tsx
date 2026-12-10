import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { CheckCircle2, Gift, Sparkles, Trophy, Volume2, VolumeX, X } from 'lucide-react';
import { describeSector, evaluateSpinEase, polarToCartesian } from '../lib/wheelGeometry.ts';
import {
  playPrizeRevealSound,
  playSpinStartSound,
  playWheelTick,
  unlockWheelAudio,
} from '../lib/wheelAudio.ts';

export interface ScratchCircleCardProps {
  circleNumber: number;
  displayOutcome: 'WIN' | 'SANTA_BONUS' | 'LOSS' | null;
  displayLabel: string;
  initialProgress: number;
  isRevealed: boolean;
  revealThresholdPercent: number;
  themeKey?: string;
  disabled?: boolean;
  onProgressCommit: (circleNumber: number, progress: number, forceReveal?: boolean) => void;
}

const FOIL_THEMES: Record<string, { primary: string; secondary: string; text: string }> = {
  classic_gold: { primary: '#d97706', secondary: '#fbbf24', text: '#451a03' },
  festive_santa: { primary: '#b91c1c', secondary: '#ef4444', text: '#fef2f2' },
  youth_arcade: { primary: '#2563eb', secondary: '#60a5fa', text: '#eff6ff' },
  emerald_vip: { primary: '#047857', secondary: '#34d399', text: '#ecfdf5' },
};

/**
 * High-DPI HTML5 Canvas Scratch Circle with Pointer Events + touch-action lock.
 * Strictly a visual reveal layer — NEVER generates or alters outcomes.
 */
export function ScratchCircleCard({
  circleNumber,
  displayOutcome,
  displayLabel,
  initialProgress,
  isRevealed,
  revealThresholdPercent,
  themeKey = 'classic_gold',
  disabled = false,
  onProgressCommit,
}: ScratchCircleCardProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const revealedRef = useRef(isRevealed);
  const strokeCountRef = useRef(0);
  const [localProgress, setLocalProgress] = useState(isRevealed ? 100 : initialProgress);

  useEffect(() => {
    revealedRef.current = isRevealed;
    if (isRevealed) setLocalProgress(100);
  }, [isRevealed]);

  const drawFoil = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const size = canvas.width;
    const palette = FOIL_THEMES[themeKey] ?? FOIL_THEMES.classic_gold;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, size, size);

    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, palette.primary);
    grad.addColorStop(0.5, palette.secondary);
    grad.addColorStop(1, palette.primary);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();

    // Subtle shimmer pattern
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    for (let i = -size; i < size * 2; i += 24) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i - size * 0.4, size);
      ctx.stroke();
    }

    // Circle number + prompt text
    ctx.fillStyle = palette.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(size * 0.19)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(`#${circleNumber}`, size / 2, size * 0.44);
    ctx.font = `700 ${Math.round(size * 0.085)}px system-ui, -apple-system, sans-serif`;
    ctx.fillText('SCRATCH HERE', size / 2, size * 0.65);
  }, [circleNumber, themeKey]);

  useEffect(() => {
    if (!isRevealed) {
      drawFoil();
    }
  }, [drawFoil, isRevealed]);

  const measureProgress = useCallback((): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 0;
    const size = canvas.width;
    const r = size / 2;
    const img = ctx.getImageData(0, 0, size, size).data;
    let totalInside = 0;
    let transparentInside = 0;
    const step = 4; // Sample every 4th pixel for fast 60fps mobile performance
    for (let y = 0; y < size; y += step) {
      for (let x = 0; x < size; x += step) {
        const dx = x - r;
        const dy = y - r;
        if (dx * dx + dy * dy <= r * r) {
          totalInside += 1;
          const alpha = img[(y * size + x) * 4 + 3];
          if (alpha < 40) transparentInside += 1;
        }
      }
    }
    return totalInside > 0 ? Math.min(100, Math.round((transparentInside / totalInside) * 100)) : 0;
  }, []);

  const eraseAt = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || revealedRef.current || disabled) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;

    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = canvas.width * 0.18;

    ctx.beginPath();
    if (lastPointRef.current) {
      ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
      ctx.lineTo(x, y);
      ctx.stroke();
    } else {
      ctx.arc(x, y, canvas.width * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }
    lastPointRef.current = { x, y };

    strokeCountRef.current += 1;
    if (strokeCountRef.current % 6 === 0) {
      const pct = measureProgress();
      setLocalProgress(pct);
      if (pct >= revealThresholdPercent && !revealedRef.current) {
        revealedRef.current = true;
        setLocalProgress(100);
        onProgressCommit(circleNumber, 100, true);
      }
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (revealedRef.current || disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPointRef.current = null;
    eraseAt(e.clientX, e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || revealedRef.current || disabled) return;
    e.preventDefault();
    eraseAt(e.clientX, e.clientY);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer already released
    }
    if (!revealedRef.current) {
      const pct = measureProgress();
      setLocalProgress(pct);
      if (pct >= revealThresholdPercent) {
        revealedRef.current = true;
        setLocalProgress(100);
        onProgressCommit(circleNumber, 100, true);
      } else if (pct > initialProgress) {
        onProgressCommit(circleNumber, pct, false);
      }
    }
  };

  const outcomeStyle =
    displayOutcome === 'WIN'
      ? 'bg-emerald-50 border-emerald-400 text-emerald-900 dark:bg-emerald-950/60 dark:border-emerald-500 dark:text-emerald-100'
      : displayOutcome === 'SANTA_BONUS'
        ? 'bg-red-50 border-red-400 text-red-900 dark:bg-red-950/60 dark:border-red-500 dark:text-red-100'
        : 'bg-slate-100 border-slate-300 text-slate-700 dark:bg-slate-800 dark:border-slate-600 dark:text-slate-200';

  return (
    <div className="flex flex-col items-center gap-2.5 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm">
      <div className="flex items-center justify-between w-full text-xs font-semibold text-slate-500 dark:text-slate-400">
        <span>Circle #{circleNumber}</span>
        <span>{isRevealed ? 'Revealed' : `${localProgress}%`}</span>
      </div>

      <div className="relative w-44 h-44 sm:w-48 sm:h-48 rounded-full overflow-hidden shadow-inner">
        {/* Underlying server-assigned outcome */}
        <div
          className={`absolute inset-0 rounded-full border-4 flex flex-col items-center justify-center p-4 text-center ${outcomeStyle}`}
        >
          {displayOutcome === 'WIN' && (
            <>
              <Trophy className="w-8 h-8 text-emerald-600 dark:text-emerald-400 mb-1" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                Winner!
              </span>
              <span className="text-sm font-extrabold leading-tight mt-0.5 line-clamp-3">
                {displayLabel}
              </span>
            </>
          )}
          {displayOutcome === 'SANTA_BONUS' && (
            <>
              <Gift className="w-8 h-8 text-red-600 dark:text-red-400 mb-1" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-red-700 dark:text-red-300">
                Santa Bonus!
              </span>
              <span className="text-xs font-extrabold leading-tight mt-0.5">
                1 Free Bonus Wheel Spin
              </span>
            </>
          )}
          {displayOutcome === 'LOSS' && (
            <>
              <Sparkles className="w-6 h-6 text-slate-400 mb-1" />
              <span className="text-xs font-bold uppercase tracking-wide">Try Again</span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Not a winning circle
              </span>
            </>
          )}
        </div>

        {/* Interactive scratch foil canvas */}
        {!isRevealed && (
          <canvas
            ref={canvasRef}
            width={240}
            height={240}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            className="absolute inset-0 w-full h-full rounded-full cursor-crosshair touch-none select-none"
          />
        )}
      </div>

      {/* Scratch progress bar */}
      <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
        <div
          className={`h-full transition-all duration-150 ${
            isRevealed ? 'bg-emerald-500' : 'bg-amber-500'
          }`}
          style={{ width: `${isRevealed ? 100 : localProgress}%` }}
        />
      </div>

      {!isRevealed ? (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            revealedRef.current = true;
            setLocalProgress(100);
            onProgressCommit(circleNumber, 100, true);
          }}
          className="text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline disabled:opacity-50"
        >
          Tap to Reveal ({revealThresholdPercent}% auto-reveals)
        </button>
      ) : (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" /> Locked &amp; Verified
        </span>
      )}
    </div>
  );
}

export interface SantaWheelSlice {
  id: number;
  name: string;
  colorHex: string;
  remainingQuantity: number;
}

export interface SantaBonusWheelModalProps {
  playCode: string;
  slices: SantaWheelSlice[];
  existingSpin: {
    id: number;
    spinCode: string;
    prizeId: number | null;
    prizeName: string;
    colorHex: string;
    unitCost: number;
    status: 'SPUN' | 'CLAIMED';
  } | null;
  busy: boolean;
  onRequestServerSpin: () => Promise<{
    id: number;
    prizeId: number | null;
    prizeName: string;
  } | null>;
  onClaimBonusPrize: (spinId: number) => Promise<void>;
  onClose: () => void;
}

/**
 * Festive Santa Bonus Prize Wheel modal.
 * Requests the server-authoritative outcome FIRST, stores it, and ONLY THEN animates to that slice
 * using physics easing, rim chase lights, and synchronized peg-tick Web Audio.
 */
export function SantaBonusWheelModal({
  playCode,
  slices,
  existingSpin,
  busy,
  onRequestServerSpin,
  onClaimBonusPrize,
  onClose,
}: SantaBonusWheelModalProps) {
  const [rotationDeg, setRotationDeg] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [showResult, setShowResult] = useState(Boolean(existingSpin));
  const [pointerKick, setPointerKick] = useState(0);
  const [lightStep, setLightStep] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const reduceMotion = useReducedMotion();

  const soundEnabledRef = useRef(true);
  const rafIdRef = useRef<number | null>(null);
  const kickTimerRef = useRef<number | null>(null);
  const currentRotationRef = useRef(0);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  useEffect(() => {
    const intervalMs = spinning ? 95 : showResult ? 180 : 620;
    const id = window.setInterval(() => {
      setLightStep((prev) => (prev + 1) % 24);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [spinning, showResult]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) window.cancelAnimationFrame(rafIdRef.current);
      if (kickTimerRef.current !== null) window.clearTimeout(kickTimerRef.current);
    };
  }, []);

  const displaySlices =
    slices.length > 0
      ? slices
      : [{ id: 0, name: existingSpin?.prizeName || 'Santa Prize', colorHex: '#dc2626', remainingQuantity: 1 }];

  const sliceCount = Math.max(1, displaySlices.length);
  const sliceAngle = 360 / sliceCount;

  const handleSpin = async () => {
    if (spinning || busy || existingSpin) return;
    if (soundEnabledRef.current) {
      unlockWheelAudio();
      playSpinStartSound();
    }
    setSpinning(true);
    setShowResult(false);

    const result = await onRequestServerSpin();
    if (!result) {
      setSpinning(false);
      return;
    }

    const targetIdx = Math.max(
      0,
      displaySlices.findIndex((s) => s.id === result.prizeId || s.name === result.prizeName)
    );
    const sliceCenterAngle = targetIdx * sliceAngle + sliceAngle / 2;
    const startDeg = currentRotationRef.current;
    const normalizedStop = (360 - (sliceCenterAngle % 360) + 360) % 360;
    const currentMod = ((startDeg % 360) + 360) % 360;
    const deltaRemainder = (normalizedStop - currentMod + 360) % 360;
    const targetDeg = startDeg + 360 * 6 + deltaRemainder;

    const durationMs = 3800;
    const startedAt = performance.now();
    let lastSliceTick = Math.floor(startDeg / sliceAngle);

    const stepFrame = (now: number) => {
      const elapsed = now - startedAt;
      const t = Math.min(1, elapsed / durationMs);
      const eased = evaluateSpinEase(t);
      const currentDeg = startDeg + (targetDeg - startDeg) * eased;

      currentRotationRef.current = currentDeg;
      setRotationDeg(currentDeg);

      const currentTick = Math.floor(currentDeg / sliceAngle);
      if (currentTick !== lastSliceTick) {
        lastSliceTick = currentTick;
        if (soundEnabledRef.current) {
          playWheelTick(t);
        }
        setPointerKick((prev) => (prev === 0 ? 1 : prev + 1));
        if (kickTimerRef.current !== null) window.clearTimeout(kickTimerRef.current);
        kickTimerRef.current = window.setTimeout(() => setPointerKick(0), 70);
      }

      if (t < 1) {
        rafIdRef.current = window.requestAnimationFrame(stepFrame);
      } else {
        rafIdRef.current = null;
        setPointerKick(0);
        setSpinning(false);
        setShowResult(true);
        if (soundEnabledRef.current) {
          playPrizeRevealSound(false);
        }
      }
    };

    rafIdRef.current = window.requestAnimationFrame(stepFrame);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Santa Bonus Prize Wheel"
    >
      <div className="relative w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 shadow-2xl p-6 text-center">
        <div className="absolute top-3 right-3 flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label={soundEnabled ? 'Mute wheel audio' : 'Enable wheel audio'}
          >
            {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Close bonus wheel"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-600 dark:text-red-400 mb-1">
          <Gift className="w-4 h-4" /> Santa Bonus Prize Wheel
        </div>
        <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">
          1 Authorized Bonus Spin
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Play <span className="font-mono font-semibold">{playCode}</span> · Outcome assigned securely by the server before spinning. Refreshing will not grant extra spins.
        </p>

        {/* Carnival Pointer + 24-Bulb Rim + SVG Wheel */}
        <div className="relative mx-auto my-5 w-64 h-64 sm:w-72 sm:h-72 select-none">
          <div
            className="absolute -top-2.5 left-1/2 -translate-x-1/2 z-20 transition-transform duration-75"
            style={{
              transform: `translateX(-50%) rotate(${pointerKick > 0 ? -18 : 0}deg)`,
              transformOrigin: '50% 4px',
            }}
          >
            <div className="w-0 h-0 border-l-[11px] border-l-transparent border-r-[11px] border-r-transparent border-t-[20px] border-t-amber-400 drop-shadow-md" />
          </div>

          <motion.svg
            viewBox="0 0 240 240"
            className="w-full h-full drop-shadow-xl"
            animate={spinning && !reduceMotion ? { filter: ['blur(0px)', 'blur(1.5px)', 'blur(0.35px)'] } : { filter: 'blur(0px)' }}
            transition={{ duration: 0.38, ease: 'easeOut' }}
          >
            {/* Outer dark carnival bezel */}
            <circle cx="120" cy="120" r="118" fill="#1e293b" stroke="#f59e0b" strokeWidth="3" />

            {/* 24 Animated Chase Bulbs */}
            {Array.from({ length: 24 }, (_, idx) => {
              const pt = polarToCartesian(120, 120, 111, idx * 15);
              const lit = (idx + lightStep) % 3 === 0;
              return (
                <circle
                  key={idx}
                  cx={pt.x}
                  cy={pt.y}
                  r={lit ? 3.1 : 2.3}
                  fill={lit ? '#fde047' : '#78350f'}
                />
              );
            })}

            {/* Rotating Wheel Group */}
            <g transform={`rotate(${rotationDeg} 120 120)`}>
              {displaySlices.map((slice, i) => {
                const startA = i * sliceAngle;
                const endA = (i + 1) * sliceAngle;
                const pathData =
                  sliceCount === 1
                    ? 'M 120 120 m -98, 0 a 98,98 0 1,0 196,0 a 98,98 0 1,0 -196,0'
                    : describeSector(120, 120, 98, startA, endA);
                const midAngle = startA + sliceAngle / 2 - 90;
                const peg = polarToCartesian(120, 120, 95, startA);
                return (
                  <g key={slice.id || i}>
                    <path
                      d={pathData}
                      fill={slice.colorHex || (i % 2 === 0 ? '#dc2626' : '#0f766e')}
                      stroke="#ffffff"
                      strokeWidth="1.5"
                    />
                    <text
                      x="120"
                      y="120"
                      fill="#ffffff"
                      fontSize="8.5"
                      fontWeight="700"
                      textAnchor="end"
                      dominantBaseline="middle"
                      transform={`rotate(${midAngle} 120 120) translate(86 0)`}
                    >
                      {slice.name.slice(0, 14)}
                    </text>
                    <circle cx={peg.x} cy={peg.y} r="2.2" fill="#fef08a" />
                  </g>
                );
              })}
              <circle cx="120" cy="120" r="22" fill="#fef3c7" stroke="#d97706" strokeWidth="3" />
              <text
                x="120"
                y="121"
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize="8.5"
                fontWeight="800"
                fill="#92400e"
              >
                SANTA
              </text>
            </g>
          </motion.svg>
        </div>

        {!existingSpin && (
          <motion.button
            type="button"
            disabled={spinning || busy}
            onClick={() => void handleSpin()}
            whileHover={spinning || busy ? undefined : { y: -2 }}
            whileTap={spinning || busy ? undefined : { scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="w-full min-h-[44px] py-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold shadow-md disabled:opacity-50 cursor-pointer"
          >
            {spinning ? 'Spinning Authorized Result...' : 'Spin Santa Bonus Wheel'}
          </motion.button>
        )}

        {existingSpin && showResult && (
          <div className="space-y-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-700 p-4">
            <div className="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
              Verified Bonus Prize ({existingSpin.spinCode})
            </div>
            <div className="text-lg font-extrabold text-slate-900 dark:text-white">
              {existingSpin.prizeName}
            </div>
            {existingSpin.status === 'SPUN' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onClaimBonusPrize(existingSpin.id)}
                className="w-full min-h-[44px] py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
              >
                {busy ? 'Releasing...' : 'Release & Claim Bonus Prize'}
              </button>
            ) : (
              <div className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4" /> Bonus Prize Claimed
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
