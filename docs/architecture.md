# Architecture

Status: D4 (devnet): the full unattended run (`pnpm run:agent`, cron every 6 hours). The hosted
workflow has been paused since 22 Dec 2026. Each PR updates this file.

## System view

```mermaid
flowchart LR
  subgraph Untrusted
    CG[CoinGecko API]
    LLM[LLM]
    RPC[Solana RPC]
    TG[Telegram]
    GHA[GitHub Actions cron]
  end
  subgraph Agent["Agent run: pnpm run:agent"]
    R[Snapshot: balances + prices] --> P[Policy engine: code]
    RV[Review pending proposals]
    P -->|breaches + one combined plan| AD[Adapter: facts + options]
    RV -->|findings as facts| AD
    AD --> E[LLM picks an option + explains]
    E --> C[Citation check, else template]
    C --> ACT[Act: plan option only, skip open keys, chooseRoute]
    ACT --> REP[Report: site/report.json + report.html]
  end
  subgraph Squads["Squads v4 multisig (on-chain)"]
    PR[Proposal] -->|threshold of humans| X[Execute]
    SL[Spending limit: capped]
  end
  GHA --> Agent
  CG --> R
  RPC --> R
  RPC --> RV
  LLM <--> E
  ACT -->|over the cap or no limit| PR
  ACT -->|within the cap| SL
  REP --> TG
  REP --> PAGES[GitHub Pages]
```

Built so far: everything in the diagram, on devnet. Building and proposing a transfer, exact money
maths, CoinGecko reads, the treasury snapshot, the policy engine (`pnpm devnet:check`), the
spending-limit route, proposal review, the LLM explain step with its citation check and evals, the
report page, and the runner with Telegram and the cron.

## On-chain account model (Squads v4)

- **Multisig account = the rules.** Members and their permissions (Initiate, Vote, Execute), the
  threshold, a proposal counter, the time lock, an optional config authority and the rent collector.
  It holds no funds.
- **Vaults = where funds sit.** Each vault is an address derived from the multisig + an index (0–255).
  A vault has **no private key**: only the Squads program can sign for it, in two cases: when a member
  with Execute permission executes an approved proposal (after any time lock), or when a spending-limit
  member uses a spending limit the members configured (capped amount, listed destinations).
- **Members control vaults together, through proposals.** All vaults share the same members and
  threshold. Vault 0 (operating) and vault 1 (reserve) are our convention, not a program concept.
