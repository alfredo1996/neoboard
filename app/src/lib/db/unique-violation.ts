// No imports: routes read this without loading anything else.

/**
 * A unique-constraint violation (SQLSTATE 23505), of `constraint` if one is
 * named. Read from the driver's error, which drizzle wraps as `cause`: its own
 * message holds only the query.
 */
export function isUniqueViolation(
  error: unknown,
  constraint?: string,
): boolean {
  type DriverError = { code?: string; constraint_name?: string };
  const e = error as (DriverError & { cause?: DriverError }) | undefined;
  const driver = e?.code === "23505" ? e : e?.cause;
  return (
    driver?.code === "23505" &&
    (!constraint || driver.constraint_name === constraint)
  );
}
