/**
 * Tool-capability prerequisite rules shared by the PAT admin UI and the server.
 * A capability listed here is only effective when every transitive prerequisite
 * is granted alongside it.
 */
export const PAT_SCOPES = [
  "content.read_public",
  "content.read_private",
  "content.write",
  "content.publish",
  "content.history",
  "comment.create",
  "comment.moderate",
  "config.read",
  "config.write",
  "media.upload",
  "ai.invoke",
] as const;

export type PatScope = (typeof PAT_SCOPES)[number];

export function isPatScope(value: unknown): value is PatScope {
  return typeof value === "string" && (PAT_SCOPES as readonly string[]).includes(value);
}

export const PAT_SCOPE_PREREQUISITES: Readonly<Record<string, readonly string[]>> = {
  "content.read_private": ["content.read_public"],
  "content.write": ["content.read_private"],
  "content.publish": ["content.read_private"],
  "content.history": ["content.read_private"],
};

export function patScopePrerequisites(scope: string): readonly string[] {
  return PAT_SCOPE_PREREQUISITES[scope] ?? [];
}

/** Transitive prerequisites of one scope, excluding the scope itself. */
export function patScopePrerequisiteClosure(scope: string): string[] {
  const result: string[] = [];
  const visit = (current: string) => {
    for (const prerequisite of patScopePrerequisites(current)) {
      if (result.includes(prerequisite)) continue;
      result.push(prerequisite);
      visit(prerequisite);
    }
  };
  visit(scope);
  return result;
}

/** Prerequisites referenced by the selected scopes that are not themselves selected. */
export function missingPatScopePrerequisites(scopes: readonly string[]): string[] {
  const missing: string[] = [];
  for (const scope of scopes) {
    for (const prerequisite of patScopePrerequisiteClosure(scope)) {
      if (!scopes.includes(prerequisite) && !missing.includes(prerequisite)) {
        missing.push(prerequisite);
      }
    }
  }
  return missing;
}

export function isPatScopeRequiredBy(prerequisite: string, scope: string): boolean {
  return patScopePrerequisiteClosure(scope).includes(prerequisite);
}
