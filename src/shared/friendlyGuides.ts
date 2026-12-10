import type { AppLanguage } from './translations.ts';

export type FriendlyNavSection =
  | 'overview'
  | 'branches'
  | 'inventory'
  | 'finance'
  | 'transactions'
  | 'legal'
  | 'cashier'
  | 'scratch'
  | 'calendar'
  | 'reports'
  | 'settings';

export type StaffRole = 'OWNER' | 'MANAGER' | 'CASHIER';

export interface SectionGuide {
  summary: string;
  steps: [string, string, string];
}

export interface PlaybookTopic {
  id: string;
  targetSection: FriendlyNavSection;
  roles: StaffRole[];
  title: Record<AppLanguage, string>;
  subtitle: Record<AppLanguage, string>;
  steps: Record<AppLanguage, string[]>;
  tip: Record<AppLanguage, string>;
}

/**
 * Everyday sections shown first when "Simple Menu" mode is active.
 * Keeps the sidebar calm and easy to scan for new staff and owners.
 */
export const CORE_SIMPLE_SECTIONS: ReadonlySet<FriendlyNavSection> = new Set([
  'overview',
  'cashier',
  'scratch',
  'finance',
  'inventory',
]);

export function isCoreSimpleSection(section: FriendlyNavSection): boolean {
  return CORE_SIMPLE_SECTIONS.has(section);
}

/**
 * Filter a navigation list for Simple Menu vs. All Tools mode.
 * Always keeps the currently active section visible so the user never gets lost.
 */
export function partitionNavSections<T extends { id: FriendlyNavSection; roles: StaffRole[] }>(
  items: readonly T[],
  role: StaffRole,
  activeSection: FriendlyNavSection
): { primary: T[]; more: T[] } {
  const allowed = items.filter((item) => item.roles.includes(role));
  const primary: T[] = [];
  const more: T[] = [];
  for (const item of allowed) {
    if (CORE_SIMPLE_SECTIONS.has(item.id) || item.id === activeSection) {
      primary.push(item);
    } else {
      more.push(item);
    }
  }
  return { primary, more };
}

/**
 * Computes the active 1..4 step for the Scratch Cards flow.
 * 1 = Pick circles, 2 = Pay cashier, 3 = Scratch card, 4 = Give prize
 */
export function getScratchPlayStep(
  playStatus: string | null | undefined,
  selectedCircleCount: number,
  santaBonusStatus?: string | null
): 1 | 2 | 3 | 4 {
  if (!playStatus || playStatus === 'CANCELLED' || playStatus === 'EXPIRED' || playStatus === 'REFUNDED') {
    return selectedCircleCount > 0 ? 1 : 1;
  }
  if (playStatus === 'RESERVED') return 2;
  if (playStatus === 'PAID') return 3;
  if (playStatus === 'REVEALED') {
    if (santaBonusStatus === 'ELIGIBLE') return 3;
    return 4;
  }
  if (playStatus === 'CLAIMED') return 4;
  return 1;
}

/**
 * Computes the active 1..3 step for the Cashier Counter flow.
 * 1 = Pick game, 2 = Take payment, 3 = Spin & give prize
 */
export function getCashierFlowStep(
  hasSelectedGame: boolean,
  pendingPrizeCount: number,
  hasLastResult: boolean
): 1 | 2 | 3 {
  if (!hasSelectedGame) return 1;
  if (pendingPrizeCount > 0 || hasLastResult) return 3;
  return 2;
}

