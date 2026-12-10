import { fluxPurrModelArtifacts, fluxPurrPdfArtifacts } from "./artifacts";
import type { HandwrittenProjectContent } from "./types";

export const tuckmarkContent: HandwrittenProjectContent = {
  title: "Tuckmark",
  subtitle: "模板、打印，以及“Agent 只能提 proposal”",
  sections: [
    {
      id: "从模板到标签的打印链路",
      title: "从模板到标签的打印链路",
      paragraphs: [
        <>
          Tuckmark 是一个面向标签打印场景的 agent-native
          工作区。它把打印机发现、模板渲染、预览、结构化输入和打印产物放进同一套领域模型，再通过
          CLI、MCP、HTTP 与 Web 提供不同入口。
        </>,
        <>
          模板、批量输入、预览和设备能力在同一工作区中提供给人工操作和自动化流程。它不只解决“打一张标签”，而是把打印这类零碎动作收束成可自动化的控制平面。
        </>,
      ],
      facts: [
        "运行方式 · 本地工作区 + DEVD",
        "主要对象 · 标签模板与库存",
        "关注重点 · 提案与确定性写入",
      ],
    },
    {
      id: "agent-提案devd-落库",
      title: "Agent 提案，DEVD 落库",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["Agent proposal", "确认", "DEVD 事务", "落库"],
        },
      ],
      sticky: {
        title: "Agent 只能提 proposal",
        body: "外部 Agent 可以生成导入提案；模板补全、冲突检查、用户确认和最终库存写入由 DEVD 确定性处理。",
      },
      paragraphs: [
        <>
          模板不只是一个预览字符串。它带有固定的 package
          schema、变量和版本信息，渲染、批量输入、预览和打印都围绕同一份结构化数据工作。模板版本发生冲突时，系统会先要求处理冲突，不把旧模板静默覆盖成自动化流程刚生成的版本。
        </>,
        <>
          这让 Agent 可以生成
          proposal，却不能直接改变用户正在使用的打印工作区。模板补全、确认和最终写入仍然经过 DEVD
          的确定性检查，打印产物也能回到对应模板和输入批次。
        </>,
      ],
      principles: [
        "模板带 package schema、变量和版本",
        "冲突先处理，不静默覆盖旧模板",
        "Agent 只生成 proposal",
        "DEVD 负责模板补全、确认和事务写入",
        "新物料与库存补货分开处理",
      ],
    },
    {
      id: "从模板到标签",
      title: "从模板到标签",
      accents: [
        {
          kind: "annotation",
          position: "afterDiagram",
          content: "Agent 只能提 proposal；确认和事务提交仍由 DEVD 负责。",
        },
      ],
      flow: ["Web / CLI / MCP", "DEVD", "模板与库存", "Detonger BLE", "标签打印机"],
      paragraphs: [
        <>
          Tuckmark 位于工作流和设备适配之间。
          <span className="hand-mono">detonger</span> 作为独立的 Rust 子项目负责通过 BLE/GATT 与
          DeTong / Detonger P2 通信，完成协议编码、预览、扫描和位图打印；Tuckmark
          负责把这些能力接入更高层的模板、库存和运行时边界。
        </>,
        <>
          浏览器直接打印路径在支持 Web Bluetooth 的安全上下文中完成本地渲染、编码和发送；服务 API
          打印路径则由 Web 请求本地运行时服务，再由服务端和 detonger
          控制设备。两条路径共享打印产物语义，运行时依赖分别管理。
        </>,
      ],
    },
    {
      id: "打印路径与归档",
      title: "打印路径与归档",
      paragraphs: [
        <>
          模板、物料和打印记录需要长期可追溯，归档是运行时状态，不删除数据库记录。工作区默认隐藏已归档对象，恢复后可重新参与模板选择或库存流程，并保留版本和关联关系。
        </>,
        <>
          Agent import 的 proposal
          被拒绝、过期或冲突时，系统保留输入和审计上下文；只有确认后的修改进入正式库存。新物料和库存补货被明确分开：前者创建物料、标签绑定和入库调整，后者只写入已有物料的入库调整。
        </>,
      ],
      failures: [
        {
          label: "模板版本冲突",
          body: "先要求处理冲突，不把旧模板静默覆盖。",
        },
        {
          label: "Proposal 被拒绝、过期或冲突",
          body: "保留输入和审计上下文；只有确认后的修改进入正式库存。",
        },
        {
          label: "设备能力不满足",
          body: "打印路径明确表达设备、权限和能力门禁。",
        },
      ],
      redNote: "Agent 提案不等于库存事实 —— 确认和事务提交仍由 DEVD 负责。",
    },
    {
      id: "不替人做最终确认",
      title: "不替人做最终确认",
      paragraphs: [
        <>
          Tuckmark 不解析私有订单文件，不在产品内部托管 LLM，也不让 Agent 直接写库存；设备协议不放进
          Web / CLI / Agent 上层，未确认的批量写入也不会执行。
        </>,
        <>
          代价是浏览器直连与服务 API 两条打印路径需要分别维护运行时依赖；模板
          schema、版本和确认流程也增加了自动化接入成本。安全边界上，Agent 只能生成
          proposal；模板补全、冲突检查、用户确认和最终库存写入由 DEVD 确定性处理。浏览器直连路径需要
          Web Bluetooth 的安全上下文。
        </>,
      ],
      boundary: {
        no: [
          "不解析私有订单文件",
          "不在产品内部托管 LLM",
          "不让 Agent 直接写库存",
          "不把设备协议放进 Web / CLI / Agent 上层",
          "不做未确认的批量写入",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：浏览器直连与服务 API 两条打印路径需要分别维护运行时依赖；模板
            schema、版本和确认流程也增加了自动化接入成本。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：Agent 只能生成 proposal；模板补全、冲突检查、用户确认和最终库存写入由 DEVD
            确定性处理。浏览器直连路径需要 Web Bluetooth 的安全上下文。
          </>
        ),
      },
    },
  ],
};

