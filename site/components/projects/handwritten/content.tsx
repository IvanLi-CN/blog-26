import { octoRillContent, tavilyHikariContent } from "./content-developer";
import { fluxPurrContent, isoUsbHubContent, tuckmarkContent } from "./content-device";
import { isolappurrContent, loadlynxContent, mainsAegisContent } from "./content-hardware";
import { dockrevContent, oidruneContent, xpContent } from "./content-operations";
import {
  blog26Content,
  kaisoumailContent,
  pastePresetContent,
  spotiBindContent,
  televyBackupContent,
} from "./content-web";
import type { HandwrittenProjectContent } from "./types";

export const handwrittenProjectContent: Record<string, HandwrittenProjectContent> = {
  "tavily-hikari": tavilyHikariContent,
  "octo-rill": octoRillContent,
  kaisoumail: kaisoumailContent,
  "blog-26": blog26Content,
  "paste-preset": pastePresetContent,
  "spoti-bind": spotiBindContent,
  "televy-backup": televyBackupContent,
  loadlynx: loadlynxContent,
  "mains-aegis": mainsAegisContent,
  "isolappurr-usb-hub": isolappurrContent,
  tuckmark: tuckmarkContent,
  "flux-purr": fluxPurrContent,
  "iso-usb-hub": isoUsbHubContent,
  dockrev: dockrevContent,
  oidrune: oidruneContent,
  xp: xpContent,
};
