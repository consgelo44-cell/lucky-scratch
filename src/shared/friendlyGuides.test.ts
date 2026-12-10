import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SECTION_GUIDES,
  PLAYBOOK_TOPICS,
  partitionNavSections,
  getScratchPlayStep,
  getCashierFlowStep,
  type FriendlyNavSection,
} from './friendlyGuides.ts';
import type { AppLanguage } from './translations.ts';

const ALL_SECTIONS: FriendlyNavSection[] = [
  'overview',
  'branches',
  'inventory',
  'finance',
  'transactions',
  'legal',
  'cashier',
  'scratch',
  'calendar',
  'reports',
  'settings',
];

const LANGUAGES: AppLanguage[] = ['en', 'tl', 'ceb'];

test('every navigation section has non-empty plain-language guides in EN, TL, and CEB', () => {
  for (const sec of ALL_SECTIONS) {
    assert.ok(SECTION_GUIDES[sec], `Missing guide for section ${sec}`);
    for (const lang of LANGUAGES) {
      const g = SECTION_GUIDES[sec][lang];
      assert.ok(g.summary.trim().length > 10, `Empty summary for ${sec}.${lang}`);
      assert.equal(g.steps.length, 3, `Expected 3 steps for ${sec}.${lang}`);
      for (const s of g.steps) {
        assert.ok(s.trim().length > 8, `Empty step in ${sec}.${lang}`);
      }
    }
  }
});

test('all quick-start playbooks provide EN/TL/CEB steps and valid roles', () => {
  assert.ok(PLAYBOOK_TOPICS.length >= 5);
  for (const topic of PLAYBOOK_TOPICS) {
    assert.ok(topic.roles.length > 0);
    for (const lang of LANGUAGES) {
      assert.ok(topic.title[lang].length > 3);
      assert.ok(topic.steps[lang].length >= 3);
      assert.ok(topic.tip[lang].length > 5);
    }
  }
});

test('partitionNavSections separates everyday simple items from advanced tools and keeps active item visible', () => {
  const sampleItems = ALL_SECTIONS.map((id) => ({
    id,
    roles:
      id === 'settings'
        ? (['OWNER'] as ('OWNER' | 'MANAGER' | 'CASHIER')[])
        : id === 'cashier' || id === 'scratch' || id === 'finance' || id === 'calendar'
          ? (['OWNER', 'MANAGER', 'CASHIER'] as ('OWNER' | 'MANAGER' | 'CASHIER')[])
          : (['OWNER', 'MANAGER'] as ('OWNER' | 'MANAGER' | 'CASHIER')[]),
  }));

  const ownerHome = partitionNavSections(sampleItems, 'OWNER', 'overview');
  assert.equal(ownerHome.primary.length, 5);
  assert.equal(ownerHome.more.length, 6);

  // If Owner opens an advanced screen (e.g. 'reports'), it stays visible in primary
  const ownerReports = partitionNavSections(sampleItems, 'OWNER', 'reports');
  assert.ok(ownerReports.primary.some((i) => i.id === 'reports'));
  assert.ok(!ownerReports.more.some((i) => i.id === 'reports'));

  // Cashier sees core 3 screens directly without admin clutter
  const cashierView = partitionNavSections(sampleItems, 'CASHIER', 'cashier');
  assert.deepEqual(
    cashierView.primary.map((i) => i.id).sort(),
    ['cashier', 'finance', 'scratch']
  );
  assert.deepEqual(
    cashierView.more.map((i) => i.id),
    ['calendar']
  );
});

test('getScratchPlayStep maps play lifecycle accurately to steps 1..4', () => {
  assert.equal(getScratchPlayStep(null, 0), 1);
  assert.equal(getScratchPlayStep('CANCELLED', 0), 1);
  assert.equal(getScratchPlayStep('RESERVED', 3), 2);
  assert.equal(getScratchPlayStep('PAID', 3), 3);
  assert.equal(getScratchPlayStep('REVEALED', 3, 'ELIGIBLE'), 3);
  assert.equal(getScratchPlayStep('REVEALED', 3, 'NONE'), 4);
  assert.equal(getScratchPlayStep('CLAIMED', 3, 'CLAIMED'), 4);
});

test('getCashierFlowStep maps counter state accurately to steps 1..3', () => {
  assert.equal(getCashierFlowStep(false, 0, false), 1);
  assert.equal(getCashierFlowStep(true, 0, false), 2);
  assert.equal(getCashierFlowStep(true, 2, false), 3);
  assert.equal(getCashierFlowStep(true, 0, true), 3);
});
