import { registerTools } from "../registry";
import type { AnyToolDescriptor } from "../types";
import { aiTools } from "./ai";
import { commentTools } from "./comment";
import { configTools } from "./config";
import { contentTools } from "./content";
import { mediaTools } from "./media";
import { playbookTools } from "./playbook";
import { searchTools } from "./search";

export const catalogTools: AnyToolDescriptor[] = [
  ...contentTools,
  ...configTools,
  ...searchTools,
  ...aiTools,
  ...commentTools,
  ...playbookTools,
  ...mediaTools,
];

// Importing this module is the catalog registration point for every adapter.
registerTools(...catalogTools);
