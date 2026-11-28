import { formatUsd } from '../format.ts';
import { budgetStanding, type BudgetStanding, type CostPreview } from './cost.ts';

export interface CostMeterProps {
  costUsdPerMonth: number;
  budgetUsdPerMonth: number;
  /** A pending choice's change (a hovered or picked component, a hovered size or count), or null. Build mode only. */
  preview?: CostPreview | null;
}

/** "+$120 → $865", "−$60 → $685", with "over budget" when the change would go past it. */
export function previewText(preview: CostPreview): string {
  const sign = preview.deltaUsdPerMonth > 0 ? '+' : '−';
  const change = `${sign}${formatUsd(Math.abs(preview.deltaUsdPerMonth))} → ${formatUsd(preview.totalUsdPerMonth)}`;
  return preview.standing === 'over' ? `${change}, over budget` : change;
}

/** What a screen reader hears: "Monthly cost $745 of $900 budget", and how it stands when that's worth saying. */
export function meterText(costUsdPerMonth: number, budgetUsdPerMonth: number): string {
  const text = `Monthly cost ${formatUsd(costUsdPerMonth)} of ${formatUsd(budgetUsdPerMonth)} budget`;
  const standing = budgetStanding(costUsdPerMonth, budgetUsdPerMonth);
  if (standing === 'over') return `${text}, over by ${formatUsd(costUsdPerMonth - budgetUsdPerMonth)}`;
  return standing === 'close' ? `${text}, close to it` : text;
}

/** Mark beside the figure, so the standing never rests on color alone. */
const STANDING_MARK: Record<BudgetStanding, string | null> = { under: null, close: '!', over: '✕' };

const share = (cost: number, budget: number) => (budget > 0 ? Math.min(1, Math.max(0, cost / budget)) : 1);

/**
 * The monthly cost against the level budget, in the page's top bar in every mode (docs/design.md, "The cost meter"): the
 * figure and a thin bar, ink while comfortably under, amber with "!" past 90%, red with "✕" over. In build mode a
 * pending choice shows its change beside it and a dashed tick on the bar where the total would land.
 */
export function CostMeter({ costUsdPerMonth, budgetUsdPerMonth, preview = null }: CostMeterProps) {
  const standing = budgetStanding(costUsdPerMonth, budgetUsdPerMonth);
  const mark = STANDING_MARK[standing];
  return (
    <div className="cost-meter" data-standing={standing}>
      <div
        className="cost-meter__figure"
        role="meter"
        aria-label="Monthly cost"
        aria-valuemin={0}
        aria-valuemax={budgetUsdPerMonth}
        aria-valuenow={costUsdPerMonth}
        aria-valuetext={meterText(costUsdPerMonth, budgetUsdPerMonth)}
      >
        <span className="cost-meter__value num" aria-hidden>
          {mark && <span className="cost-meter__mark">{mark}</span>}
          {formatUsd(costUsdPerMonth)}
          <span className="cost-meter__budget"> / {formatUsd(budgetUsdPerMonth)} a month</span>
        </span>
      </div>
      <div className="cost-meter__gauge">
        <div className="cost-meter__track" aria-hidden>
          <div className="cost-meter__fill" style={{ width: `${share(costUsdPerMonth, budgetUsdPerMonth) * 100}%` }} />
          {preview && (
            <div
              className="cost-meter__tick"
              style={{ left: `${share(preview.totalUsdPerMonth, budgetUsdPerMonth) * 100}%` }}
            />
          )}
        </div>
        <span className="cost-meter__preview num" data-standing={preview?.standing} aria-live="polite">
          {preview && previewText(preview)}
        </span>
      </div>
    </div>
  );
}
