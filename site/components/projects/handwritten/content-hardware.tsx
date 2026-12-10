import {
  isolappurrModelArtifacts,
  mainsAegisGerberArtifacts,
  mainsAegisModelArtifacts,
  mainsAegisPdfArtifacts,
} from "./artifacts";
import type { HandwrittenProjectContent } from "./types";

export const loadlynxContent: HandwrittenProjectContent = {
  title: "LoadLynx",
  subtitle: "双 MCU、闭环，以及“先确认设备身份再烧录”",
  sections: [
    {
      id: "一台双-mcu-的便携电子负载",
      title: "一台双 MCU 的便携电子负载",
      paragraphs: [
        <>
          LoadLynx 是便携式电子负载整机。STM32G431 负责 CC/CV 闭环、保护与高速遥测，ESP32-S3
          负责界面、USB/Wi-Fi、Preset、标定与主机连接。用户在控制面调整模式、目标值和输出开关，同时看到实际电压、电流、功率、温度与
          PD contract 状态。
        </>,
        <>
          双 MCU 之间以带 CRC 的 SLIP/CBOR 协议交换原子控制消息，{" "}
          <span className="hand-mono">loadlynx-devd</span> 和 CLI 负责设备身份、烧录、reset、monitor
          与验证。它不只停留在原理验证，而是往完整设备体验推进。
        </>,
      ],
      facts: [
        "运行方式 · 便携式电子负载",
        "主要对象 · 电压 / 电流 / 功率",
        "关注重点 · 闭环、保护与遥测",
      ],
    },
    {
      id: "实时控制与用户操作分开",
      title: "实时控制与用户操作分开",
      accents: [
        {
          kind: "marginNote",
          position: "before",
          content: "模拟侧闭环，数字侧交互；两边通过 SLIP / CBOR 交换有界命令。",
        },
      ],
      sticky: {
        title: "模拟侧闭环，数字侧交互",
        body: "实时控制和用户操作分别由两颗 MCU 处理。模拟侧专注闭环与保护，数字侧负责界面和连接。",
      },
      paragraphs: [
        <>
          模拟侧负责 CC/CV
          闭环、保护和高速遥测；数字侧负责触摸、提示音、前面板显示、网络连接、Preset 与标定。UI
          同时展示目标值与实际值，界面提交设定并显示结果。
        </>,
        <>
          <span className="hand-mono">SetMode</span> 是当前主控制链的原子消息：一次携带 active
          preset、输出开关、CC/CV
          模式、目标值和软限制，避免先改目标、再改模式、最后改输出时出现短暂不一致。
        </>,
      ],
      principles: [
        "模拟侧专注闭环与保护",
        "数字侧负责界面、连接与持久化",
        "控制消息原子提交，避免中间状态",
        "遥测以周期状态帧为主",
        "设备身份和 artifact hash 先于烧录与 reset",
      ],
    },
    {
      id: "一次设定怎么落到功率级",
      title: "一次设定怎么落到功率级",
      flow: ["CLI / Web", "ESP32-S3", "SLIP / CBOR", "STM32G431", "CC/CV 与保护"],
      paragraphs: [
        <>
          两颗 MCU 之间通过隔离 UART 交换协议帧。当前协议使用 SLIP 处理边界、CBOR 表达载荷，并以 CRC
          校验整帧；确认行为由消息类型决定，例如 <span className="hand-mono">SetMode</span> 会请求
          ACK，遥测则以周期状态帧为主。
        </>,
        <>
          STM32G431 以 <span className="hand-mono">FAST_STATUS</span>{" "}
          周期返回工作模式、目标值、物理量、温度和故障状态，ESP32-S3 再把这些状态交给本地 UI、CLI 和
          Web 控制面。USB-PD 也沿同一条链路进入系统：数字侧提交目标 PDO/APDO
          和请求电压、电流，模拟侧返回实际合同状态。
        </>,
      ],
    },
    {
      id: "保护与验证链",
      title: "保护与验证链",
      accents: [
        {
          kind: "commitLine",
          position: "after",
          items: ["命令", "ack", "目标状态"],
        },
      ],
      paragraphs: [
        <>
          输入合同未建立、模拟侧回报故障或温度达到阈值时，系统关闭或限制输出。数字侧继续提供设置、监视和日志，保留故障前后的状态。
        </>,
        <>
          固件产物和设备会话也有自己的校验边界。 <span className="hand-mono">loadlynx-devd</span>{" "}
          在烧录、reset 和 monitor 前确认设备身份与 artifact
          hash，主机工具再把串口响应整理成可读事件。
        </>,
      ],
      failures: [
        {
          label: "输入合同未建立",
          body: "关闭或限制输出，保留故障前后状态。",
        },
        {
          label: "温度达到阈值",
          body: "保护动作优先于用户设定，界面继续显示原因。",
        },
        {
          label: "设备身份或 artifact hash 不匹配",
          body: "拒绝烧录、reset 或 monitor，不把“命令已发送”当成设备已进入目标状态。",
        },
      ],
      redNote: "命令已发送不等于设备已进入目标状态 —— 先确认身份，再执行动作。",
    },
    {
      id: "不把命令当成状态确认",
      title: "不把命令当成状态确认",
      paragraphs: [
        <>
          LoadLynx 不把模拟侧 RTT/defmt monitor 当作已交付能力，不宣称跨 MCU
          热降额联动已经完成，也不把独立诊断和升级帧写成已交付功能；不承诺所有 USB-C Source
          都通过验证，更不把命令发送当作设备状态确认。
        </>,
        <>
          代价是双 MCU 和自定义协议增加了固件、验证和调试成本；外部 USB-C Source
          的兼容性需要逐台验证，保护链也需要硬件与固件共同确认。烧录、reset 和 monitor
          前要确认设备身份与 artifact hash；保护链在输入合同、故障或过温时关闭或限制输出。
        </>,
        <>
          当前外部 USB-C Source 仍在验证中：LoadLynx 作为通用 Sink 产生 PD
          请求和受控负载刺激，端电压、电流、功率和 PD contract 用于补充记录。
        </>,
      ],
      boundary: {
        no: [
          "不把模拟侧 RTT/defmt monitor 当作已交付能力",
          "不宣称跨 MCU 热降额联动已经完成",
          "不把独立诊断和升级帧写成已交付功能",
          "不承诺所有 USB-C Source 都通过验证",
          "不把命令发送当作设备状态确认",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：双 MCU 和自定义协议增加了固件、验证和调试成本；外部 USB-C Source
            的兼容性需要逐台验证，保护链也需要硬件与固件共同确认。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：烧录、reset 和 monitor 前确认设备身份与 artifact
            hash；保护链在输入合同、故障或过温时关闭或限制输出。尚未交付的诊断与升级路径不对外宣称。
          </>
        ),
        status: (
          <>
            <strong>当前状态</strong>
            ：外部 USB-C Source 验证中，LoadLynx 作为通用 Sink 产生 PD
            请求和受控负载刺激；端电压、电流、功率和 PD contract 用于补充记录。
          </>
        ),
      },
    },
  ],
};

