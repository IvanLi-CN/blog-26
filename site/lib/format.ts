export function formatAbsoluteDate(input: string | number | Date | null | undefined) {
  if (!input) return "未知时间";
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export function formatDateTime(input: string | number | Date | null | undefined) {
  if (!input) return "未知时间";
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function formatTagCounts(summary: {
  postCount: number;
  memoCount: number;
  projectCount: number;
  topicCount: number;
  playbookProjectCount: number;
}) {
  const parts = [
    summary.postCount > 0 ? `${summary.postCount} 篇文章` : null,
    summary.memoCount > 0 ? `${summary.memoCount} 条闪念` : null,
    summary.topicCount > 0 ? `${summary.topicCount} 个主题` : null,
    summary.playbookProjectCount > 0 ? `${summary.playbookProjectCount} 个项目实践` : null,
    summary.projectCount > 0 ? `${summary.projectCount} 个项目` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : "暂无公开内容";
}
