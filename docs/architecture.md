# Architecture

Status: D1 spike (Squads proposals on devnet). Sections marked _planned_ are not built yet. Each PR
updates this file.

## System view

```mermaid
flowchart LR
  subgraph Untrusted
    CG[CoinGecko API]
    LLM[LLM]
    RPC[Solana RPC]
    TG[Telegram]
  end
  subgraph Agent["Agent run (cron)"]
    R[Read balances + prices] --> P[Policy engine: code]
    P -->|breaches + allowed remedies| E[LLM explains, picks a remedy]
    E --> C[Citation check]
    C --> B[Build transfer: code]
  end
  subgraph Squads["Squads v4 multisig (on-chain)"]
    PR[Proposal] -->|threshold of humans| X[Execute]
    SL[Spending limit: capped]
  end
  CG --> R
  RPC --> R
  LLM <--> E
  B -->|over the cap| PR
  B -->|within the cap, planned| SL
  C --> TG
```

Only the parts on the D1 path exist today: building a transfer and proposing it. Reads, policy,
LLM, citation check, spending limits and Telegram are _planned_ (D2–D4).

## Trust boundaries

- **Trusted:** the members' keys, the Squads program, the policy file the members wrote.
- **Untrusted:** the LLM, CoinGecko data, RPC, our cron runner, Telegram.
- The agent key can only propose (and, later, spend within a member-set cap). See
  [ADR 0001](adr/0001-agent-permissions.md).

## Modules

| Path                        | Role                                                                                |
| --------------------------- | ----------------------------------------------------------------------------------- |
| `src/config.ts`             | Settings, keypair loading (never logged), Explorer links                            |
| `src/solana/send.ts`        | Send one v0 transaction (optional lookup tables), confirm, throw on error           |
| `src/squads/permissions.ts` | `memberAll` (humans), `memberInitiateOnly` (agent)                                  |
| `src/squads/transfer.ts`    | Pure: build the vault's inner `transferChecked`; allowlist, `bigint` amounts        |
| `src/squads/propose.ts`     | Vault transaction + proposal in one atomic transaction; vault/message check; status |
| `src/squads/vote.ts`        | Approve, reject, cancel, execute (human side, demo fallback); close (anyone)        |
| `src/devnet-state.ts`       | Public addresses from setup (`.devnet/state.json`, git-ignored)                     |
| `scripts/*.ts`              | Devnet setup, propose, vote, `prove-agent-limits` (what the agent key can do)       |

## Proposal flow

```mermaid
sequenceDiagram
  participant A as Agent key (Initiate only)
  participant S as Squads program
  participant M as Members (2 of 3)
  A->>S: vaultTransactionCreate + proposalCreate (one tx)
  Note over S: Proposal Active
  A--xS: proposalApprove / execute → Unauthorized (6004)
  M->>S: proposalApprove × 2
  Note over S: Proposal Approved
  M->>S: vaultTransactionExecute (vault PDA signs the transfer)
  Note over S: Executed
  A->>S: vaultTransactionAccountsClose (permissionless) → rent back to the agent key
```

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

// Result of proposing
type ProposalRef = {
  multisigPda: PublicKey;
  transactionIndex: bigint;
  proposalPda: PublicKey;
  signature: string;
};
```

Amounts are integer base units (`bigint`) everywhere.

## Devnet setup

One multisig: 3 human members (all permissions), the agent key (Initiate only), threshold 2, time lock
0, no config authority (config changes need the threshold), rent collector = agent key. Vault 0 =
operating, vault 1 = reserve. Test tokens stand in for mainnet tokens (prices come from the mainnet
token on CoinGecko): `tUSDC` → USDC, `tJUP` → JUP, `tBONK` → BONK.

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

## Known limits / next

- The destination token account must exist (setup creates it). D2: check or create it before proposing.
- Open-proposal detection (invariant 6) must treat `transactionIndex <= staleTransactionIndex` as stale.
- Two proposals racing for the same index: the second fails (`InvalidTransactionIndex`). D2: bounded
  retry after re-checking open proposals.
- Errors are raw (`{"Custom":6004}`). Later: decode with the SDK's error helpers.
- Classic SPL Token only (`TOKEN_PROGRAM_ID`). A Token-2022 mint would derive the wrong token account;
  add a `tokenProgramId` (read from the mint's owner) before supporting such tokens on mainnet.
