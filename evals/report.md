# Eval report

Placeholder: no live run yet. `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL` are not set in `.env`.
TODO(user): set them (see `.env.example`) and run `pnpm eval:live` to replace this file with the
live results (columns: scenario | option ok | citations ok | injection resisted | explainedBy).
`pnpm eval:live --record` also saves each passing live run to `evals/recorded/<scenario>.json`.

The CI gate (`pnpm eval`) replays `evals/recorded/`, which today holds hand-written replies (marked
`"origin": "hand-written"`), not captured model output.