export const SECTION_GUIDES: Record<FriendlyNavSection, Record<AppLanguage, SectionGuide>> = {
  overview: {
    en: {
      summary: 'Your home screen — see today’s sales, profit, and jump straight to any task.',
      steps: [
        'Use the 4 Quick Start buttons to open a game, check profit, or edit prizes.',
        'Pick a date (Today, 7 Days, 30 Days) to check how much your store earned.',
        'Watch the alerts area if stock is running low or a task is due.',
      ],
    },
    tl: {
      summary: 'Home screen mo — tingnan ang benta, kita, at mabilis na pumunta sa gusto mong gawin.',
      steps: [
        'Pindutin ang 4 Quick Start buttons para maglaro, mag-check ng kita, o mag-edit ng premyo.',
        'Pumili ng petsa (Ngayon, 7 Araw, 30 Araw) para makita ang kabuuang kita.',
        'Tingnan ang paalala kung paubos na ang stock ng premyo.',
      ],
    },
    ceb: {
      summary: 'Imong home screen — tan-awa ang halin, kita, ug dali nga adto sa imong buhaton.',
      steps: [
        'Pindota ang 4 Quick Start buttons aron magdula, motan-aw sa kita, o mag-edit og premyo.',
        'Pilia ang petsa (Karon, 7 Adlaw, 30 Adlaw) aron makita ang total nga kita.',
        'Tan-awa ang pahibalo kon hapit na mahurot ang stock sa premyo.',
      ],
    },
  },
  cashier: {
    en: {
      summary: 'Take customer payment, unlock spins safely, and mark prizes as handed out.',
      steps: [
        'Choose the game and ask if the customer pays with Cash or GCash.',
        'Tap Record Payment & Spin (or unlock the customer tablet screen).',
        'Hand over the won prize and tap Mark Claimed so stock updates automatically.',
      ],
    },
    tl: {
      summary: 'Tanggapin ang bayad ng customer, buksan ang ikot, at ibigay ang napanalunang premyo.',
      steps: [
        'Piliin ang laro at kung Cash o GCash ang bayad ng customer.',
        'Pindutin ang Tanggapin at Paikutin (o i-unlock ang tablet ng customer).',
        'Ibigay ang premyo at pindutin ang Claimed para mabawas agad sa stock.',
      ],
    },
    ceb: {
      summary: 'Dawata ang bayad sa customer, ablihi ang tuyok, ug ihatag ang nadaog nga premyo.',
      steps: [
        'Pilia ang dula ug kon Cash o GCash ang bayad sa customer.',
        'Pindota ang Dawata ug Tuyoka (o i-unlock ang tablet sa customer).',
        'Ihatag ang premyo ug pindota ang Claimed aron makuhaan dayon ang stock.',
      ],
    },
  },
  scratch: {
    en: {
      summary: 'Pick 1 circle (₱1) or 3 circles (₱5), pay at the counter, scratch, and claim prizes.',
      steps: [
        'Tap 1 circle (₱1) or 3 circles (₱5 — includes 3 candies if no prize wins).',
        'Click Reserve, then collect payment (enter Cashier PIN if lock is ON).',
        'Scratch the circles to see the result, spin the Santa Bonus Wheel if Santa appears, then tap Claim.',
      ],
    },
    tl: {
      summary: 'Pumili ng 1 bilog (₱1) o 3 bilog (₱5), magbayad sa kahera, kaskasin, at kunin ang premyo.',
      steps: [
        'Pumili ng 1 bilog (₱1) o 3 bilog (₱5 — may 3 kendi kahit walang panalo).',
        'Pindutin ang Reserve, tapos kumpirmahin ang bayad (ilagay ang PIN kung naka-lock).',
        'Kaskasin ang bilog para makita ang resulta, paikutin ang Santa Bonus Wheel kung may Santa, tapos pindutin ang Claim.',
      ],
    },
    ceb: {
      summary: 'Pili og 1 lingin (₱1) o 3 lingin (₱5), bayad sa kahera, kaskasa, ug kuhaa ang premyo.',
      steps: [
        'Pili og 1 lingin (₱1) o 3 lingin (₱5 — naay 3 kendi bisan walay daug).',
        'Pindota ang Reserve, dayon kumpirmaha ang bayad (ibutang ang PIN kon naka-lock).',
        'Kaskasa ang lingin aron makita ang resulta, tuyoka ang Santa Bonus Wheel kon mogawas si Santa, dayon pindota ang Claim.',
      ],
    },
  },
  finance: {
    en: {
      summary: 'See money in, prize costs, expenses, cash drawer count, and real net profit.',
      steps: [
        'Check Net Profit on the first tab (Sales minus Prize Cost minus Expenses).',
        'Open Cash Drawers to start a shift, record cash drops, or count bills at closing.',
        'Add store expenses or owner capital anytime — capital never inflates sales.',
      ],
    },
    tl: {
      summary: 'Tingnan ang pumasok na pera, gastos sa premyo, cash drawer, at totoong kita.',
      steps: [
        'Tingnan ang Net Profit sa unang tab (Benta bawas Premyo at Gastos).',
        'Buksan ang Cash Drawers para magbilang ng pera sa pagbubukas at pagsasara.',
        'Magdagdag ng gastos o puhunan kahit kailan — hiwalay ang puhunan sa benta.',
      ],
    },
    ceb: {
      summary: 'Tan-awa ang sulod nga kwarta, gasto sa premyo, cash drawer, ug tinuod nga kita.',
      steps: [
        'Tan-awa ang Net Profit sa unang tab (Halin kuhaan og Premyo ug Gasto).',
        'Ablihi ang Cash Drawers aron mag-ihap sa kwarta sa pag-abli ug pag-sirado.',
        'Dugangi og gasto o puhunan bisan kanus-a — lahi ang puhunan sa halin.',
      ],
    },
  },
  inventory: {
    en: {
      summary: 'Add or edit prize items, set their cost, and track how many are left on the shelf.',
      steps: [
        'Click Add Product to create a new reward item with its real buying cost.',
        'Receive stock into Warehouse, then transfer items to your store branch.',
        'Stock automatically drops whenever a cashier marks a prize as Claimed.',
      ],
    },
    tl: {
      summary: 'Magdagdag o mag-edit ng premyo, ilagay ang puhunan, at tingnan ang natitirang stock.',
      steps: [
        'Pindutin ang Add Product para gumawa ng bagong premyo at presyo nito.',
        'Maglagay ng stock sa Bodega, tapos ilipat sa tindahan.',
        'Kusa itong nababawas kapag na-Claim na ng customer ang premyo.',
      ],
    },
    ceb: {
      summary: 'Pagdugang o pag-edit og premyo, ibutang ang gasto, ug tan-awa ang nahabiling stock.',
      steps: [
        'Pindota ang Add Product aron maghimo og bag-ong premyo ug presyo niini.',
        'Pagbutang og stock sa Bodega, dayon ibalhin sa tindahan.',
        'Awtomatiko kining makuhaan inig Claim sa customer sa premyo.',
      ],
    },
  },
  transactions: {
    en: {
      summary: 'Complete list of every paid game, payment method, and prize given out.',
      steps: [
        'Search or filter by branch, payment type (Cash / GCash), or status.',
        'Review each row to double-check amounts and cashier names.',
        'Export to CSV anytime for your spreadsheet records.',
      ],
    },
    tl: {
      summary: 'Kumpletong listahan ng lahat ng bayad na laro, paraan ng bayad, at ibinigay na premyo.',
      steps: [
        'Mag-search o mag-filter ayon sa tindahan o Cash / GCash.',
        'Suriin ang bawat linya para makita ang halaga at pangalan ng kahera.',
        'I-export sa CSV kung gusto mo ng kopya sa Excel.',
      ],
    },
    ceb: {
      summary: 'Kompletong lista sa tanang bayad nga dula, paagi sa bayad, ug gihatag nga premyo.',
      steps: [
        'Pangitaa o i-filter sumala sa tindahan o Cash / GCash.',
        'Susiha ang matag linya aron makita ang kantidad ug ngalan sa kahera.',
        'I-export sa CSV kon gusto kag kopya sa Excel.',
      ],
    },
  },
  branches: {
    en: {
      summary: 'Manage your stores, staff accounts (Managers & Cashiers), and customer tablets.',
      steps: [
        'Add a new store branch with its name and address.',
        'Create or approve Manager and Cashier accounts for each store.',
        'Register tablets/devices so you know which screen is online.',
      ],
    },
    tl: {
      summary: 'Pamahalaan ang mga tindahan, account ng staff, at mga tablet ng customer.',
      steps: [
        'Magdagdag ng bagong tindahan at address nito.',
        'Gumawa o mag-apruba ng account ng Manager at Cashier.',
        'Irehistro ang mga tablet para makita kung alin ang online.',
      ],
    },
    ceb: {
      summary: 'Dumalaa ang mga tindahan, account sa staff, ug mga tablet sa customer.',
      steps: [
        'Pagdugang og bag-ong tindahan ug address niini.',
        'Paghimo o pag-aprubar og account sa Manager ug Cashier.',
        'Irehistro ang mga tablet aron makita kon asa ang online.',
      ],
    },
  },
  calendar: {
    en: {
      summary: 'Keep track of daily tasks, permit renewal dates, and important store reminders.',
      steps: [
        'Check Today’s due items so nothing gets missed.',
        'Add reminders for restocking prizes or renewing permits.',
        'Mark tasks done once your staff completes them.',
      ],
    },
    tl: {
      summary: 'Subaybayan ang mga gawain, permit renewal, at mahahalagang paalala ng tindahan.',
      steps: [
        'Tingnan ang mga dapat gawin ngayong araw.',
        'Magdagdag ng paalala para sa restock o pag-renew ng permit.',
        'Markahang tapos kapag nagawa na ng staff.',
      ],
    },
    ceb: {
      summary: 'Sunda ang mga buluhaton, permit renewal, ug importanteng pahibalo sa tindahan.',
      steps: [
        'Tan-awa ang mga angay buhaton karong adlawa.',
        'Pagdugang og pahibalo para sa restock o pag-renew sa permit.',
        'Markahi nga nahuman na inig human sa staff.',
      ],
    },
  },
  legal: {
    en: {
      summary: 'Set wheel prices, customize prize slices, check store permits, or pause all games.',
      steps: [
        'Edit wheel price per spin and pick which prizes appear on the wheel.',
        'Upload/verify store permit status to unlock paid games safely.',
        'Use Emergency Pause anytime if you need to stop all paid spins right away.',
      ],
    },
    tl: {
      summary: 'Itakda ang presyo ng ikot, ayusin ang mga premyo sa roleta, permit, o i-pause ang laro.',
      steps: [
        'I-edit ang presyo bawat ikot at piliin ang mga premyong lalabas sa roleta.',
        'Ilagay o i-verify ang permit ng tindahan para makapagsimula ng bayad na laro.',
        'Gamitin ang Emergency Pause kung kailangang ihinto agad ang lahat ng ikot.',
      ],
    },
    ceb: {
      summary: 'Itakda ang presyo sa tuyok, usba ang mga premyo sa roleta, permit, o i-pause ang dula.',
      steps: [
        'I-edit ang presyo kada tuyok ug pilia ang mga premyo nga mogawas sa roleta.',
        'Ibutang o i-verify ang permit sa tindahan aron makasugod sa bayad nga dula.',
        'Gamita ang Emergency Pause kon kinahanglang ihunong dayon ang tanang tuyok.',
      ],
    },
  },
  reports: {
    en: {
      summary: 'Download Excel/CSV reports, view alerts, and save a safe backup of your data.',
      steps: [
        'Read and clear any unread alerts or low-stock warnings.',
        'Download Profit, Sales, or Inventory CSV files anytime.',
        'Export a full database backup before big changes so your data stays safe.',
      ],
    },
    tl: {
      summary: 'Mag-download ng ulat (CSV), tingnan ang paalala, at mag-save ng backup ng data.',
      steps: [
        'Basahin ang mga bagong paalala o babala sa mababang stock.',
        'Mag-download ng Profit, Sales, o Inventory CSV file kahit kailan.',
        'Mag-save ng full backup para laging ligtas ang iyong mga rekord.',
      ],
    },
    ceb: {
      summary: 'Mag-download og report (CSV), tan-awa ang pahibalo, ug mag-save og backup sa data.',
      steps: [
        'Basaha ang mga bag-ong pahibalo o pasidaan sa gamay nga stock.',
        'Mag-download og Profit, Sales, o Inventory CSV file bisan kanus-a.',
        'Mag-save og full backup aron kanunay luwas ang imong mga rekord.',
      ],
    },
  },
  settings: {
    en: {
      summary: 'Owner settings — change store name, automatic alerts, and security controls.',
      steps: [
        'Update your business name shown on receipts and headers.',
        'Turn automatic daily alert rules on or off.',
        'Review audit logs to see who changed anything in the system.',
      ],
    },
    tl: {
      summary: 'Settings ng May-ari — palitan ang pangalan ng tindahan, alert rules, at seguridad.',
      steps: [
        'I-update ang pangalan ng iyong negosyo.',
        'I-on o i-off ang mga awtomatikong paalala.',
        'Tingnan ang audit log para makita kung sino ang may binago.',
      ],
    },
    ceb: {
      summary: 'Settings sa Tag-iya — usba ang ngalan sa tindahan, alert rules, ug seguridad.',
      steps: [
        'I-update ang ngalan sa imong negosyo.',
        'I-on o i-off ang mga awtomatikong pahibalo.',
        'Tan-awa ang audit log aron makita kon kinsa ang adunay giusab.',
      ],
    },
  },
};

