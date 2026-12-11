import {
  agentVmPressureLabel,
  agentVmPressureSummary,
  formatAgentVmHour,
} from "../../lib/agent-vm-display";
import type { AgentVmPressurePoint } from "../../lib/project-runtime-metrics";

interface Props {
  points: AgentVmPressurePoint[];
}

export default function AgentVmPressureChart({ points }: Props) {
  const summary = agentVmPressureSummary(points);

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
