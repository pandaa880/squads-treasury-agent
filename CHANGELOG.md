# Changelog

## [0.5.0](https://github.com/pandaa880/squads-treasury-agent/compare/squads-treasury-agent-v0.4.0...squads-treasury-agent-v0.5.0) (2026-12-18)


### Features

* **report:** headline figures on risky-proposal cards ([#56](https://github.com/pandaa880/squads-treasury-agent/issues/56)) ([9eaa3c7](https://github.com/pandaa880/squads-treasury-agent/commit/9eaa3c7cc9ffe5c362b001203e28f0c8691c254c))
* **site:** landing page at the root, report at /report.html ([#54](https://github.com/pandaa880/squads-treasury-agent/issues/54)) ([33f7819](https://github.com/pandaa880/squads-treasury-agent/commit/33f7819c521f7db78c725d9dbcc64362651a4fa5))

## [0.4.0](https://github.com/pandaa880/squads-treasury-agent/compare/squads-treasury-agent-v0.3.0...squads-treasury-agent-v0.4.0) (2026-12-18)


### Features

* **landing:** static landing page for the current version ([#52](https://github.com/pandaa880/squads-treasury-agent/issues/52)) ([23bd1fb](https://github.com/pandaa880/squads-treasury-agent/commit/23bd1fbdf3cac6b30a4918eae5e7c363a29e4f9c))
* **notify:** Review buttons open Squads ([#49](https://github.com/pandaa880/squads-treasury-agent/issues/49)) ([8b99966](https://github.com/pandaa880/squads-treasury-agent/commit/8b9996656f34e471777759195e6cbc27a08f3cbd))
* **report:** one card per flagged pending proposal; fix proposal count ([#45](https://github.com/pandaa880/squads-treasury-agent/issues/45)) ([a9e8780](https://github.com/pandaa880/squads-treasury-agent/commit/a9e8780b398377053129af2c237f33c54e95ee28))


### Bug Fixes

* **coingecko:** fall back to the token endpoint's price when the batch price is null ([#41](https://github.com/pandaa880/squads-treasury-agent/issues/41)) ([6c2a2b5](https://github.com/pandaa880/squads-treasury-agent/commit/6c2a2b5cb49959cc05d6eb66ecc4275eab20b263))
* **runner:** already-proposed rows show the proposal's own amount ([#47](https://github.com/pandaa880/squads-treasury-agent/issues/47)) ([6daa45a](https://github.com/pandaa880/squads-treasury-agent/commit/6daa45ab39e495a9c52f9f1a8d2f8dec1708eff5))
* **scripts:** devnet:prove waits for the time lock; its config proposal changes nothing ([#51](https://github.com/pandaa880/squads-treasury-agent/issues/51)) ([b9c95f0](https://github.com/pandaa880/squads-treasury-agent/commit/b9c95f01347c087d99fb58e9417ed1999dbae0aa))

## [0.3.0](https://github.com/pandaa880/squads-treasury-agent/compare/squads-treasury-agent-v0.2.0...squads-treasury-agent-v0.3.0) (2026-12-14)


### Features

* **policy:** ownTokens exemption for a DAO's own token ([#31](https://github.com/pandaa880/squads-treasury-agent/issues/31)) ([41e5148](https://github.com/pandaa880/squads-treasury-agent/commit/41e5148ca0e5e3a6457892712b7e203fcb6fe92d))
* position-aware liquidity alerts and notify only on change ([#30](https://github.com/pandaa880/squads-treasury-agent/issues/30)) ([7b60003](https://github.com/pandaa880/squads-treasury-agent/commit/7b60003c43473e7ab8032e8cd2491a7c490aacaf))
* **report:** match the mockup: vault cards, review buttons, IBM Plex ([#37](https://github.com/pandaa880/squads-treasury-agent/issues/37)) ([7a7ed57](https://github.com/pandaa880/squads-treasury-agent/commit/7a7ed57241d40c7adca3a775c7bf71325d4439fd))
* **report:** ranked issue cards and readable Telegram alerts ([#32](https://github.com/pandaa880/squads-treasury-agent/issues/32)) ([7db9f14](https://github.com/pandaa880/squads-treasury-agent/commit/7db9f14cfa0eae874525733c7814677d794d3800))


### Bug Fixes

* **notify:** name resolved issues like the cards, not by rule id ([#36](https://github.com/pandaa880/squads-treasury-agent/issues/36)) ([421441e](https://github.com/pandaa880/squads-treasury-agent/commit/421441e1685b0329ed7d671b8fe58d4dda6ea675))
* **runner:** a failed Telegram send is a warning, not a failed run ([#39](https://github.com/pandaa880/squads-treasury-agent/issues/39)) ([9fca99f](https://github.com/pandaa880/squads-treasury-agent/commit/9fca99f8fb34495bc6418af9b59b8b08b8aedb26))
* **scripts:** devnet:vote supports reject ([#29](https://github.com/pandaa880/squads-treasury-agent/issues/29)) ([0c56f29](https://github.com/pandaa880/squads-treasury-agent/commit/0c56f29f734ce634572050adfd8747f038aa935f))

## [0.2.0](https://github.com/pandaa880/squads-treasury-agent/compare/squads-treasury-agent-v0.1.0...squads-treasury-agent-v0.2.0) (2026-12-14)


### Features

* **agent:** LLM explain step, citation checker and evals in CI ([#10](https://github.com/pandaa880/squads-treasury-agent/issues/10)) ([303efe0](https://github.com/pandaa880/squads-treasury-agent/commit/303efe0d238d2a59702b10c6ed3eece89eb5a8f6))
* **report:** static HTML report page renderer for the demo link ([#8](https://github.com/pandaa880/squads-treasury-agent/issues/8)) ([790136f](https://github.com/pandaa880/squads-treasury-agent/commit/790136f975c14d9cc1445528dbb6ea90c8e7c327))
* **review:** read-only review of pending Squads proposals ([#11](https://github.com/pandaa880/squads-treasury-agent/issues/11)) ([d46c1a8](https://github.com/pandaa880/squads-treasury-agent/commit/d46c1a83686364ec6ffaf39240a5b887e1a40b1d))
* **runner:** unattended agent run with notify, report and cron ([#12](https://github.com/pandaa880/squads-treasury-agent/issues/12)) ([0755e04](https://github.com/pandaa880/squads-treasury-agent/commit/0755e043f2b2ed178a6f47ff52b27a76983fb404))
* **squads:** members' time-lock config proposal ([#22](https://github.com/pandaa880/squads-treasury-agent/issues/22)) ([0b02d61](https://github.com/pandaa880/squads-treasury-agent/commit/0b02d612f82b516feea2441df2dbce83275d0fd4))
* **squads:** spending-limit capped autonomy for runway top-ups ([#9](https://github.com/pandaa880/squads-treasury-agent/issues/9)) ([3baa8bc](https://github.com/pandaa880/squads-treasury-agent/commit/3baa8bceea7d358e3caeb3a9980a31838945b9bb))


### Bug Fixes

* **core:** spec-test findings for money, Squads and devnet scripts ([#18](https://github.com/pandaa880/squads-treasury-agent/issues/18)) ([d7b6453](https://github.com/pandaa880/squads-treasury-agent/commit/d7b64538e86e16033939d09c288dc613b9280b85))
* **data:** spec-test findings for CoinGecko reads and vault balances ([#21](https://github.com/pandaa880/squads-treasury-agent/issues/21)) ([381b577](https://github.com/pandaa880/squads-treasury-agent/commit/381b577028ddc0fb5b3655e5a49a292fcdd4972f))
* **policy:** judge volatility after the runway top-up; guard reserve minting ([#17](https://github.com/pandaa880/squads-treasury-agent/issues/17)) ([612968c](https://github.com/pandaa880/squads-treasury-agent/commit/612968ceff578474ef1e17d0eb1ae3d14c923e1f))
* **policy:** keep alerts on stale data; spec tests ([#19](https://github.com/pandaa880/squads-treasury-agent/issues/19)) ([9926427](https://github.com/pandaa880/squads-treasury-agent/commit/9926427509acc02b59a915607310b0a70cc93e5e))
* post-merge review of [#18](https://github.com/pandaa880/squads-treasury-agent/issues/18)-[#22](https://github.com/pandaa880/squads-treasury-agent/issues/22) ([#23](https://github.com/pandaa880/squads-treasury-agent/issues/23)) ([4f6277f](https://github.com/pandaa880/squads-treasury-agent/commit/4f6277f009b4a1fc42270d73130b877915877c55))
* **report:** spec-test findings for the report page and spending limit ([#20](https://github.com/pandaa880/squads-treasury-agent/issues/20)) ([5fc8b26](https://github.com/pandaa880/squads-treasury-agent/commit/5fc8b26d892103764e8eab80cba2a7f2abb916e7))

## 0.1.0 (2026-12-12)


### Features

* **coingecko:** client, spec-checked parsers, fixtures and treasury snapshot ([#4](https://github.com/pandaa880/squads-treasury-agent/issues/4)) ([3992895](https://github.com/pandaa880/squads-treasury-agent/commit/399289504f0b1959f552c9a3615d9b86dea2c87e))
* **coingecko:** demo key support, per-run cache, missing architecture docs ([#5](https://github.com/pandaa880/squads-treasury-agent/issues/5)) ([e3c5809](https://github.com/pandaa880/squads-treasury-agent/commit/e3c5809e81a127d56b364c60f526dd355cd41043))
* **money:** exact bigint price and amount maths ([#2](https://github.com/pandaa880/squads-treasury-agent/issues/2)) ([2d44f4f](https://github.com/pandaa880/squads-treasury-agent/commit/2d44f4fa08b2b498312dca67faccc34f8f222b56))
* **policy:** policy engine with breaches and one combined remedy plan ([#7](https://github.com/pandaa880/squads-treasury-agent/issues/7)) ([d9f0de0](https://github.com/pandaa880/squads-treasury-agent/commit/d9f0de054f87e5c2bdb12d7b8bcdc9329adfaf76))
* **squads:** D1 devnet spike, Initiate-only agent drafts vault transfer proposals ([#1](https://github.com/pandaa880/squads-treasury-agent/issues/1)) ([7efdd4b](https://github.com/pandaa880/squads-treasury-agent/commit/7efdd4b826322346c670da71a4b467419766a5ae))
