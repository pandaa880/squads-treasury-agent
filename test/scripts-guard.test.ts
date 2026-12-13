import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every script that loads a key must prove the RPC is devnet before the first key is loaded.
const dir = join(import.meta.dirname, "..", "scripts");
const keyScripts = readdirSync(dir)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => ({ f, src: readFileSync(join(dir, f), "utf8") }))
  .filter(({ src }) => src.includes("loadKeypair("));

describe("scripts that load a key", () => {
  it("exist (the check is not vacuous)", () => {
    expect(keyScripts.length).toBeGreaterThan(0);
  });

  it.each(keyScripts)("$f checks for devnet before loading a key", ({ src }) => {
    const guard = src.indexOf("await assertDevnet(");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(src.indexOf("loadKeypair("));
  });
});
