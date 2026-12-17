/**
 * Key-rotation coverage guard (#2606).
 *
 * rotate-key re-encrypts a hand-kept list of columns. A column holding
 * ciphertext that the list misses still reads while ENCRYPTION_KEY_OLD is set,
 * then is lost for good once the operator drops the old key. Two checks:
 *
 * 1. every `*Encrypted` column in schema.ts is selected and written by the route;
 * 2. `encrypt(` / `encryptJson(` are called only from an allowlisted file, so
 *    ciphertext cannot sit in a column check 1 does not see. A new call site
 *    fails until its column follows the `*Encrypted` convention and the entry
 *    is added here.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP_SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
);
const ROUTE = join(APP_SRC, "app", "api", "admin", "rotate-key", "route.ts");

/** file (relative to app/src, "/" separators) → exact number of calls. */
const ENCRYPT_CALLS: Record<string, number> = {
  "app/api/connections/route.ts": 1,
  "app/api/connections/[id]/route.ts": 1,
  "app/api/model-provider/route.ts": 1,
  "app/api/sso-providers/route.ts": 2,
};

const parse = (path: string) =>
  ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

/** Every `table.column` where column ends in "Encrypted", from schema.ts. */
function encryptedColumns(): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "pgTable"
    ) {
      let owner: ts.Node = n.parent;
      while (!ts.isVariableDeclaration(owner) && !ts.isSourceFile(owner))
        owner = owner.parent;
      const table = ts.isVariableDeclaration(owner)
        ? owner.name.getText()
        : "?";
      const cols = n.arguments[1];
      if (cols && ts.isObjectLiteralExpression(cols)) {
        for (const p of cols.properties) {
          if (
            p.name &&
            ts.isIdentifier(p.name) &&
            p.name.text.endsWith("Encrypted")
          ) {
            out.push(`${table}.${p.name.text}`);
          }
        }
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(parse(join(APP_SRC, "lib", "db", "schema.ts")));
  return out;
}

/** What the route selects (`table.column` inside .select()) and writes (.update(table).set({column})). */
function routeCoverage() {
  const selected = new Set<string>();
  const written = new Set<string>();
  const visit = (n: ts.Node, inSelect: boolean): void => {
    let inside = inSelect;
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      const fn = n.expression;
      if (fn.name.text === "select") inside = true;
      const recv = fn.expression;
      if (
        fn.name.text === "set" &&
        ts.isCallExpression(recv) &&
        ts.isPropertyAccessExpression(recv.expression) &&
        recv.expression.name.text === "update" &&
        ts.isIdentifier(recv.arguments[0]) &&
        ts.isObjectLiteralExpression(n.arguments[0])
      ) {
        for (const p of n.arguments[0].properties) {
          if (p.name && ts.isIdentifier(p.name))
            written.add(`${recv.arguments[0].text}.${p.name.text}`);
        }
      }
    }
    if (
      inside &&
      ts.isPropertyAccessExpression(n) &&
      ts.isIdentifier(n.expression)
    ) {
      selected.add(`${n.expression.text}.${n.name.text}`);
    }
    ts.forEachChild(n, (c) => visit(c, inside));
  };
  visit(parse(ROUTE), false);
  return { selected, written };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== "__tests__" && name !== "node_modules") walk(full, out);
    } else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe("key rotation covers every encrypted column (#2606)", () => {
  it("finds the encrypted columns it is meant to guard", () => {
    expect(encryptedColumns().length).toBeGreaterThanOrEqual(3);
  });

  it.each(encryptedColumns())("rotate-key selects and writes %s", (col) => {
    const { selected, written } = routeCoverage();
    expect(selected.has(col), `rotate-key does not select ${col}`).toBe(true);
    expect(
      written.has(col),
      `rotate-key does not write ${col} in .update().set()`,
    ).toBe(true);
  });

  it("calls encrypt( / encryptJson( only from allowlisted files", () => {
    const found: Record<string, number> = {};
    for (const file of walk(APP_SRC)) {
      const rel = relative(APP_SRC, file).split(sep).join("/");
      if (rel.startsWith("lib/crypto/") || file === ROUTE) continue;
      const text = readFileSync(file, "utf8");
      if (!/\bencrypt(Json)?\(/.test(text)) continue;
      const visit = (n: ts.Node): void => {
        if (
          ts.isCallExpression(n) &&
          ts.isIdentifier(n.expression) &&
          (n.expression.text === "encrypt" ||
            n.expression.text === "encryptJson")
        ) {
          found[rel] = (found[rel] ?? 0) + 1;
        }
        ts.forEachChild(n, visit);
      };
      visit(parse(file));
    }
    expect(found).toEqual(ENCRYPT_CALLS);
  });
});
