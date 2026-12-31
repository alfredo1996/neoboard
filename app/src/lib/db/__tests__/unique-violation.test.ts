import { describe, it, expect } from "vitest";
import { DrizzleQueryError } from "drizzle-orm";
import { isUniqueViolation } from "../unique-violation";

// postgres-js puts the SQLSTATE in `code` and the constraint in
// `constraint_name`; drizzle wraps that error as `cause`.
const driverError = (fields: object) =>
  Object.assign(new Error("duplicate key value"), fields);
const wrapped = (fields: object) =>
  new DrizzleQueryError("insert into t", [], driverError(fields));
const violation = { code: "23505", constraint_name: "t_name_unique" };

describe("isUniqueViolation", () => {
  it.each<[string, unknown, string | undefined, boolean]>([
    ["the asked constraint", wrapped(violation), "t_name_unique", true],
    ["another constraint", wrapped(violation), "t_pkey", false],
    ["no constraint asked", wrapped(violation), undefined, true],
    ["an unwrapped driver error", driverError(violation), undefined, true],
    ["no name, one asked", wrapped({ code: "23505" }), "t_name_unique", false],
    ["another SQLSTATE", wrapped({ code: "23503" }), undefined, false],
    ["a non-object", "23505", undefined, false],
    ["null", null, undefined, false],
    ["a cause two deep", { cause: wrapped(violation) }, undefined, false],
  ])("%s", (_, error, constraint, expected) => {
    expect(isUniqueViolation(error, constraint)).toBe(expected);
  });
});
