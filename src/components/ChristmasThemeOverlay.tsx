import React, { useEffect, useState } from 'react';

const CHRISTMAS_STORAGE_KEY = 'roleta_christmas_mode';

export function getInitialChristmasMode(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const saved = window.localStorage.getItem(CHRISTMAS_STORAGE_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // Ignore storage errors
  }
  return true;
}

export function useChristmasMode() {
  const [christmasEnabled, setChristmasEnabled] = useState<boolean>(getInitialChristmasMode);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHRISTMAS_STORAGE_KEY, String(christmasEnabled));
    } catch {
      // Ignore storage errors
    }
  }, [christmasEnabled]);

  const toggleChristmas = () => setChristmasEnabled((prev) => !prev);
  return { christmasEnabled, toggleChristmas };
}

interface ChristmasToggleProps {
  enabled: boolean;
  onToggle: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * Compact festive tree toggle button matching ThemeToggle styling.
 */
export function ChristmasToggle({
  enabled,
  onToggle,
  compact = false,
  className = '',
}: ChristmasToggleProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={enabled ? 'Disable Christmas snow theme' : 'Enable Christmas snow theme'}
      aria-pressed={enabled}
      title={enabled ? 'Christmas Theme: On (Click to turn off)' : 'Christmas Theme: Off (Click to turn on)'}
      data-testid="christmas-toggle-btn"
      className={`group inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
        enabled
          ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-200 hover:bg-emerald-900/80 hover:border-amber-400/60 shadow-[0_0_16px_rgba(16,185,129,0.16)]'
          : 'bg-slate-800/80 border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-500'
      } ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        className={`w-4 h-4 transition-transform duration-300 group-hover:scale-110 ${
          enabled ? 'rs-tree-sway' : 'opacity-65'
        }`}
        aria-hidden="true"
      >
        <path d="M12 2l1 2.2 2.4.3-1.7 1.6.4 2.4L12 7.3 9.9 8.5l.4-2.4L8.6 4.5 11 4.2 12 2Z" fill={enabled ? '#FDE047' : '#94A3B8'} />
        <path d="M12 6.5L6.5 13h3L5.5 18h13l-4-5h3L12 6.5Z" fill={enabled ? '#10B981' : '#64748B'} />
        <rect x="10.6" y="18" width="2.8" height="3.2" rx="0.5" fill={enabled ? '#92400E' : '#475569'} />
        {enabled && (
          <>
            <circle cx="10.2" cy="12" r="0.9" fill="#FB7185" className="xmas-bulb-a" />
            <circle cx="13.8" cy="14.2" r="0.9" fill="#FDE047" className="xmas-bulb-b" />
            <circle cx="9.6" cy="16.2" r="0.9" fill="#38BDF8" className="xmas-bulb-c" />
          </>
        )}
      </svg>
      {!compact && <span className="hidden lg:inline whitespace-nowrap">Holiday</span>}
    </button>
  );
}

interface SnowflakeSpec {
  left: number;
  size: number;
  duration: number;
  delay: number;
  opacity: number;
  drift: number;
  isStar: boolean;
}

// Deterministic lightweight snowflake layout (no random jitter on re-render)
const SNOWFLAKES: SnowflakeSpec[] = Array.from({ length: 34 }).map((_, i) => ({
  left: ((i * 29 + 7) % 98) + 1,
  size: i % 5 === 0 ? 11 : i % 3 === 0 ? 6 : 4,
  duration: 8 + (i % 7) * 2.1,
  delay: -((i * 1.45) % 16),
  opacity: i % 4 === 0 ? 0.85 : i % 2 === 0 ? 0.55 : 0.35,
  drift: (i % 2 === 0 ? 1 : -1) * (16 + (i % 4) * 10),
  isStar: i % 5 === 0,
}));

const GARLAND_BULB_COLORS = ['#FBBF24', '#F43F5E', '#34D399', '#38BDF8', '#FDE047'];

/**
 * Non-blocking festive Christmas overlay featuring:
 * - Layered drifting snowfall with parallax sizes
 * - Delicate top twinkling fairy-light garland
 * - Animated Santa Claus gliding across the top sky in his sleigh with reindeer
 * - Decorated twinkling Christmas tree + cheerful waving Santa Claus in the bottom corner
 */
export function ChristmasThemeOverlay({
  enabled,
  corner = 'bottom-right',
  compactCorner = false,
}: {
  enabled: boolean;
  corner?: 'bottom-right' | 'bottom-left';
  compactCorner?: boolean;
}) {
  if (!enabled) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="christmas-overlay"
      className="fixed inset-0 pointer-events-none overflow-hidden z-40 select-none"
    >
      {/* 1. Subtle Top Fairy-Light Garland */}
      <div className="absolute top-0 inset-x-0 h-7 overflow-hidden opacity-85">
        <svg viewBox="0 0 1440 34" preserveAspectRatio="none" className="w-full h-full">
          <path
            d="M0 4 Q90 22 180 6 T360 6 T540 6 T720 6 T900 6 T1080 6 T1260 6 T1440 6"
            fill="none"
            stroke="rgba(148, 163, 184, 0.38)"
            strokeWidth="1.4"
          />
          {Array.from({ length: 24 }).map((_, i) => {
            const x = 30 + i * 60;
            const waveOffset = i % 3 === 1 ? 15 : 10;
            const color = GARLAND_BULB_COLORS[i % GARLAND_BULB_COLORS.length];
            const cls = i % 3 === 0 ? 'xmas-bulb-a' : i % 3 === 1 ? 'xmas-bulb-b' : 'xmas-bulb-c';
            return (
              <g key={i} className={cls}>
                <circle cx={x} cy={waveOffset} r="6.5" fill={color} opacity="0.22" />
                <circle cx={x} cy={waveOffset} r="2.8" fill={color} />
              </g>
            );
          })}
        </svg>
      </div>

      {/* 2. Gliding Santa Sleigh & Reindeer Across Upper Sky */}
      <div className="xmas-sleigh-flight absolute top-11 left-0 will-change-transform opacity-90">
        <svg width="164" height="44" viewBox="0 0 164 44" fill="none">
          {/* Magic golden stardust trail */}
          <circle cx="8" cy="28" r="1.8" fill="#FDE047" className="xmas-bulb-a" />
          <circle cx="18" cy="24" r="1.4" fill="#5EEAD4" className="xmas-bulb-b" />
          <circle cx="27" cy="29" r="1.1" fill="#FDE68A" className="xmas-bulb-c" />
          {/* Sleigh runners */}
          <path
            d="M32 34 H72 C78 34 81 30 79 26"
            stroke="#FBBF24"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path d="M40 30 V34 M62 30 V34" stroke="#FBBF24" strokeWidth="1.8" />
          {/* Sleigh body */}
          <path
            d="M34 21 C34 27 38 30 46 30 H66 C71 30 74 27 74 22 H62 C59 22 57 24 54 24 H44 C41 24 39 20 36 18 Z"
            fill="#DC2626"
            stroke="#FEF08A"
            strokeWidth="1"
          />
          {/* Gift sack in sleigh */}
          <circle cx="43" cy="19" r="5" fill="#92400E" />
          <rect x="44" y="13" width="4.5" height="4.5" rx="0.8" fill="#10B981" />
          {/* Santa in sleigh */}
          <circle cx="56" cy="16.5" r="4.2" fill="#EF4444" />
          <circle cx="57" cy="11.5" r="3" fill="#FDE68A" />
          <path d="M54 11.5 Q57 15.5 60 12" fill="#FFFFFF" />
          <path d="M54 9.8 L57.5 6 L60 10 Z" fill="#DC2626" />
          <circle cx="57.5" cy="5.5" r="1.3" fill="#FFFFFF" />
          {/* Reins */}
          <path d="M62 18 Q84 22 106 18 Q122 20 136 17" stroke="#FDE68A" strokeWidth="0.9" opacity="0.85" />
          {/* Reindeer 1 */}
          <g transform="translate(96, 11)">
            <ellipse cx="12" cy="12" rx="7.5" ry="4" fill="#92400E" />
            <circle cx="19.5" cy="8.5" r="2.7" fill="#92400E" />
            <path d="M19 6 L17.5 2 M20.5 6 L22.5 2.5" stroke="#D97706" strokeWidth="1.1" strokeLinecap="round" />
            <path d="M7 15 L4 21 M10 15 L9 21 M15 15 L17 21 M17 14 L21 19" stroke="#78350F" strokeWidth="1.4" strokeLinecap="round" />
          </g>
          {/* Reindeer 2 (Rudolph with glowing red nose!) */}
          <g transform="translate(128, 9)">
            <ellipse cx="12" cy="12" rx="7.5" ry="4" fill="#A16207" />
            <circle cx="19.5" cy="8.5" r="2.7" fill="#A16207" />
            <circle cx="22.8" cy="8.8" r="1.6" fill="#F43F5E" className="xmas-bulb-a" />
            <path d="M19 6 L17.5 2 M20.5 6 L22.5 2.5" stroke="#F59E0B" strokeWidth="1.1" strokeLinecap="round" />
            <path d="M7 15 L4 21 M10 15 L9 21 M15 15 L17 21 M17 14 L21 19" stroke="#78350F" strokeWidth="1.4" strokeLinecap="round" />
          </g>
        </svg>
      </div>

      {/* 3. Layered Falling Snowflakes */}
      {SNOWFLAKES.map((flake, idx) => (
        <span
          key={idx}
          className="xmas-snowflake absolute -top-6 will-change-transform"
          style={
            {
              left: `${flake.left}%`,
              width: `${flake.size}px`,
              height: `${flake.size}px`,
              opacity: flake.opacity,
              '--snow-dur': `${flake.duration}s`,
              '--snow-delay': `${flake.delay}s`,
              '--snow-drift': `${flake.drift}px`,
            } as React.CSSProperties
          }
        >
          {flake.isStar ? (
            <svg viewBox="0 0 16 16" className="w-full h-full">
              <path
                d="M8 1v14M1 8h14M3 3l10 10M13 3L3 13"
                stroke="#E0F2FE"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <span className="xmas-snow-dot block w-full h-full rounded-full" />
          )}
        </span>
      ))}

      {/* 4. Festive Corner Scene: Decorated Christmas Tree + Waving Santa Claus */}
      <div
        className={`hidden md:flex items-end gap-1 fixed bottom-2 drop-shadow-[0_10px_24px_rgba(0,0,0,0.45)] ${
          corner === 'bottom-left'
            ? 'left-4 origin-bottom-left'
            : 'right-3 origin-bottom-right'
        } ${compactCorner ? 'scale-75 opacity-90' : 'opacity-95'}`}
      >
        {/* Cheerful Animated Waving Santa Claus */}
        <svg
          width="72"
          height="84"
          viewBox="0 0 72 84"
          fill="none"
          className="xmas-santa-bob"
        >
          {/* Soft snow mound shadow */}
          <ellipse cx="36" cy="79" rx="24" ry="4" fill="rgba(224,242,254,0.28)" />
          {/* Boots */}
          <rect x="23" y="70" width="10" height="8" rx="3" fill="#0F172A" />
          <rect x="39" y="70" width="10" height="8" rx="3" fill="#0F172A" />
          {/* Red Coat & Belly */}
          <path
            d="M19 52 C19 41 26 36 36 36 C46 36 53 41 53 52 L55 68 C55 70.5 53 72 50 72 H22 C19 72 17 70.5 17 68 Z"
            fill="#DC2626"
          />
          {/* White fur coat trim */}
          <rect x="17" y="65" width="38" height="6" rx="3" fill="#F8FAFC" />
          <rect x="33.5" y="42" width="5" height="24" rx="2" fill="#F8FAFC" />
          {/* Belt & Gold Buckle */}
          <rect x="18" y="55" width="36" height="5" rx="1.5" fill="#0F172A" />
          <rect x="31.5" y="53.5" width="9" height="8" rx="1.5" fill="none" stroke="#FBBF24" strokeWidth="2.2" />
          {/* Left Arm (holding mini gift) */}
          <path d="M21 44 L12 54" stroke="#DC2626" strokeWidth="7" strokeLinecap="round" />
          <circle cx="11.5" cy="55" r="3.5" fill="#0F172A" />
          <rect x="6" y="48" width="9" height="8" rx="1.5" fill="#10B981" stroke="#FDE047" strokeWidth="1.2" />
          <path d="M10.5 48V56M6 52H15" stroke="#FDE047" strokeWidth="1.2" />
          {/* Right Arm (WAVING!) */}
          <g className="xmas-santa-wave">
            <path d="M51 44 L61 32" stroke="#DC2626" strokeWidth="7" strokeLinecap="round" />
            <circle cx="58.5" cy="34.5" r="3.2" fill="#F8FAFC" />
            <circle cx="62" cy="30" r="3.8" fill="#0F172A" />
          </g>
          {/* Head & Rosy Cheeks */}
          <circle cx="36" cy="27" r="10.5" fill="#FDE68A" />
          <circle cx="32.2" cy="25.5" r="1.4" fill="#0F172A" />
          <circle cx="39.8" cy="25.5" r="1.4" fill="#0F172A" />
          <circle cx="30" cy="28.5" r="2" fill="#FB7185" opacity="0.65" />
          <circle cx="42" cy="28.5" r="2" fill="#FB7185" opacity="0.65" />
          {/* Fluffy White Beard & Mustache */}
          <path
            d="M25.5 29 C25.5 39 30 46 36 46 C42 46 46.5 39 46.5 29 C43 32 39.5 31.5 36 31.5 C32.5 31.5 29 32 25.5 29 Z"
            fill="#FFFFFF"
          />
          <circle cx="36" cy="28.2" r="2" fill="#F43F5E" />
          {/* Red Santa Hat with swaying pom-pom */}
          <path d="M25 22 C26 10 38 6 48 14 L52 21 L44 21 C41 18 39 17 36 17 Z" fill="#DC2626" />
          <rect x="24" y="19" width="24" height="5" rx="2.5" fill="#FFFFFF" />
          <circle cx="53" cy="20.5" r="3.6" fill="#FFFFFF" />
        </svg>

        {/* Decorated Twinkling Christmas Tree + Presents */}
        <svg
          width="88"
          height="112"
          viewBox="0 0 88 112"
          fill="none"
          className="rs-tree-sway"
        >
          {/* Soft snow base */}
          <ellipse cx="44" cy="106" rx="34" ry="5" fill="rgba(224,242,254,0.32)" />
          {/* Tree trunk */}
          <rect x="37" y="88" width="14" height="17" rx="2" fill="#78350F" />
          {/* Evergreen Bough Tiers */}
          <path d="M44 48 L12 91 H76 Z" fill="#065F46" stroke="#047857" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M44 32 L18 69 H70 Z" fill="#047857" stroke="#059669" strokeWidth="1.2" strokeLinejoin="round" />
          <path d="M44 17 L25 47 H63 Z" fill="#059669" stroke="#10B981" strokeWidth="1.2" strokeLinejoin="round" />
          {/* Subtle snow frosting on branch tips */}
          <path d="M25 47 Q32 43 37 47 Q44 43 51 47 Q56 43 63 47" stroke="#E0F2FE" strokeWidth="2.2" strokeLinecap="round" opacity="0.7" />
          <path d="M18 69 Q28 65 36 69 Q44 65 52 69 Q60 65 70 69" stroke="#E0F2FE" strokeWidth="2.2" strokeLinecap="round" opacity="0.65" />
          {/* Gold Tinsel Garland */}
          <path d="M31 40 Q44 46 57 38" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity="0.85" />
          <path d="M24 61 Q44 68 64 58" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity="0.85" />
          <path d="M18 82 Q44 89 70 79" stroke="#FDE047" strokeWidth="1.6" strokeLinecap="round" opacity="0.85" />
          {/* Glowing Topper Star */}
          <g className="xmas-star-glow">
            <circle cx="44" cy="13" r="10" fill="#FDE047" opacity="0.24" />
            <path
              d="M44 3l2.4 5.2 5.6.7-4.1 3.8 1 5.6L44 15.6 39.1 18.3l1-5.6-4.1-3.8 5.6-.7L44 3Z"
              fill="#FDE047"
              stroke="#FEF9C3"
              strokeWidth="0.9"
            />
          </g>
          {/* Twinkling Ornaments */}
          <circle cx="38" cy="34" r="3" fill="#F43F5E" className="xmas-bulb-a" />
          <circle cx="50" cy="39" r="2.8" fill="#FBBF24" className="xmas-bulb-b" />
          <circle cx="32" cy="54" r="3.2" fill="#38BDF8" className="xmas-bulb-c" />
          <circle cx="45" cy="57" r="3.2" fill="#F43F5E" className="xmas-bulb-b" />
          <circle cx="56" cy="54" r="2.8" fill="#FDE047" className="xmas-bulb-a" />
          <circle cx="26" cy="77" r="3.4" fill="#FBBF24" className="xmas-bulb-a" />
          <circle cx="38" cy="79" r="3.2" fill="#A78BFA" className="xmas-bulb-c" />
          <circle cx="51" cy="78" r="3.4" fill="#F43F5E" className="xmas-bulb-b" />
          <circle cx="62" cy="76" r="3" fill="#38BDF8" className="xmas-bulb-a" />
          {/* Wrapped Presents under tree */}
          <rect x="19" y="94" width="15" height="12" rx="2" fill="#EF4444" />
          <path d="M26.5 94V106M19 100H34" stroke="#FDE047" strokeWidth="2" />
          <rect x="54" y="96" width="13" height="10" rx="2" fill="#0EA5E9" />
          <path d="M60.5 96V106M54 101H67" stroke="#FFFFFF" strokeWidth="1.8" />
          <rect x="46" y="99" width="10" height="7" rx="1.5" fill="#F59E0B" />
          <path d="M51 99V106" stroke="#DC2626" strokeWidth="1.6" />
        </svg>
      </div>
    </div>
  );
}
