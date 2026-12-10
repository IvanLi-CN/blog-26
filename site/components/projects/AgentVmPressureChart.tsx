import { agentVmPressureLabel, formatAgentVmHour } from "../../lib/agent-vm-display";
import type { AgentVmPressurePoint } from "../../lib/project-runtime-metrics";

interface Props {
  points: AgentVmPressurePoint[];
}

export default function AgentVmPressureChart({ points }: Props) {
  const counts = points.reduce(
    (total, point) => {
      total[point.level] += 1;
      return total;
    },
    { low: 0, elevated: 0, high: 0, unknown: 0 }
  );
  const summary = `Hourly pressure over the last 24 hours: ${counts.low} low, ${counts.elevated} elevated, ${counts.high} high, ${counts.unknown} unknown`;

  return (
    <section className="agent-vm-pressure" aria-label={summary}>
      <h3 className="runtime-chart-title">Hourly pressure · last 24 h</h3>
      <div className="agent-vm-pressure-grid" aria-hidden="true">
        {points.map((point) => (
          <span
            key={point.hour}
            className={`agent-vm-pressure-cell agent-vm-pressure-cell--${point.level}`}
            data-agent-vm-pressure=""
            data-level={point.level}
            title={`${formatAgentVmHour(point.hour)} · ${agentVmPressureLabel(point.level)} pressure`}
          />
        ))}
      </div>
      <div className="agent-vm-pressure-axis" aria-hidden="true">
        <span>24h ago</span>
        <span>12h ago</span>
        <span>Now</span>
      </div>
    </section>
  );
}
