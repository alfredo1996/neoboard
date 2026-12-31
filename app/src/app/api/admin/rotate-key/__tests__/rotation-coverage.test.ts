/**
 * Key-rotation coverage guard (#2606).
 *
 * rotate-key re-encrypts a hand-kept list of columns. A column holding
 * ciphertext that the list misses still reads while ENCRYPTION_KEY_OLD is set,
 * then is lost for good once the operator drops the old key. Two checks:
 *
 * 1. every `*Encrypted` column in schema.ts is selected and written by the route;
 * 2. `encrypt` / `encryptJson` (imported from the crypto module, aliased or
 *    not) are called only from an allowlisted file, so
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
  // A first start's connection, in the same column (#2692).
  "lib/auth/first-start.ts": 1,
  "app/api/model-provider/route.ts": 1,
  "app/api/sso-providers/route.ts": 2,
};

const parseText = (name: string, text: string) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const parse = (path: string) => parseText(path, readFileSync(path, "utf8"));

const propName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))
    ? p.name.text
    : undefined;

/**
 * Every `table.column` where column ends in "Encrypted": any such property
 * inside a pgTable(...) call, whatever the declaration shape (object literal,
 * callback form). One outside every pgTable call (a spread of shared columns)
 * throws, so a shape this parser cannot read fails loudly, as
 * tenant-scope.test.ts does (#1626).
 */
export function encryptedColumns(text: string): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node, table: string | undefined): void => {
    let current = table;
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "pgTable"
    ) {
      let owner: ts.Node = n.parent;
      while (!ts.isVariableDeclaration(owner) && !ts.isSourceFile(owner))
        owner = owner.parent;
      current = ts.isVariableDeclaration(owner) ? owner.name.getText() : "?";
    }
    if (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) {
      const name = propName(n);
      if (name?.endsWith("Encrypted")) {
        if (current === undefined)
          throw new Error(
            `${name} sits outside every pgTable() call: teach rotation-coverage.test.ts this shape`,
          );
        out.push(`${current}.${name}`);
      }
    }
    ts.forEachChild(n, (c) => visit(c, current));
  };
  visit(parseText("schema.ts", text), undefined);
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
          const name = propName(p);
          if (name) written.add(`${recv.arguments[0].text}.${name}`);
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

const CRYPTO_FNS = new Set(["encrypt", "encryptJson"]);

/**
 * Calls of encrypt/encryptJson as imported from the crypto module, through a
 * named import (aliased or not) or a namespace import.
 */
