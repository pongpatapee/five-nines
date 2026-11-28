import { nodeCostUsdPerMonth } from '@five-nines/sim';
import type { NodeProps } from '@xyflow/react';
import { memo } from 'react';
import { COMPONENTS } from '../../components/registry.ts';
import { formatRps } from '../../format.ts';
import { useDecorations } from '../context.ts';
import type { DnsFlowNode } from '../flow.ts';
import { LiveRow, LiveStats } from './live.tsx';
import { NodeShell } from './NodeShell.tsx';

/** DNS routing: requests in, and how many of its regions pass their health checks. */
export const DnsNode = memo(function DnsNode({ id, data, selected }: NodeProps<DnsFlowNode>) {
  const stats = useDecorations().live?.nodes[id];
  const inRotation = stats?.inDnsRotation;
  const status =
    inRotation === undefined ? undefined : inRotation === 0 ? 'failing' : inRotation < data.targetCount ? 'busy' : 'healthy';
  return (
    <NodeShell id={id} kind="dns" config={COMPONENTS.dns.summary(data.spec)} costUsdPerMonth={nodeCostUsdPerMonth(data.spec)} selected={selected}>
      {stats && (
        <LiveStats>
          <LiveRow label="in">{formatRps(stats.arrivalRps, true)}</LiveRow>
          {inRotation !== undefined && (
            <LiveRow label="regions" status={status}>
              {inRotation}/{data.targetCount} in rotation
            </LiveRow>
          )}
        </LiveStats>
      )}
    </NodeShell>
  );
});