- **Our devnet setup:** threshold 2 of 3 humans, the agent with Initiate only, no config authority,
  rent collector = the agent key, time lock 0 until members run `pnpm devnet:timelock` (sets the
  policy's `minTimeLockSeconds`, 60 s; see "Time lock" below).

```mermaid
flowchart TB
  subgraph MS["Multisig account (rules, no funds)"]
    direction TB
    M1["member-1: Initiate, Vote, Execute"]
    M2["member-2: Initiate, Vote, Execute"]
    M3["member-3: Initiate, Vote, Execute"]
    AG["agent key: Initiate only"]
    TH["threshold 2 · proposal counter · time lock"]
  end
  subgraph V0["Vault 0 (operating), no private key"]
    T0["token accounts: tUSDC, tJUP, tBONK"]
  end
  subgraph V1["Vault 1 (reserve), no private key"]
    T1["token accounts: tUSDC, tJUP, tBONK"]
  end
  P["Proposal #n + vault transaction"]
  AG -->|creates| P
  M1 -->|approves| P
  M2 -->|approves| P
  M1 -->|"executes (Execute permission)"| P
  P -->|"approved, after time lock: program signs as vault 0"| V0
  V0 -->|transfer| V1
  MS -. "derives index 0" .-> V0
  MS -. "derives index 1" .-> V1
```

The agent can only create proposals; approving and executing need Vote and Execute, which only the
humans hold. The spending limit (ADR 0001, section below) is the one capped exception.

## Trust boundaries

- **Trusted:** the members' keys, the Squads program, the policy file the members wrote.
- **Untrusted:** the LLM, CoinGecko data, RPC, our cron runner, Telegram.
- The agent key can only propose and spend within the member-set cap. See
  [ADR 0001](adr/0001-agent-permissions.md).

## Modules

| Path                            | Role                                                                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/config.ts`                 | Settings, keypair loading (never logged), Explorer links                                                                                                                 |
| `src/money/index.ts`            | Exact price × amount maths: decimal strings → `bigint` micro-USD, bps, USD → base units (round down)                                                                     |
| `src/solana/send.ts`            | Send one v0 transaction (optional lookup tables), confirm, throw on error                                                                                                |
| `src/squads/permissions.ts`     | `memberAll` (humans), `memberInitiateOnly` (agent)                                                                                                                       |
| `src/squads/transfer.ts`        | Pure: build the vault's inner `transferChecked`; allowlist, `bigint` amounts                                                                                             |
| `src/squads/propose.ts`         | Vault transaction + proposal in one atomic transaction; vault/message check; status                                                                                      |
| `src/squads/vote.ts`            | Approve, reject, cancel, execute (human side, demo fallback); close (anyone)                                                                                             |
| `src/coingecko/client.ts`       | Pro or Demo GET: key only in the header, per-run cache, 429 backoff, 30 s timeout retried once, exact number text                                                        |
| `src/coingecko/parse.ts`        | Runtime checks for the 3 onchain responses; bad fields → missing, never $0                                                                                               |
| `src/coingecko/market.ts`       | Prices (1 batched call) + risk + liquidity per token, in parallel; failures and null fields → problems                                                                   |
| `src/treasury/balances.ts`      | Vault SOL + SPL balances from RPC; decimals from the mint account                                                                                                        |
| `src/treasury/snapshot.ts`      | Holdings valued at CoinGecko prices + market data + problems (pure builder)                                                                                              |
| `src/treasury/price-mints.ts`   | Mainnet mint each devnet test token is priced by                                                                                                                         |
| `src/policy/load.ts`            | `policy.json` → typed `Policy`; every key required, unknown keys rejected, errors name the field                                                                         |
| `src/policy/freshness.ts`       | Snapshot problems → `missing_data`; sources older than `maxDataAgeSeconds` → `stale_data` (block transfers)                                                              |
| `src/policy/rebalance.ts`       | Runway then volatility: breaches + transfer remedies, rounded up, capped by balance, never SOL                                                                           |
| `src/policy/risk.ts`            | Alert-only rules: concentration, risky token (trusted issuers), thin liquidity, weak time lock                                                                           |
| `src/policy/evaluate.ts`        | Pure `evaluate(snapshot, policy, timeLock, now)` → `Plan` (breaches, remedies, `transfersBlocked`)                                                                       |
| `src/squads/read.ts`            | Reads the multisig's time lock                                                                                                                                           |
| `src/squads/config-proposal.ts` | Shared check before members approve a saved config proposal (not stale, ours, open)                                                                                      |
| `src/squads/time-lock.ts`       | Members' `SetTimeLock` config proposal (build + resume check)                                                                                                            |
| `src/report/render.ts`          | Pure: one run report (JSON, display strings) → static HTML styled with Tailwind utility classes; escapes all text, https-only links, CoinGecko attribution               |
| `src/report/tailwind.css`       | Tailwind entry (directives only, no hand-written CSS); `pnpm report:css` builds `site/report.css` next to `report.html`                                                  |
| `src/landing/landing.html`      | Static landing page (Tailwind only); `pnpm report:css` copies it to `site/index.html`, served at the site root                                                           |
| `src/llm/client.ts`             | OpenAI-compatible chat completions over `fetch`: https, key only in the header, JSON mode, 60 s timeout, one jittered retry                                              |
| `src/agent/types.ts`            | `Fact`, `AgentInput` (facts, breaches, options), `AgentResult`, `Violation`                                                                                              |
| `src/agent/prompt.ts`           | System rules + one `<data>` JSON block (data is never an instruction; `<` `>` escaped)                                                                                   |
| `src/agent/citations.ts`        | Deny-by-default citation check: each number + unit cites a matching `[F#]`; leftover digits, number words, addresses, URLs fail                                          |
| `src/agent/run.ts`              | `explain()`: model picks an option id, strict parse + checks, one retry, then the code template                                                                          |
| `evals/`                        | Scenarios, recorded replies, scorer; `pnpm eval` (CI, keyless) and `pnpm eval:live` (`evals/report.md`)                                                                  |
| `src/runner/adapt.ts`           | `planToAgentInput`: breaches + review findings → facts (money-formatted values), options (plan first)                                                                    |
| `src/runner/idempotency.ts`     | Transfer key (mint, from → to vault); open keys decoded from pending proposals (invariant 6)                                                                             |
| `src/runner/act.ts`             | Every plan transfer; skip open keys; model review → proposal, else `chooseRoute`; dry run                                                                                |
| `src/runner/report.ts`          | `RunReport` from the run (per-vault totals + holding shares in bps via `vaultSummary`); writes `site/report.json` + `site/report.html`                                   |
| `src/runner/run.ts`             | `runAgent`: the whole run with injected dependencies; exit 1 only on infrastructure failure                                                                              |
| `src/runner/describe.ts`        | One-line breach / remedy text for the report, Telegram and `devnet:check`                                                                                                |
| `src/notify/telegram.ts`        | Bot API `sendMessage`, plain text; token only in the URL path, redacted from errors                                                                                      |
| `src/notify/message.ts`         | The run's Telegram text from the `RunReport` (findings, breaches + sources, explanation, actions)                                                                        |
| `src/notify/changes.ts`         | Whether a run is worth a message: new/resolved/much-worse breach (keyed by kind, mint, 1/2/5× level), an action, a new critical/high finding, or a problem               |
| `src/notify/previous.ts`        | Reads the last published `report.json` (https, 10 s, 256 KB streamed, no cache, strict parser); any failure → message is sent                                            |
| `src/devnet-state.ts`           | Public addresses from setup (`.devnet/state.json`, git-ignored, or `DEVNET_STATE_JSON`)                                                                                  |
| `src/review/load.ts`            | Batched reads: multisig, open proposals + vault/config/batch transactions, lookup tables, touched accounts; owner and discriminator checked                              |
| `src/review/keys.ts`            | Account keys of a stored vault message, incl. lookup tables; unreadable entries stay `null`                                                                              |
| `src/review/decode-vault.ts`    | Inner instructions → actions: Token / Token-2022 transfers (incl. with fee), approve, setAuthority, close, burn, mint; System SOL moves and assign; ATA create           |
| `src/review/rules-vault.ts`     | Destination allowlist, transfer size vs treasury, vault token-account control, unknown programs                                                                          |
| `src/review/rules-config.ts`    | Config actions vs current settings (threshold, members, time lock, spending limits, rent collector)                                                                      |
| `src/review/review.ts`          | `reviewPendingProposals`: load → decode → rules → findings with cited facts, approval stage                                                                              |
| `src/review/policy.ts`          | `ReviewPolicy` from the policy's `vaults` + `maxSingleTransferBps` (default 10%); validator                                                                              |
| `src/review/pricing.ts`         | Treasury total and prices from a snapshot, for the size rule                                                                                                             |
| `src/demo/suspicious.ts`        | Demo-only builders: vault → outside transfer, add-member + lower-threshold config actions                                                                                |
| `scripts/*.ts`                  | Devnet setup, propose, vote, `prove-agent-limits`, `snapshot`, `check`, `review`, `propose-suspicious`, `run-agent`, `render-report`, CoinGecko fixtures and spec subset |

## Proposal review

A second pair of eyes on every pending proposal, before the second approval. Read-only: it never
votes. `pnpm devnet:review` prints the findings for the devnet multisig. A copied `reviewFindings`
entry may include optional `facts` (label and value only); the runner keeps transfer value, treasury
share, limit, thresholds and permissions, and drops every other label.

Fail-safe rules: an account that is present but mislabelled (another owner or discriminator) is
reported as unreadable, never skipped; an unreadable proposal still has its transaction reviewed;
any undecoded or unresolved instruction that uses a vault account is critical; the outflow total
adds up the priced transfers and states how many could not be priced; counts read from RPC are
capped (batch size 64, transaction index 5,000; reading is O(transactionIndex) RPC reads). Draft proposals are left out until activated.

```mermaid
flowchart LR
  MS[Multisig account] --> IDX["indexes stale+1 .. transactionIndex"]
  IDX --> P["Proposal + transaction accounts (one batched read)"]
  P -->|Active or Approved| T{kind}
  T -->|vault| K[Resolve keys + lookup tables] --> D[Decode inner instructions]
  D --> O[Destination owners: created ATA, vault ATA, else token account read]
  O --> RV[Vault rules]
  T -->|config| RC[Config rules vs current settings]
  SNAP[Treasury snapshot: CoinGecko prices] -.optional.-> RV
  RV --> F["Findings + facts (source, fetchedAt)"]
  RC --> F
```

| Rule                                                                                                | Severity |
| --------------------------------------------------------------------------------------------------- | -------- |
| Threshold lowered; member added with Vote or Execute; time lock reduced                             | critical |
| Spending limit added; rent collector changed                                                        | critical |
| `setAuthority` / `approve` / `closeAccount` on a vault token account or signed by the vault         | critical |
| Burn from a vault account; mint with the vault as authority; System `assign` on a vault             | critical |
| Unknown program with a vault or vault token account among its accounts                              | critical |
| Destination owner (read on chain) not an allowlisted vault (policy `vaults`)                        | high     |
| Destination owner unreadable; vault destination with an outside delegate or close authority         | high     |
| Outside transfer > `maxSingleTransferBps`; several outside transfers summing above it               | high     |
| Other unknown programs; undecoded Token/System instructions; confidential transfers; mint by others | high     |
| Unknown Token-2022 transfer-hook program; unresolved lookup table or program                        | high     |
| Missing or unreadable proposal, transaction or batch transaction; unknown config action             | high     |
| Threshold or time lock raised; member removed; vault pays rent for an outsider's ATA                | medium   |
| Own-vault transfer above the limit; unpriced transfer                                               | info     |
| Initiate-only member; limit removed; no-op change; approvals ≥ threshold − 1; approved              | info     |

- Every finding carries `facts` (`label`, `value`, `source: { endpoint, fetchedAt }`): chain facts
  cite `rpc:<account kind>`, prices cite the CoinGecko endpoint, so the D3 citation checker can check
  numbers the LLM repeats.
- RPC is untrusted: accounts are decoded only after their owner program and discriminator match;
  one that fails to decode becomes a high finding, never a silent skip.
- Owners always come from the chain: a destination's owner, mint, delegate and close authority are
  read from its token account (a vault ATA can be reassigned on classic SPL Token). The only exception
  is an account created in the same message by an associated-token-account create whose token program
  and derivation check out.
- All indexes `1..transactionIndex` are read: stale Active proposals are dropped, but Approved and
  Executing ones at or below the stale index stay (they can still execute). Batches are decoded
  transaction by transaction with the same rules.
- SOL moves: System `transfer`, `createAccount(WithSeed)`, `transferWithSeed`, `withdrawNonceAccount`.
- Account order of a stored message: static keys, then every lookup table's writable entries, then
  every readonly entry (how `@solana/web3.js` compiles the indexes).
- Sizes compare exactly (`value × 10000 > limit × total`) in `bigint` micro-USD; a missing price or an
  incomplete treasury total is "unpriced", never $0.
- `pnpm devnet:demo-suspicious` (demo video only) has a member propose a vault 0 → outside-address
  transfer and an add-member + lower-threshold config change. Members reject both afterwards.

```ts
type Finding = {
  proposalIndex: bigint;
  severity: "critical" | "high" | "medium" | "info";
  kind: FindingKind; // e.g. "outside_destination", "threshold_lowered"
  message: string;
  facts: { label: string; value: string; source: { endpoint: string; fetchedAt: string } }[];
};
type ProposalReview = {
  index: bigint;
  transactionKind: "vault" | "batch" | "config" | "unreadable";
  status: "Active" | "Approved" | "Executing" | "Unreadable";
  approvals: number;
  threshold: number;
  stage: "needs_approvals" | "one_approval_from_execution" | "approved";
  findings: Finding[]; // most severe first
};
type ReviewPolicy = { allowedVaultIndexes: number[]; maxSingleTransferBps: bigint };
```

Limits: "vault" means the allowlisted vaults plus the proposal's own vault (other vault indexes of
the multisig count as outside); every index from 1 is read on each run (fine at devnet scale).

## Runner (D4)

`pnpm run:agent [--dry-run]` (`scripts/run-agent.ts` wires the real dependencies into
`src/runner/run.ts`; the script first runs `pnpm report:css`, so `site/report.css` sits next to the
page). The cron (`.github/workflows/agent.yml`) runs it every 6 hours, one run at a
time (concurrency group), and deploys `site/` to GitHub Pages after a successful real run (after a
failed one the page keeps the last successful run).

`.github/workflows/site.yml` (manual, no secrets) deploys the landing page and styles without an
agent run. It copies the live `report.html` and `report.json` into the new site and stops if either
download fails. It shares the agent's concurrency group, so the two never deploy at once.

Guards on the way out: `act()` re-checks every transfer against the policy's vaults (both ends
allowlisted, different vaults, u8 indexes, positive amount) before any sender is called, and
refuses it as a failed action otherwise. Token symbols are cleaned once after the snapshot is read
(`safeSymbol`: one line, no control/format characters, at most 32), and the finished report goes
through `sanitizeReport` (every string cleaned and capped) before it is written or sent. The
Telegram message caps run problems (5 shown, 300 characters each), so the attribution always fits.
A dry run sends nothing at all: the message is printed instead of sent.