export const mainsAegisContent: HandwrittenProjectContent = {
  title: "Mains Aegis",
  subtitle: "后备供电、准入，以及“先自检再放行”",
  sections: [
    {
      id: "一块后备供电与输出准入板",
      title: "一块后备供电与输出准入板",
      paragraphs: [
        <>
          Mains Aegis 是面向外置电源的 mini PC、工控设备的后备式 UPS。它提供额定 120W
          的可调输出，支持 12V–21V 输出范围、USB-C PD 充放电、联网管理和主机控制，并使用四节可拆卸的
          21700 锂电池储能。
        </>,
        <>
          项目关注的是一台供电设备从电源链路到用户界面的完整实现。软件、固件、硬件、电池结构、外壳和相关文档共同组成项目，开源内容覆盖电源控制、嵌入式运行时、前端交互和机械设计。
        </>,
      ],
      facts: ["运行方式 · 后备式 UPS", "主要对象 · 120W 可调输出", "关注重点 · 输出资格与保护"],
    },
    {
      id: "输出资格由证据决定",
      title: "输出资格由证据决定",
      accents: [
        {
          kind: "footnote",
          position: "after",
          content: "上游没有授权，不等于输出级坏了；自检要把两类原因分开。",
        },
      ],
      sticky: {
        title: "先自检，再放行",
        body: "输入资格、电池授权、充电状态、温度告警和输出级就绪共同决定 UPS OUT 是否允许出力。",
      },
      paragraphs: [
        <>
          这些器件并不是彼此独立的功能块。BMS
          是否允许放电、输入是否满足条件、充电器是否完成配置、输出级是否准备就绪，都会影响最终的输出资格。系统会把这些条件汇总到自检、运行状态和输出门控中。
        </>,
        <>
          设备启动后先进入 <span className="hand-mono">SELF CHECK</span>
          。固件按固定顺序确认同步、监测、前面板、BMS、充电器和两路 TPS55288
          的状态，再决定是否允许进入 Dashboard。这个过程既是用户看到的启动界面，也是硬件 bring-up
          时定位问题的第一处证据。
        </>,
      ],
      principles: [
        "输入资格与 BMS 放电授权是硬条件",
        "充电器与输出级状态参与输出准入",
        "温度告警映射到禁止继续出力",
        "自检结果同时进入屏幕、日志和控制面",
        "上游未授权与输出级故障分开处理",
      ],
    },
    {
      id: "从输入到-ups-out",
      title: "从输入到 UPS OUT",
      accents: [
        {
          kind: "annotation",
          position: "afterDiagram",
          content: "输出资格由自检和上游状态共同决定，不由单一电压读数决定。",
        },
      ],
      flow: ["USB-C PD / DC IN", "BQ25792 充电", "4S 电池 / BQ40Z50", "TPS55288 ×2", "UPS OUT"],
      paragraphs: [
        <>
          电源链路以 4S1P 电池包为基础。独立的 USB-C PD PHY 负责协议协商，BQ25792
          负责输入路径选择与充电管理，BQ40Z50-R2 负责电量计量和电池保护；两路 TPS55288
          并联后生成主输出。
        </>,
        <>
          INA3221 负责输入和输出电压、电流监测，TMP112A 负责温度监测，ESP32-S3
          则读取这些状态并决定系统是否可以继续运行。USB-C 与 DC IN 在 BQ25792 的输入管理处汇合，UPS
          OUT 是唯一的对外输出接口。
        </>,
      ],
    },
    {
      id: "自检与保护",
      title: "自检与保护",
      paragraphs: [
        <>
          前面板、Web 控制台和串口日志读取同一组运行状态。界面使用{" "}
          <span className="hand-mono">BYPASS</span>、<span className="hand-mono">STANDBY</span>、
          <span className="hand-mono">ASSIST</span> 和 <span className="hand-mono">BACKUP</span>
          表达输入、电池与输出的关系，也保留 Battery、Charge 和 Dischg
          等观察入口，让操作者能够区分输入在线但没有实际输出、TPS 正在辅助供电以及电池正在承担负载。
        </>,
        <>
          INA3221 监视 UPS VIN 以及两路 TPS55288 输出，并通过 PV、Warning 和 Critical
          信号参与欠压、预警和过流处理；TMP112A 的两路热告警汇总到{" "}
          <span className="hand-mono">THERM_KILL_N</span>
          ，作为禁止继续出力的硬条件。固件再把这些信号映射到自检、Dashboard、串口日志和输出门控。
        </>,
      ],
      failures: [
        {
          label: "BMS 缺失或放电未授权",
          body: "TPS55288 保持 HOLD，界面显示上游未授权，不把原因混成输出级故障。",
        },
        {
          label: "热停机或保护锁存",
          body: "进入更严格的禁止输出路径，直到条件恢复或执行显式恢复操作。",
        },
        {
          label: "输入与输出测量异常",
          body: "INA3221 的 PV、Warning、Critical 参与欠压、预警和过流处理。",
        },
      ],
      redNote: "上游没有授权，不等于输出级坏了 —— 自检要把两类原因分开。",
    },
    {
      id: "不做并网逆变",
      title: "不做并网逆变",
      paragraphs: [
        <>
          Mains Aegis
          不做并网逆变，不承诺超出额定范围的持续输出，也不把规划中的能力写成已经交付；它不替代 BMS
          的电池保护，也不把高功率装配与测试当成无门槛操作。
        </>,
        <>
          代价是 4S
          电池与高电流输出带来装配、散热和验证成本；硬件保护、固件状态机和外壳结构必须一起迭代。电池和高功率电路的装配、测试与改造边界记录在项目文档中；自检、保护和输出门控共同决定是否允许继续出力。项目仍处于持续验证和迭代阶段，已经完成的设计、样机实测结果和待验证事项分开记录。
        </>,
      ],
      boundary: {
        no: [
          "不做并网逆变",
          "不承诺超出额定范围的持续输出",
          "不把规划中的能力写成已经交付",
          "不替代 BMS 的电池保护",
          "不把高功率装配与测试当成无门槛操作",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：4S
            电池与高电流输出带来装配、散热和验证成本；硬件保护、固件状态机和外壳结构必须一起迭代。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：电池和高功率电路的装配、测试与改造边界记录在项目文档中；自检、保护和输出门控共同决定是否允许继续出力。
          </>
        ),
        status: (
          <>
            <strong>当前状态</strong>
            ：项目仍处于持续验证和迭代阶段。已经完成的设计、样机实测结果和待验证事项分别记录，避免把规划中的能力误写成已经交付的功能。
          </>
        ),
      },
      artifacts: [
        {
          title: "PDF 图纸",
          description: "面板、PCB 和原理图文件分别提供预览与原始 PDF 下载。",
          items: mainsAegisPdfArtifacts,
        },
        {
          title: "3D 模型",
          description: "STEP 零件可直接在页面内查看；完整 FreeCAD 装配工程保留下载入口。",
          items: mainsAegisModelArtifacts,
        },
        {
          title: "Gerber 制造文件",
          description: "每套 Gerber 文件对应一份板图 PDF，便于在下载制造文件前核对板级内容。",
          items: mainsAegisGerberArtifacts,
        },
      ],
    },
  ],
};

