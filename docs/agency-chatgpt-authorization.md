# Local ChatGPT authorization probe

Technical runbook; product status belongs in the School OS master plan.

This owner-operated tool tests the official Sign in with ChatGPT (SIWC) public-client flow for an eligible open-source/local application. It is not a hosted Adminerva OAuth client, an unattended worker or a model execution adapter. Provider approval and actual account eligibility are not yet established. See the official registration, model-catalog and app-server documentation at https://developers.openai.com/siwc/token-sharing-open-source/sign-in and https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference.

From a trusted checkout containing the reviewed script, use Node.js 22:
    node scripts/agency-chatgpt.mjs --authorize owner

Open the printed OpenAI authorization URL in your system browser. Confirm the intended ChatGPT account/workspace and review permissions. Never copy credentials, callback URLs or tokens to Adminerva or chat. The local loopback listener validates state, PKCE and a signed ID token before reading the catalog. A local label identifies one registration; use a different label only if deliberately selecting another account/workspace. The app reuses the issued client ID and host ID on later attempts. It stores only registration IDs and a hashed subject in ~/.adminerva-agency/registration.json, not tokens. Unix owner-only file permissions are checked; on Windows rely on the private OS user profile and do not use a shared account. Only one authorization attempt is allowed at a time; remove registration.lock only after verifying the prior process is no longer running. Do not delete the registration metadata to bypass provider restrictions.

If plan permission is granted, the script lists the visible models returned by the official API, then attempts revocation of the temporary renewable session. In authorization-only mode the script never sends inference requests; neither mode uploads task briefs/source, never reads ChatGPT conversations, never accepts an API key, and never starts Codex. No tokens are saved locally or sent to Firebase. If revocation cannot be confirmed, disconnect the application in ChatGPT settings if necessary. A successful catalog is not a model-execution or cost guarantee.

Before each inference pilot, check ChatGPT Settings → Usage → app limits and confirm automatic reload and use of credits after limits remain off. The documentation allows plan usage and credits; no programmatically verified included-only spending control is implemented here. Do not enable a paid fallback. The official Codex app-server configuration is represented as a pure argument builder in the script, not executed. OS sandbox enforcement, bounded tool/network access, live authorization, provider execution receipts, cancellation and acceptance remain separate gates.

## First supervised inference pilot

Owner-reported acceptance on 2026-11-30: authorization and 10 visible models; connected app enabled at 100%, zero credit balance, automatic reload off, use credits after limits off. These are owner-observed settings, not server-verified billing controls. Keep them unchanged before running the pilot. After fetching the reviewed branch, run:

    node scripts/agency-chatgpt.mjs --pilot owner --confirm-plan-only

Authorize the same account if prompted. This command makes exactly one request using the official plan OAuth access token and the public Responses streaming endpoint, with a fixed synthetic JavaScript review prompt, GPT-6.2-Sol if present in the current account catalog, no tools, store=false, 512 maximum output tokens and a 90-second local deadline. No retry, API-key fallback, shell, local source or school records. A completed provider response is required; quota/authorization/billing/transport failure stops locally. Ctrl+C interrupts the local request; provider processing/usage may already have occurred. Review the final output and usage settings; share only the final sanitized terminal lines, not authorization URLs or credentials. This is a local provider pilot, not a persistent Headquarters assignment, Codex app-server execution or hosted subscription authorization. A successful turn proves only that request's access. Never assume the current remaining plan allowance or programmatic enforcement of credit settings.