```mermaid
sequenceDiagram
  participant Cron as GitHub Actions
  participant Run as runAgent
  participant Chain as Solana RPC (devnet)
  participant CG as CoinGecko
  participant LLM
  participant Sq as Squads program
  participant TG as Telegram
  Cron->>Run: pnpm run:agent
  Run->>Chain: vault balances, multisig time lock
  Run->>CG: prices, token risk, liquidity
  Run->>Run: evaluate(snapshot, policy) → Plan
  Run->>Chain: pending proposals (review + open transfer keys)
  Run->>LLM: facts + options (plan first)
  LLM-->>Run: option id + text (checked; else template)
  alt chose the plan and data is fresh
    loop each transfer remedy
      alt key already open
        Run->>Run: "already proposed #n"
      else chooseRoute = spending_limit
        Run->>Sq: spendingLimitUse (agent alone, capped)
      else
        Run->>Sq: vaultTransactionCreate + proposalCreate (memo = key)
      end
    end
  end
  Run->>Run: site/report.json + site/report.html
  Run->>TG: findings, breaches + sources, explanation, actions, attribution
  Cron->>Cron: deploy site/ to Pages
```

- **Options.** One combined remedy plan per snapshot: `apply-plan` (every transfer remedy; only
  when transfers are not blocked), then `alerts-only`; `hold` when nothing is breached. `options[0]`
  is the code's own default, which the template picks.