export const isolappurrContent: HandwrittenProjectContent = {
  title: "IsolaPurr USB Hub",
  subtitle: "隔离、供电，以及“独立电源才算隔离”",
  sections: [
    {
      id: "隔离域与非隔离域分开的四口-hub",
      title: "隔离域与非隔离域分开的四口 Hub",
      paragraphs: [
        <>
          IsolaPurr USB Hub 是一台面向桌面工作台的有源 USB 集线器和供电模块，具备 2 kV 电气隔离的
          USB HUB，支持 USB 2.0 480 Mbps，能有效保护主机安全。
        </>,
        <>
          非隔离域提供一个用于连接主机 USB-C 上行端口和一个用户连接其他设备的 USB-C
          下行接口。隔离域提供一个 USB A 型下行接口与一个 USB-C PD 下行接口。硬件自带 1.47
          英寸彩屏，左右两侧各有一个微动按钮。
        </>,
      ],
      facts: [
        "运行方式 · 桌面有源 Hub",
        "主要对象 · 隔离 USB 与 PD 供电",
        "关注重点 · 隔离与端口控制",
      ],
    },
    {
      id: "隔离域与非隔离域分开",
      title: "隔离域与非隔离域分开",
      accents: [
        {
          kind: "marginNote",
          position: "before",
          content: "隔离域必须独立供电；共用主机 DC 电源会绕过隔离边界。",
        },
      ],
      sticky: {
        title: "独立电源才算隔离",
        body: "隔离域必须使用独立的隔离电源。与主机共用同一路 DC 电源，会让 2 kV 隔离失去意义。",
      },
      paragraphs: [
        <>
          非隔离域电源来自主机，下行接口电流能力受主机提供的能力限制，最大额定
          5V/1.8A。隔离域电源来自 DC5525 或 USB-C PD 输入，额定 9V-28V、1A-10A。
        </>,
        <>
          隔离域的 USB-C PD 电源还同时连接着一对 2mm 香蕉插座，支持提供 3V-21V、最高 5A
          的可调电源输出能力，支持 CC、CV 模式，电压步长 20mV、电流步长 50mA。若希望 USB-C 接口提供
          PD 电源能力，建议按至少 120% 的功率连接足额输入电源。
        </>,
      ],
      principles: [
        "非隔离域由主机供电",
        "隔离域使用独立 DC5525 或 USB-C PD 输入",
        "PD 输出预留至少 120% 功率余量",
        "三种连接路径共享同一套控制面",
        "当前版本只描述 tps-sw 的隔离与端口控制",
      ],
    },
    {
      id: "数据与电源怎么走",
      title: "数据与电源怎么走",
      accents: [
        {
          kind: "annotation",
          position: "afterDiagram",
          content: "数据可以隔离，电源不能共用；两条边界要一起看。",
        },
      ],
      flow: ["主机 USB-C", "非隔离域", "2 kV 隔离", "隔离域", "USB-A / USB-C PD"],
      paragraphs: [
        <>
          数据面从主机 USB-C 上行进入非隔离域，经过 2 kV 隔离后到达隔离域的 USB-A 与 USB-C PD
          下行。电源面则由 DC5525 或 USB-C PD 输入进入隔离域，为主控和下行端口供电。
        </>,
        <>
          ESP32-S3 作为主控制器，提供 USB 和 Wi-Fi 连接硬件的能力。设备可以通过 Wi-Fi/LAN、Web
          Serial 或 Local USB 进入控制台；Local USB 由{" "}
          <span className="hand-mono">isolapurr-devd</span> 和{" "}
          <span className="hand-mono">isolapurr</span>
          负责串口、代理、烧录和身份校验。
        </>,
      ],
    },
    {
      id: "连接路径与版本边界",
      title: "连接路径与版本边界",
      paragraphs: [
        <>
          Wi-Fi/LAN 适合日常局域网控制，Web Serial 适合浏览器直接连接，Local USB
          适合需要串口、代理、烧录和身份校验的场景。三种路径对应不同的生命周期和使用环境，但共享同一套设备身份、端口状态和电源控制语义。
        </>,
        <>
          仓库同时保留 <span className="hand-mono">tps-sw</span> 和{" "}
          <span className="hand-mono">tps-fusb</span>{" "}
          两个硬件方案。前者是当前正式版本，后者计划使用双 FUSB302B，并由 MCU 实现 USB-PD Fixed/PPS
          的策略控制，但目前仍处于网表归档和验证前阶段。
        </>,
      ],
      failures: [
        {
          label: "隔离域接非隔离电源",
          body: "2 kV 隔离失效；必须使用独立的隔离电源作为隔离域输入。",
        },
        {
          label: "PD 输入功率不足",
          body: "USB-C PD 输出能力受限；建议至少 120% 的功率余量。",
        },
        {
          label: "tps-fusb 尚未验证",
          body: "主动 PD 档位配置和双 FUSB302B 方案仍属于后续工程。",
        },
      ],
      redNote: "隔离域必须独立供电 —— 共用主机 DC 电源会绕过隔离边界。",
    },
    {
      id: "不在设备内部生成隔离电源",
      title: "不在设备内部生成隔离电源",
      paragraphs: [
        <>
          IsolaPurr 不在设备内部生成隔离电源，不在当前版本实现主动 PD 策略，也不宣称 tps-fusb
          已经完成验证；它不做 USB 3.x 数据链路，也不把 Web Serial 当成唯一控制路径。
        </>,
        <>
          代价是隔离电源、PD 输入和 2 kV
          隔离增加了电源设计与验证成本；三种连接路径也需要分别维护生命周期。2 kV
          电气隔离依赖独立隔离电源；USB-C PD 输出按至少 120% 功率余量配置。当前正文只描述 tps-sw
          的隔离、端口控制、设备身份和连接路径；tps-fusb、主动协议档位配置和未完成的实物验证仍属于后续工程。
        </>,
      ],
      boundary: {
        no: [
          "不在设备内部生成隔离电源",
          "不在当前版本实现主动 PD 策略",
          "不宣称 tps-fusb 已经完成验证",
          "不做 USB 3.x 数据链路",
          "不把 Web Serial 当成唯一控制路径",
        ],
        cost: (
          <>
            <strong>代价</strong>
            ：隔离电源、PD 输入和 2 kV
            隔离增加了电源设计与验证成本；三种连接路径也需要分别维护生命周期。
          </>
        ),
        security: (
          <>
            <strong>安全边界</strong>
            ：2 kV 电气隔离依赖独立隔离电源；USB-C PD 输出按至少 120% 功率余量配置。当前正文只描述
            tps-sw 的隔离、端口控制、设备身份和连接路径。
          </>
        ),
        status: (
          <>
            <strong>当前状态</strong>
            ：tps-sw 是正式版本；tps-fusb、主动协议档位配置和未完成的实物验证仍属于后续工程。
          </>
        ),
      },
      artifacts: [
        {
          title: "IsolaPurr 结构模型",
          description:
            "三个 STEP 零件模型可直接在页面内查看，适合先确认结构关系，再下载到 FreeCAD、CAD Assistant 或其他 STEP 工具中继续处理。",
          items: isolappurrModelArtifacts,
        },
      ],
    },
  ],
};
