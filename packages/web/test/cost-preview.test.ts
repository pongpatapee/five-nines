/** The top bar's cost meter: how the total stands against the budget, and the change a pending choice would make. */
import { designCostUsdPerMonth, getLevel, type NodeSpec } from '@five-nines/sim';
import { describe, expect, it } from 'vitest';
import { addNode, createNodeSpec, emptyDraft, replaceNode } from '../src/canvas/draft.ts';
import { pendingDesign } from '../src/editor/pending.ts';
import { meterText, previewText } from '../src/screens/CostMeter.tsx';
import { budgetStanding, costPreview } from '../src/screens/cost.ts';

const level = getLevel('10-flash-sale')!;
const budget = level.requirements.budgetUsdPerMonth;

describe('budgetStanding', () => {
  it('is under to 90% of the budget, close past it, and over past the budget', () => {
    expect(budgetStanding(0, 900)).toBe('under');
    expect(budgetStanding(810, 900)).toBe('under');
    expect(budgetStanding(811, 900)).toBe('close');
    expect(budgetStanding(900, 900)).toBe('close');
    expect(budgetStanding(901, 900)).toBe('over');
  });
});

describe('the cost preview', () => {
  const app = createNodeSpec('appServer', 'app-1', level) as Extract<NodeSpec, { kind: 'appServer' }>;
  const draft = addNode(emptyDraft(), app, { x: 0, y: 0 });

  it("adds a hovered kind's price, landing on the total that adding it makes", () => {
    const next = pendingDesign(draft, level, { kind: 'queue', node: null })!;
    const added = addNode(draft, createNodeSpec('queue', 'queue-1', level), { x: 200, y: 0 });
    const preview = costPreview(draft.design, next, budget)!;
    expect(preview.totalUsdPerMonth).toBe(designCostUsdPerMonth(added.design));
    expect(preview.deltaUsdPerMonth).toBe(designCostUsdPerMonth(added.design) - designCostUsdPerMonth(draft.design));
  });

  it('prices a hovered size or count as the change a click makes, up or down', () => {
    const bigger = { ...app, size: 'xlarge' as const, instances: 3 };
    const preview = costPreview(draft.design, pendingDesign(draft, level, { kind: null, node: bigger }), budget)!;
    expect(preview.totalUsdPerMonth).toBe(designCostUsdPerMonth(replaceNode(draft, bigger).design));
    expect(preview.deltaUsdPerMonth).toBeGreaterThan(0);

    const scaled = replaceNode(draft, bigger);
    const back = costPreview(scaled.design, pendingDesign(scaled, level, { kind: null, node: app }), budget)!;
    expect(back.deltaUsdPerMonth).toBe(-preview.deltaUsdPerMonth);
  });

  it('is nothing when nothing is pending, the choice costs nothing, or the node is gone', () => {
    expect(costPreview(draft.design, pendingDesign(draft, level, { kind: null, node: null }), budget)).toBeNull();
    expect(costPreview(draft.design, pendingDesign(draft, level, { kind: null, node: app }), budget)).toBeNull();
    expect(pendingDesign(draft, level, { kind: null, node: { ...app, id: 'gone' } })).toBeNull();
  });

  it('a kind on the bar wins over an inspector option', () => {
    const next = pendingDesign(draft, level, { kind: 'loadBalancer', node: { ...app, instances: 4 } })!;
    expect(next.nodes.map((n) => n.kind)).toEqual(['appServer', 'loadBalancer']);
    expect(next.nodes[0]).toEqual(app);
  });

  it('says the standing after the change', () => {
    const preview = { deltaUsdPerMonth: 180, totalUsdPerMonth: 925, standing: budgetStanding(925, 900) };
    expect(previewText(preview)).toBe('+$180 → $925, over budget');
    expect(previewText({ deltaUsdPerMonth: -60, totalUsdPerMonth: 685, standing: 'under' })).toBe('−$60 → $685');
  });
});

describe("the meter's spoken text", () => {
  it('gives the cost against the budget, and how it stands when close or over', () => {
    expect(meterText(745, 900)).toBe('Monthly cost $745 of $900 budget');
    expect(meterText(850, 900)).toBe('Monthly cost $850 of $900 budget, close to it');
    expect(meterText(925, 900)).toBe('Monthly cost $925 of $900 budget, over by $25');
  });
});
