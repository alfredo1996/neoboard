/** The whole of a model's name and its id, for a tooltip. */
export const modelTitle = (id: string, name: string) => `${name} (${id})`;

/**
 * A model's name in a list (#2854), cut when long. The tooltip holds the whole
 * of it and the id; two of one name also show their ids.
 */
export function ModelName({
  id,
  name,
  repeated,
}: Readonly<{ id: string; name: string; repeated: boolean }>) {
  return (
    <span className="flex min-w-0 gap-1.5" title={modelTitle(id, name)}>
      <span className="truncate">{name}</span>
      {repeated && (
        <span className="max-w-[50%] shrink-0 truncate text-muted-foreground">
          {id}
        </span>
      )}
    </span>
  );
}

/** The names more than one model of a list goes by. */
export function repeatedNames(
  models: readonly { id: string; name?: string }[],
): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { id, name = id } of models) {
    (seen.has(name) ? repeated : seen).add(name);
  }
  return repeated;
}
