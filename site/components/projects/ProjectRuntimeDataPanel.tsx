import {
  agentVmPrimaryHint,
  agentVmPrimaryLabel,
  agentVmResourceAriaLabel,
  agentVmUsagePercent,
  formatAgentVmObservationAbsolute,
  formatAgentVmObservationAge,
  formatAgentVmResource,
} from "../../lib/agent-vm-display";
import type { ProjectRuntimeMetrics } from "../../lib/project-runtime-metrics";
import { cssStyle } from "../../lib/react-template";
import AgentVmPressureChart from "./AgentVmPressureChart";
import RuntimeCellGrid from "./RuntimeCellGrid";
import RuntimeMetricValue from "./RuntimeMetricValue";
import RuntimePanelAtmosphere from "./RuntimePanelAtmosphere";
import RuntimeProjectLogo from "./RuntimeProjectLogo";
import RuntimeSparkline from "./RuntimeSparkline";
import XpRuntimePanel from "./XpRuntimePanel";

interface Props {
  metrics: ProjectRuntimeMetrics;
  sourceUrl?: string;
  detailUrl?: string;
}
export default function ProjectRuntimeDataPanel(props: Props) {
  const { metrics, sourceUrl = "", detailUrl = "" } = props;
  const detailLabel = metrics.kind === "agent-vm" ? "View project details" : "查看项目详情";
  return (
    <div
      className={`project-runtime-panel project-runtime-panel--${metrics.kind}`}
      data-project-runtime-panel=""
      data-runtime-kind={metrics.kind}
      data-runtime-source-url={sourceUrl || undefined}
      data-runtime-state={sourceUrl ? "pending" : "ready"}
      data-runtime-detail-link={detailUrl ? "true" : undefined}
      data-agent-vm-level={metrics.kind === "agent-vm" ? metrics.primary.level : undefined}
    >
      {detailUrl && (
        <a
          className="runtime-panel-detail-link"
          href={detailUrl}
          tabIndex={-1}
          aria-label={detailLabel}
        >
          <span className="sr-only">{detailLabel}</span>
        </a>
      )}
      <div className="runtime-panel-body">
        {metrics.kind !== "xp" && (
          <>
            <div className="runtime-panel-art-stage">
              <RuntimePanelAtmosphere kind={metrics.kind} />
            </div>
            <RuntimeProjectLogo kind={metrics.kind} />
          </>
        )}

        {metrics.kind === "xp" && <XpRuntimePanel metrics={metrics} detailUrl={detailUrl} />}

        {metrics.kind === "agent-vm" && (
          <>
            <div className="agent-vm-primary">
              <strong className="agent-vm-primary-value" data-agent-vm-primary-value="">
                {agentVmPrimaryLabel(metrics.primary)}
              </strong>
              <span className="agent-vm-primary-hint" data-agent-vm-primary-hint="">
                {agentVmPrimaryHint(metrics.primary)}
              </span>
            </div>
            <div className="agent-vm-resource-table" data-runtime-motion-layer="metrics">
              <div className="agent-vm-resource-head">
                <span />
                <span>Virtual</span>
                <span>Physical</span>
              </div>
              {(
                [
                  [
                    "cpu",
                    "CPU",
                    metrics.resources.cpu.virtual,
                    metrics.resources.cpu.physical,
                    "vcpu",
                    "cores",
                    "vCPU",
                    "cores",
                  ],
                  [
                    "memory",
                    "Memory",
                    metrics.resources.memory.virtual,
                    metrics.resources.memory.physical,
                    "bytes",
                    "bytes",
                    "GiB",
                    "GiB",
                  ],
                ] as const
              ).map(
                ([
                  key,
                  label,
                  virtualUsage,
                  physicalUsage,
                  virtualUnit,
                  physicalUnit,
                  virtualUnitLabel,
                  physicalUnitLabel,
                ]) => {
                  const percent = agentVmUsagePercent(virtualUsage);
                  const virtualEmpty = virtualUsage.total === null || virtualUsage.used === null;
                  const physicalEmpty = physicalUsage.total === null || physicalUsage.used === null;
                  return (
                    <div className="agent-vm-resource-row" data-agent-vm-resource={key} key={key}>
                      <span className="runtime-metric-label">{label}</span>
                      <span
                        className="agent-vm-resource-cell"
                        role="img"
                        aria-label={agentVmResourceAriaLabel(
                          key,
                          "virtual",
                          virtualUsage,
                          virtualUnit,
                          virtualUnitLabel
                        )}
                      >
                        <span data-agent-vm-resource-value="virtual">
                          {formatAgentVmResource(virtualUsage, virtualUnit)}
                        </span>
                        <span
                          className="agent-vm-resource-unit"
                          data-agent-vm-resource-unit="virtual"
                          hidden={virtualEmpty}
                        >
                          {virtualUnitLabel}
                        </span>
                      </span>
                      <span
                        className="agent-vm-resource-cell"
                        role="img"
                        aria-label={agentVmResourceAriaLabel(
                          key,
                          "physical",
                          physicalUsage,
                          physicalUnit,
                          physicalUnitLabel
                        )}
                      >
                        <span data-agent-vm-resource-value="physical">
                          {formatAgentVmResource(physicalUsage, physicalUnit)}
                        </span>
                        <span
                          className="agent-vm-resource-unit"
                          data-agent-vm-resource-unit="physical"
                          hidden={physicalEmpty}
                        >
                          {physicalUnitLabel}
                        </span>
                      </span>
                      <span className="agent-vm-usage" aria-hidden="true">
                        <span
                          className="agent-vm-usage-fill"
                          data-agent-vm-usage-fill=""
                          style={cssStyle(`--agent-vm-usage:${percent ?? 0}%`)}
                        />
                      </span>
                    </div>
                  );
                }
              )}
              {(
                [
                  ["swap", "Swap", metrics.resources.swap],
                  ["disk", "Disk", metrics.resources.disk],
                ] as const
              ).map(([key, label, usage]) => {
                const percent = agentVmUsagePercent(usage);
                const empty = usage.total === null || usage.used === null;
                return (
                  <div
                    className="agent-vm-resource-row agent-vm-resource-row--wide"
                    data-agent-vm-resource={key}
                    key={key}
                  >
                    <span className="runtime-metric-label">{label}</span>
                    <span
                      className="agent-vm-resource-cell agent-vm-resource-cell--wide"
                      role="img"
                      aria-label={agentVmResourceAriaLabel(key, "used", usage, "bytes", "GiB")}
                    >
                      <span data-agent-vm-resource-value="used">
                        {formatAgentVmResource(usage, "bytes")}
                      </span>
                      <span
                        className="agent-vm-resource-unit"
                        data-agent-vm-resource-unit="used"
                        hidden={empty}
                      >
                        GiB
                      </span>
                    </span>
                    <span className="agent-vm-usage" aria-hidden="true">
                      <span
                        className="agent-vm-usage-fill"
                        data-agent-vm-usage-fill=""
                        style={cssStyle(`--agent-vm-usage:${percent ?? 0}%`)}
                      />
                    </span>
                  </div>
                );
              })}
            </div>
            <AgentVmPressureChart points={metrics.pressure24h} detailUrl={detailUrl} />
            <div className="agent-vm-footer">
              <span>
                Active sessions{" "}
                <strong data-agent-vm-sessions-value="">
                  {metrics.activeSessions === null
                    ? "No data"
                    : metrics.activeSessions.toLocaleString("en-US")}
                </strong>
              </span>
              <span>
                Observed{" "}
                {metrics.observedAt ? (
                  <time
                    data-agent-vm-observed-value=""
                    dateTime={metrics.observedAt}
                    title={formatAgentVmObservationAbsolute(metrics.observedAt)}
                    suppressHydrationWarning
                  >
                    {formatAgentVmObservationAge(metrics.observedAt)}
                  </time>
                ) : (
                  <strong data-agent-vm-observed-value="">No data</strong>
                )}
              </span>
            </div>
          </>
        )}

        {metrics.kind === "token-ne" && (
          <>
            <a
              href={detailUrl || undefined}
              tabIndex={-1}
              className="runtime-metric-grid runtime-metric-grid--token-ne runtime-panel-link"
            >
              <div
                className="runtime-metric runtime-metric--accent"
                data-runtime-stat-key="tokensPerMinute"
              >
                <span className="runtime-metric-label">实时 Token/分钟</span>
                <RuntimeMetricValue value={metrics.tokensPerMinute.value} />
                <RuntimeSparkline label="实时 Token/分钟" stat={metrics.tokensPerMinute} />
              </div>
              <div className="runtime-metric" data-runtime-stat-key="parallelCalls">
                <span className="runtime-metric-label">并行调用数</span>
                <RuntimeMetricValue value={metrics.parallelCalls.value} />
                <RuntimeSparkline
                  label="并行调用数"
                  stat={metrics.parallelCalls}
                  tone="secondary"
                />
              </div>
              <div className="runtime-metric" data-runtime-stat-key="todayTokens">
                <span className="runtime-metric-label">今日 Token 消耗量</span>
                <RuntimeMetricValue
                  value={metrics.todayTokens.value}
                  className="runtime-metric-value--compact"
                />
                <RuntimeSparkline
                  label="今日 Token 消耗量"
                  stat={metrics.todayTokens}
                  placement="right"
                />
              </div>
            </a>
            <RuntimeCellGrid
              points={metrics.tokenActivity90d}
              label="最近 90 天 Token 消耗量活动图"
              kind="tokens"
              navigationUrl={detailUrl}
            />
          </>
        )}

        {metrics.kind === "tavily-hikari" && (
          <>
            <a
              href={detailUrl || undefined}
              tabIndex={-1}
              className="runtime-metric-grid runtime-metric-grid--hikari runtime-panel-link"
            >
              <div
                className="runtime-metric runtime-metric--accent"
                data-runtime-stat-key="todayRequests"
              >
                <span className="runtime-metric-label">今日请求次数</span>
                <RuntimeMetricValue value={metrics.todayRequests.value} />
                <RuntimeSparkline label="今日请求次数" stat={metrics.todayRequests} />
              </div>
              <div className="runtime-metric" data-runtime-stat-key="todayCredits">
                <span className="runtime-metric-label">今日积分消耗量</span>
                <RuntimeMetricValue value={metrics.todayCredits.value} />
                <RuntimeSparkline
                  label="今日积分消耗量"
                  stat={metrics.todayCredits}
                  tone="secondary"
                />
              </div>
              <div className="runtime-metric" data-runtime-stat-key="monthCredits">
                <span className="runtime-metric-label">本月积分消耗量</span>
                <RuntimeMetricValue
                  value={metrics.monthCredits.value}
                  className="runtime-metric-value--hikari-lower"
                />
                <RuntimeSparkline
                  label="本月积分消耗量"
                  stat={metrics.monthCredits}
                  tone="secondary"
                  variant="bars"
                />
              </div>
              <div
                className="runtime-metric runtime-metric--quiet"
                data-runtime-stat-key="totalCredits"
              >
                <span className="runtime-metric-label">积分总量</span>
                <RuntimeMetricValue
                  value={metrics.totalCredits.value}
                  className="runtime-metric-value--hikari-lower"
                />
                <RuntimeSparkline
                  label="积分总量"
                  stat={metrics.totalCredits}
                  tone="secondary"
                  variant="bars"
                />
              </div>
            </a>
            <RuntimeCellGrid
              points={metrics.requestActivity90d}
              label="最近 90 天每日请求数活动图"
              kind="requests"
              navigationUrl={detailUrl}
            />
          </>
        )}

        {metrics.kind === "octo-rill" && (
          <>
            <a
              href={detailUrl || undefined}
              tabIndex={-1}
              className="runtime-metric-grid runtime-metric-grid--octo runtime-panel-link"
            >
              <div
                className="runtime-metric runtime-metric--accent"
                data-runtime-stat-key="deduplicatedRepositories"
              >
                <span className="runtime-metric-label">去重仓库数</span>
                <RuntimeMetricValue value={metrics.deduplicatedRepositories.value} />
                <RuntimeSparkline label="去重仓库数" stat={metrics.deduplicatedRepositories} />
              </div>
              <div className="runtime-metric" data-runtime-stat-key="pressure">
                <span className="runtime-metric-label">压力值</span>
                <RuntimeMetricValue value={metrics.pressure.value} format="fixed-2" />
                <RuntimeSparkline label="压力值" stat={metrics.pressure} tone="warm" />
              </div>
            </a>
            <RuntimeCellGrid
              kind="freshness"
              label="仓库刷新新鲜度热点图"
              freshness={Array.from(metrics.freshness)}
              navigationUrl={detailUrl}
            />
          </>
        )}
      </div>
    </div>
  );
}
