import { extractTextExcerpt } from "../../src/lib/markdown-utils";
import { GALLERY_BAR_IMAGE, GALLERY_LINE_IMAGE } from "./memo-gallery-images";

export type MemoListWebDemoFixture = {
  title: string | null;
  excerpt: string;
  content: string;
  tags: string[];
};

/**
 * The first Web Demo page is a set of distinct Memo shapes, not prose variants.
 * Keep each entry on a different Markdown/layout case so pagination and detail
 * rendering can be judged against realistic examples.
 */
export const MEMO_LIST_WEB_DEMO_FIXTURES: MemoListWebDemoFixture[] = [
  // Case: public version of an internal release review.
  {
    title: "发布窗口后的复盘",
    excerpt: "上线顺利，但回滚演练和告警阈值各有一个缺口。",
    content: `# 发布窗口后的复盘

这次发布没有中断公开阅读，但有两件事不能只靠运气。

## 发生了什么

- 发布前检查表覆盖了构建、静态产物和关键路径
- 回滚演练只做了文档确认，没有真正执行
- 告警阈值沿用上一次发布，没有按当晚流量重新计算

## 后续

把回滚演练放到发布前，并把告警阈值写进同一张检查表。`,
    tags: ["发布", "复盘"],
  },
  // Case: one-line thought with a title and no body sections.
  {
    title: "周一的一句话",
    excerpt: "把搜索索引重建完了，查询恢复到 30ms。",
    content: "把搜索索引重建完了，查询恢复到 30ms。今天只做这一件事。",
    tags: ["日志"],
  },
  // Case: titleless memo; card and detail must omit the heading.
  {
    title: null,
    excerpt: "标题不是必需的；有些闪念只需要一段话。",
    content: "标题不是必需的。有些闪念只需要一段话，卡片直接展示摘要，详情页也不再补一个假标题。",
    tags: ["Memo", "随手记"],
  },
  // Case: GFM task list.
  {
    title: "本周待办",
    excerpt: "发布前检查清单：三件未完成，一件已完成。",
    content: `- [x] 更新版本号
- [ ] 检查 RSS 条目
- [ ] 清理旧的构建缓存
- [ ] 给新文章补封面

完成后再跑一次发布前检查。`,
    tags: ["待办", "发布"],
  },
  // Case: ordered steps.
  {
    title: "发布前检查步骤",
    excerpt: "按顺序跑测试、构建、部署和回滚演练。",
    content: `1. 运行完整测试
2. 构建 Web Demo 静态产物
3. 部署到预发环境
4. 执行一次回滚演练
5. 检查错误日志和缓存命中

顺序不要调换，第 4 步依赖第 3 步的产物。`,
    tags: ["发布", "流程"],
  },
  // Case: code-only note.
  {
    title: "Nginx 静态缓存片段",
    excerpt: "带哈希的资源长缓存，HTML 不缓存。",
    content: `~~~nginx
location ~* \\.(css|js|woff2|png|svg)$ {
  add_header Cache-Control "public, max-age=31536000, immutable";
}

location / {
  add_header Cache-Control "no-cache";
}
~~~`,
    tags: ["Nginx", "缓存"],
  },
  // Case: long single-line code block.
  {
    title: "公开 Memo 查询",
    excerpt: "按公开状态和创建时间分页读取，游标取上一页最后一条。",
    content: `~~~sql
select id, slug, title, excerpt, content, created_at, updated_at, publish_date, public, draft, tags, author, metadata from memos where public = 1 and draft = 0 order by created_at desc limit 40;
~~~

这个查询用于公开列表的第一页。下一页用上一页最后一条的创建时间和 id 作为游标，避免 offset 在并发写入时跳条。`,
    tags: ["SQL", "分页"],
  },
  // Case: blockquote reading note.
  {
    title: "读 DDIA：可维护性",
    excerpt: "可运维、简单、可演化，三个词比“高性能”更难做到。",
    content: `> 软件的大部分成本不在初始开发，而在持续维护。

## 记下的三点

- 可运维性：让日常操作可预测
- 简单性：减少意外状态，而不是减少代码行数
- 可演化性：给未来变化留接口

对博客项目来说，最贵的是内容同步和历史数据兼容。`,
    tags: ["阅读", "架构"],
  },
  // Case: Markdown table.
  {
    title: "同步任务状态",
    excerpt: "今天三次同步的结果和耗时。",
    content: `| 任务 | 状态 | 耗时 |
| --- | --- | --- |
| 文章同步 | 成功 | 1.2s |
| Memo 同步 | 成功 | 0.8s |
| 评论回填 | 部分失败 | 4.6s |

评论回填失败的那一条是历史孤儿记录，已在下一轮清理。`,
    tags: ["运维", "同步"],
  },
  // Case: meaningful image plus caption.
  {
    title: "本周响应时间",
    excerpt: "p95 从 420ms 降到 280ms，主要来自缓存命中率提升。",
    content: `![本周 p95 响应时间](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0ODAiIGhlaWdodD0iMjcwIiB2aWV3Qm94PSIwIDAgNDgwIDI3MCI+PHJlY3Qgd2lkdGg9IjQ4MCIgaGVpZ2h0PSIyNzAiIHJ4PSIxOCIgZmlsbD0iI2VlZjVmMCIvPjxwYXRoIGQ9Ik02MCAyMjBINDQwTTYwIDIyMFY0MCIgc3Ryb2tlPSIjOWJiNWE1IiBzdHJva2Utd2lkdGg9IjIiLz48cGF0aCBkPSJNNjAgMjEwSDQ0ME02MCAxNjBINDQwTTYwIDExMEg0NDBNNjAgNjBINDQwIiBzdHJva2U9IiNkN2U0ZGIiIHN0cm9rZS13aWR0aD0iMSIvPjxwYXRoIGQ9Ik04MCA5NSBMMTYwIDEyMCBMMjQwIDE4NSBMMzIwIDEzMCBMNDAwIDE2NSIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjNGU3ZTYwIiBzdHJva2Utd2lkdGg9IjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCIvPjxnIGZpbGw9IiM0ZTdlNjAiPjxjaXJjbGUgY3g9IjgwIiBjeT0iOTUiIHI9IjUiLz48Y2lyY2xlIGN4PSIxNjAiIGN5PSIxMjAiIHI9IjUiLz48Y2lyY2xlIGN4PSIyNDAiIGN5PSIxODUiIHI9IjUiLz48Y2lyY2xlIGN4PSIzMjAiIGN5PSIxMzAiIHI9IjUiLz48Y2lyY2xlIGN4PSI0MDAiIGN5PSIxNjUiIHI9IjUiLz48L2c+PGcgZm9udC1mYW1pbHk9IkFyaWFsIiBmb250LXNpemU9IjEzIiBmaWxsPSIjNWI3MjY0Ij48dGV4dCB4PSI3MiIgeT0iMjQyIj7lkajkuIA8L3RleHQ+PHRleHQgeD0iMTUyIiB5PSIyNDIiPuWRqOS6jDwvdGV4dD48dGV4dCB4PSIyMzIiIHk9IjI0MiI+5ZGo5LiJPC90ZXh0Pjx0ZXh0IHg9IjMxMiIgeT0iMjQyIj7lkajlm5s8L3RleHQ+PHRleHQgeD0iMzkyIiB5PSIyNDIiPuWRqOS6lDwvdGV4dD48dGV4dCB4PSIyMCIgeT0iMTAwIj40MjA8L3RleHQ+PHRleHQgeD0iMjAiIHk9IjE3MCI+MjgwPC90ZXh0PjwvZz48dGV4dCB4PSIyNDAiIHk9IjMyIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmb250LWZhbWlseT0iQXJpYWwiIGZvbnQtc2l6ZT0iMTYiIGZpbGw9IiMyNDM1MmQiPnA5NSBsYXRlbmN5IChtcyk8L3RleHQ+PC9zdmc+)

横轴是周一到周五，纵轴是 p95 毫秒。周三缓存策略调整后曲线下降；周四的尖峰来自一次内容全量重建。`,
    tags: ["性能", "监控"],
  },
  // Case: link-only memo.
  {
    title: "Rust 异步取消",
    excerpt: "异步代码在 await 点被取消时，如何避免半完成状态。",
    content: "https://rust-lang.github.io/async-book/03_async_await/01_chapter.html",
    tags: ["收藏", "Rust"],
  },
  // Case: Agent-contributed summary with cited sources.
  {
    title: "Agent 汇总：发布复盘",
    excerpt: "从发布记录、检查步骤和复盘三条记录里合并出行动项。",
    content: `> 本记录由 Agent 汇总，保留来源链接供人工复核。

## 行动项

- 把回滚演练放到发布前
- 为告警阈值补一条回归测试
- 把复盘结论链接回发布记录

## 来源

- [发布前检查步骤](/memos/memo-web-demo-0005/)
- [发布窗口后的复盘](/memos/memo-web-demo-0001/)
- [SQLite busy 排查](/memos/memo-web-demo-0018/)`,
    tags: ["Agent", "发布", "引用"],
  },
  // Case: inline and display math.
  {
    title: "复杂度的直觉",
    excerpt: "归并排序的时间下界，以及一个简单的递归式。",
    content: `归并排序的时间下界是 $O(n \\log n)$，额外空间是 $O(n)$。

$$
T(n) = 2T(n/2) + O(n)
$$

公式块要能正常滚动，不要撑破详情卡片。`,
    tags: ["算法", "数学"],
  },
  // Case: nested lists with sections.
  {
    title: "内容同步的分段",
    excerpt: "先同步内容，再回填评论，最后刷新公开快照。",
    content: `## 同步

- 读取内容库
  - 文章
  - Memo
  - 剪藏
- 计算变更
  - 新增
  - 修改
  - 删除

## 回填

1. 评论与反应
2. 标签索引
3. 公开快照

顺序不能反，公开快照依赖前两步完成。`,
    tags: ["同步", "流程"],
  },
  // Case: long text with multiple paragraphs.
  {
    title: "关于时间管理",
    excerpt: "三段时间、两件要事，以及一个不再维护的清单。",
    content: `上午处理需要连续注意力的写作和调试，下午留给会议、回复和同步，晚上只做低认知负担的整理。

真正重要的是每天只保留两件必须完成的事。清单可以很长，但“今天必须完成”只能有两个。

以前我给每个小时都排了任务，结果每天都在补昨天的账。现在把任务分成“今天”“本周”“以后”，每周只清理一次“以后”。`,
    tags: ["生活", "习惯"],
  },
  // Case: many tags on a short memo.
  {
    title: "这周反复用到的三样东西",
    excerpt: "rg 的组合搜索、SQLite 的 explain 和一张手写的发布检查表。",
    content: `这周最常打开的三样东西：

- rg --files-with-matches 找引用
- explain query plan 看索引
- 一张纸质的发布检查表

工具不复杂，关键是每次都在同一个位置。`,
    tags: ["工具", "效率", "阅读", "SQLite", "命令行", "写作"],
  },
  // Case: inline code and fenced code together.
  {
    title: "TypeScript satisfies",
    excerpt: "保留字面量类型，同时校验结构。",
    content: `satisfies 适合“既要校验，又要保留窄类型”的场景。

~~~ts
const routes = {
  memos: "/memos",
  posts: "/posts",
} satisfies Record<string, string>;

type RouteName = keyof typeof routes;
~~~

如果改用类型注解，routes 的键会退化成 string，后面就没法做穷举检查。`,
    tags: ["TypeScript", "笔记"],
  },
  // Case: heading hierarchy h2/h3 with code and conclusion.
  {
    title: "SQLite busy 排查",
    excerpt: "长读事务和写事务抢锁，缩短读事务后恢复。",
    content: `## 现场

写入高峰时连续报 database is locked，但 CPU 和磁盘都不忙。

### 线索

- 写入端使用 WAL
- 读事务在流式响应里持有超过 5 秒

~~~ts
const rows = db.prepare("select * from memos").all();
// 忘了在 finally 里 close
~~~

### 结论

长读事务和写事务抢同一把锁。把读事务缩短到单次查询，异常消失。`,
    tags: ["调试", "SQLite"],
  },
  // Case: mixed quote, link, list, and code.
  {
    title: "AI 摘要的边界",
    excerpt: "摘要可以帮助扫读，但不能替代原文里的限制条件。",
    content: `> 摘要不是结论，它只是进入原文的入口。

## 使用边界

- 保留原文链接
- 标注生成时间和模型
- 失败时不要伪造摘要

~~~ts
const summary = await summarize(article, { maxTokens: 240 });
~~~

相关讨论：[检索增强生成的失败模式](https://arxiv.org/abs/2005.11401)。`,
    tags: ["AI", "阅读"],
  },
  // Case: personal short list with a different voice.
  {
    title: "周末早餐：味噌汤",
    excerpt: "昆布高汤、白味噌和嫩豆腐，最后放一点葱花。",
    content: `先把昆布泡二十分钟，小火加热到快沸时取出。

- 白味噌用汤化开，不要直接下锅
- 嫩豆腐最后两分钟放
- 关火后再加葱花

味噌不要久煮，香气会散。`,
    tags: ["生活", "厨房"],
  },
  // Case: heading hierarchy and inline formatting.
  {
    title: "排版评审：三处需要收口",
    excerpt: "标题层级、行内强调和过时间距，这次只动这三处。",
    content: `## 结论

这次只收三处：**标题层级**、*行内强调*、~~过时间距~~。正文继续用 <mark>16 / 1.75</mark>。

### 层级

#### 四级标题负责分组

##### 五级标题负责细节

###### 六级标题只在必要处出现

### 行内

- **粗体**、*斜体*、***粗斜体***
- ~~旧间距~~ 已经废弃
- 行内代码 \`memo-prose\`
- 快捷键 <kbd>Ctrl</kbd> + <kbd>K</kbd>
- 水 H<sub>2</sub>O，面积 m<sup>2</sup>

---

标题负责结构，强调只负责提示。两者都不应该替代正文。`,
    tags: ["排版", "设计"],
  },
  // Case: GFM footnotes, reference links, and an autolink.
  {
    title: "读《设计的生态位》",
    excerpt: "入口要少，路径要短；失败要能回到原位置。",
    content: `> 好的界面不是把所有能力都摆出来，而是让下一步自然出现。[^1]

## 笔记

- 入口要少，但路径要短
- 复杂操作留给编辑器，不留给阅读页
- 失败状态要能回到原位置[^2]

[^1]: 书里最像设计原则的一句，但原文更谨慎。
[^2]: 书里讨论的是恢复路径，不是单纯的错误提示。

参考 [设计系统笔记][design]，也可以直接访问 <https://www.nngroup.com/articles/>。
[design]: https://www.nngroup.com/articles/`,
    tags: ["阅读", "设计"],
  },
  // Case: details/summary and a definition list in raw HTML.
  {
    title: "部署清单：可以折叠的部分",
    excerpt: "必做项直接展开，可晚做项收进折叠块。",
    content: `<details open>
<summary>发布前必须确认</summary>
<ul>
<li>静态产物与内容快照来自同一次构建</li>
<li>回滚版本仍可下载</li>
<li>告警阈值按当晚流量重算</li>
</ul>
</details>

<details>
<summary>可以晚一点做</summary>
<p>清理历史孤儿评论、补一条性能基线、更新项目封面。</p>
</details>

## 术语

<dl>
<dt>发布窗口</dt>
<dd>允许切换生产流量的时间段。</dd>
<dt>回滚演练</dt>
<dd>真正执行一次旧版本切换，而不是只确认文档存在。</dd>
</dl>`,
    tags: ["发布", "清单"],
  },
  // Case: two-column image gallery with captions.
  {
    title: "两张图的选择",
    excerpt: "同一组数据，折线看趋势，柱状看差异。",
    content: `同一组数据，折线看趋势，柱状看差异。

<table class="memo-gallery">
<tr>
<td><img src="${GALLERY_LINE_IMAGE}" alt="p95 延迟趋势" /></td>
<td><img src="${GALLERY_BAR_IMAGE}" alt="缓存命中率" /></td>
</tr>
<tr>
<td><p>p95 从 420ms 降到 280ms。</p></td>
<td><p>周三后命中率稳定在 88% 以上。</p></td>
</tr>
</table>

如果只看一个数字，我会选 <mark>缓存命中率</mark>；如果判断策略是否生效，还是看趋势。`,
    tags: ["图表", "性能"],
  },
  // Case: aligned wide table and inline code in cells.
  {
    title: "三种缓存策略对比",
    excerpt: "命中率、失效代价和适用面，一张表看完。",
    content: `| 策略 | 命中率 | 失效代价 | 适用 |
| :--- | :---: | ---: | :--- |
| 页面缓存 | 93% | 低 | 公开列表 |
| 数据缓存 | 87% | 中 | 详情 API |
| 全量快照 | 100% | 高 | 发布回滚 |

失效时使用 \`stale-while-revalidate\`，不要阻塞首屏。

## 一周曲线

| 指标 | 周一 | 周二 | 周三 | 周四 | 周五 | 周六 | 周日 |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| p95 | 420 | 390 | 300 | 280 | 285 | 270 | 260 |
| 命中率 | 78% | 82% | 88% | 91% | 92% | 93% | 94% |`,
    tags: ["性能", "表格"],
  },
  // Case: multiple code languages and a folding block.
  {
    title: "一次 API 迁移的片段",
    excerpt: "从 HTTP 契约到迁移脚本，四种语言的同一件事。",
    content: `先固定契约，再改实现。

~~~http
GET /api/public/memos?cursor=1180&limit=20
Accept: application/json
~~~

~~~json
{
  "memos": [],
  "nextCursor": "1200",
  "hasMore": true
}
~~~

~~~ts
type Page = {
  memos: Memo[];
  nextCursor: string | null;
};
~~~

~~~css
.memo-card {
  content-visibility: auto;
  contain-intrinsic-size: 12rem;
}
~~~

~~~bash
bun test tests/lib/memo-list-web-demo.test.ts
~~~

~~~ts
export function createMemoStream(input: StreamInput) {
  const state = {
    cursor: input.initialCursor,
    loading: false,
    done: false,
  };

  async function load(direction: "newer" | "older") {
    if (state.loading || state.done) return;
    state.loading = true;
    try {
      const page = await input.fetchPage(state.cursor, direction);
      if (page.memos.length === 0) {
        state.done = true;
        return;
      }
      input.append(page.memos, direction);
      state.cursor = page.nextCursor;
      if (!page.hasMore) state.done = true;
    } finally {
      state.loading = false;
    }
  }

  return {
    loadNewer: () => load("newer"),
    loadOlder: () => load("older"),
    get cursor() {
      return state.cursor;
    },
    get loading() {
      return state.loading;
    },
  };
}
~~~`,
    tags: ["代码", "迁移"],
  },
  // Case: nested blockquote, code in quote, reference link.
  {
    title: "关于引用的一页",
    excerpt: "引用不是装饰，它应该把结论和来源放在同一页。",
    content: `> 引用不是装饰，它应该把结论和来源放在同一页。
>
> > 嵌套引用用来区分原作者和转述者。
>
> 1. 保留原文链接
> 2. 标注访问日期
>
> ~~~ts
> const source = await readSource();
> ~~~

参考 [原文][source]，也可以直接访问 <https://developer.mozilla.org/en-US/docs/Web/HTML>。
[source]: https://developer.mozilla.org/en-US/docs/Web/HTML`,
    tags: ["引用", "阅读"],
  },
  // Case: nested GFM task tree.
  {
    title: "这周的任务树",
    excerpt: "从收口排版到发布检查，未完成项还挂在树上。",
    content: `- [x] 收口 Memo 阅读尺度
  - [x] 卡片标题 20 / 18 / 16
  - [x] 正文 16 / 1.75
- [ ] 发布前检查
  - [x] 构建
  - [ ] 回滚演练
    - [ ] 旧版本可下载
    - [ ] 切流脚本
- [ ] 把复盘写进 Playbook`,
    tags: ["任务", "发布"],
  },
  // Case: advanced KaTeX alignment, matrix, and cases.
  {
    title: "递推式的两种写法",
    excerpt: "展开式和矩阵式，同一个递推关系的两种视角。",
    content: `同一递推式，展开和矩阵两种写法。

$$
T(n)=2T(n/2)+O(n)
$$

$$
\\begin{aligned}
T(n) &= 2T(n/2)+n \\\\
     &= n \\log n
\\end{aligned}
$$

$$
\\begin{bmatrix}
1 & 0 \\\\
0 & 1
\\end{bmatrix}
\\begin{bmatrix}
a \\\\ b
\\end{bmatrix}
=
\\begin{bmatrix}
a \\\\ b
\\end{bmatrix}
$$

$$
f(n)=\\begin{cases}
n, & n<2 \\\\
f(n-1)+f(n-2), & n\\ge2
\\end{cases}
$$`,
    tags: ["数学", "算法"],
  },
  // Case: short-form page with blockquote lines and a rule.
  {
    title: "一页短句",
    excerpt: "把页面留白，让下一句话自己出现。",
    content: `> 把页面留白，
> 让下一句话自己出现。
>
> 不是所有能力都要
> 在第一屏说完。

---

**慢一点。** *看清再写。*`,
    tags: ["随笔", "排版"],
  },
  // Case: in-page anchors and a table of contents.
  {
    title: "目录：一页迁移笔记",
    excerpt: "为什么要迁移、范围、风险，三段都在这一页。",
    content: `<a id="why"></a>
## 为什么要迁移

旧接口把读取和评论回填绑在同一次请求里，任何一边变慢都会拖住另一边。

<a id="scope"></a>
## 范围

- 公开列表分页
- 详情读取
- 评论回填

<a id="risk"></a>
## 风险

回滚时旧版本必须还能读取新游标。把这一点写进发布检查表。

## 目录

- [为什么要迁移](#user-content-why)
- [范围](#user-content-scope)
- [风险](#user-content-risk)`,
    tags: ["迁移", "导航"],
  },
  // Case: clipping projection keeps a leading target URL, a rule, and a bold
  // summary label; the card excerpt must stay plain text.
  {
    title: "示例剪藏：屏幕共享增强",
    excerpt: extractTextExcerpt(
      `<https://example.com/article>

---

**Agent 摘要**

主旨：示例文章介绍屏幕共享增强工具。

关键观点：提供缩放画面、指针高亮和点击波纹；无需插件，兼容常见会议软件。`,
      180
    ),
    content: `<https://example.com/article>

---

**Agent 摘要**

主旨：示例文章介绍屏幕共享增强工具。

关键观点：提供缩放画面、指针高亮和点击波纹；无需插件，兼容常见会议软件。`,
    tags: ["剪藏", "工具"],
  },
  // Case: clipping with a Markdown link whose label is the URL itself.
  {
    title: null,
    excerpt: extractTextExcerpt(
      `工具入口 [https://example.com/](https://example.com/keys) 备用：<https://api.example.com/> https://docs.example.com/profile`,
      180
    ),
    content: `工具入口 [https://example.com/](https://example.com/keys) 备用：<https://api.example.com/> https://docs.example.com/profile`,
    tags: ["剪藏", "工具"],
  },
];
