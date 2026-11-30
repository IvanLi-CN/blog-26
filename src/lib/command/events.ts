/** Window events that connect the command box to its triggers and the assistant. */

export const PUBLIC_COMMAND_BOX_OPEN_EVENT = "public-command-box:open";
export const PUBLIC_ASSISTANT_OPEN_EVENT = "public-assistant:open";

export type CommandBoxOpenDetail = {
  text?: string;
};

export type AssistantOpenDetail = {
  prompt?: string;
};
