import type { ImageMetadata } from "astro";
import agentVmMark from "../../assets/projects/logos/agent-vm-product-mark.svg";
import agentVmMarkDark from "../../assets/projects/logos/agent-vm-product-mark-dark.svg";
import octoRillDark from "../../assets/projects/logos/octo-rill-wordmark-dark.svg";
import octoRillLight from "../../assets/projects/logos/octo-rill-wordmark-light.svg";
import tavilyHikariDark from "../../assets/projects/logos/tavily-hikari-lockup-dark.svg";
import tavilyHikariLight from "../../assets/projects/logos/tavily-hikari-lockup-light.svg";
import tokenNeMark from "../../assets/projects/logos/token-ne-product-mark.svg";
import tokenNeMarkDark from "../../assets/projects/logos/token-ne-product-mark-dark.svg";
import { classList } from "../../lib/react-template";

type PanelKind = "agent-vm" | "token-ne" | "tavily-hikari" | "octo-rill";
interface Props {
  kind: PanelKind;
}
export default function RuntimeProjectLogo(props: Props) {
  interface LogoPair {
    label: string;
    light: ImageMetadata;
    dark: ImageMetadata;
  }
  const logos: Record<Exclude<PanelKind, "token-ne">, LogoPair> = {
    "agent-vm": {
      label: "Agent VM Logo",
      light: agentVmMark,
      dark: agentVmMarkDark,
    },
    "tavily-hikari": {
      label: "Tavily Hikari Logo",
      light: tavilyHikariLight,
      dark: tavilyHikariDark,
    },
    "octo-rill": {
      label: "OctoRill Logo",
      light: octoRillLight,
      dark: octoRillDark,
    },
  };
  const { kind } = props;
  const logo = kind === "token-ne" ? null : logos[kind];
  return (
    <div
      className={classList([
        "runtime-project-logo",
        `runtime-project-logo--${kind}`,
        { "runtime-project-logo-has-dark": kind !== "token-ne" },
      ])}
      data-runtime-project-logo=""
      role="img"
      aria-label={logo?.label ?? "Token ne Logo"}
    >
      {kind === "agent-vm" ? (
        <span className="runtime-project-logo-lockup">
          <img
            className="runtime-project-logo-mark runtime-project-logo-mark--light"
            src={agentVmMark.src}
            alt=""
          />
          <img
            className="runtime-project-logo-mark runtime-project-logo-mark--dark"
            src={agentVmMarkDark.src}
            alt=""
          />
          <span className="runtime-project-logo-name">Agent VM</span>
        </span>
      ) : kind === "token-ne" ? (
        <span className="runtime-project-logo-lockup">
          <img
            className="runtime-project-logo-mark runtime-project-logo-mark--light"
            src={tokenNeMark.src}
            alt=""
          />
          <img
            className="runtime-project-logo-mark runtime-project-logo-mark--dark"
            src={tokenNeMarkDark.src}
            alt=""
          />
          <span className="runtime-project-logo-name">
            Token <span>ne</span>
          </span>
        </span>
      ) : (
        logo && (
          <>
            <img
              className="runtime-project-logo-image runtime-project-logo-image--light"
              src={logo.light.src}
              alt=""
            />
            <img
              className="runtime-project-logo-image runtime-project-logo-image--dark"
              src={logo.dark.src}
              alt=""
            />
          </>
        )
      )}
    </div>
  );
}