export const fluxPurrContent: HandwrittenProjectContent = {
  title: "Flux Purr",
  subtitle: "固件、控制台，以及“同一套设备语义”",
  sections: [
    {
      id: "固件与控制台共用一套设备语义",
      title: "固件与控制台共用一套设备语义",
      paragraphs: [
        <>
          Flux Purr 是一个嵌入式设备单仓项目，包含 ESP32-S3 固件、React 控制台、
          <span className="hand-mono">flux-purr</span> CLI 和{" "}
          <span className="hand-mono">flux-purr-devd</span>{" "}
          本地守护进程。项目统一处理设备连接、状态查看、Wi-Fi 配置、固件更新、校准和热控运行。
        </>,
        <>
          项目的重点是统一设备协议和操作路径。设备身份、能力、连接方式、运行状态和错误信息由同一套模型表达，因此
          Web、CLI 和本地守护进程可以使用相同的设备语义。
        </>,
      ],
      facts: [
        "运行方式 · 单仓设备软件",
        "主要对象 · 加热与热控设备",
        "关注重点 · 设备协议与安全门禁",
      ],
    },
    {
      id: "三层设备控制面",
      title: "三层设备控制面",
      accents: [
        {
          kind: "marginNote",
          position: "before",
          content: "同一套设备语义：Web、CLI、devd 和固件都读同一组状态。",
        },
      ],
      sticky: {
        title: "同一套设备语义",
        body: "固件、本地设备层和控制台层共享设备身份、能力、连接方式和运行状态，而不是各自解释一套协议。",
      },
      paragraphs: [
        <>
          系统分为三层：固件层负责温度采样、PID 加热、PD 状态、风扇、前面板和 EEPROM
          配置；本地设备层由 <span className="hand-mono">flux-purr-devd</span> 负责
          USB/串口发现、独占 lease、有限 monitor 事件和 Wi-Fi 配置桥接；控制台层通过 Web
          Serial、devd 或局域网 HTTP 连接设备。
        </>,
        <>
          Web 控制台不直接承担所有本地设备操作。首次 Wi-Fi 配置、固件烧录和配对令牌重置必须使用 USB
          路径；完成配置和配对后，设备才可以通过可信局域网 HTTP 进行日常控制。
        </>,
      ],
      principles: [
        "设备身份、能力和状态使用同一套模型",
        "USB 路径负责首次配置、烧录和配对重置",
        "局域网控制只对已配对设备开放",
        "动作受设备能力与安全条件约束",
        "控制台区分 live、mock、offline、degraded、pending 和 unsupported",
      ],
    },
    {
      id: "一次操作怎么走",
      title: "一次操作怎么走",
      flow: ["Web / CLI", "Web Serial / devd / LAN", "ESP32-S3 固件", "加热 / 风扇 / PD"],
      paragraphs: [
        <>
          <span className="hand-mono">flux-purr-devd</span> 负责 USB/串口发现、独占 lease、有限
          monitor 事件和 Wi-Fi 配置桥接； <span className="hand-mono">flux-purr</span> CLI 通过
          native IPC 使用这些能力。React Web App 则通过 Web Serial、devd 或局域网 HTTP
          连接设备，展示状态并执行允许的操作。
        </>,
        <>
          控制台支持发现设备并显示设备身份、连接方式和能力；查看温度、输入输出状态、PD
          contract、加热和风扇状态；配置 Wi-Fi；执行 VIN ADC、RTD
          温度和加热曲线校准；检查固件产物并执行普通更新或开发者烧录。
        </>,
      ],
    },
    {
      id: "热控校准与固件维护",
      title: "热控、校准与固件维护",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "软件功率限制不替代硬件保护；过温、传感器故障和 PD 未就绪都要先关加热。",
        },
      ],
      paragraphs: [
        <>
          固件使用 RTD 采样和 PID 控制加热输出，并根据 PD contract 判断当前电源条件。PD contract
          未就绪、传感器故障或发生绝对过温时，加热输出保持关闭；控制台仍然可以显示状态和故障原因。
        </>,
        <>
          校准分为采集样本、生成拟合建议、写入生效参数三个阶段。样本和拟合建议不会自动改变设备运行参数，只有写入指定的
          A/B 参数槽位并完成设备确认后，运行时才会使用新参数。普通固件更新使用{" "}
          <span className="hand-mono">.fluxpurr-fw</span> bundle，并通过发布清单中的 SHA-256 校验。
        </>,
      ],
      failures: [
        {
          label: "PD contract 未就绪",
          body: "加热输出保持关闭，控制台继续显示状态和原因。",
        },
        {
          label: "传感器故障或绝对过温",
          body: "加热输出保持关闭；软件功率限制不能替代硬件过流保护。",
        },
        {
          label: "校准条件不满足",
          body: "流程停在诊断状态；样本和拟合建议不会自动生效。",
        },
        {
          label: "固件 bundle 校验失败",
          body: "拒绝更新；开发者 flash 流程默认备份 EEPROM。",
        },
      ],
      redNote: "软件功率限制不替代硬件保护 —— 过温、传感器故障和 PD 未就绪都要先关加热。",
    },
    {
      id: "硬件资料与边界",
      title: "硬件资料与边界",
      paragraphs: [
        <>
          硬件资料按“先看结构，再看电路”的顺序排列。模型预览用于确认外壳和装配件的相对关系；PDF
          资料用于查看板卡布局与原理图。页面只放入已经从仓库硬件目录核对过的文件，原始文件仍可直接下载。
        </>,
        <>
          每次固件操作都要求明确的串口。CLI 不会自动扫描、选择或记忆物理设备；公共 Demo
          只模拟设备状态和控制台交互，不执行真实烧录、凭据写入或配对重置。
        </>,
      ],
      failures: [
        {
          label: "未指定串口",
          body: "拒绝烧录或 monitor；CLI 不自动选择物理设备。",
        },
        {
          label: "Demo 环境",
          body: "只模拟状态和交互，不执行真实烧录、凭据写入或配对重置。",
        },
      ],
      boundary: {
        no: [
          "不自动扫描或记忆物理设备",
          "不把软件功率限制当成硬件过流保护",
          "不把公共 Demo 当成真实设备",
          "不跳过固件发布清单的 SHA-256 校验",
          "不把规划中的硬件能力写成已交付",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：固件、本地设备层和控制台三层需要分别维护；USB
            首次配置、局域网配对和开发者烧录路径也增加了测试矩阵。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：首次 Wi-Fi 配置、固件烧录和配对令牌重置必须走 USB；固件 bundle 必须通过 SHA-256
            校验；设备身份不匹配或运行条件不满足时，流程停在诊断状态。
          </>
        ),
      },
      artifacts: [
        {
          title: "结构模型",
          description:
            "STEP 文件可在页面内旋转查看，也可以下载后在 FreeCAD、Fusion 360 或其他 CAD 工具中继续编辑。",
          items: fluxPurrModelArtifacts,
        },
        {
          title: "PCB 与原理图 PDF",
          description: "这些 PDF 对应仓库中的板卡导出物，适合在焊接、检查和复核电路时使用。",
          items: fluxPurrPdfArtifacts,
        },
      ],
    },
  ],
};

