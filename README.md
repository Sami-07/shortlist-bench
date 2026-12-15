# Shortlist Bench

A benchmark for searching an executive search firm's own candidate database, built on a fictional firm where the
right answer to every search is known. All people and companies in it are fictional.

## Setup

Requires Node 22 and pnpm 11. Every command below works in PowerShell; no Unix shell is needed.

```powershell
pnpm install
Copy-Item .env.example .env.local   # then fill in the four values
pnpm db:migrate                     # creates the spend ledger in the database
pnpm check                          # tests every provider and reports each as working or failing
```

`.env.local` is ignored by git. `pnpm check` never prints a key.

`DEEPSEEK_API_KEY` holds a **Hive** key, not a DeepSeek one: the notes model, DeepSeek V4.1 Flash, is served by Hive
(thehive.ai, now branded Deploy). Create the key at
[thehive.ai/explore?api_keys=1](https://thehive.ai/explore?api_keys=1) under Service API Keys, then Create API Key, and
copy the Secret Key. Hive has no free endpoint for checking a key, so `pnpm check` makes one tiny paid call to it.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Runs the site locally |
| `pnpm build` | Builds the site |
| `pnpm typecheck` | Type-checks everything |
| `pnpm lint` | Lints everything |
| `pnpm test` | Runs the tests. They make no network calls: the database is an in-process Postgres (PGlite) |
| `pnpm check` | Checks Supabase, Voyage AI, Hive (DeepSeek V4.1 Flash) and the Anthropic API with the keys in `.env.local` |
| `pnpm db:migrate` | Brings the database schema up to date |

## Spend limits

Every paid call goes through one function, `paidCall` in `src/lib/spend.ts`, which writes to a `spend` table in the
database:

1. Before the call, it reserves the most the call could cost. If that would take the job past its own budget, or the
   provider past its total cap, it stops with an error and the call is never made.
2. After the call, it replaces the reservation with the actual cost from the provider's reported token usage and
   prints the job's running total.

The caps are $15 in total for Anthropic and $30 in total for DeepSeek V4.1 Flash on Hive (recorded in the ledger
under the provider name `deepseek`). Because the ledger lives in the database, the
totals hold across separate processes, reruns and machines, including the deployed site. A call that fails part way
stays counted at its maximum, because the provider may have billed it. Prices and their sources are in
[docs/providers.md](docs/providers.md), which also lists the limits to set on each provider's side.
