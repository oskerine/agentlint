# Security policy

## Reporting a vulnerability

Please do not open a public issue for a vulnerability in agentlint. Use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability) or contact the maintainer through the GitHub profile linked in [README](README.md).

Include the affected version, a minimal reproducing instruction file, the impact and any suggested fix. We aim to acknowledge reports within a few days.

## Scope

agentlint is a local linter. It reads Markdown instruction files and never executes commands found in them; `npm` and `make` checks only read `package.json` and `Makefile` text.

The tool may print fragments of instruction files in findings. Do not run it with `--format json` or CI logs on instruction files containing secrets that must not appear in logs; rotate such secrets if they were already committed.

## Supported versions

Security fixes target the latest release on `main`. There are no long-term support branches yet.
