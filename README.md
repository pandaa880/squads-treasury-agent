# Squads Treasury Agent

**An AI agent that watches a [Squads](https://squads.so) multisig treasury, explains every risk with
cited CoinGecko data, catches suspicious proposals before the second signature, and drafts the fix
as a proposal. It can never move money on its own beyond an on-chain cap.**

[Landing page](https://pandaa880.github.io/squads-treasury-agent/) · [Last report](https://pandaa880.github.io/squads-treasury-agent/report.html) · ran every 6 hours on
GitHub Actions during the hackathon, now paused · Solana devnet · Long Tail hackathon (CoinGecko × Superteam), AI Agents track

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

## Run it locally

Three levels. Each needs more than the one before; stop at the level you have keys for.

| Level | Needs                                               | You get                                               |
| ----- | --------------------------------------------------- | ----------------------------------------------------- |
| 1     | nothing (no key, no wallet, offline)                | tests, evals, the landing page and a sample report    |
| 2     | a CoinGecko key                                     | `.env` ready for Level 3 (live prices, priced review) |
| 3     | CoinGecko key, Solana CLI, devnet SOL, own keypairs | your own devnet treasury and the full agent run       |

Levels 1 and 2 cannot show a live treasury: the devnet state file (`.devnet/state.json`) is
git-ignored, so a fresh clone has none. Only Level 3 creates one. The hosted
[report](https://pandaa880.github.io/squads-treasury-agent/report.html) shows a real run.

### For AI agents

You are an AI coding agent asked to set this repo up from this README. Run the checklist top to
bottom. Stop at the first step whose result differs from "Expect".

1. `node --version`. Expect `v24` or higher (`engines` in `package.json` is `>=24`).
2. `pnpm --version`. Expect `12.6.0` (pinned by `packageManager` in `package.json`).
3. `pnpm install --frozen-lockfile`. Expect exit code 0. (CI uses the same command.)
4. `pnpm test`. Expect every test file to pass and exit code 0.
5. `pnpm eval`. Expect one `PASS` line per run, a last line `N/N passed`, exit code 0.
6. `pnpm report:render test/fixtures/report/sample-report.json`. Expect the last line
   `wrote site/report.html` and exit code 0.
7. Check that `site/` holds `index.html` (landing page), `report.html`, `report.css` and `fonts/`.
   Tell the human how to open them (see Level 1 below).
8. Stop. Report what passed. Go further only if the human gives you the next level's keys.

Rules:

- Never commit `.env`, keypair files or any key. `.env` and `site/` are git-ignored; keep them so.
- Never print, paste or log a key. Never ask for one in chat; the human edits `.env` themselves.
- Ask the human before creating keypairs, before spending devnet SOL, and before any command that
  sends a transaction (`devnet:*` except `devnet:check` and `devnet:review`, and a real
  `pnpm run:agent`).
- Do not install anything not listed here (the Solana CLI included) without asking.
- No keys provided: stop at Level 1.

### Prerequisites

- **Node 24 or newer.** The scripts run `.ts` files directly with Node, so older versions fail.
- **pnpm 12.6.0** (the version in `packageManager`). Install pnpm the way its docs describe.
- **macOS or Linux.** `pnpm report:css` uses `mkdir` and `cp`. On Windows, use WSL.
- **Level 3 only:** the [Solana CLI](https://docs.anza.xyz/cli/install) for `solana-keygen`.

### Level 1: no keys, offline (about 1 minute)

```sh
git clone https://github.com/pandaa880/squads-treasury-agent.git
cd squads-treasury-agent
pnpm install --frozen-lockfile
pnpm test
pnpm eval
pnpm report:render test/fixtures/report/sample-report.json
```

Success looks like this:

- `pnpm test` ends with a vitest summary and no failed test file.
- `pnpm eval` prints `PASS` for every run (10 scenarios, with prompt injection among them, plus
  recorded bad model replies) and ends with `N/N passed`. It replays recorded model replies, so it
  needs no key.
- `pnpm report:render` builds the styles, then prints `wrote site/report.html`. `site/` is
  git-ignored; the command creates it.

What is in `site/` after that:

| File               | What it is                                                     |
| ------------------ | -------------------------------------------------------------- |
| `site/index.html`  | the landing page (the Pages site serves it at the root)        |
| `site/report.html` | the sample report (the Pages site serves it at `/report.html`) |
| `site/report.css`  | the styles both pages link (Tailwind CSS 4, built by its CLI)  |
| `site/fonts/`      | the fonts both pages use                                       |

Open them in a browser: `open site/index.html` and `open site/report.html` on macOS,
`xdg-open` instead of `open` on Linux. The pages link `report.css` by relative path, so open the
files in place; do not move them out of `site/`.

`pnpm report:render [report.json] [site/report.html]` validates a run report and writes the page.
The output must be inside `site/`.

### Level 2: with a CoinGecko key (read-only)

```sh
cp .env.example .env
```

Then edit `.env` yourself (never commit it). Two variables matter at this level:

- `COINGECKO_API_KEY`: your key.
- `COINGECKO_API_PLAN`: `pro` (the default) for a Pro key, `demo` for a free Demo key. Any other
  value fails with `COINGECKO_API_PLAN must be "pro" or "demo"`. The key is sent only as a request
  header.

Everything else in `.env.example` can stay as it is: `SOLANA_RPC_URL` defaults to public devnet,
with `LLM_API_KEY` empty the code template explains (a run notes `LLM partly configured
(LLM_API_KEY not set)`, because the example file pre-fills `LLM_BASE_URL` and `LLM_MODEL`), and with
the `TELEGRAM_*` values empty the message is printed.

There is no command that shows a treasury with only a key: the key is used by the commands below
and by Level 3.

These commands also read CoinGecko, but they need the devnet treasury from Level 3 first, and
without it fail with ``no multisig yet: run `pnpm devnet:setup` first``:

- `pnpm snapshot`: vault balances valued with live CoinGecko data.
- `pnpm devnet:check`: policy breaches and the remedy plan (creates nothing).
- `pnpm devnet:review`: findings for pending proposals (works without a key too; transfer sizes are
  then reported as unpriced).

### Level 3: your own devnet treasury (full agent)

You need the Solana CLI, a CoinGecko key in `.env` (Level 2) and some devnet SOL.

1. Create five throwaway devnet keypairs outside the repo. The scripts expect these file names in
   `~/.config/treasury-agent` (or the folder in `KEYPAIR_DIR`):

   ```sh
   mkdir -p ~/.config/treasury-agent
   for k in creator member-1 member-2 member-3 proposer; do
     solana-keygen new --no-bip39-passphrase --silent -o ~/.config/treasury-agent/$k.json
   done
   solana-keygen pubkey ~/.config/treasury-agent/creator.json
   ```

   `proposer` is the agent's key. It is read from `PROPOSER_KEYPAIR_PATH` when that is set (the
   default in `.env.example` is `~/.config/treasury-agent/proposer.json`), even if `KEYPAIR_DIR`
   points elsewhere.

2. Fund the `creator` address with devnet SOL at https://faucet.solana.com. Setup then sends 0.2 SOL
   to each member and to the proposer that holds less than 0.1 SOL, and the creator pays the
   account rent, so fund it with more than 1 SOL if the faucet allows. The faucet limits how much
   one address or IP can request; if it refuses, wait and retry, or use another faucet.

3. Create the multisig, the test tokens and the vault balances. It is safe to re-run:

   ```sh
   pnpm devnet:setup
   ```

   Expect `multisig …`, `tUSDC mint …` lines and `done. state in .devnet/state.json`.

4. Run the agent without sending anything, then for real:

   ```sh
   pnpm run:agent --dry-run   # builds and prints every action and the message; sends nothing
   pnpm run:agent             # proposes on devnet (or moves within the spending limit, if one exists)
   ```

   A dry run ends with `dry run: nothing sent (no chain, no Telegram)`. Both runs write
   `site/report.json` and `site/report.html` (styled by `site/report.css`, which the command builds
   first) and copy the landing page to `site/index.html`.

Optional settings in `.env`:

- **LLM:** `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` (any OpenAI-compatible chat completions
  endpoint; the example file points at DeepSeek). With none of them set the code template explains.
  With only some set, the run says `LLM partly configured (…): the code template explains.`
- **Telegram:** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Without both, the message is printed
  instead. `pnpm telegram:test` sends one test message.
- `REPORT_URL`: a link to the published report, added to the Telegram message.

Demo commands (each sends devnet transactions):

```sh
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
pnpm devnet:review                      # findings for every pending proposal (read-only, never votes)
pnpm devnet:demo-suspicious             # demo only: a member proposes an outside transfer + config change
pnpm devnet:vote reject <index> member-1   # then member-2: reject both demo proposals
```

The proposal index (`1` above) is the number the previous command printed.

To approve in a real Squads UI instead of the CLI: open backup.app.squads.so (Squads' open-source
client), set Settings → RPC to `https://api.devnet.solana.com`, and connect a member wallet on devnet.

The policy lives in `policy.json`; edit it to change the rules (rule table in
`docs/architecture.md`). Every key is required and unknown keys are rejected, so a typo can't
silently switch a rule off. USD amounts are decimal strings (`"20000"`), shares are basis points
(`3000` = 30%).

### What one agent run does

Read the treasury, evaluate `policy.json`, review pending proposals, explain (LLM, or the code
template when `LLM_*` is unset), act within limits, write the report page, and notify.

- A transfer already covered by an open proposal is reported as "already proposed #n", never
  proposed twice. An open proposal covers it when it is a plain vault-to-vault transfer of at least
  95% of the planned amount (`COVER_TOLERANCE_BPS = 500` in `src/runner/idempotency.ts`), so small
  price moves don't add a proposal every run; anything smaller or bundled is reported as a decoy or
  partial proposal and the agent proposes anyway. Stale or missing data means alerts only.
- The exit code is non-zero only when something broke (a read, a send, writing the report); a breach
  is not a failure. A Telegram message that can't be sent is a warning (an annotation on the
  Actions run), not a failure: the page is already published with the correct report.

### Troubleshooting

| You see                                                                       | Cause and fix                                                                                                                                          |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `COINGECKO_API_KEY is not set`                                                | `.env` has no key, or you ran the script outside the repo root. Fill `COINGECKO_API_KEY` in `.env`.                                                    |
| `CoinGecko <status> for <endpoint>`                                           | CoinGecko refused the call. Check that `COINGECKO_API_PLAN` matches the key (`demo` for a Demo key, `pro` for a Pro key). A 429 is retried first.      |
| ``no multisig yet: run `pnpm devnet:setup` first``                            | No `.devnet/state.json` (a fresh clone has none). Do Level 3 steps 1 to 3.                                                                             |
| `RPC is not devnet (genesis …): refusing to sign`                             | `SOLANA_RPC_URL` points at another cluster. Use `https://api.devnet.solana.com` or another devnet RPC. No key is loaded before this check.             |
| `keypair file creator.json must be a JSON array of 64 bytes …`                | The file is not a Solana CLI keypair. Recreate it with `solana-keygen`. A missing file gives Node's `ENOENT` error with its path: check `KEYPAIR_DIR`. |
| A run with only alerts and no proposal, reasons mention missing or stale data | By design: stale or missing CoinGecko data blocks transfers. Rerun later, and check the key and plan.                                                  |
| `No proposer key: the dry run assumes every transfer goes to a proposal.`     | `proposer.json` is missing. A dry run still works; a real run fails until the key exists.                                                              |
| Faucet refuses to fund                                                        | Rate limit on the faucet's side, not in this code. Wait, use another faucet, or fund from a wallet you already hold devnet SOL in.                     |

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

[Powered by CoinGecko API](https://www.coingecko.com/en/api/) (onchain API, GeckoTerminal data).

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

## Cron (GitHub Actions)

> **Paused since 22 Dec 2026.** The hosted workflow is disabled, so the public report shows the last
> run. In your own fork the schedule works as described here.

`.github/workflows/agent.yml` runs every 6 hours and on demand (Actions → agent → Run workflow, with
a dry-run switch), then publishes `site/` to GitHub Pages: the landing page at the root and the
report at `/report.html`. Set the secrets once (each command prompts for the value; nothing goes in
the repo):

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

To update the landing page without running the agent, run the `site` workflow
(`.github/workflows/site.yml`, Actions → site → Run workflow, on `main`). It needs no secrets: it
rebuilds the landing page and styles and republishes the report that is already live.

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

Commands: `pnpm devnet:review` and `pnpm devnet:demo-suspicious` (Level 3 above).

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
