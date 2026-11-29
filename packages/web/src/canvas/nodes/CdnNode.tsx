import { nodeCostUsdPerMonth, REGION_IDS } from '@five-nines/sim';
import type { NodeProps } from '@xyflow/react';
import { memo } from 'react';
import { COMPONENTS } from '../../components/registry.ts';
import { formatPercent } from '../../format.ts';
import { regionNames } from '../../theme/index.ts';
import { useDecorations } from '../context.ts';
import type { CdnFlowNode } from '../flow.ts';
import { LiveBar, LiveStats } from './live.tsx';
import { NodeShell } from './NodeShell.tsx';

/**
 * A CDN: each area's edge hit rate (each starts empty and warms on its own). Kept to one row per area, so the node
 * stays the height of an app server's and the canvas layout's rows never overlap; the edge in carries the request rate.
 */
export const CdnNode = memo(function CdnNode({ id, data, selected }: NodeProps<CdnFlowNode>) {
  const stats = useDecorations().live?.nodes[id];
  const edges = REGION_IDS.filter((region) => stats?.edgeHitRates?.[region] !== undefined);
  return (
    <NodeShell id={id} kind="cdn" config={COMPONENTS.cdn.summary(data.spec)} costUsdPerMonth={nodeCostUsdPerMonth(data.spec)} selected={selected}>
      {stats && (
        <LiveStats>
          {edges.map((region) => {
            const hitRate = stats.edgeHitRates![region]!;
            return (
              <LiveBar key={region} label={regionNames[region].areaShort} fraction={hitRate} level="calm" value={formatPercent(hitRate)} />
            );
          })}
        </LiveStats>
      )}
    </NodeShell>
  );
});
