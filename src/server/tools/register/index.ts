import { registerTools } from "../registry";
import type { AnyToolDescriptor } from "../types";
import { aiTools } from "./ai";
import { commentTools } from "./comment";
import { configTools } from "./config";
import { contentTools } from "./content";
import { historyTools } from "./history";
import { mediaTools } from "./media";
import { playbookTools } from "./playbook";
import { searchTools } from "./search";
import { tagTools } from "./tag";

export const catalogTools: AnyToolDescriptor[] = [
  ...contentTools,
  ...historyTools,
  ...configTools,
  ...searchTools,
  ...aiTools,
  ...commentTools,
  ...playbookTools,
  ...mediaTools,
  ...tagTools,
];

// Importing this module is the catalog registration point for every adapter.
registerTools(...catalogTools);