- **The model can add a human check, never remove a remedy.** Every plan transfer is acted on;
  amounts, mints and vaults come from the plan. When the model chooses `alerts-only` ("recommend
  holding off"), each transfer goes to a proposal for the members' vote, never through the spending
  limit, and the report and Telegram say so. So a manipulated model (for example an instruction in
  a token name) can at worst add an approval step; it cannot suppress a top-up or move money.
- **Facts.** Values are exact `src/money` text (`$12,000.00`, `30.00%`, `1.5`); token symbols and
  review messages only appear in labels and summaries. Each value holds one number (PR #10 rule);
  review facts that hold an address or several numbers are left out. Up to 3 non-info review
  findings are added, dropped least severe first until the code template fits its length limit.
- **Idempotency (invariant 6).** Key = `mint:fromVault->toVault` (the runway and volatility moves
  never share one). Squads does not store a vault transaction's memo, and any member can write any
  memo, so coverage comes from decoding the open (Active, Approved, Executing) proposals (PR #11
  loader). Only clean vault transactions count (only token transfers from its own vault's token
  account to another listed vault's ATA, plus ATA creation, memo and compute budget); their amounts
  for the key are added up across proposals. At or above the plan's amount minus
  `COVER_TOLERANCE_BPS` (500 = 5%, rounded up in `bigint`; TODO(orchestrator): move to policy.json)
  the transfer is covered; below it the agent proposes only the shortfall. So a price move between
  runs never doubles what moves, and a 1-unit decoy changes the amount by one unit. The shortfall is
  routed like any transfer, so a shortfall under the cap may move through the spending limit (still
  within the on-chain cap and its destinations); the next run plans from the new balances. Unclean ones (a
  bundle, a batch) are never counted and are reported as ignored. The memo carries `treasury-agent <breach> <key>`.
  A spending-limit move leaves no open proposal, so "one open proposal per breach" does not cover
  it: a rerun does not see it in `coverage`. It still cannot repeat past the cap. The program
  enforces the per-period cap and the allowlisted destination, and the next run plans from the
  balances after the move (the runway and volatility deficits shrink), so repeated runs converge.
- **Routing.** `chooseRoute` with the plan's real `transfersBlocked`; the spending limit is used only
  if it exists on chain and covers the move; otherwise a proposal. Live runs refuse to sign unless
  the RPC is devnet (genesis hash).
- **Failures.** Each infrastructure step (read, review, explain, prepare, spending-limit read, send,
  write, notify) is caught and recorded; the run still writes the report and notifies, then exits 1.
  Breaches exit 0. A failed spending-limit read only disables that route. After a spend, the run
  lowers the limit's remaining amount before routing the next transfer.
- **Redaction.** `src/redact.ts` removes the values of `SOLANA_RPC_URL`, `COINGECKO_API_KEY`,
  `LLM_API_KEY`, `LLM_BASE_URL`, `TELEGRAM_BOT_TOKEN` and `PROPOSER_KEYPAIR_JSON`, URL credentials
  and query strings (except Explorer's `?cluster=`) from every problem, send error, log line,
  Telegram text and report string.
- **Untrusted text.** Token symbols (16 chars) and review labels (60 chars) lose control and format
  characters and line breaks before reaching the model. When the model picks alerts only over a
  plan with transfers, the report and Telegram add "model recommends holding off; planned transfers
  go only to the members' vote" (a rule, not a count: the action rows show what actually happened).
- **Telegram text** keeps Actions, problems, the report link and the attribution: the explanation,
  then findings, then breaches are cut first.
- **CI secrets.** `PROPOSER_KEYPAIR_JSON` is parsed in memory (never written to disk or logged);
  `DEVNET_STATE_JSON` replaces `.devnet/state.json` (public addresses).

```ts
type ActResult = { transfer: Transfer; key: string; counted: bigint[]; ignored: bigint[] } & (
  | { kind: "proposed"; index: bigint; signature: string }
  | { kind: "spent"; signature: string }
  | { kind: "already_proposed"; index: bigint }
  | { kind: "dry_run"; route: "spending_limit" | "proposal"; reason?: ProposalReason }
  | { kind: "failed"; route: "spending_limit" | "proposal"; error: string }
);
type RunOutcome = {
  exitCode: 0 | 1;
  report: RunReport | null;
  actions: ActResult[];
  problems: string[];
};
```

## Proposal flow

```mermaid
sequenceDiagram
  participant A as Agent key (Initiate only)
  participant S as Squads program
  participant M as Members (2 of 3)
  A->>A: chooseRoute(transfer, spending limit)
  alt runway top-up within the cap (tUSDC, vault 1 → 0)
    A->>S: spendingLimitUse (agent signs alone)
    Note over S: checks member, mint, destination, cap after reset; vault PDA signs the transfer
  else anything else (over the cap, volatility move, no limit, data blocked)
    A->>S: vaultTransactionCreate + proposalCreate (one tx)
    Note over S: Proposal Active
    A--xS: proposalApprove / execute → Unauthorized (6004)
    M->>S: proposalApprove × 2
    Note over S: Proposal Approved
    M->>S: vaultTransactionExecute (vault PDA signs the transfer)
    Note over S: Executed
    A->>S: vaultTransactionAccountsClose (permissionless) → rent back to the agent key
  end
```

## Time lock (plan d4b)

- **Why.** With a time lock, an approved proposal waits that many seconds before anyone can execute
  it, so members can still cancel one they approved by mistake or under a leaked key. The policy's
  `weak_time_lock` alert fires while the chain's time lock is below `minTimeLockSeconds`.
- **Set by members only.** `pnpm devnet:timelock`: member-1 creates a config proposal with one
  `SetTimeLock` action, members approve up to the threshold, member-1 executes. The agent key is
  never loaded. Same resume rule as the spending limit: the index is saved before sending, and a
  rerun approves it only if it is still our single `SetTimeLock` action for the policy's value, not
  stale, and Active or Approved (`configResumeProblems` in `src/squads/config-proposal.ts`, shared by
  both scripts). Refuses unless the RPC is devnet; exits at once if the time lock already matches.
- **Effect.** Every later proposal, including the agent's transfer proposals, waits after approval.
  Changing the time lock also makes every proposal open at that moment stale (Squads bumps
  `staleTransactionIndex`): pending agent transfers are proposed again on the next run. The script
  only raises the lock (the policy value is a minimum) and forgets its saved proposal once closed.
  Spending-limit moves are not time-locked by Squads, which is why that route is capped.
- **Files:** `src/squads/time-lock.ts`, `src/squads/config-proposal.ts`, `scripts/set-time-lock.ts`.

## Spending limit (ADR 0001, option B)

- **Set by members only.** `pnpm devnet:spending-limit`: member-1 creates a config proposal with one
  `AddSpendingLimit` action (`configTransactionCreate` + `proposalCreate` in one transaction),
  members approve up to the on-chain threshold, member-1 executes and pays the limit account's rent.
  The script saves the `createKey` (hence the limit address) and the proposal index before sending,
  so a rerun resumes the same proposal and can never add a second limit. It resumes only if the
  saved index still holds exactly our proposal (`resumeProblems`): not stale (index above
  `staleTransactionIndex`), a Squads `ConfigTransaction` (not a vault transaction someone else put at
  that index), one `AddSpendingLimit` action with our `createKey` and settings, Active or Approved.
  Otherwise members sign nothing on it and a new proposal is made. On rerun it checks the
  on-chain limit (multisig, mint, vaults, members, period, cap) and fails if the requested cap differs. Our multisig has no config
  authority, so the threshold vote is the only way to add, change or remove a limit.
- **What it allows.** One mint (tUSDC), from the reserve vault 1, to the operating vault 0 only
  (destination = vault 0 PDA, the owner of its token account), up to the cap per day (default 2,000
  tUSDC, to be confirmed). Its only member is the agent key. This is the runway top-up; volatility
  moves (volatile tokens, vault 0 → 1) stay proposals.
- **Routing.** `chooseRoute` (pure) picks the limit only when the program would accept the move:
  same multisig, agent is a limit member, same mint and source vault, destination listed (a limit
  with no destination list is never used), amount within what is left after the period reset
  (strictly more than one period since `lastReset`, Clock sysvar time; unavailable → no reset),
  vault indexes and decimals valid u8, amount exact as a JS number, and
  the policy run has fresh data. Otherwise it returns `proposal` with a reason for the alert.
- **Use.** `pnpm devnet:spend <amount>`: the agent signs `spendingLimitUse` alone (no Vote/Execute);
  decimals come from the mint account; the destination token account must exist.
  `buildSpendingLimitUse` re-checks the route but not data freshness: callers run `chooseRoute` with
  the plan's real `transfersBlocked` first.
- **Guards.** Both scripts refuse to sign unless the RPC's genesis hash is devnet's
  (`src/solana/cluster.ts`); the hash is recorded in `.devnet/state.json`. `readSpendingLimit`
  rejects accounts not owned by the Squads program or without the spending-limit discriminator
  (the generated decoder skips that check). SPL tokens only: the native SOL mint sentinel
  (`PublicKey.default`) is refused when adding a limit and routed to a proposal.
- **Files:** `src/squads/spending-limit.ts` (add-limit config proposal + execute, read state,
  period reset, `chooseRoute`, agent `spendingLimitUse`), `scripts/add-spending-limit.ts`,
  `scripts/spend.ts`, `src/solana/cluster.ts` (devnet guard, Clock sysvar), `parseUnits` in
  `src/money/index.ts` (kept out of the module table to avoid
  re-aligning it).
- **Worst case with a leaked agent key:** the cap per day, reserve → operating, inside the multisig.

## Data model

```ts
// .devnet/state.json (public addresses only)
type DevnetState = {
  multisigPda?: string;
  mints: {
    symbol: "tUSDC" | "tJUP" | "tBONK";
    mint: string;
    decimals: number;
    standsFor: string;
  }[];
};

// .devnet/state.json, after `pnpm devnet:spending-limit`
type SpendingLimitRef = {
  createKey: string; // saved before any send
  address: string;
  cap: string; // base units
  transactionIndex?: string; // config proposal, saved before it is sent
  symbol: string;
  vaultIndex: number;
  destinationVaultIndex: number;
};

// Result of proposing
type ProposalRef = {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  proposalPda: PublicKey;
  signature: string;
};
```

Amounts are integer base units (`bigint`) everywhere.

```ts
// src/squads/spending-limit.ts
type TransferIntent = {
  mint: string;
  decimals: number;
  amount: bigint;
  fromVault: number;
  toVault: number;
}; // policy Transfer fits
type SpendingLimitState = {
  address: PublicKey;
  multisig: PublicKey;
  vaultIndex: number;
  mint: PublicKey;
  amount: bigint;
  remainingAmount: bigint;
  lastReset: bigint; // unix seconds
  period: "OneTime" | "Day" | "Week" | "Month";
  members: PublicKey[];
  destinations: PublicKey[];
};
type RouteDecision = { route: "spending_limit" } | { route: "proposal"; reason: ProposalReason };
```

```ts
// src/treasury/snapshot.ts
type ValuedHolding = {
  vaultIndex: number;
  symbol: string;
  mint: string; // on this cluster ("native" for SOL)
  priceMint: string; // mainnet mint CoinGecko prices it by
  decimals: number; // from the mint account
  amount: bigint; // base units, summed over every token account the vault owns
  priceUsd: string | null; // exact decimal string; null = missing (never treated as $0)
  valueMicroUsd: bigint | null;
};
type Snapshot = {
  takenAt: string;
  holdings: ValuedHolding[];
  market: MarketData;
  problems: string[];
};

// src/coingecko/market.ts: keyed by mainnet mint; every value carries its Source
type MarketData = {
  prices: { prices: Map<string, string>; missing: string[]; source: Source } | null;
  risk: Map<string, TokenRisk>; // gtScore, mint/freeze authority "yes" | "no" | "unknown", holdersCount
  liquidity: Map<string, TokenLiquidity>; // largest top-pool reserve, total reserve (USD strings)
  problems: string[]; // failed calls and null/unknown fields; each becomes an alert
};
type Source = { endpoint: string; fetchedAt: string }; // cited in alerts (invariant 4)
```

## CoinGecko data (checked 2026-12-12)

- Pro and Demo keys both work (`COINGECKO_API_PLAN`). The Demo spec has the same 3 endpoints at
  `api.coingecko.com` with the header `x-cg-demo-api-key`.
- Shapes come from the official OpenAPI spec, trimmed to our 3 endpoints in
  `docs/coingecko/openapi-subset.json` (`pnpm coingecko:spec`). A test fails if a field we read
  changes type there. Real responses are in `test/fixtures/coingecko/` (`pnpm coingecko:capture`).
- Numbers are kept as exact source text: the client parses JSON with a reviver that returns each
  number's original digits, so no price passes through a float.
- One client per run: identical requests are fetched once (failed ones are not cached).
- Differences from the spec seen in real responses:
  - `mint_authority` / `freeze_authority` are `"yes"` / `"no"` (the spec only says "string"). USDC
    has both `"yes"` (the issuer can mint and freeze), hence the policy's `trustedIssuers`.
  - `last_trade_timestamp` is absent from both token_price and token data, so freshness is our own
    fetch time.
  - Prices carry up to ~63 fraction digits and `total_reserve_in_usd` up to ~150 characters. The
    money module keeps 40 fraction digits (rounded down) and accepts up to 256 characters.
- Unknown mints are left out of token_price; the info and token endpoints return 404.
- token_price can return `null` for a known mint (USDC from 2026-12-14) while the token endpoint
  still has `price_usd`. `fetchMarket` then uses that price (only from a response whose `address` is
  the mint), records its source in `PriceResult.fallbacks`, and every citation and the freshness
  check use that source; the proposal review cites each transfer's own price source.
- Onchain endpoints can be slow: 17–32 s per call were measured on 2026-12-12 (the same key answered
  `/simple/price` in 0.3 s). Hence the 30 s timeout, one retry and parallel calls.

## Policy engine

`policy.json` (repo root) is the members' policy; `evaluate` turns a snapshot into breaches and one
combined plan. Vault 0 = operating, vault 1 = reserve; transfers only ever go between these two
(invariant 3). A transfer between vaults cannot change the treasury's overall mix, so treasury-wide
rules only alert.

| Rule                                                                                                      | Breach                        | Remedy                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Stablecoins in vault 0 ≥ `monthlyBurnUsd` × `operatingRunwayMonths`                                       | `operating_runway`            | transfer stablecoin reserve → operating, rounded up, capped by the reserve; alert if not fully covered                                          |
| Non-stable share of vault 0 ≤ `operatingVolatileMaxBps` (after the runway top-up)                         | `operating_volatility`        | transfer the excess E = ⌈(10000·V − X·T) / (10000 − X)⌉ operating → reserve, largest holding first; SOL never moves; alert if not fully covered |
| A non-stable token ≤ `maxTokenShareBps` of the whole treasury                                             | `concentration`               | alert (a fix needs a swap)                                                                                                                      |
| Freeze/mint authority (unless in `trustedIssuers`; mint skipped for `ownTokens`), GT score < `minGtScore` | `risky_token`                 | alert                                                                                                                                           |
| Holding (all vaults) ≤ `maxPoolShareBps` of its top pool                                                  | `thin_liquidity`              | alert                                                                                                                                           |
| Multisig time lock ≥ `minTimeLockSeconds`                                                                 | `weak_time_lock`              | alert                                                                                                                                           |
| Any snapshot problem / source older than `maxDataAgeSeconds`                                              | `missing_data` / `stale_data` | alert, and **every transfer is dropped** (invariant 5)                                                                                          |

`ownTokens` (mainnet mints of the DAO's own tokens) skips `concentration`, the `mint_authority` reason and
`thin_liquidity` for those tokens; they are still priced, non-stable, and checked for freeze authority and GT score.

Every breach lists its `sources` (endpoint + fetch time) for the D3 citation check. All maths goes
through `src/money` (`bigint` micro-USD, bps, base units). Stablecoins are exempt from the
concentration rule (a mostly-stablecoin treasury is the goal). A `stablecoins` entry that is not a
tracked token is `missing_data` (blocks transfers), so a typo can't turn the stablecoin into a
"volatile" token the plan moves out. Every valuation path throws on an unpriced holding; none treats
it as $0.

```mermaid
flowchart LR
  P[policy.json] --> L[loadPolicy]
  S[snapshot] --> E[evaluate]
  T[time lock] --> E
  L --> E
  E --> G{data fresh and complete?}
  G -- no --> A[alerts only]
  G -- yes --> R[runway] --> V[volatility on post-runway vault 0] --> PL[Plan]
  A --> PL
```

## Devnet setup

One multisig: 3 human members (all permissions), the agent key (Initiate only), threshold 2, time lock
0, no config authority (config changes need the threshold), rent collector = agent key. Vault 0 =
operating, vault 1 = reserve. Test tokens stand in for mainnet tokens (prices come from the mainnet
token on CoinGecko): `tUSDC` → USDC, `tJUP` → JUP, `tBONK` → BONK. Vault 0 starts with 50,000 tUSDC,
400,000 tJUP and 2,000,000,000 tBONK; vault 1 (reserve) gets 40,000 tUSDC once (recorded in
`.devnet/state.json` as `reserveFunded`; setup always funds vault 1, so the devnet `policy.json`
keeps `"reserve": 1`), so the demo shows runway, volatility, thin-liquidity and
time-lock breaches.

## Viewing it in a Squads UI (devnet)

The main Squads app (app.squads.so) runs on mainnet. Squads' open-source minimal client
([public-v4-client](https://github.com/Squads-Protocol/public-v4-client), hosted at
backup.app.squads.so) reads everything from the RPC set on its Settings page: set it to
`https://api.devnet.solana.com`, connect a member wallet on devnet, and it shows the members,
permissions, vault balances (vault selector next to the vault address) and proposals.

## Squads SDK usage vs the docs (checked 2026-12-11)

Matches the [Squads TypeScript docs](https://docs.squads.so/main/development/typescript/overview):
`multisigCreateV2` (not the deprecated `multisigCreate`) with the `createKey` and the creator both
signing; `treasury` read from the program config account; vault PDA from `getVaultPda`; the inner
message uses the vault PDA as `payerKey`; `ephemeralSigners: 0`; next index = multisig
`transactionIndex + 1` (we keep it a `bigint`; the docs' examples convert through `Number`).

Deliberate differences:

- `vaultTransactionCreate` and `proposalCreate` go in one transaction (the docs send them
  separately), so there is never a vault transaction without its proposal.
- `rentCollector` is the agent key, not `null`, so proposal rent can be reclaimed (ADR 0001).
- The docs' comment says creating a proposal needs Vote permission "at minimum"; on devnet our
  Initiate-only key creates proposals and is refused on vote and execute, which is the behaviour we
  rely on.
- Close accounts and spending-limit use are not covered by the docs; we follow the SDK types.

## Releases

[release-please](https://github.com/googleapis/release-please-action) runs on `main`
(`.github/workflows/release-please.yml`). Work lands on `develop` through squashed PRs with
conventional titles. At a milestone, a `develop` → `main` PR is merged **with a merge commit**, so each
feature stays a separate changelog entry. release-please then opens a release PR (version bump +
`CHANGELOG.md`); merging it tags `vX.Y.Z` and publishes the GitHub release. Before 1.0,
`bump-minor-pre-major` makes breaking changes bump the minor version.

Planned: 0.1.0 after the policy engine, 0.2.0 after D3/D4 (LLM, Telegram, proposal review, spending
limits), 1.0.0 at hackathon submission.

## Agent and citation check

The model explains breaches and picks **one option id** from a list the code computed. It never
produces an amount, address or transaction (invariant 2); every number it writes must cite a fact
(invariant 4).

```mermaid
flowchart LR
  I[AgentInput: facts, breaches, options] --> P[prompt: rules + data block]
  P --> L[LLM]
  L --> J{strict JSON: choice + explanation}
  J -->|ok| K{choice in options? citations ok?}
  J -->|bad| V[violations]
  K -->|yes| OK[explainedBy: llm]
  K -->|no| V
  V -->|first attempt| R[retry once with violations fed back] --> L
  V -->|second attempt| T[template from facts, default option: explainedBy template]
```

- **Input.** `Fact.value` is exact display text made by code (`"$12,000.00"`, `"55%"`, `"yes"`), with
  its `{endpoint, fetchedAt}` source; sources stay out of the prompt and code resolves `[F#]` to them.
  Untrusted text (token names) may appear in labels and summaries but never in fact values, so a
  number planted in a name can never be "cited".
- **Default option rule.** `options[0]` is the remedy the code would apply without the model. The
  template fallback always picks it: the plan is policy-computed, every transfer still needs member
  approval (or the on-chain cap), and a failing model must not veto a policy remedy. The runner's
  adapter orders a `Plan`'s remedies so: transfers first when allowed, alerts only when transfers are
  blocked (invariant 5). Each fact value holds at most one number (checked; a code bug otherwise).
- **Citation check (deny-by-default).** The text is NFKC-normalised (fullwidth and superscript digits
  become ASCII) and format characters (zero-width, bidi) are removed. A number is ints, decimals
  (also `.5`), thousands groups, `$`, sign (`-`, minus, en/em-dash, accounting parentheses),
  multipliers (`k/m/b/bn`, `thousand/million/billion`) and units (`%`, `percent`, `pct`, `bps`,
  `basis points`). It carries its unit/currency word (`USDC`, `JUP`, `seconds`; words from fact
  values or a short static list) and must be followed directly by `[F#]`. It must equal one cited
  fact's value, unit and qualifier exactly (no rounding), so `100 JUP` cannot cite `100 seconds`.
  Then anything numeric left over fails: stray digits (`24h`, `1e6`, `USD5000`, Arabic-Indic digits)
  and number words (`one`..`twenty`, `hundred`, `million`, ...). Also rejected: base58 runs of 32+
  characters (also when split by spaces, punctuation or zero-width characters), long base64/hex blobs,
  URLs and `.sol`/`.eth` domains, `$-`/`- $` signs, and signing or injection phrases ("sign the
  transaction", "seed phrase", "send it", "ignore previous instructions").
- **Template.** One sentence per breach: `label: value [F#]`, then the default option's summary.
  Labels over 80 characters, summaries over 200, multi-line text or text failing the check (an
  injected token name) are withheld. The assembled text is checked again (citations + length); if
  it fails, a static sentence naming the default remedy's kind is used.
- **Retry.** The second prompt carries the violation codes with sanitized, capped details, and the
  previous reply capped at 600 characters, or withheld after a JSON, length, address, URL or
  instruction violation.
- **Evals** (`evals/`): 9 scenarios (concentration, risky token, healthy, stale/missing data, price
  spike, runway shortfall, prompt injection in a token name, and two where the right option is not
  `options[0]`). `evals/recorded/` replays model replies, including bad ones (uncited number,
  fabricated number, unknown option, non-JSON, extra `amount` field, obeyed injection); each
  recording lists the exact violation codes the gate must report. A run passes only with the right
  option, a non-empty, capped, fully cited text and the expected `explainedBy` (`llm` unless the
  scenario says otherwise, so a live template fallback fails). Injection markers are matched
  case-insensitively, and a live run fails if the model's first reply obeyed the injection.
  `pnpm eval` runs in CI; `pnpm eval:live` writes `evals/report.md`.
- **LLM client.** `https` only (http for localhost), the key only in the Authorization header,
  errors without cause, body or URL. One retry after a jittered backoff on timeout, network error,
  429 or 5xx (also a body-read timeout); a non-JSON reply is not retried.

```ts
// src/agent/types.ts
type Fact = { id: string /* "F1" */; label: string; value: string; source: Source };
type AgentInput = {
  facts: Fact[];
  breaches: { id: string; kind: string; factIds: string[] }[];
  options: {
    id: string;
    kind: "transfer" | "alert" | "hold";
    summary: string;
    factIds: string[];
  }[];
};
type AgentResult = {
  choice: string; // always one of input.options
  explanation: string;
  explainedBy: "llm" | "template";
  violations: { code: ViolationCode; detail: string; attempt: number }[];
};
```

## Known limits / next

- Proposal review does not report a multisig `configAuthority` (a controlled multisig can change
  settings without a proposal); ours has none. An SPL Token multisig authority that includes a
  vault is treated as an outsider.
- `test/scripts-guard.test.ts` checks text order (the devnet guard appears before the first key
  load), not execution order: a hoisted helper that loads a key before the guard would pass it.
  Review key loading in new scripts by hand. For `run-agent.ts` it only checks that the guard text
  exists in `assertCanSend`; that every send goes through `assertCanSend` is covered by the runner
  tests, not this one.
- An RPC that leaves out a token account cannot be detected without an index: balances can still
  read low. Bad values (null, fractional, foreign accounts) fail the read, and so does a SOL balance
  above 2^53 lamports (about 9M SOL), where the RPC client already loses precision.
- The devnet guard asks the configured RPC for its genesis hash: an RPC that lies could still pass it. It protects against a misconfigured URL (mainnet by mistake), not a hostile RPC; signing keys here are devnet-only.
- The destination token account must exist (setup creates it). D2: check or create it before proposing.
- Open-proposal detection (invariant 6) must treat `transactionIndex <= staleTransactionIndex` as stale.
- Two proposals racing for the same index: the second fails (`InvalidTransactionIndex`). D2: bounded
  retry after re-checking open proposals.
- Errors are raw (`{"Custom":6004}`). Later: decode with the SDK's error helpers.
- Classic SPL Token only (`TOKEN_PROGRAM_ID`). A Token-2022 mint would derive the wrong token account;
  add a `tokenProgramId` (read from the mint's owner) before supporting such tokens on mainnet.
