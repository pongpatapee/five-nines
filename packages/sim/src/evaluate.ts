import { AVAILABILITY_TIERS } from './catalog.ts';
import { designCostUsdPerMonth } from './cost.ts';
import type { CheckName, Design, Grade, Level } from './schema.ts';
import { simulate, type SimulationResult } from './simulate.ts';
import { validateDesign, type DesignIssue } from './validate.ts';

export interface Checks {
  availability: { value: number; required: number; ok: boolean };
  /**
   * The p99 against its limit. With request classes that have a limit of their own, the worst of them and the pool of
   * the rest, by how far over (or under) its limit it is; `classId` names the class when it is one.
   */
  latency: { p99Ms: number | null; requiredMs: number; ok: boolean; classId?: string };
  budget: { costUsdPerMonth: number; budgetUsdPerMonth: number; ok: boolean };
}

export type Evaluation =
  | { status: 'invalid'; issues: DesignIssue[] }
  | {
      status: 'graded';
      grade: Grade;
      checks: Checks;
      /** In a fixed order: availability, latency, budget. */
      failedChecks: CheckName[];
      /**
       * The second in which cumulative failures exceeded the error budget for a pass (0.1% of all requests
       * in the run), or null if they never did. The UI freezes playback here.
       */
      errorBudgetExhaustedAtSec: number | null;
      warnings: DesignIssue[];
      simulation: SimulationResult;
    };

/** Validates, simulates and grades a design. The single entry point the game and the CLI use. */
export function evaluateDesign(level: Level, design: Design): Evaluation {
  const issues = validateDesign(design, level);
  if (issues.some((issue) => issue.severity === 'error')) return { status: 'invalid', issues };

  const simulation = simulate(level, design);
  const cost = designCostUsdPerMonth(design, level);
  const p99Ms = simulation.latency.p99Ms;
  const checks: Checks = {
    availability: {
      value: simulation.availability,
      required: AVAILABILITY_TIERS.pass,
      ok: simulation.availability >= AVAILABILITY_TIERS.pass,
    },
    latency: latencyCheck(level, simulation),
    budget: {
      costUsdPerMonth: cost,
      budgetUsdPerMonth: level.requirements.budgetUsdPerMonth,
      ok: cost <= level.requirements.budgetUsdPerMonth,
    },
  };
  const failedChecks = (['availability', 'latency', 'budget'] as const).filter((name) => !checks[name].ok);

  return {
    status: 'graded',
    grade: failedChecks.length > 0 ? 'fail' : availabilityGrade(simulation.availability),
    checks,
    failedChecks,
    errorBudgetExhaustedAtSec: simulation.errorBudgetExhaustedAtSec,
    warnings: issues,
    simulation,
  };
}

/**
 * The latency check: the pooled p99 against the level's limit, and each counted class with a limit of its own against
 * that. The reading is the one closest to failing (or furthest past it). No successful request fails it.
 */
function latencyCheck(level: Level, simulation: SimulationResult): Checks['latency'] {
  const pooled = { p99Ms: simulation.latency.p99Ms, requiredMs: level.requirements.p99Ms };
  const own = (level.workload.classes ?? []).filter((c) => !c.bestEffort && c.p99Ms !== undefined);
  const readings: { p99Ms: number | null; requiredMs: number; classId?: string }[] = own.map((c) => ({
    p99Ms: simulation.latency.p99MsByClass[c.id] ?? null,
    requiredMs: c.p99Ms!,
    classId: c.id,
  }));
  // The pool is empty when every counted class has its own limit.
  const poolEmpty = level.workload.classes !== undefined && level.workload.classes.every((c) => c.bestEffort || c.p99Ms !== undefined);
  if (!poolEmpty) readings.unshift(pooled);
  const ratio = (reading: { p99Ms: number | null; requiredMs: number }) => (reading.p99Ms === null ? Infinity : reading.p99Ms / reading.requiredMs);
  const worst = readings.reduce((a, b) => (ratio(b) > ratio(a) ? b : a));
  return { ...worst, ok: worst.p99Ms !== null && worst.p99Ms <= worst.requiredMs };
}

export function availabilityGrade(availability: number): Grade {
  if (availability >= AVAILABILITY_TIERS.mastered) return 'mastered';
  if (availability >= AVAILABILITY_TIERS.star) return 'star';
  if (availability >= AVAILABILITY_TIERS.pass) return 'pass';
  return 'fail';
}
