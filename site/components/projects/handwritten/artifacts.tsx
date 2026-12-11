import type { ProjectArtifact } from "../../../../src/components/project-content-blocks";

export const fluxPurrModelArtifacts: ProjectArtifact[] = [
  {
    id: "bottom-5p6",
    label: "5.6 cm 底版",
    title: "flux-purr-5p6-Bottom.step",
    description: "5.6 cm 规格底版，适合先确认外壳尺寸和安装基准。",
    previewKind: "model",
    modelUrl: "/projects/flux-purr/flux-purr-5p6-Bottom.step",
    previewUrl: "/projects/flux-purr/viewer.html?model=bottom&v=transparent-2",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/models/5p6cm/flux-purr-5p6-Bottom.step",
      },
    ],
  },
  {
    id: "iframe-5p6",
    label: "5.6 cm 内框",
    title: "flux-purr-5p6-Iframe.step",
    description: "5.6 cm 规格内框，用于检查内部器件和支撑结构的空间。",
    previewKind: "model",
    modelUrl: "/projects/flux-purr/flux-purr-5p6-Iframe.step",
    previewUrl: "/projects/flux-purr/viewer.html?model=iframe&v=transparent-2",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/models/5p6cm/flux-purr-5p6-Iframe.step",
      },
    ],
  },
  {
    id: "joystick",
    label: "摇杆帽",
    title: "flux-purr-Joystick.step",
    description: "通用摇杆帽模型，用于输入组件的装配和打印。",
    previewKind: "model",
    modelUrl: "/projects/flux-purr/flux-purr-Joystick.step",
    previewUrl: "/projects/flux-purr/viewer.html?model=joystick&v=transparent-2",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/models/flux-purr-Joystick.step",
      },
    ],
  },
];

export const fluxPurrPdfArtifacts: ProjectArtifact[] = [
  {
    id: "main-controller-schematic",
    label: "主控原理图",
    title: "main-controller-board-fusb302b-rev-5-2-schematic.pdf",
    description: "带 FUSB302B 的主控板原理图。",
    previewKind: "pdf",
    previewUrl:
      "/projects/flux-purr/pdf-viewer.html?file=%2Fprojects%2Fflux-purr%2Fmain-controller-board-fusb302b-rev-5-2-schematic.pdf",
    downloads: [
      {
        label: "下载 PDF",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/pcb/main-controller-board-fusb302b-rev-5-2-schematic.pdf",
      },
    ],
  },
  {
    id: "heater-plate-pcb",
    label: "7.0 cm 加热板",
    title: "flux-purr-heater-plate-7p0cm-3p2ohm-pcb.pdf",
    description: "7.0 cm、3.2 Ω 加热板的 PCB 图纸。",
    previewKind: "pdf",
    previewUrl:
      "/projects/flux-purr/pdf-viewer.html?file=%2Fprojects%2Fflux-purr%2Fflux-purr-heater-plate-7p0cm-3p2ohm-pcb.pdf",
    downloads: [
      {
        label: "下载 PDF",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/pcb/flux-purr-heater-plate-7p0cm-3p2ohm-pcb.pdf",
      },
    ],
  },
  {
    id: "front-panel-schematic",
    label: "前面板原理图",
    title: "front-panel-board-schematic.pdf",
    description: "前面板板卡原理图。",
    previewKind: "pdf",
    previewUrl:
      "/projects/flux-purr/pdf-viewer.html?file=%2Fprojects%2Fflux-purr%2Ffront-panel-board-schematic.pdf",
    downloads: [
      {
        label: "下载 PDF",
        href: "https://raw.githubusercontent.com/IvanLi-CN/flux-purr/main/hardware/pcb/front-panel-board-schematic.pdf",
      },
    ],
  },
];

export const isolappurrModelArtifacts: ProjectArtifact[] = [
  {
    id: "four-button-print",
    label: "四按键打印件",
    title: "Isolapurr-4-Button-Print.step",
    description: "四按键结构的打印件模型。",
    previewKind: "model",
    modelUrl: "/projects/isolappurr-usb-hub/Isolapurr-4-Button-Print.step",
    previewUrl: "/projects/isolappurr-usb-hub/viewer.html?model=buttons",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/isolappurr-usb-hub/18271193849522c90ca07ceffc538033c4d9accf/hardware/models/Isolapurr-4-Button-Print.step",
      },
    ],
  },
  {
    id: "bottom",
    label: "底部外壳",
    title: "Isolapurr-Bottom.step",
    description: "设备底部外壳模型。",
    previewKind: "model",
    modelUrl: "/projects/isolappurr-usb-hub/Isolapurr-Bottom.step",
    previewUrl: "/projects/isolappurr-usb-hub/viewer.html?model=bottom",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/isolappurr-usb-hub/18271193849522c90ca07ceffc538033c4d9accf/hardware/models/Isolapurr-Bottom.step",
      },
    ],
  },
  {
    id: "iframe",
    label: "内部支架",
    title: "Isolapurr-Iframe.step",
    description: "内部支架与安装关系模型。",
    previewKind: "model",
    modelUrl: "/projects/isolappurr-usb-hub/Isolapurr-Iframe.step",
    previewUrl: "/projects/isolappurr-usb-hub/viewer.html?model=iframe",
    downloads: [
      {
        label: "下载 STEP",
        href: "https://raw.githubusercontent.com/IvanLi-CN/isolappurr-usb-hub/18271193849522c90ca07ceffc538033c4d9accf/hardware/models/Isolapurr-Iframe.step",
      },
    ],
  },
];

