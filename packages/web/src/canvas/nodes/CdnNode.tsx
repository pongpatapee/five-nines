import { nodeCostUsdPerMonth, REGION_IDS } from '@five-nines/sim';
import type { NodeProps } from '@xyflow/react';
import { memo } from 'react';
import { COMPONENTS } from '../../components/registry.ts';
import { formatPercent, formatRps } from '../../format.ts';
import { regionNames } from '../../theme/index.ts';
import { useDecorations } from '../context.ts';
import type { CdnFlowNode } from '../flow.ts';
import { LiveBar, LiveRow, LiveStats } from './live.tsx';
import { NodeShell } from './NodeShell.tsx';

/** A CDN: requests in, and each area's edge hit rate (each starts empty and warms on its own). */
export const CdnNode = memo(function CdnNode({ id, data, selected }: NodeProps<CdnFlowNode>) {
  const stats = useDecorations().live?.nodes[id];
  const edges = REGION_IDS.filter((region) => stats?.edgeHitRates?.[region] !== undefined);
  return (
    <NodeShell id={id} kind="cdn" config={COMPONENTS.cdn.summary(data.spec)} costUsdPerMonth={nodeCostUsdPerMonth(data.spec)} selected={selected}>
      {stats && (
        <LiveStats>
          <LiveRow label="requests">{formatRps(stats.arrivalRps, true)}</LiveRow>
          {edges.map((region) => {
            const hitRate = stats.edgeHitRates![region]!;
            return (
              <LiveBar key={region} label={`${regionNames[region].area} hits`} fraction={hitRate} level="calm" value={formatPercent(hitRate)} />
            );
          })}
        </LiveStats>
      )}
    </NodeShell>
  );
});
