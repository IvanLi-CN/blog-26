import octoBackground from "../../assets/projects/runtime-backgrounds/octo-rill-art.webp";
import hikariBackground from "../../assets/projects/runtime-backgrounds/tavily-hikari-art.webp";
import tokenNeBackground from "../../assets/projects/runtime-backgrounds/token-ne-art.webp";

type PanelKind = "token-ne" | "tavily-hikari" | "octo-rill";
interface Props {
  kind: PanelKind;
}
export default function RuntimePanelAtmosphere(props: Props) {
  const { kind } = props;
  const backgroundByKind = {
    "token-ne": tokenNeBackground,
    "tavily-hikari": hikariBackground,
    "octo-rill": octoBackground,
  } as const;
  const background = backgroundByKind[kind];
  return (
    <img
      className={`runtime-panel-atmosphere runtime-panel-atmosphere--${kind}`}
      src={background.src}
      width={background.width}
      height={background.height}
      alt=""
      aria-hidden="true"
      data-runtime-background=""
      data-runtime-background-kind={kind}
      loading="eager"
      decoding="async"
    />
  );
}
