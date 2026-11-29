/**
 * The monthly cost against the level's budget, and the change a pending choice would make to it (docs/design.md,
 * "The cost meter"). Every figure goes through `designCostUsdPerMonth` for the level, the function behind the real total,
 * so a preview and the total it becomes can never disagree, use-billed parts (a CDN, a bucket) included.
 */
import { designCostUsdPerMonth, type Design, type Level } from '@five-nines/sim';

/** Past this share of the budget, the cost is close to it. */
export const CLOSE_TO_BUDGET = 0.9;

/** `under`: comfortably within budget. `close`: over 90% of it. `over`: past it. */
export type BudgetStanding = 'under' | 'close' | 'over';

export function budgetStanding(costUsdPerMonth: number, budgetUsdPerMonth: number): BudgetStanding {
  if (costUsdPerMonth > budgetUsdPerMonth) return 'over';
  return costUsdPerMonth > budgetUsdPerMonth * CLOSE_TO_BUDGET ? 'close' : 'under';
}

export interface CostPreview {
  /** What the change adds (negative when it saves), per month. */
  deltaUsdPerMonth: number;
  /** The total after the change. */
  totalUsdPerMonth: number;
  standing: BudgetStanding;
}

/**
 * What changing `current` into `next` would do to the monthly cost: null when there's no pending change or it costs
 * nothing either way.
 */
export function costPreview(current: Design, next: Design | null, level: Level): CostPreview | null {
  if (!next) return null;
  const before = designCostUsdPerMonth(current, level);
  const after = designCostUsdPerMonth(next, level);
  if (after === before) return null;
  const budget = level.requirements.budgetUsdPerMonth;
  return { deltaUsdPerMonth: after - before, totalUsdPerMonth: after, standing: budgetStanding(after, budget) };
}
