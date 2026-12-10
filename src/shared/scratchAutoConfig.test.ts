import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  generateScratchConfigProposals,
  INFEASIBLE_ROIC_MESSAGE,
} from './scratchHelpers.ts';

describe('Engine 2: Automatic Game Configuration Engine', () => {
  it('generates feasible options meeting 40% ROIC when capital and OpEx support it', () => {
    const result = generateScratchConfigProposals({
      category: 'ADULT',
      legalVerified: true,
      investedCapitalCentavos: 150000, // ₱1,500 invested -> requires ₱600 net profit for 40% ROIC
      allocatedOpexCentavos: 10000, // ₱100 OpEx
      targetRoicPercent: 40,
      maxRewardBudgetPercent: 60,
      estimatedPaymentFeePercent: 0,
      expectedPackage3SharePercent: 100,
      candyUnitCostCentavos: 35,
      candyAvailableStock: 1500,
      package3LossCandyQty: 3,
      santaBonusEnabled: true,
      candidates: [
        { productId: 2, name: 'Holo Sticker', unitCost: 1.0, availableStock: 100 },
        { productId: 3, name: 'Mini Toy Car', unitCost: 3.0, availableStock: 80 },
        { productId: 4, name: 'Plush Keychain', unitCost: 12.0, availableStock: 30 },
        { productId: 5, name: 'Santa Gift Pack', unitCost: 50.0, availableStock: 5 },
      ],
    });

    assert.equal(result.feasible, true);
    assert.ok(result.selectedOption !== null);
    assert.ok(result.selectedOption.projectedRoicPercent >= 40);
    assert.equal(result.selectedOption.projection.withinRewardBudget, true);
  });

  it('honestly returns exact infeasibility message when 40% ROIC is impossible under current capital & OpEx', () => {
    const impossible = generateScratchConfigProposals({
      category: 'ADULT',
      legalVerified: true,
      investedCapitalCentavos: 5000000, // ₱50,000 invested -> requires ₱20,000 profit in a single 1,000-circle board!
      allocatedOpexCentavos: 200000, // ₱2,000 OpEx
      targetRoicPercent: 40,
      maxRewardBudgetPercent: 60,
      estimatedPaymentFeePercent: 2,
      expectedPackage3SharePercent: 100,
      candyUnitCostCentavos: 35,
      candyAvailableStock: 1500,
      package3LossCandyQty: 3,
      santaBonusEnabled: true,
      candidates: [
        { productId: 2, name: 'Holo Sticker', unitCost: 1.0, availableStock: 100 },
        { productId: 3, name: 'Mini Toy Car', unitCost: 3.0, availableStock: 80 },
      ],
    });

    assert.equal(impossible.feasible, false);
    assert.equal(impossible.feasibilityMessage, INFEASIBLE_ROIC_MESSAGE);
    assert.equal(impossible.feasibilityMessage, '40% TARGET NOT FEASIBLE UNDER CURRENT INPUTS.');
    assert.ok(impossible.diagnosticNotes.length >= 2);
  });
});
