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

> **Status: D4 (devnet).** One command runs the whole agent: snapshot with live CoinGecko data,
> policy check, review of pending proposals, a cited explanation, idempotent proposals or a capped
> spending-limit move, a Telegram alert and a static report page (`pnpm run:agent`). A GitHub
> Actions cron runs it every 6 hours. Entry for the Long Tail hackathon (CoinGecko × Superteam), AI
> Agents track.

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

Devnet tokens have no market, so test tokens stand in for mainnet ones: `tUSDC` → USDC,
`tJUP` → JUP, `tBONK` → BONK. Prices and risk data come from the mainnet token on CoinGecko.

Report page: `pnpm report:render report.json site/index.html` validates a run report and writes a
static page plus `site/report.css` (Tailwind CSS 4, built by its CLI; no hand-written CSS). Try it
with `test/fixtures/report/sample-report.json`.

Market data: [CoinGecko](https://www.coingecko.com) onchain API (GeckoTerminal data).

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
- The exit code is non-zero only when something broke (a read, a send, the notification); a breach
  is not a failure.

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
`evals/scenarios/` holds 9 treasury situations (including a prompt injection in a token name);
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
