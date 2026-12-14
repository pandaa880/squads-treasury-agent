import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every script that loads a key must prove the RPC is devnet before the first key is loaded.
const dir = join(import.meta.dirname, "..", "scripts");
// Any direct key read counts, with spaces or optional calls, and an alias (`= loadKeypair`).
const KEY_READ =
  /\b(?:loadKeypair|loadProposerKeypair|keypairPath|fromSecretKey|fromSeed)\s*(?:\?\.)?\s*\(|=\s*loadKeypair\b/;
// The guard counts only as a top-level statement (column 0), not inside a function or string.
const GUARD = /^(?:const \w+ = )?await assertDevnet\(/m;
// Block comments, then line comments that are not part of a URL ("https://…").
const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
// Scripts that load a key inside a function: each names where devnet is checked before any send.
const RUNTIME_GUARD: Record<string, string> = {
  "run-agent.ts": "assertCanSend: async () => { await assertDevnet(connection);",
};
const keyScripts = readdirSync(dir, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.(?:ts|mts|js|mjs)$/.test(f))
  .map((f) => ({ f, src: withoutComments(readFileSync(join(dir, f), "utf8")) }))
  .filter(({ src }) => KEY_READ.test(src));
const staticScripts = keyScripts.filter(({ f }) => !(f in RUNTIME_GUARD));
// The exact set of key-loading scripts: one that drops out of the check (comment stripping, an
// unusual key read) fails here instead of going unchecked. Update it when a script is added.
const KEY_SCRIPTS = [
  "add-spending-limit.ts",
  "propose-suspicious.ts",
  "propose-transfer.ts",
  "prove-agent-limits.ts",
  "run-agent.ts",
  "set-time-lock.ts",
  "setup-devnet.ts",
  "spend.ts",
  "vote.ts",
];

/** True when a source loads a key without a top-level guard first. */
const flagged = (src: string) => {
  const s = withoutComments(src);
  return KEY_READ.test(s) && !(s.search(GUARD) > -1 && s.search(GUARD) < s.search(KEY_READ));
};

describe("scripts that load a key", () => {
  it("are exactly the known set (none drops out of the check)", () => {
    expect(keyScripts.map(({ f }) => f).toSorted()).toEqual(KEY_SCRIPTS);
  });

  it.each(staticScripts)("$f checks for devnet before loading a key", ({ src }) => {
    const guard = src.search(GUARD);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(src.search(KEY_READ));
  });

  it.each(keyScripts.filter(({ f }) => f in RUNTIME_GUARD))(
    "$f checks for devnet before sending",
    ({ f, src }) => {
      expect(src.replaceAll(/\s+/g, " ")).toContain(RUNTIME_GUARD[f]!.replaceAll(/\s+/g, " "));
    },
  );

  it("is not fooled by a URL on the key line, a nested guard or a spaced call", () => {
    expect(flagged('const rpc = "https://x"; const kp = loadKeypair("a");')).toBe(true);
    expect(flagged("async function f() {\n  await assertDevnet(c);\n}\nloadKeypair ('a');")).toBe(
      true,
    );
    expect(flagged("const lk = loadKeypair;\nlk('a');")).toBe(true);
    expect(flagged("await assertDevnet(c);\nloadKeypair('a');")).toBe(false);
  });
});
