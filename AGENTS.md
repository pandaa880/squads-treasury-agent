# AGENTS.md

Guidance for AI coding agents (and humans) working in this repo. Private notes live outside it (`../`).

> **Status (2026-12-10): D1 Squads devnet spike.** TypeScript on Node 24 (runs `.ts` directly), pnpm,
> vitest, oxlint + oxfmt. `src/squads/` builds and proposes vault transfers; `scripts/` drive devnet.

## What this project is

Squads Treasury Agent: an agent that watches a Squads multisig treasury, checks it against a written
policy, explains risks with CoinGecko data, and drafts Squads proposals for members to approve.
Entry for the Long Tail hackathon (AI Agents track). v1 runs on devnet and rebalances between vaults
of one multisig; a mainnet Jupiter swap proposal is a stretch goal.

## Trust model (proposed — confirm in planning)

- **Trusted:** multisig members' keys, the Squads program, the policy file the members wrote.
- **Untrusted:** the LLM, CoinGecko responses (can be stale or wrong), RPC, our cron runner,
  Telegram.
- The question for every change: _if the LLM is wrong or manipulated, or our runner is compromised,
  can money leave without a member threshold approving it?_ The answer must be no.

## Invariants (proposed — confirm in planning)

1. **The agent cannot move money.** Its key is a member with Initiate permission only: no Vote, no
   Execute. Funds move only after the threshold of human members approve.
2. **The model never produces amounts, addresses or transactions.** Code computes amounts from the
   policy and builds instructions; the model only picks one of the remedies the policy offers.
3. **Destinations are allowlisted** in the policy (v1: the multisig's own vaults only).
4. **Every number in agent text is cited** (endpoint + timestamp) and checked against the source
   snapshot; uncited numbers fail the run.
5. **Stale or missing data → no proposal**, only an alert saying why.
6. **Idempotent proposals:** one open proposal per breach; reruns don't duplicate.
7. **No key in the repo or the browser:** CoinGecko, LLM and Telegram keys and keypairs stay in `.env`
   or the runner's secrets; scan history before every push.
8. **Amounts are integer base units** (`bigint`) with decimals from the chain; no float maths on amounts.
9. **CoinGecko attribution** wherever its data is shown; respect 500 RPM, cache responses.

## Working rules

- Small readable functions, KISS/DRY/YAGNI. TS tooling: oxlint + oxfmt (not ESLint/Prettier/Biome).
- Evals run in CI and gate merges; tests use captured real responses as fixtures.
- One PR per module; git-flow into `develop`; never commit to `main`/`develop`.
- Ask before installing any package. Free-tier hosting only.
- Never put the user's own wallet or multisig addresses in fixtures, docs or posts.
