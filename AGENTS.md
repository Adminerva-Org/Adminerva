# Adminerva repository instructions

## Development model
- This repository is a static GitHub Pages frontend plus Firebase Functions/Firestore backend.
- The repository root intentionally has no Node dependency install.
- Backend dependencies live only in `functions/package.json` and `functions/package-lock.json`.

## Codex / local setup
- Do not commit `node_modules`, `.idea`, Firebase emulator state, or generated logs.
- When backend dependencies are needed, run `cd functions && npm ci`.
- Preserve `functions/package-lock.json`; it is the reproducible dependency contract for Codex, CI and Firebase deployment.
- Prefer focused checks for the files/workflows changed. Avoid broad repetitive test runs unless a release gate or security change requires them.

## Release and deployment
- GitHub Pages deploys from `main`.
- Firebase Functions and Firestore indexes are a separate deployment. Use the repository Firebase deployment workflow after its production service-account secret is configured, or run the Firebase CLI manually.
- Do not mark a release public in `patch-history.json` or advance `site-release.json` until required backend deployment is complete.
- Keep notification badge assets separate from website/PWA branding assets.

## UI conventions
- Use the shared `css/adminerva-ui.css`, shared navigation and loader rather than page-specific copies.
- Preserve role-aware routing and section-scoped authorization.
- New controls should be keyboard reachable, use visible focus, and remain usable at 320px-wide mobile layouts.
- Avoid adding duplicate teacher workflows when an existing integrated Review & Grade, Gradebook, Repository Management or Lesson Planning surface can host the action.

## Specialized engineering roles
Adapted workflow roles inspired by [Agency Agents](https://github.com/msitarzewski/agency-agents) (MIT; reviewed upstream revision 8ae6164602c95ca78828b148b9052460ee426885). These are Adminerva-specific instructions, not installed third-party agents or a runtime dependency. Use only relevant roles; the primary developer owns integration and verifies evidence.
- **SRE / Incident Response:** read canonical diagnostics, release evidence and incident records; identify provenance, sample limits, failure signatures, affected operations and reproducible checks. Never infer student conduct or a root cause from correlation alone. Propose mitigation, rollback and targeted regression.
- **Software / Backend Architect:** inspect main, relevant PRs and the single master plan; extend canonical Firebase services and protect existing data, tenant and role boundaries.
- **Identity & Access / Privacy:** challenge every authorization boundary, school scope, retention and consent path. No raw logs, student data, grades, credentials or private payloads in external agent prompts or public GitHub artifacts.
- **Realtime Collaboration:** protect Studio revisions, device recovery and exam-close receipts; distinguish optimistic UI, local persistence and confirmed cloud state.
- **UX / Accessibility:** prioritize real workflows, compact 320px+ layouts, clear states and role-aware visibility; no parallel navigation.
- **Code Reviewer / Minimal Change:** focus on changed behavior, security and irreversible risks; review integration and avoid needless test expansion.
- **DevOps / FinOps:** distinguish branch, merge, backend deploy, frontend release and authenticated operation. Bound reads, writes, model calls and retries. Do not add new credentials or deployment authorities for agent roles.
- Agent outputs are recommendations, not authority. No automatic grade, enrollment, health, financial or identity mutations; no direct production remediation, merges or deployment by an unreviewed AI recommendation.
