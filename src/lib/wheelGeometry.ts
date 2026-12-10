export function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

export function describeSector(
  cx: number,
  cy: number,
  r: number,
  startAngle: number,
  endAngle: number
) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? '0' : '1';
  return [
    'M',
    cx,
    cy,
    'L',
    start.x,
    start.y,
    'A',
    r,
    r,
    0,
    largeArc,
    0,
    end.x,
    end.y,
    'Z',
  ].join(' ');
}

export function evaluateSpinEase(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Matches CSS cubic-bezier(0.12, 0.85, 0.16, 1)
  const x1 = 0.12;
  const y1 = 0.85;
  const x2 = 0.16;
  const y2 = 1.0;

  const sampleX = (u: number) =>
    (1 - 3 * x2 + 3 * x1) * u * u * u + (3 * x2 - 6 * x1) * u * u + 3 * x1 * u;
  const sampleY = (u: number) =>
    (1 - 3 * y2 + 3 * y1) * u * u * u + (3 * y2 - 6 * y1) * u * u + 3 * y1 * u;

  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (sampleX(mid) < t) lo = mid;
    else hi = mid;
  }
  return sampleY((lo + hi) / 2);
}
