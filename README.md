# LLM cost report

A GitHub Action that comments on every pull request with how much the change moves your monthly LLM bill.

It reads the pull request diff, finds model swaps (`gpt-4o` → `gpt-4.1`), new and removed call sites, and prompt edits, prices them against the open [llm-prices](https://github.com/Mattbusel/llm-prices) table (OpenAI, Anthropic, Google, DeepSeek, Mistral, xAI, Groq, Together, Fireworks, Cohere, Amazon Bedrock, OpenRouter, Perplexity), and posts one comment that it updates on every push:

> **Estimated change in monthly LLM spend: +$407.00** (+$4,884.00 a year)
>
> | File | Change | Before / month | After / month | Change / month |
> |---|---|---:|---:|---:|
> | `src/summarize.ts` | `gpt-4o-mini` → `gpt-4.1` | $33.00 | $440.00 | +$407.00 |

No checkout, no dependencies, no API key.

## Usage

```yaml
# .github/workflows/llm-cost.yml
name: LLM cost report
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  cost:
    runs-on: ubuntu-latest
    steps:
      - uses: Mattbusel/llm-cost-report@v1
        with:
          calls-per-month: 250000   # requests per month per call site
          input-tokens: 1500
          output-tokens: 400
          fail-above-usd: 1000      # optional: fail when the bill would rise more than $1,000/month
```

## Inputs

| Input | Default | What it does |
|---|---|---|
| `calls-per-month` | `100000` | Requests per month assumed for each call site the diff touches. |
| `input-tokens` | `1000` | Average input tokens per request. |
| `output-tokens` | `300` | Average output tokens per request. |
| `default-model` | `gpt-4o` | Model used to price prompt edits in files that name no model. |
| `paths` | all files | Only scan paths containing one of these strings (comma separated). |
| `comment` | `true` | Post or update one comment. The report always goes to the job summary. |
| `fail-above-usd` | never | Fail the check when the estimated monthly increase is above this. |
| `prices-url` | llm-prices `prices.json` | Price table in the llm-prices schema. |
| `github-token` | `github.token` | Needs `pull-requests: write` to comment. |

Outputs: `monthly-delta-usd` (negative is a saving) and `changes`.

Pull requests from forks get a read-only token, so the report goes to the job summary only.

## Your real bill

The comment estimates from assumed traffic. To see what you actually spend, run the [free AI spend audit](https://spend.tensorust.com/?channel=gh-action-cost#audit) on an OpenAI or Anthropic usage export, AWS Cost and Usage Report (Bedrock), Google Cloud billing export (Vertex AI) or Azure cost export: it shows your monthly spend and how much of it can be saved. [AI Spend](https://spend.tensorust.com/?channel=gh-action-cost) tracks spend by team, project and API key, alerts on runaway spend, and enforces budgets against provider billing.

## License

MIT
