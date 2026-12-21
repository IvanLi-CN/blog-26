# Style Playbook 旧标签迁移映射（草案）

> 状态：待主人确认后用于源库内容迁移。目标是把旧 Playbook 的扁平项目标签转成博客多级标签，使祖先路径能合并；`/` 只表示层级，项目实践标签只进标签详情，不单独进入公开索引。
> 规则：优先复用现有博客路径；没有现成叶子时在已有父级下新增叶子；不引入别名、大小写折叠或显示名。`shadcn/ui` 因名称自带斜杠，改为官方 GitHub 组织名 `shadcn-ui`。

## 项目实践标签

| 旧标签 | 项目数 | 目标路径 | 说明 |
| --- | --- | --- | --- |
| Embedded Rust | 25 | `Develop/Rust/Embedded` | 归入 Rust，同时保留 embedded 语义 |
| Async embedded | 19 | `Develop/Embedded/Async` | 嵌入式运行时 |
| Release failure notification | 16 | `DevOps/Release/FailureNotification` | 发布失败通知 |
| React app | 15 | `Develop/React` | 复用现有 React 叶子 |
| Quality gates | 14 | `DevOps/QualityGates` | 质量门禁 |
| Storybook component QA | 13 | `Develop/Test/Storybook` | 组件 QA |
| embedded-hal driver | 13 | `Develop/Embedded/HAL` | HAL 驱动 |
| Rust web service | 12 | `Develop/Rust/WebService` | Rust 服务 |
| TypeScript web | 12 | `Develop/TypeScript` | 复用现有 TypeScript 叶子 |
| Dockerized dev | 11 | `Develop/Docker` | 复用现有 Docker 叶子 |
| I2C | 11 | `Develop/Embedded/I2C` | 总线协议 |
| PR label release | 11 | `DevOps/Release/PRLabel` | PR 标签发布 |
| Playwright e2e | 10 | `Develop/Test/Playwright` | E2E 测试 |
| GitHub Actions scheduling | 8 | `DevOps/GitHub/ActionsScheduling` | CI 调度 |
| Worktree bootstrap | 8 | `Develop/Git/Worktree` | 仓库工作区 |
| Device mono-repo | 7 | `Develop/Architecture/DeviceMonoRepo` | 设备单仓 |
| ESP32 firmware | 7 | `Develop/Embedded/ESP32` | ESP32 固件 |
| MCU flashing integration | 7 | `Develop/Embedded/Flashing` | 刷机集成 |
| Ops tool | 7 | `Ops/Tool` | 运维工具 |
| SQLite | 7 | `Develop/SQLite` | 新增叶子 |
| Service ports | 7 | `Ops/ServicePorts` | 服务端口 |
| Manual version release delivery | 6 | `DevOps/Release/Manual` | 手工发布 |
| Progressive web app | 6 | `Web/PWA` | 渐进式 Web 应用 |
| STM32 firmware | 6 | `Develop/Embedded/STM32` | STM32 固件 |
| Display driver | 5 | `Develop/Embedded/Display` | 显示驱动 |
| Embedded admin UI | 5 | `Develop/Embedded/AdminUI` | 嵌入式管理界面 |
| USB PD | 5 | `Hardware/USB/USBPD` | USB 供电协议 |
| shadcn/ui | 5 | `Develop/React/shadcn-ui` | 官方名为 `shadcn/ui`，标签改为 `shadcn-ui` |
| Project docs site | 4 | `Develop/Docs/Site` | 项目文档站 |
| Storybook accessibility | 4 | `Develop/Test/StorybookAccessibility` | Storybook 可访问性 |
| UI version display | 4 | `Develop/FE/UIVersion` | UI 版本展示 |
| Web demo | 4 | `Develop/FE/WebDemo` | Web Demo |
| Developer utility | 3 | `Develop/Tools/DeveloperUtility` | 开发者工具 |
| EdgeOne Makers static-site deploy | 3 | `DevOps/Edgeone/StaticSite` | EdgeOne 静态发布 |
| Embedded device control plane | 3 | `Develop/Embedded/DeviceControlPlane` | 设备控制面 |
| MCP server | 3 | `Develop/MCP` | MCP 服务 |
| README content contract | 3 | `Develop/Docs/README` | README 契约 |
| System design docs | 3 | `Develop/Docs/SystemDesign` | 系统设计文档 |
| Application icon | 2 | `Design/Icon/Application` | 应用图标 |
| Astro site | 2 | `Develop/Astro` | Astro 站点 |
| Battery management | 2 | `Hardware/Battery/Management` | 电池管理 |
| C firmware | 2 | `Develop/Embedded/C` | C 固件 |
| DC fan speed control | 2 | `Develop/Embedded/FanControl` | 风扇控制 |
| Embedded USB control plane | 2 | `Develop/Embedded/USBControlPlane` | USB 控制面 |
| Native macOS visual evidence | 2 | `Software/MacOS/VisualEvidence` | 原生 macOS 证据 |
| Power management IC | 2 | `Hardware/Chip/Power` | 电源芯片 |
| Rust application | 2 | `Develop/Rust/Application` | Rust 应用 |
| macOS app | 2 | `Software/MacOS` | 复用现有 macOS 叶子 |
| Browser automation | 1 | `Develop/Tools/BrowserAutomation` | 浏览器自动化 |
| Config-driven ops | 1 | `Ops/ConfigDriven` | 配置驱动运维 |
| Distributed system | 1 | `Develop/Architecture/Distributed` | 分布式系统 |
| Floating UI tooltip | 1 | `Develop/React/FloatingUI` | React 浮层 |
| GitHub reusable workflow | 1 | `DevOps/GitHub/ReusableWorkflow` | 可复用 workflow |
| Markdown style | 1 | `Develop/Docs/MarkdownStyle` | Markdown 规范 |
| Monitoring dashboard | 1 | `Ops/Monitoring` | 监控面板 |
| PCB assets | 1 | `Hardware/PCB/Assets` | PCB 资产 |
| Responsive web UI | 1 | `Develop/FE/Responsive` | 响应式 UI |
| Rust crate release | 1 | `Develop/Rust/CrateRelease` | crate 发布 |
| Rust source quality | 1 | `Develop/Rust/SourceQuality` | Rust 源码质量 |
| Rust workspace | 1 | `Develop/Rust/Workspace` | Rust workspace |
| SemVer change governance | 1 | `DevOps/Release/SemVer` | SemVer 治理 |
| Tauri desktop app | 1 | `Develop/Desktop/Tauri` | Tauri 桌面应用 |
| browser userscript | 1 | `Develop/Tools/Userscript` | 浏览器脚本 |
| macOS Launch Services window handoff | 1 | `Software/MacOS/LaunchServices` | macOS 窗口交接 |
| touch controller | 1 | `Develop/Embedded/Touch` | 触摸控制器 |

