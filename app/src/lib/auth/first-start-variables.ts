/**
 * Whether the environment asks for more than an admin at first start (#2692).
 * Apart from the step itself and importing nothing, so a start that asks for
 * none of it loads none of it.
 */

/**
 * The connection and folder variables that hold a value. Blank is unset:
 * compose passes every listed variable, empty when the operator set none.
 */
export function firstStartVariables(
  env: Record<string, string | undefined> = process.env,
): string[] {
  return Object.keys(env).filter(
    (key) =>
      (key.startsWith("BOOTSTRAP_CONNECTION_") ||
        key === "BOOTSTRAP_DASHBOARDS_DIR") &&
      env[key]?.trim(),
  );
}
