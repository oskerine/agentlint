# Contributing to agentlint

Thanks for helping keep agent instruction files clear, accurate and cheap.

## Development

```bash
npm test
python -m pytest -q
python -m pip install ruff mypy pytest
ruff check .
ruff format --check .
mypy src
```

The Python package lives in `src/agentlint`, the Node implementation in `src/node` and `bin/agentlint.mjs`. Keep both implementations aligned on rule IDs, severity, report fields and ignore/suppression behavior.

## Adding a rule

1. Add a rule ID to `src/agentlint/checks.py` and `src/node/checks.mjs` (for example `AGL-CMD-001`).
2. Give it a severity (`error` or `warning`), a concrete message and a short fix.
3. Document it in the README rule table.
4. Add a failing fixture and a clean negative case in both test suites.

## Adding a GitHub Action option

Update the inputs in `action.yml`, pass them through the composite step's environment, and mention them in the README GitHub Action section. Use `--format github` for annotations so findings appear at the right file and line.

## Pull requests

- Keep one logical change per PR.
- Include what changed, why, and how it was verified.
- Be honest about AI assistance in the PR description where the repository requests it.
- Do not include private instruction files from real repositories without permission.
