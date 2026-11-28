import { nodeCostUsdPerMonth } from '@five-nines/sim';
import type { NodeProps } from '@xyflow/react';
import { memo } from 'react';
import { COMPONENTS } from '../../components/registry.ts';
import { formatCompact } from '../../format.ts';
import { useDecorations } from '../context.ts';
import type { BlobStorageFlowNode } from '../flow.ts';
import { LiveBar, LiveRow, LiveStats, utilizationLevel } from './live.tsx';
import { NodeShell } from './NodeShell.tsx';

/** Blob storage: GETs arriving against the per-prefix limit, and how many it served (the rest it refused). */
export const BlobStorageNode = memo(function BlobStorageNode({ id, data, selected }: NodeProps<BlobStorageFlowNode>) {
  const stats = useDecorations().live?.nodes[id];
  const limit = stats?.rateLimitRps ?? 0;
  const share = limit > 0 ? (stats?.arrivalRps ?? 0) / limit : 0;
  return (
    <NodeShell
      id={id}
      kind="blobStorage"
      config={COMPONENTS.blobStorage.summary(data.spec)}
      costUsdPerMonth={nodeCostUsdPerMonth(data.spec)}
      selected={selected}
    >
      {stats && (
        <LiveStats>
          <LiveBar
            label="GETs"
            fraction={share}
            level={utilizationLevel(share)}
            value={`${formatCompact(stats.arrivalRps)} / ${formatCompact(limit)}`}
          />
          <LiveRow label="served">{formatCompact(stats.acceptedRps ?? 0)}/s</LiveRow>
        </LiveStats>
      )}
    </NodeShell>
  );
});