export const mainsAegisPdfArtifacts: ProjectArtifact[] = [
  {
    id: "panel-pdf",
    label: "前面板机械图",
    title: "Panel.pdf",
    description: "前面板机械图纸。",
    previewKind: "pdf",
    previewUrl: "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FPanel.pdf",
    downloads: [
      {
        label: "下载 Panel.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/mechanical/Panel.pdf",
      },
    ],
  },
  {
    id: "pcb-main-pdf",
    label: "主板 PCB",
    title: "PCB_Main.pdf",
    description: "主板 PCB 图纸。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FPCB_Main.pdf",
    downloads: [
      {
        label: "下载 PCB_Main.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/PCB_Main.pdf",
      },
    ],
  },
  {
    id: "pcb-panel-pdf",
    label: "前面板 PCB",
    title: "PCB_Panel.pdf",
    description: "前面板 PCB 图纸。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FPCB_Panel.pdf",
    downloads: [
      {
        label: "下载 PCB_Panel.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/PCB_Panel.pdf",
      },
    ],
  },
  {
    id: "sch-main-pdf",
    label: "主板原理图",
    title: "SCH_Main.pdf",
    description: "主板原理图。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FSCH_Main.pdf",
    downloads: [
      {
        label: "下载 SCH_Main.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/SCH_Main.pdf",
      },
    ],
  },
  {
    id: "sch-panel-pdf",
    label: "前面板原理图",
    title: "SCH_Panel.pdf",
    description: "前面板原理图。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FSCH_Panel.pdf",
    downloads: [
      {
        label: "下载 SCH_Panel.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/SCH_Panel.pdf",
      },
    ],
  },
];

export const mainsAegisModelArtifacts: ProjectArtifact[] = [
  {
    id: "buttons-step",
    label: "按键组件",
    title: "MainsAegis-Btns.step",
    description: "按键零件模型。",
    previewKind: "model",
    modelUrl: "/projects/mains-aegis/MainsAegis-Btns.step",
    previewUrl: "/projects/mains-aegis/viewer.html",
    downloads: [
      {
        label: "下载 MainsAegis-Btns.step",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/mechanical/MainsAegis-Btns.step",
      },
    ],
  },
  {
    id: "joystick-step",
    label: "摇杆组件",
    title: "MainsAegis-Joystick.step",
    description: "摇杆零件模型。",
    previewKind: "model",
    modelUrl: "/projects/mains-aegis/MainsAegis-Joystick.step",
    previewUrl: "/projects/mains-aegis/viewer.html?model=joystick",
    downloads: [
      {
        label: "下载 MainsAegis-Joystick.step",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/mechanical/MainsAegis-Joystick.step",
      },
      {
        label: "下载 MainsAegis.FCStd",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/mechanical/MainsAegis.FCStd",
      },
    ],
  },
];

export const mainsAegisGerberArtifacts: ProjectArtifact[] = [
  {
    id: "gerber-main",
    label: "主板制造文件",
    title: "Gerber_Main.zip",
    description: "主板 Gerber 制造文件，预览对应 PCB_Main.pdf。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FPCB_Main.pdf",
    downloads: [
      {
        label: "下载 Gerber_Main.zip",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/Gerber_Main.zip",
      },
      {
        label: "下载 PCB_Main.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/PCB_Main.pdf",
      },
    ],
  },
  {
    id: "gerber-panel",
    label: "前面板制造文件",
    title: "Gerber_Panel.zip",
    description: "前面板 Gerber 制造文件，预览对应 PCB_Panel.pdf。",
    previewKind: "pdf",
    previewUrl:
      "/projects/mains-aegis/pdf-viewer.html?file=%2Fprojects%2Fmains-aegis%2FPCB_Panel.pdf",
    downloads: [
      {
        label: "下载 Gerber_Panel.zip",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/Gerber_Panel.zip",
      },
      {
        label: "下载 PCB_Panel.pdf",
        href: "https://raw.githubusercontent.com/IvanLi-CN/mains-aegis/d6a887f4c7e34729dce66830476b3a12069fd672/hardware/pcb/PCB_Panel.pdf",
      },
    ],
  },
];
