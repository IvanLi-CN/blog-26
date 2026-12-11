/**
 * Section ids for the dedicated handwritten bodies. The shared renderer keeps
 * its ids in the content objects; these two pages keep them here so the content
 * contract test can cover every handwritten project, not only the shared map.
 */
export const agentVmSectionIds = {
  workspace: "一台按租约交付的-linux-工作区",
  lease: "租约是一等公民",
  request: "一条请求怎么走",
  evidence: "先证据后动作",
  boundary: "不接管宿主机",
} as const;

export const tokenNeSectionIds = {
  metering: "放在-llm-网关层的用量计量",
  gateway: "网关是计量的唯一事实入口",
  request: "一条请求怎么走",
  usage: "从请求到用量",
  boundary: "不保留请求正文",
} as const;
