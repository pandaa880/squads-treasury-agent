# ADR 0001: Agent permissions: propose by default, capped autonomy via spending limits

- Status: accepted (2026-12-11); spending limit built 2026-12-12 (D4, not yet run on devnet)
- Context: Squads v4 multisig treasury; the agent runs unattended (cron) and uses an LLM.

## Context

The agent reads untrusted data (CoinGecko token names and metadata, RPC) and passes some of it to an
LLM. Its key lives in a cron runner's secrets. Both can fail: the model can be wrong or
prompt-injected, and the runner or its secrets can leak. A team uses a multisig so that no single key
moves funds. The hackathon allows agents to move funds on their own, so this is our design choice,
not a rule.

Options considered:

|                                   | A: propose only | B: propose + capped            | C: free within our policy |
| --------------------------------- | --------------- | ------------------------------ | ------------------------- |
| Acts without a human              | no              | small routine moves            | everything                |
| What enforces safety              | Squads program  | Squads program (cap)           | our code only             |
| Worst case if the agent key leaks | junk proposals  | up to the cap, own vaults only | whole treasury            |

## Decision

**B.**

1. The agent key is a multisig member with **Initiate permission only** (no Vote, no Execute). Every
   move outside the cap is a proposal that the human threshold approves.
2. For small, routine rebalances (for example, topping up the operating vault from the reserve),
   members may set a **Squads spending limit** by threshold vote: a token, an amount per period, the
   agent key as the only spending-limit member, and destinations limited to the treasury's own vaults.
   The Squads program enforces the cap. Built in D4 (`src/squads/spending-limit.ts`):
   - **Covered flow: runway top-ups only.** One stablecoin (devnet: tUSDC), from the reserve vault
     (1) to the operating vault (0), cap per day (default 2,000 tUSDC, to be confirmed by the
     members). These are small, frequent and low-risk: stablecoin between the treasury's own vaults.
   - **Not covered: volatility moves** (volatile tokens, vault 0 → 1). They are rarer, larger and
     price-dependent, so they stay proposals. The on-chain limit encodes the flow (one mint, one source
     vault, one destination), so the router cannot send any other move to it.
   - The agent routes a transfer to the limit only when the program would accept it (same multisig,
     agent is a limit member, same mint and source vault, destination listed, amount within what is
     left after the period reset) and the policy run has fresh data (invariant 5). Otherwise it
     proposes.
3. Proposal rent: the multisig's `rentCollector` is the proposer key, so rent for executed, rejected
   or cancelled proposals can be reclaimed to the key that paid it.

## Consequences

- A wrong, manipulated or leaked agent can move at most the spending-limit cap, and only between the
  treasury's own vaults. Everything else needs the human threshold. **Worst case with a leaked agent
  key: the cap per period (2,000 tUSDC a day by default), from the reserve vault to the operating
  vault only.** The funds stay inside the multisig; members can then remove the limit by vote.
- The limit's only member is the agent key; the human members add, change or remove it by a
  config proposal they approve and execute with their own keys. Using it needs no Vote or Execute
  permission (the spending-limit membership is separate from multisig permissions).
- The cap is enforced on-chain, so a bug in our policy engine cannot raise it.
- Members can change or remove the limit through a normal multisig vote.
- Still possible with a leaked agent key (verified on devnet 2026-12-11, `pnpm devnet:prove`):
  - Spend the agent's own SOL on proposal rent. Keep that balance small and rate-limit proposals.
    Closing finished proposals is permissionless, so the agent can reclaim its rent itself.
  - Flood members with junk proposals. The agent cannot reject or cancel them (both refused with
    `Unauthorized`), so members must reject them.
  - Create config-change proposals (allowed), for example adding a member or lowering the threshold.
    They still need the human threshold, so members must read config proposals carefully.
- Our multisig has no config authority (`configAuthority: null`), so the spending limit is added by a
  config proposal (`configTransactionCreate` with an `AddSpendingLimit` action) that the human threshold
  approves. The docs' `multisigAddSpendingLimit` helper only works for a controlled multisig (one with
  a config authority), which we don't use.
- `spendingLimitUse` and `AddSpendingLimit` in `@sqds/multisig` 2.1.4 take amounts as JS numbers.
  We convert from `bigint` with a checked conversion (reject above `Number.MAX_SAFE_INTEGER`).
- The period reset mirrors the program: after strictly more than one period since `lastReset`, the
  remaining amount is the full cap again (day = 86,400 s, month = 30 days). Callers pass the cluster
  clock (Clock sysvar `unix_timestamp`); if it is unavailable they fail closed and assume no reset.
  `buildSpendingLimitUse` defaults to `lastReset` (no reset) when no time is given.
- Squads proof on devnet (2026-12-11, `pnpm devnet:prove`): the agent key's `proposalReject`,
  `proposalApprove`, `proposalCancel` and `vaultTransactionExecute` all fail with `Unauthorized`
  (6004); `vaultTransactionAccountsClose` and `configTransactionCreate` succeed.
- D4 checks for spending limits: `spendingLimitUse` likely needs the destination token account to
  exist already, and removing a limit likely sends its rent to the rent collector (both unverified). `pnpm devnet:spend` checks the destination token account exists
  before sending.
