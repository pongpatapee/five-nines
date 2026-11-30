/** Shared props for rendering the campaign map in tests. */
import type { SagaView } from '../src/theme/index.ts';

/** Saga 1's page, alone: nothing to turn to. */
export const SAGA_1_VIEW: SagaView = { id: 1, title: 'Saga 1', nines: { earned: 0, total: 75 }, previous: null, next: null };

/** Saga 2's page, back to an open Saga 1. */
export const SAGA_2_VIEW: SagaView = {
  id: 2,
  title: 'Saga 2',
  nines: { earned: 0, total: 65 },
  previous: { id: 1, title: 'Saga 1', lockedUntil: null },
  next: null,
};
