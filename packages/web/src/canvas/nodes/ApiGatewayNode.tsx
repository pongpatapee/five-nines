import { nodeCostUsdPerMonth } from '@five-nines/sim';
import type { NodeProps } from '@xyflow/react';
import { memo } from 'react';
import { COMPONENTS } from '../../components/registry.ts';
import { formatRps } from '../../format.ts';
import { useDecorations } from '../context.ts';
import type { ApiGatewayFlowNode } from '../flow.ts';
import { LiveRow, LiveStats } from './live.tsx';
import { NodeShell } from './NodeShell.tsx';

/** The API gateway: requests in, and those its rate limits turned away. */
export const ApiGatewayNode = memo(function ApiGatewayNode({ id, data, selected }: NodeProps<ApiGatewayFlowNode>) {
  const stats = useDecorations().live?.nodes[id];
  const limited = stats?.rateLimitedRps ?? 0;
  return (
    <NodeShell
      id={id}
      kind="apiGateway"
      config={COMPONENTS.apiGateway.summary(data.spec)}
      costUsdPerMonth={nodeCostUsdPerMonth(data.spec)}
      selected={selected}
    >
      {stats && (
        <LiveStats>
          <LiveRow label="in">{formatRps(stats.arrivalRps, true)}</LiveRow>
          {limited > 0 && (
            <LiveRow label="limited" status="busy">
              {formatRps(limited, true)}
            </LiveRow>
          )}
        </LiveStats>
      )}
    </NodeShell>
  );
});
