@AGENTS.md

## Claude Code

- Private project notes are one level up (`../`): read `../HANDOFF.md` and the "Now" entry of
  `../TASKS-treasury-agent.md` before starting work.
- Load the `solana-dev` skill for Squads, transaction and wallet work.
- CoinGecko MCP (`claude mcp add --transport http coingecko-docs https://docs.coingecko.com/mcp`) is
  optional for development; ask before adding it.
- Git: repo not created yet (ask the user). Once it exists: git-flow, PRs into `develop`, squash.
- **Delegation:** check the `delegate` skill before each task; never delegate the policy engine,
  transaction building, permissions/keys, the citation checker or installs.