function countEncryptCalls(text: string): number {
  const sf = parseText("f.ts", text);
  const locals = new Set<string>();
  const namespaces = new Set<string>();
  for (const st of sf.statements) {
    if (
      !ts.isImportDeclaration(st) ||
      !ts.isStringLiteral(st.moduleSpecifier) ||
      !st.moduleSpecifier.text.endsWith("/crypto") ||
      !st.importClause?.namedBindings
    )
      continue;
    const nb = st.importClause.namedBindings;
    if (ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
    else
      for (const el of nb.elements)
        if (CRYPTO_FNS.has((el.propertyName ?? el.name).text))
          locals.add(el.name.text);
  }
  let count = 0;
  // Re-exports from the crypto module: `export *`, or naming encrypt/encryptJson.
  for (const st of sf.statements)
    if (
      ts.isExportDeclaration(st) &&
      st.moduleSpecifier &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.moduleSpecifier.text.endsWith("/crypto") &&
      (!st.exportClause ||
        (ts.isNamedExports(st.exportClause) &&
          st.exportClause.elements.some((el) =>
            CRYPTO_FNS.has((el.propertyName ?? el.name).text),
          )))
    )
      count++;
  // ponytail: in a file that import()s the crypto module, any `.encrypt` access or
  // `{ encrypt }` binding counts; a value passed on under another name is not followed.
  let dynamicImport = false;
  let dynamicHits = 0;
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      n.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteral(n.arguments[0]) &&
      n.arguments[0].text.endsWith("/crypto")
    )
      dynamicImport = true;
    if (
      (ts.isPropertyAccessExpression(n) && CRYPTO_FNS.has(n.name.text)) ||
      (ts.isBindingElement(n) &&
        CRYPTO_FNS.has(((n.propertyName ?? n.name) as ts.Identifier).text))
    )
      dynamicHits++;
    if (ts.isCallExpression(n)) {
      const e = n.expression;
      if (ts.isIdentifier(e) && locals.has(e.text)) count++;
      else if (
        ts.isPropertyAccessExpression(e) &&
        ts.isIdentifier(e.expression) &&
        namespaces.has(e.expression.text) &&
        CRYPTO_FNS.has(e.name.text)
      )
        count++;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return count + (dynamicImport ? dynamicHits : 0);
}

const SCHEMA = readFileSync(join(APP_SRC, "lib", "db", "schema.ts"), "utf8");

describe("key rotation covers every encrypted column (#2606)", () => {
  it("finds the encrypted columns it is meant to guard", () => {
    expect(encryptedColumns(SCHEMA).length).toBeGreaterThanOrEqual(3);
  });

  it.each(encryptedColumns(SCHEMA))(
    "rotate-key selects and writes %s",
    (col) => {
      const { selected, written } = routeCoverage();
      expect(selected.has(col), `rotate-key does not select ${col}`).toBe(true);
      expect(
        written.has(col),
        `rotate-key does not write ${col} in .update().set()`,
      ).toBe(true);
    },
  );

  it.each([
    [
      "an object literal",
      'export const t = pgTable("t", { fooEncrypted: text("f") });',
    ],
    [
      "the callback form",
      'export const t = pgTable("t", (c) => ({ fooEncrypted: c.text("f") }));',
    ],
    [
      "a quoted name",
      'export const t = pgTable("t", { "fooEncrypted": text("f") });',
    ],
  ])("sees an encrypted column declared as %s", (_label, src) => {
    expect(encryptedColumns(src)).toEqual(["t.fooEncrypted"]);
  });

  it("throws on an encrypted column outside every pgTable call", () => {
    const src =
      'const s = { fooEncrypted: text("f") };\nexport const t = pgTable("t", { ...s });';
    expect(() => encryptedColumns(src)).toThrow(/outside every pgTable/);
  });

  it.each([
    [
      "a named import",
      'import { encrypt } from "@/lib/crypto/crypto";\nencrypt (x);',
      1,
    ],
    [
      "an aliased import",
      'import { encryptJson as seal } from "./crypto";\nseal(x);',
      1,
    ],
    [
      "a namespace import",
      'import * as c from "@/lib/crypto/crypto";\nc.encrypt(x);',
      1,
    ],
    ["an unrelated encrypt", "function encrypt() {}\nencrypt(x);", 0],
    [
      "a re-export",
      'export { encrypt as seal } from "@/lib/crypto/crypto";',
      1,
    ],
    ["a star re-export", 'export * from "@/lib/crypto/crypto";', 1],
    [
      "a dynamic import, property access",
      '(await import("@/lib/crypto/crypto")).encrypt(x);',
      1,
    ],
    [
      "a dynamic import, destructured alias",
      'const { encrypt: seal } = await import("@/lib/crypto/crypto");\nseal(x);',
      1,
    ],
    [
      "a dynamic import bound through Promise.all",
      'const [c] = await Promise.all([import("@/lib/crypto/crypto")]);\nc.encryptJson(x);',
      1,
    ],
    [
      "a decrypt-only dynamic import",
      'const c = await import("@/lib/crypto/crypto");\nc.decryptJson(x);',
      0,
    ],
  ])("counts a call through %s", (_label, src, n) => {
    expect(countEncryptCalls(src)).toBe(n);
  });

  it("calls encrypt( / encryptJson( only from allowlisted files", () => {
    const found: Record<string, number> = {};
    for (const file of walk(APP_SRC)) {
      const rel = relative(APP_SRC, file).split(sep).join("/");
      if (file === ROUTE) continue;
      const text = readFileSync(file, "utf8");
      if (!text.includes("crypto")) continue;
      const n = countEncryptCalls(text);
      if (n) found[rel] = n;
    }
    expect(found).toEqual(ENCRYPT_CALLS);
  });
});
