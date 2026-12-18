# Squads Treasury Agent

**An AI agent that watches a [Squads](https://squads.so) multisig treasury, explains every risk with
cited CoinGecko data, catches suspicious proposals before the second signature, and drafts the fix
as a proposal. It can never move money on its own beyond an on-chain cap.**

[Live report](https://pandaa880.github.io/squads-treasury-agent/) · [About page](https://pandaa880.github.io/squads-treasury-agent/landing.html) · runs every 6 hours on GitHub
Actions · Solana devnet · Long Tail hackathon (CoinGecko × Superteam), AI Agents track

![Report page: ranked issues with cited figures](docs/img/report-cards.png)

## Why it exists

The largest multisig losses were not broken cryptography. Signers approved what their screen showed
them. At Bybit (21 Feb 2025, $1.46B) the Safe multisig signers approved a transaction on a spoofed
interface that "showed one thing and signed another" ([Guardian][guardian], [Bybit][bybit]). At
Drift (Apr 2026, $285M) a 2-of-5 multisig with zero timelock was drained after signers pre-signed
transactions that "appeared routine but carried hidden authorizations" ([TRM][trm],
[Chainalysis][chainalysis]). Between monthly syncs, quieter risks build up too: a token
grows to most of the treasury, the operating vault runs low before payroll, a stablecoin wobbles.

The agent is a second pair of eyes that decodes proposals independently and checks the treasury
against a policy the members wrote:

- **Reviews pending proposals** from the chain, not from a UI: outside destinations, large transfers,
  a lowered threshold or time lock, new members who can vote, unknown programs. "Do not approve #N"
  arrives before the second approval.
- **Watches the treasury** with live CoinGecko onchain data: runway, price exposure, concentration,
  token risk (freeze/mint authority, GT score), your share of the token's best pool, stale data.
- **Explains** in plain sentences where every number cites its source (endpoint + time) and is
  checked against it; text that fails the check is never shown.
- **Drafts the fix** as a Squads proposal members approve (for example, top up the operating vault
  from the reserve), never twice for the same issue.

## Try it in 30 seconds (no keys, no wallet)

```sh
pnpm install
pnpm test                 # 1,000+ tests, offline
pnpm eval                 # 10 scenarios incl. prompt injection, replayed model replies, no key
pnpm report:render test/fixtures/report/sample-report.json site/index.html && open site/index.html
```

Or open the [live report](https://pandaa880.github.io/squads-treasury-agent/), written by the cron
from the devnet treasury.

## Why you can trust it with a treasury

```mermaid
flowchart LR
  subgraph untrusted [Untrusted inputs]
    CG[CoinGecko onchain API]
    RPC[Solana RPC]
    TN[Token names, memos]
  end
  subgraph code [Deterministic code]
    POL[Policy check<br/>exact decimal maths]
    REV[Proposal decoder]
    PLAN[Remedy plan<br/>amounts and addresses]
  end
  subgraph llm [Constrained LLM]
    PICK[Picks one remedy id<br/>writes cited sentences]
    GATE[Citation gate<br/>every number checked]
  end
  subgraph chain [Squads on-chain boundary]
    INIT[Agent key: Initiate only]
    CAP[Spending limit cap]
    VOTE[Members approve]
  end
  CG --> POL
  RPC --> POL
  RPC --> REV
  TN --> PICK
  POL --> PLAN
  PLAN --> PICK --> GATE
  PLAN --> INIT --> VOTE
  PLAN --> CAP
```

- **The agent key can only propose.** It is a multisig member with Initiate permission only; the
  Squads program rejects its approve and execute calls (`pnpm devnet:prove` checks this on devnet).
- **Autonomy is capped on-chain:** members can set a Squads spending limit for runway top-ups
  (default 2,000 tUSDC a day, own vaults only). A bug or a leaked key cannot exceed it.
- **The model never produces amounts, addresses or transactions.** Code computes them; the model
  only picks one of the remedies the code offers. If it recommends holding off, transfers still go
  to the members' vote, never through the spending limit.
- **Stale or missing data means no proposal**, only an alert saying why.
- Details: [architecture](docs/architecture.md) and [ADR 0001](docs/adr/0001-agent-permissions.md).

## How CoinGecko is used

- **Endpoints** (onchain API, GeckoTerminal data): `/onchain/simple/networks/solana/token_price/{addresses}`
  for prices, `/onchain/networks/solana/tokens/{address}/info` for risk data (GT score, mint and
  freeze authority, holders), and `/onchain/networks/solana/tokens/{address}?include=top_pools` for
  pool liquidity. When the batch price call has no price for a token, its `price_usd` from that
  token endpoint is used instead, cited with that endpoint.
- **Fail closed:** every response is checked for freshness; stale or missing data blocks transfers.
- **Exact numbers:** prices are parsed as decimal strings, never floats; amounts are integer base
  units. Responses are validated against a subset of CoinGecko's OpenAPI spec in tests (drift checks).
- **Cited:** every figure the agent states carries the endpoint and fetch time, shown on the page.
- **Devnet:** devnet tokens have no market, so test tokens stand in for mainnet ones (`tUSDC` → USDC,
  `tJUP` → JUP, `tBONK` → BONK). The same code reads real mainnet CoinGecko data for them.

## How Solana is used

- **Squads v4 multisig** with two vaults (operating, reserve). The agent proposes vault transfers and
  config changes (`configTransactionCreate` for multisigs without a config authority).
- **Proposal decoding:** pending vault and config transactions are read and decoded from the chain.
- **Spending limit:** an on-chain Squads cap, period reset mirrored from the Clock sysvar.
- **Safety checks:** the devnet genesis hash is verified before any key is loaded.

## What's next

Not built yet; both need mainnet, because Jupiter has no devnet liquidity.

- **Trades sized by a live Jupiter quote.** When the exposure rule wants to sell a token, ask
  Jupiter for a quote and show the route, expected output and price impact in the proposal. Code
  shrinks or refuses the trade above a policy cap (for example `maxPriceImpactBps: 100`).
- **Jupiter swap proposals through Squads.** The agent drafts the swap itself as a Squads vault
  transaction; members approve and execute it as today.

## Built with AI

AI coding assistants (Claude Code, with other models for second-opinion reviews) helped write and
review this code; every change went through tests, evals and review. The product's own explanations
use DeepSeek through an OpenAI-compatible API.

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
pnpm devnet:check                       # policy.json breaches + remedy plan (creates nothing)
pnpm devnet:timelock                    # members set the time lock to policy.json minTimeLockSeconds (60 s)
pnpm devnet:spending-limit              # members add the agent's cap: 2,000 tUSDC/day, vault 1 → 0
pnpm devnet:spend 100                   # agent tops up vault 0 alone; over the cap → "needs a proposal"
```

The policy lives in `policy.json`; edit it to change the rules (rule table in
`docs/architecture.md`). Every key is required and unknown keys are rejected, so a typo can't
silently switch a rule off. USD amounts are decimal strings (`"20000"`), shares are basis points
(`3000` = 30%).

`pnpm snapshot` needs a CoinGecko API key in `.env` (`COINGECKO_API_KEY`). A free Demo key works:
set `COINGECKO_API_PLAN=demo`. The key is sent only as a request header.

To approve in a real Squads UI instead of the CLI: open backup.app.squads.so (Squads' open-source
client), set Settings → RPC to `https://api.devnet.solana.com`, and connect a member wallet on devnet.

Report page: `pnpm report:render report.json site/index.html` validates a run report and writes a
static page plus `site/report.css` (Tailwind CSS 4, built by its CLI; no hand-written CSS). Try it
with `test/fixtures/report/sample-report.json`.

[Powered by CoinGecko API](https://www.coingecko.com/en/api/) (onchain API, GeckoTerminal data).

## Run it

One agent run: read the treasury, evaluate `policy.json`, review pending proposals, explain (LLM,
or the code template when `LLM_*` is unset), act within limits, write `site/report.json` and
`site/index.html` (styled by `site/report.css`, built with the Tailwind CLI first), and notify.

```sh
pnpm run:agent --dry-run   # builds and prints every action and the message; sends nothing
pnpm run:agent             # proposes on devnet (or moves within the spending limit, if one exists)
pnpm telegram:test         # sends one test message
```

- Without `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` the message is printed instead.
- A transfer already covered by an open proposal is reported as "already proposed #n", never
  proposed twice. An open proposal covers it when it is a plain vault-to-vault transfer of at least
  95% of the planned amount (`COVER_TOLERANCE_BPS = 500` in `src/runner/idempotency.ts`), so small
  price moves don't add a proposal every run; anything smaller or bundled is reported as a decoy or
  partial proposal and the agent proposes anyway. Stale or missing data means alerts only.
- The exit code is non-zero only when something broke (a read, a send, writing the report); a breach
  is not a failure. A Telegram message that can't be sent is a warning (an annotation on the
  Actions run), not a failure: the page is already published with the correct report.

**Cron (GitHub Actions).** `.github/workflows/agent.yml` runs every 6 hours and on demand (Actions →
agent → Run workflow, with a dry-run switch), then publishes `site/` to GitHub Pages. Set the
secrets once (each command prompts for the value; nothing goes in the repo):

```sh
gh secret set COINGECKO_API_KEY --env production
gh variable set COINGECKO_API_PLAN --body demo   # or pro
gh secret set LLM_BASE_URL --env production
gh secret set LLM_API_KEY --env production
gh secret set LLM_MODEL --env production
gh secret set TELEGRAM_BOT_TOKEN --env production
gh secret set TELEGRAM_CHAT_ID --env production
gh secret set PROPOSER_KEYPAIR_JSON --env production < ~/.config/treasury-agent/proposer.json
gh secret set DEVNET_STATE_JSON --env production < .devnet/state.json
gh secret set SOLANA_RPC_URL --env production
```

Then enable Pages with "GitHub Actions" as the source (Settings → Pages). `DEVNET_STATE_JSON` holds
only public addresses; it replaces the git-ignored `.devnet/state.json` on the runner. Manual runs
only start on `main`, and only a successful real run (not a dry run) updates the page. Required:
put the secrets in the `production` environment (`gh secret set NAME --env production`) and
restrict that environment to `main` under Settings → Environments, so a branch that edits the
workflow cannot reach them.

## Evals

The LLM only picks one remedy id from a list the code computed, and every number it writes must cite
a source fact (`[F1]`) whose value matches; otherwise the run falls back to a code template.
`evals/scenarios/` holds 10 treasury situations (including a prompt injection in a token name);
`evals/recorded/` holds model replies, good and bad, replayed without a key.

```sh
pnpm eval         # recorded replies, deterministic; runs in CI and gates merges
pnpm eval:live    # live LLM (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL in .env); writes evals/report.md
```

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

## Development

```sh
pnpm test && pnpm typecheck && pnpm lint && pnpm fmt:check
```

Stack: TypeScript on Node 24 (runs `.ts` directly), `@sqds/multisig`, `@solana/web3.js` v1,
`@solana/spl-token`, vitest, oxlint, oxfmt.

[bybit]: https://www.bybit.com/en/learn/this-week-in-bybit/bybit-security-incident-timeline
[guardian]: https://guardian.security/blog/bybit-hack-explained-frontend/
[trm]: https://www.trmlabs.com/resources/blog/north-korean-hackers-attack-drift-protocol-in-285-million-heist
[chainalysis]: https://www.chainalysis.com/blog/lessons-from-the-drift-hack/
