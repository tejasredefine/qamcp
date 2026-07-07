---
name: qamcp-playwright
user-invocable: true
description: "Workspace skill for QAMCP Playwright automation: build, debug, extend, and maintain the TypeScript Playwright test harness, report generation, and integration behavior."
---

# QAMCP Playwright Skill

Use this skill when working on the QAMCP repository's Playwright automation and QA tooling.

## Purpose

- Understand the current repo structure: `src/`, `test_reports/`, `test_videos/`, `package.json`, and `tsconfig.json`.
- Implement and improve browser automation flows, TypeScript test logic, Playwright reporting, and CLI behavior.
- Preserve the existing CommonJS build style and TypeScript compile pipeline.
- Keep Playwright output organized under `test_reports/` and `test_videos/`.

## When to use

- Add or fix Playwright scenarios or cross-platform browser tests.
- Update test orchestration, reporting, or video capture behavior.
- Improve integration with Wrike, MCP SDK, or external APIs used by the repo.
- Troubleshoot build/runtime issues in `src/index.ts` or TypeScript compilation.

## Workflow

1. Review the repository entry point and package scripts.
2. Prefer adding modular test logic in `src/` rather than large monolithic scripts.
3. Keep dependencies aligned with `playwright@^1.61.1`, `typescript`, and existing runtime packages.
4. Ensure new code compiles with `npm run build` and fits the project’s existing CommonJS packaging.
5. Verify reported artifacts are captured in `test_reports/` and `test_videos/` if video recording is enabled.

## Suggested prompts

- `/qamcp-playwright add a new Playwright test for the login workflow`
- `/qamcp-playwright fix the failing browser automation in src/index.ts`
- `/qamcp-playwright improve Playwright report generation and test artifacts`
