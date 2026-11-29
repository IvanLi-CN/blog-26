/**
 * 为文章生成 URL 路径（客户端版本 - 不访问数据库）
 *
 * Memo 不在此处生成 URL：Memo 的地址只来自内容库的 `posts.slug`（ADR 0046）。
 *
 * @param frontmatter 文章的 frontmatter 数据
 * @param filePath 可选的文件路径，用于备用生成
 * @returns string URL 路径 (如: "/posts/my-article-slug")
 */
export function generatePostUrl(frontmatter: Record<string, unknown>, filePath?: string): string {
  try {
    // 处理 null/undefined frontmatter
    const fm = frontmatter || {};

    // 如果 frontmatter 中有 slug，直接使用
    if (fm.slug) {
      return `/posts/${fm.slug}`;
    }

    // 如果都找不到，返回一个基于标题或文件名的默认URL
    const title =
      (fm.title as string) || filePath?.split("/").pop()?.replace(/\.md$/, "") || "untitled";
    const defaultSlug = title
      .toLowerCase()
      .replace(/[^\w\s-]/g, "")
      .replace(/\s+/g, "-");

    return `/posts/${defaultSlug}`;
  } catch {
    // 错误情况下返回基于标题的默认URL
    return "/posts/untitled";
  }
}

/**
 * 生成文章 URL。
 *
 * @param contentType 内容类型；Memo 的 URL 必须由 `posts.slug` 提供，不接受此入口
 * @param frontmatter 文章 frontmatter
 * @param filePath 可选文件路径
 */
export function generateContentUrl(
  contentType: "post",
  frontmatter: Record<string, unknown>,
  filePath?: string
): string {
  if (contentType !== "post") {
    throw new Error(
      "Memo URLs must come from the content library slug, not a file path (ADR 0046)."
    );
  }
  return generatePostUrl(frontmatter, filePath);
}