## Topic 分类

| 旧分类 | Topic 数 | 目标路径 | 说明 |
| --- | --- | --- | --- |
| 工具 | 29 | `Develop/Tools` | 复用现有工具父级 |
| 前端 | 23 | `Develop/FE` | 前端父级 |
| 硬件 | 18 | `Hardware` | 硬件父级 |
| 运维 | 15 | `Ops` | 运维父级 |
| 服务 | 10 | `Develop/BE` | 服务父级 |
| 交付 | 6 | `DevOps` | 交付父级 |
| GitHub Actions | 2 | `DevOps/GitHub/Actions` | CI 分类 |
| GitHub OIDC | 2 | `DevOps/GitHub/OIDC` | OIDC 分类 |
| package | 2 | `Develop/Package` | 包管理 |
| 文档 | 2 | `Develop/Docs` | 文档 |
| Develop/Node | 1 | `Develop/Node` | 保持现有层级 |
| Develop/Rust/Cargo | 1 | `Develop/Rust/Cargo` | 保持现有层级 |
| Rust | 1 | `Develop/Rust` | 复用现有 Rust 父级 |
| TypeScript | 1 | `Develop/TypeScript` | 复用现有 TypeScript 父级 |
| crates.io | 1 | `Develop/Package/crates.io` | Rust 包生态 |
| macOS | 1 | `Software/MacOS` | 复用现有 macOS 叶子 |
| npm | 1 | `Develop/Package/npm` | Node 包生态 |
| 客户端 | 1 | `Develop/Client` | 客户端父级 |
| 桌面 | 1 | `Develop/Desktop` | 桌面父级 |
| 治理 | 1 | `Ops/Governance` | 治理 |
| 设计 | 1 | `Design` | 设计父级 |

## 待确认项

- `Hardware` 与 `Develop/Embedded` 的边界：固件、Battery management、Display driver、DC fan speed control、USB PD、Power management IC、touch controller、PCB assets 目前按“软件模式进 Develop，物理/芯片进 Hardware”拆分。
- `Ops/Tool` 与 `Develop/Tools`：运维工具归 Ops，开发工具归 Develop。
- `Develop/FE`、`前端/React`、`Develop/React` 仍有历史重叠；本映射先使用 `Develop/React` 与 `Develop/FE`，不在此次迁移博客旧标签。
- `SQLite`、`Astro`、`MCP` 使用新叶子，是否要归到其他父级需要确认。
- `System design docs`、`README content contract`、`Markdown style` 统一归入 `Develop/Docs`，是否保留更细的叶子由内容侧决定。