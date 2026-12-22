export interface TagCompletionPosition {
  parent: {
    isTextblock: boolean;
    type: { spec: { code?: boolean | null } };
  };
  marks: () => ReadonlyArray<{ type: { spec: { code?: boolean | null } } }>;
}

export function isTagCompletionBlocked($from: TagCompletionPosition): boolean {
  return (
    !$from.parent.isTextblock ||
    Boolean($from.parent.type.spec.code) ||
    $from.marks().some((mark) => Boolean(mark.type.spec.code))
  );
}
