# Squads Treasury Agent

A second pair of eyes for a [Squads](https://squads.so) multisig treasury that never sleeps, and
can't steal from it.

Small teams keep their funds in a multisig and check it at the monthly sync. In between, a token
can grow to most of the treasury, the operating vault can run low before payroll, a held token can
turn out to have an active freeze authority, and a proposal can collect approvals from signers who
never decoded it. The agent:

- **watches the treasury** against a policy the members wrote, using live CoinGecko onchain data,
  and alerts with exact numbers and their source;
- **reviews open proposals** and flags risky ones (unknown destinations, large shares
  of the treasury, settings changes) before the second approval;
- **drafts the fix** as a Squads proposal (for example, top up the operating vault from the reserve)
  that members approve; small routine moves can run within an on-chain cap the members set.

> **Status: D2 (devnet).** Agent proposals work end to end; treasury snapshots with live CoinGecko
> data work (`pnpm snapshot`), and the policy engine turns them into breaches and a remedy plan
> (`pnpm devnet:check`). The spending-limit route is built (not yet run on devnet), and so are the LLM
> explainer with its citation check and evals (`pnpm eval`) and proposal review
> (`pnpm devnet:review`). Telegram alerts are being built. Entry for the Long Tail hackathon
> (CoinGecko × Superteam),
> AI Agents track.

## Why you can trust it with a treasury

- **The agent key can only propose.** It is a multisig member with Initiate permission only. The
  Squads program rejects its approve and execute calls, and funds move only after the members'
  threshold approves.
- **Autonomy is capped on-chain:** for runway top-ups (stablecoin, reserve → operating vault),
  members can set a Squads spending limit (default 2,000 tUSDC a day). The agent moves within it on
  its own; everything else is a proposal. A bug or a leaked key cannot exceed it.
- **The model never produces amounts, addresses or transactions.** Code computes and builds them.
- Details: [architecture](docs/architecture.md) and [ADR 0001](docs/adr/0001-agent-permissions.md).

## Run the devnet spike

Needs Node 24+, pnpm and the Solana CLI.

```sh
pnpm install
cp .env.example .env            # defaults work for devnet; never commit .env

# Five throwaway devnet keypairs (outside the repo)
mkdir -p ~/.config/treasury-agent
for k in creator member-1 member-2 member-3 proposer; do
  solana-keygen new --no-bip39-passphrase --silent -o ~/.config/treasury-agent/$k.json
done
solana-keygen pubkey ~/.config/treasury-agent/creator.json   # fund this at https://faucet.solana.com

pnpm devnet:setup                       # multisig, test tokens, vault balances (safe to re-run)
pnpm devnet:propose tJUP                # agent proposes vault 0 → vault 1
pnpm devnet:vote approve 1 proposer     # rejected: Unauthorized (the agent cannot vote)
pnpm devnet:vote approve 1 member-1
pnpm devnet:vote approve 1 member-2     # threshold reached
pnpm devnet:vote execute 1 member-1
pnpm devnet:vote close 1 member-1       # anyone can close; rent goes back to the agent key
pnpm devnet:prove                       # checks every agent-key limit from ADR 0001 on devnet
pnpm snapshot                           # vault balances valued with live CoinGecko data
pnpm devnet:timelock                    # members set the time lock to policy.json minTimeLockSeconds (60 s)
pnpm devnet:spending-limit              # members add the agent's cap: 2,000 tUSDC/day, vault 1 → 0
pnpm devnet:spend 100                   # agent tops up vault 0 alone; over the cap → "needs a proposal"
pnpm devnet:check                       # policy.json breaches + remedy plan (creates nothing)
```

The policy lives in `policy.json`; edit it to change the rules (rule table in
`docs/architecture.md`). Every key is required and unknown keys are rejected, so a typo can't
silently switch a rule off. USD amounts are decimal strings (`"20000"`), shares are basis points
(`3000` = 30%).

`pnpm snapshot` needs a CoinGecko API key in `.env` (`COINGECKO_API_KEY`). A free Demo key works:
set `COINGECKO_API_PLAN=demo`. The key is sent only as a request header.

To approve in a real Squads UI instead of the CLI: open backup.app.squads.so (Squads' open-source
client), set Settings → RPC to `https://api.devnet.solana.com`, and connect a member wallet on devnet.

Devnet tokens have no market, so test tokens stand in for mainnet ones: `tUSDC` → USDC,
`tJUP` → JUP, `tBONK` → BONK. Prices and risk data come from the mainnet token on CoinGecko.

Report page: `pnpm report:render report.json site/index.html` validates a run report and writes a
static page plus `site/report.css` (Tailwind CSS 4, built by its CLI; no hand-written CSS). Try it
with `test/fixtures/report/sample-report.json`.

Market data: [CoinGecko](https://www.coingecko.com) onchain API (GeckoTerminal data).

## Proposal review

```sh
pnpm devnet:review              # findings for every pending proposal (read-only, never votes)
pnpm devnet:demo-suspicious     # demo only: a member proposes an outside transfer + config change
```

The review decodes each pending proposal (transfers, approvals, authority changes, config changes)
and flags what members should not approve blindly: destinations outside the multisig's own vaults,
transfers above a share of the treasury, a lowered threshold or time lock, new members who can vote
or execute, spending limits, and unknown programs. Each finding lists the facts it rests on and
where they came from. With `COINGECKO_API_KEY` set, transfer sizes are valued with CoinGecko prices.
After a `demo-suspicious` run, reject both proposals with `pnpm devnet:vote reject <index> member-1`
and `member-2`.

## Evals

The LLM only picks one remedy id from a list the code computed, and every number it writes must cite
a source fact (`[F1]`) whose value matches; otherwise the run falls back to a code template.
`evals/scenarios/` holds 9 treasury situations (including a prompt injection in a token name);
`evals/recorded/` holds model replies, good and bad, replayed without a key.

```sh
pnpm eval         # recorded replies, deterministic; runs in CI and gates merges
pnpm eval:live    # live LLM (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL in .env); writes evals/report.md
```

## Development

```sh
pnpm test && pnpm typecheck && pnpm lint && pnpm fmt:check
```

Stack: TypeScript on Node 24 (runs `.ts` directly), `@sqds/multisig`, `@solana/web3.js` v1,
`@solana/spl-token`, vitest, oxlint, oxfmt.