export const isoUsbHubContent: HandwrittenProjectContent = {
  title: "IsolaRail",
  subtitle: "四口、门控，以及“未测量不等于 0V”",
  sections: [
    {
      id: "四口-usb-hub-的端口状态与门控",
      title: "四口 USB Hub 的端口状态与门控",
      paragraphs: [
        <>
          IsolaRail 是当前 V3 硬件基线上的四口 USB Hub 控制平面。ESP32-S3
          负责输入电源资格、四路端口门控、遥测、持久化配置和前面板；CH335F 负责 USB Hub
          数据面，并通过 <span className="hand-mono">PWREN#</span> 与{" "}
          <span className="hand-mono">OVCUR#</span> 把上游状态和过流反馈交给控制面。
        </>,
        <>
          端口、电源、状态和维护动作使用统一的控制语义，供用户界面和本机工具共同使用。它不是把普通
          Hub 加一个网页，而是把每一路端口的放行条件整理成可读的状态模型。
        </>,
      ],
      facts: [
        "运行方式 · 四口 USB Hub 控制面",
        "主要对象 · 端口门控与遥测",
        "关注重点 · 过流与启动自检",
      ],
    },
    {
      id: "端口状态是可读模型",
      title: "端口状态是可读模型",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "0V/0mA 不是状态；未测量、关闭、断开和保护必须分开显示。",
        },
      ],
      sticky: {
        title: "未测量不等于 0V",
        body: "缺失、过流、关闭和未测量有不同状态，不能用一组 0V/0mA 数字掩盖“尚未确认”的事实。",
      },
      paragraphs: [
        <>
          四路端口的输出由多项条件共同决定：VIN ready、CH335F sideband、standalone 或
          upstream-managed 模式、<span className="hand-mono">PWREN#</span>
          、软件过流 latch 和用户开关状态都会参与 <span className="hand-mono">EN1..EN4</span> 计算。
        </>,
        <>
          <span className="hand-mono">hardware.snapshot</span> 汇总输入电源、I2C、CH335F
          sideband、前面板、风扇、蜂鸣器和四路端口模块状态，服务于只读排障。它与端口写入接口分开，读取快照不会触发
          replug 或改变门控。
        </>,
      ],
      principles: [
        "端口状态区分未测量、关闭、断开和保护",
        "快照只读，不触发 replug 或门控变化",
        "启动固定经过 Early Bring-up、Self-Check、Gate Apply、Runtime",
        "过流立即关闭输出并向 CH335F 注入 OVCUR#",
        "replug 是受控断电再上电，不改 USB 数据拓扑",
      ],
    },
    {
      id: "一路端口怎么放行",
      title: "一路端口怎么放行",
      accents: [
        {
          kind: "annotation",
          position: "afterDiagram",
          content: "VIN ready、PWREN# 和 OVCUR# 都只是输入；门控结果才是端口状态。",
        },
      ],
      flow: ["VIN ready", "CH335F sideband", "PWREN# / OVCUR#", "门控计算", "EN1..EN4"],
      paragraphs: [
        <>
          USB JSONL、native IPC 和 LAN HTTP
          围绕设备身份、硬件快照和端口状态传递数据。端口请求进入同一运行时控制路径，由电源资格、sideband、过流
          latch 和用户状态共同决定 <span className="hand-mono">EN1..EN4</span>。
        </>,
        <>
          CLI、桌面应用和 Web
          页面可以使用不同交互形式，安全判断仍来自同一运行时路径。过流时，固件会立即关闭对应输出并向
          CH335F 注入 <span className="hand-mono">OVCUR#</span>
          ；只有连续的带电安全采样满足条件后，latch 才能释放。
        </>,
      ],
    },
    {
      id: "自检与保护",
      title: "自检与保护",
      paragraphs: [
        <>
          固件启动固定经过 <span className="hand-mono">Early Bring-up</span>、
          <span className="hand-mono">Self-Check</span>、
          <span className="hand-mono">Gate Apply</span> 和{" "}
          <span className="hand-mono">Runtime</span> 四阶段。LCD 自检页、串口日志和运行时门控共享{" "}
          <span className="hand-mono">BootSelfCheckSnapshot</span>。
        </>,
        <>
          当前策略是只读探测和分级降级。输入电源不安全时，系统保持 Fatal
          并阻止运行；前面板、风扇或单路遥测模块异常时，则尽量保留其它可用能力，并把缺失节点和故障原因继续暴露给控制面。
        </>,
      ],
      failures: [
        {
          label: "输入电源不安全",
          body: "保持 Fatal 并阻止运行，不用降级状态掩盖。",
        },
        {
          label: "前面板、风扇或遥测异常",
          body: "保留其它可用能力，并把缺失节点和故障原因暴露给控制面。",
        },
        {
          label: "端口过流",
          body: "立即关闭对应输出并向 CH335F 注入 OVCUR#；安全采样满足后才释放 latch。",
        },
      ],
      redNote: "0V/0mA 不是状态 —— 未测量、关闭、断开和保护必须分开显示。",
    },
    {
      id: "不把未测量当成状态",
      title: "不把未测量当成状态",
      paragraphs: [
        <>
          IsolaRail 不通过端口门控改变 USB 数据拓扑，也不把 replug 描述成 USB 拓扑变化；LAN HTTP
          不是完整控制面，Wi-Fi 凭据写入不绕过 USB 设备路径， hardware.snapshot 只读。
        </>,
        <>
          代价是四阶段启动、sideband、过流 latch 和前面板状态增加了固件与硬件验证成本；LAN HTTP
          只提供有限维护动作。端口请求由电源资格、sideband、过流 latch 和用户状态共同决定。
        </>,
      ],
      boundary: {
        no: [
          "不通过端口门控改变 USB 数据拓扑",
          "不把 replug 描述成 USB 拓扑变化",
          "不把 LAN HTTP 当成完整控制面",
          "不把 Wi-Fi 凭据写入绕过 USB 设备路径",
          "不把 hardware.snapshot 当成写接口",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：四阶段启动、sideband、过流 latch 和前面板状态增加了固件与硬件验证成本；LAN HTTP
            只提供有限维护动作。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：端口请求由电源资格、sideband、过流 latch 和用户状态共同决定；Wi-Fi 凭据写入仍要求
            USB-backed 设备路径；hardware.snapshot 只读。
          </>
        ),
      },
    },
  ],
};
