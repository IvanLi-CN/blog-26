# History

- Before this topic, remote MCP tools in `src/server/mcp.ts` and assistant tools in `src/server/assistant/pi-answer.ts` maintained separate schemas, authorization checks, and partially duplicated search behavior. The historical contracts remain in [remote-mcp](../remote-mcp/SPEC.md) and [site-knowledge-assistant](../site-knowledge-assistant/SPEC.md).
- This topic consolidates those entry points behind one tool catalog, adds content lifecycle and capability scopes, and introduces the public command box.
- The implementation, verification commands, and committed visual evidence are recorded in [IMPLEMENTATION.md](./IMPLEMENTATION.md).
