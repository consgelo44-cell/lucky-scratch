export type WheelIconId =
  | 'trophy'
  | 'crown'
  | 'gift'
  | 'candy'
  | 'star'
  | 'rocket'
  | 'snack'
  | 'coins'
  | 'ticket'
  | 'balloon';

export interface WheelIconMeta {
  id: WheelIconId;
  label: string;
  /** SVG path/shape primitives designed for a centered 24x24 viewBox */
  paths: string[];
  circles?: Array<{ cx: number; cy: number; r: number; fill?: string }>;
}

const WHEEL_ICON_MAP: Record<WheelIconId, WheelIconMeta> = {
  trophy: {
    id: 'trophy',
    label: 'Trophy',
    paths: [
      'M7 4h10v5a5 5 0 0 1-10 0V4Z',
      'M7 6H4.5a1.5 1.5 0 0 0 0 3H7',
      'M17 6h2.5a1.5 1.5 0 0 1 0 3H17',
      'M12 14v4',
      'M8 20h8',
      'M9 18h6',
    ],
  },
  crown: {
    id: 'crown',
    label: 'Crown',
    paths: [
      'M3 17l2-9 4.5 4L12 6l2.5 6L19 8l2 9H3Z',
      'M4 20h16',
    ],
    circles: [
      { cx: 12, cy: 5, r: 1, fill: '#FDE68A' },
      { cx: 5, cy: 7, r: 0.9, fill: '#FDE68A' },
      { cx: 19, cy: 7, r: 0.9, fill: '#FDE68A' },
    ],
  },
  gift: {
    id: 'gift',
    label: 'Gift Box',
    paths: [
      'M4 10h16v10H4V10Z',
      'M3 7h18v3H3V7Z',
      'M12 7v13',
      'M12 7H8.5a2 2 0 1 1 0-4C11 3 12 7 12 7Z',
      'M12 7h3.5a2 2 0 1 0 0-4C13 3 12 7 12 7Z',
    ],
  },
  candy: {
    id: 'candy',
    label: 'Sweet Candy',
    paths: [
      'M7.5 12a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0Z',
      'M7.5 12L4 8.5v7L7.5 12Z',
      'M16.5 12L20 8.5v7L16.5 12Z',
      'M10 10.5c1-1 3-1 4 0',
      'M10 13.5c1 1 3 1 4 0',
    ],
  },
  star: {
    id: 'star',
    label: 'Lucky Star',
    paths: [
      'M12 3l2.6 5.4 6 .8-4.3 4.2 1 6L12 16.5 6.7 19.4l1-6L3.4 9.2l6-.8L12 3Z',
    ],
  },
  rocket: {
    id: 'rocket',
    label: 'Toy Rocket',
    paths: [
      'M12 3c3 2.5 4.5 6 4.5 10l-4.5 2-4.5-2C7.5 9 9 5.5 12 3Z',
      'M7.5 11.5L4.5 14l1 3 2.5-1.5',
      'M16.5 11.5L19.5 14l-1 3-2.5-1.5',
      'M10 17l2 4 2-4',
    ],
    circles: [{ cx: 12, cy: 9.5, r: 1.5, fill: '#FFFFFF' }],
  },
  snack: {
    id: 'snack',
    label: 'Tasty Treat',
    paths: [
      'M5 12h14l-1.5 8h-11L5 12Z',
      'M6 12a3 3 0 0 1 2.2-4.8A3.5 3.5 0 0 1 15 6.5a3 3 0 0 1 3 5.5',
      'M9 15v2.5',
      'M12 15v2.5',
      'M15 15v2.5',
    ],
    circles: [{ cx: 12, cy: 4.5, r: 1, fill: '#FDE68A' }],
  },
  coins: {
    id: 'coins',
    label: 'Lucky Coins',
    paths: [
      'M4 8c0 1.7 3.1 3 7 3s7-1.3 7-3-3.1-3-7-3-7 1.3-7 3Z',
      'M4 8v4c0 1.7 3.1 3 7 3s7-1.3 7-3V8',
      'M4 12v4c0 1.7 3.1 3 7 3s7-1.3 7-3v-4',
    ],
  },
  ticket: {
    id: 'ticket',
    label: 'Bonus Ticket',
    paths: [
      'M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8Z',
      'M10 6v12',
      'M14 10h3',
      'M14 14h2',
    ],
  },
  balloon: {
    id: 'balloon',
    label: 'Party Prize',
    paths: [
      'M12 15c-3.6 0-6-3-6-6.5a6 6 0 1 1 12 0C18 12 15.6 15 12 15Z',
      'M11 15l1 2 1-2',
      'M12 17c0 2-1.5 2.5-1.5 4',
    ],
    circles: [{ cx: 9.8, cy: 6.8, r: 0.9, fill: '#FFFFFF' }],
  },
};

export function getWheelIconForPrize(
  name: string,
  category?: string,
  isConsolation?: boolean
): WheelIconMeta {
  const hay = `${name} ${category ?? ''}`.toLowerCase();

  if (/(jackpot|grand|mega|super|vip|big|watch|phone|speaker|headset|tumbler|premium)/.test(hay)) {
    return hay.includes('vip') || hay.includes('grand') || hay.includes('king')
      ? WHEEL_ICON_MAP.crown
      : WHEEL_ICON_MAP.trophy;
  }
  if (/(cash|coin|peso|load|gcash|money|gold)/.test(hay)) {
    return WHEEL_ICON_MAP.coins;
  }
  if (/(voucher|ticket|coupon|free spin|spin|pass)/.test(hay)) {
    return WHEEL_ICON_MAP.ticket;
  }
  if (/(toy|car|robot|rocket|doll|plush|ball|yoyo|game|spinner|slime|lego|block)/.test(hay)) {
    return WHEEL_ICON_MAP.rocket;
  }
  if (/(candy|lollipop|mint|gum|sweet|gummy|jelly|marshmallow)/.test(hay)) {
    return WHEEL_ICON_MAP.candy;
  }
  if (/(snack|chip|biscuit|cookie|choco|wafer|cake|cupcake|juice|drink|soda|coffee|milk)/.test(hay)) {
    return WHEEL_ICON_MAP.snack;
  }
  if (/(sticker|keychain|charm|bracelet|clip|pin|pen|pencil|eraser|school|star)/.test(hay)) {
    return WHEEL_ICON_MAP.star;
  }
  if (/(mystery|box|bundle|gift|surprise|pack|pouch|bag)/.test(hay)) {
    return WHEEL_ICON_MAP.gift;
  }
  if (isConsolation) {
    return WHEEL_ICON_MAP.candy;
  }
  return WHEEL_ICON_MAP.balloon;
}
