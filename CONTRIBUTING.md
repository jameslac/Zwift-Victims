# Contributing to Zwift-Victims

Thanks for your interest in **Zwift-Victims**! This project is built primarily for a group of Zwift racers and friends, and thoughtful bug fixes and improvements are welcome.

## Local Setup

```bash
npm ci
npm run dev
```

Before opening a pull request, please verify:

```bash
npm run lint
npm run build
npm test
```

## Guidelines

- **Branch off `main`:** Create a clean feature/fix branch from the latest `main`.
- **Keep changes focused:** Prefer small, modular PRs that update tests and relevant documentation (`docs/ARCHITECTURE.md` / `docs/API_REFERENCE.md`) when adding or changing endpoints or domain logic.
- **No secrets in git:** Never commit `.env`, `.dev.vars`, Zwift credentials, or API tokens.
- **Security issues:** Please report vulnerabilities privately per [SECURITY.md](./SECURITY.md) rather than opening a public issue.