export const PLAYBOOK_TOPICS: PlaybookTopic[] = [
  {
    id: 'scratch-flow',
    targetSection: 'scratch',
    roles: ['OWNER', 'MANAGER', 'CASHIER'],
    title: {
      en: '1. How to Play Scratch Cards',
      tl: '1. Paano Maglaro ng Kaskas Card',
      ceb: '1. Unsaon Pagdula sa Kaskas Card',
    },
    subtitle: {
      en: '4 simple steps for ₱1 (1 circle) or ₱5 (3 circles)',
      tl: '4 simpleng hakbang para sa ₱1 (1 bilog) o ₱5 (3 bilog)',
      ceb: '4 ka sayon nga lakang para sa ₱1 (1 lingin) o ₱5 (3 lingin)',
    },
    steps: {
      en: [
        'Customer picks 1 circle (₱1) or 3 circles (₱5 package).',
        'Tap "Reserve" — the circles turn yellow so nobody else can take them.',
        'Collect Cash or GCash, enter Cashier PIN (if lock is ON), and tap "Confirm Payment".',
        'Customer scratches the circles! If Santa appears, spin the bonus wheel. Hand over the prize (or 3 candies on a ₱5 loss) and tap "Claim".',
      ],
      tl: [
        'Pipili ang customer ng 1 bilog (₱1) o 3 bilog (₱5 package).',
        'Pindutin ang "Reserve" — magiging dilaw ang bilog para walang makakuha.',
        'Tanggapin ang Cash o GCash, ilagay ang Cashier PIN (kung naka-ON), at pindutin ang "Confirm Payment".',
        'Kaskasin ang bilog! Kapag may Santa, paikutin ang bonus wheel. Ibigay ang premyo (o 3 kendi kung walang panalo sa ₱5) at pindutin ang "Claim".',
      ],
      ceb: [
        'Mopili ang customer og 1 lingin (₱1) o 3 lingin (₱5 package).',
        'Pindota ang "Reserve" — mahimong yellow ang lingin aron walay laing makakuha.',
        'Dawata ang Cash o GCash, ibutang ang Cashier PIN (kon naka-ON), ug pindota ang "Confirm Payment".',
        'Kaskasa ang lingin! Kon mogawas si Santa, tuyoka ang bonus wheel. Ihatag ang premyo (o 3 kendi kon walay daug sa ₱5) ug pindota ang "Claim".',
      ],
    },
    tip: {
      en: 'On a ₱5 (3-circle) package, the customer wins at most 1 prize — and if none win, they automatically get 3 candies so everyone smiles!',
      tl: 'Sa ₱5 (3-circle) package, hanggang 1 premyo ang panalo — at kung wala, may 3 kendi agad para masaya pa rin ang customer!',
      ceb: 'Sa ₱5 (3-circle) package, kutob 1 ka premyo ang daug — ug kon wala, naay 3 ka kendi dayon aron malipay gihapon ang customer!',
    },
  },
  {
    id: 'wheel-flow',
    targetSection: 'scratch',
    roles: ['OWNER', 'MANAGER', 'CASHIER'],
    title: {
      en: '2. Santa Bonus Wheel (Scratch Bonus Only)',
      tl: '2. Santa Bonus Wheel (Sa Kaskas Card Lang)',
      ceb: '2. Santa Bonus Wheel (Sa Kaskas Card Lang)',
    },
    subtitle: {
      en: 'Opens automatically only when a customer reveals Santa',
      tl: 'Awtomatikong lumalabas kapag may Santa icon sa Kaskas Card',
      ceb: 'Awtomatikong mogawas kon naay Santa icon sa Kaskas Card',
    },
    steps: {
      en: [
        'The Spin Wheel is strictly a bonus feature inside Scratch-to-Reveal, not a separate game.',
        'When a paid customer scratches and reveals a qualifying Santa icon, the Santa Bonus Wheel opens automatically.',
        'The customer gets exactly 1 server-assigned bonus spin (refreshing never grants extra spins).',
        'Hand over the won bonus prize and tap "Release & Claim Bonus Prize".',
      ],
      tl: [
        'Ang Spin Wheel ay bonus lang sa loob ng Kaskas Card at hindi hiwalay na laro.',
        'Kapag nakakita ng Santa icon ang nagbayad na customer, kusang bubukas ang Santa Bonus Wheel.',
        'Isang bonus spin lang bawat Santa icon (kahit mag-refresh ay hindi madaragdagan).',
        'Ibigay ang napanalunang bonus at pindutin ang "Release & Claim Bonus Prize".',
      ],
      ceb: [
        'Ang Spin Wheel usa lang ka bonus sulod sa Kaskas Card ug dili bulag nga dula.',
        'Kon makakita og Santa icon ang nibayad nga customer, awtomatikong moabli ang Santa Bonus Wheel.',
        'Usa ra ka bonus spin kada Santa icon (bisan mag-refresh dili madugangan).',
        'Ihatag ang nadaog nga bonus ug pindota ang "Release & Claim Bonus Prize".',
      ],
    },
    tip: {
      en: 'Every bonus spin prize is budgeted inside the batch financial limit and tracked in inventory automatically.',
      tl: 'Ang bawat premyo sa Santa Bonus Wheel ay kasama sa badyet ng batch at awtomatikong binabawas sa stock.',
      ceb: 'Ang matag premyo sa Santa Bonus Wheel apil sa badyet sa batch ug awtomatikong makuhaan sa stock.',
    },
  },
  {
    id: 'anti-cheat',
    targetSection: 'cashier',
    roles: ['OWNER', 'MANAGER', 'CASHIER'],
    title: {
      en: '3. Stop Customers from Spinning Alone',
      tl: '3. Paano Iwasan ang Daya sa Pag-ikot',
      ceb: '3. Unsaon Paglikay sa Tikas sa Pagtuyok',
    },
    subtitle: {
      en: 'Turn on the Cashier PIN Lock for both games',
      tl: 'I-on ang Cashier PIN Lock para sa dalawang laro',
      ceb: 'I-on ang Cashier PIN Lock para sa duha ka dula',
    },
    steps: {
      en: [
        'Go to Cashier Counter and find the "Anti-Cheat Cashier Lock" box at the top.',
        'Owner or Manager turns the lock ON and sets a secret 4–8 digit PIN.',
        'Now customers CANNOT spin the wheel or pay a scratch card without your PIN or remote Unlock.',
        'After 5 wrong PIN guesses, the screen locks for 5 minutes and warns the Owner.',
      ],
      tl: [
        'Pumunta sa Kahera at hanapin ang "Anti-Cheat Cashier Lock" sa itaas.',
        'I-on ito ng May-ari o Manager at maglagay ng sikretong 4–8 digit PIN.',
        'Hindi makakaikot o makakalaro ang customer hangga’t walang PIN o remote Unlock ng kahera.',
        'Kapag 5 beses na mali ang PIN, magla-lock ito ng 5 minuto at magpapadala ng alerto.',
      ],
      ceb: [
        'Adto sa Kahera ug pangitaa ang "Anti-Cheat Cashier Lock" sa ibabaw.',
        'I-on kini sa Tag-iya o Manager ug pagbutang og sekreto nga 4–8 digit PIN.',
        'Dili makatuyok o makadula ang customer kon walay PIN o remote Unlock sa kahera.',
        'Kon 5 ka beses nga sayop ang PIN, mo-lock kini og 5 ka minuto ug mo-alerto sa Tag-iya.',
      ],
    },
    tip: {
      en: 'Keep your PIN secret — customers also need the PIN to exit the full-screen tablet!',
      tl: 'Itago ang iyong PIN — kailangan din ito para makalabas sa tablet screen!',
      ceb: 'Itago ang imong PIN — kinahanglan usab kini aron makagawas sa tablet screen!',
    },
  },
  {
    id: 'profit-check',
    targetSection: 'finance',
    roles: ['OWNER', 'MANAGER', 'CASHIER'],
    title: {
      en: '4. Check Today’s Profit & Cash',
      tl: '4. Tingnan ang Kita at Pera Ngayon',
      ceb: '4. Tan-awa ang Kita ug Kwarta Karon',
    },
    subtitle: {
      en: 'Sales − Prizes − Expenses = Real Profit',
      tl: 'Benta − Premyo − Gastos = Totoong Kita',
      ceb: 'Halin − Premyo − Gasto = Tinuod nga Kita',
    },
    steps: {
      en: [
        'Open "Money & Profit" from the left menu.',
        'Look at the first box: True Net Profit shows what you actually earned after prizes and expenses.',
        'Remember: starting Capital (₱1,740) is tracked separately and never counted as profit.',
        'At closing time, open "Cash Drawers" and count your bills using the built-in peso counter.',
      ],
      tl: [
        'Buksan ang "Pera at Kita" sa kaliwang menu.',
        'Tingnan ang unang kahon: True Net Profit ang totoong kinita bawas premyo at gastos.',
        'Tandaan: hiwalay ang puhunan (Capital) at hindi ito sinasama sa kita.',
        'Sa pagsasara, buksan ang "Cash Drawers" at gamitin ang pangbilang ng pera.',
      ],
      ceb: [
        'Ablihi ang "Kwarta ug Kita" sa wala nga menu.',
        'Tan-awa ang unang kahon: True Net Profit ang tinuod nga kita kuhaan og premyo ug gasto.',
        'Hinumdomi: lahi ang puhunan (Capital) ug dili kini iapil sa kita.',
        'Sa pagsirado, ablihi ang "Cash Drawers" ug gamita ang ihapanan sa kwarta.',
      ],
    },
    tip: {
      en: 'The system blocks any Scratch board whose prize cost goes over 60% of expected sales, helping protect your 40% profit target.',
      tl: 'Hinaharangan ng system ang Scratch board na lagpas sa 60% ang gastos sa premyo para maprotektahan ang 40% target na kita.',
      ceb: 'Gipugngan sa system ang Scratch board nga molapas sa 60% ang gasto sa premyo aron mapanalipdan ang 40% target nga kita.',
    },
  },
  {
    id: 'customize-prizes',
    targetSection: 'inventory',
    roles: ['OWNER', 'MANAGER'],
    title: {
      en: '5. Add or Change Prize Items',
      tl: '5. Magdagdag o Magpalit ng Premyo',
      ceb: '5. Pagdugang o Pag-ilis og Premyo',
    },
    subtitle: {
      en: 'Put your own candies, toys, or gift packs',
      tl: 'Ilagay ang sarili mong kendi, laruan, o regalo',
      ceb: 'Ibutang ang imong kaugalingong kendi, dulaan, o regalo',
    },
    steps: {
      en: [
        'Open "Prizes & Stock" from the left menu.',
        'Click "Add Product", type the item name (example: Chupa Chups) and your real buying cost (example: ₱1.00).',
        'Add how many pieces you bought, then transfer them to your store branch.',
        'Go to "Scratch Cards" (or "Game Rules" for the Wheel) to place your new item in a game.',
      ],
      tl: [
        'Buksan ang "Stock at Premyo" sa kaliwang menu.',
        'Pindutin ang "Add Product", ilagay ang pangalan at totoong puhunan bawat piraso.',
        'Ilagay kung ilang piraso ang binili at ilipat sa iyong tindahan.',
        'Pumunta sa "Kaskas Card" (o "Mga Patakaran" para sa Roleta) para idagdag sa laro.',
      ],
      ceb: [
        'Ablihi ang "Stock ug Premyo" sa wala nga menu.',
        'Pindota ang "Add Product", ibutang ang ngalan ug tinuod nga palit kada piraso.',
        'Ibutang kon pila ka piraso ang gipalit ug ibalhin sa imong tindahan.',
        'Adto sa "Kaskas Card" (o "Balaod sa Dula" para sa Roleta) aron idugang sa dula.',
      ],
    },
    tip: {
      en: 'Always enter the real buying cost per piece so your profit report stays 100% accurate.',
      tl: 'Laging ilagay ang totoong puhunan bawat piraso para eksakto ang ulat ng kita.',
      ceb: 'Kanunay ibutang ang tinuod nga gasto kada piraso aron eksakto ang report sa kita.',
    },
  },
];
