# Squads Treasury Agent

An agent that watches a [Squads](https://squads.so) multisig treasury, checks it against a written
policy, explains the risks with CoinGecko data, and drafts Squads proposals for the members to
approve. Small routine moves can run on their own within an on-chain cap the members set.

> **Status: D1 spike (devnet).** Proposals from the agent key work end to end. CoinGecko reads, the
> policy engine, the LLM explanation, Telegram alerts and spending limits are being built. Entry for
> the Long Tail hackathon (CoinGecko × Superteam), AI Agents track.

## Why you can trust it with a treasury

- **The agent key can only propose.** It is a multisig member with Initiate permission only. The
  Squads program rejects its approve and execute calls, and funds move only after the members'
  threshold approves.
- **Autonomy is capped on-chain** _(planned)_: for small rebalances, members can set a Squads
  spending limit (amount per period, own vaults only). A bug or a leaked key cannot exceed it.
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
```

To approve in a real Squads UI instead of the CLI: open backup.app.squads.so (Squads' open-source
client), set Settings → RPC to `https://api.devnet.solana.com`, and connect a member wallet on devnet.

Devnet tokens have no market, so test tokens stand in for mainnet ones: `tUSDC` → USDC,
`tJUP` → JUP, `tBONK` → BONK. Prices and risk data will come from the mainnet token on CoinGecko.

## Development

```sh
pnpm test && pnpm typecheck && pnpm lint && pnpm fmt:check
```

Stack: TypeScript on Node 24 (runs `.ts` directly), `@sqds/multisig`, `@solana/web3.js` v1,
`@solana/spl-token`, vitest, oxlint, oxfmt.
