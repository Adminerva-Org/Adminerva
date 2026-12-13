# Platform Operations — connection and release acceptance runbook

This is a technical runbook, not a product roadmap. Current priorities and status belong in `adminerva-school-os-master-plan.md`.

## Read-only preflight

Use an authorized Google Cloud session. Set PROJECT to the deployment project and REGION to asia-southeast1. Confirm the reviewed main commit and its Firebase deployment job, then inspect the actual callable runtime (do not assume the default service account):

```bash
gcloud functions describe platformOperations --gen2 --project="$PROJECT" --region="$REGION" --format='value(serviceConfig.serviceAccountEmail)'
gcloud services list --enabled --project="$PROJECT" --filter='config.name=monitoring.googleapis.com OR config.name=bigquery.googleapis.com' --format='value(config.name)'
```

Do not print the complete runtime environment or credentials. A successful describe does not prove that the runtime can read provider data.

## Infrastructure

- Review cost and approve project-scoped Monitoring time-series read access for the identified runtime identity (minimum permission: monitoring.timeSeries.list). Do not grant Owner or Editor. Enable the Monitoring API only if approved and necessary.
- Through the existing reviewed Functions environment/release mechanism, set ADMINERVA_CLOUD_METRICS_ENABLED=true only when approved. Keep the billing flag unchanged. Deploy only the appropriate reviewed callable and dependencies.
- Sign in as a verified Platform Administrator. Open Operations Center, verify the connection strip, select the infrastructure detail link and explicitly load metrics. Compare the project and aligned time window against Cloud Monitoring. Record missing series, permissions and ingestion delay; no data is not zero.

## Costs

- Independently approve BigQuery export cost, location, access and retention. The runtime must have query job creation in its project and read access only to the approved daily aggregate view, not unrelated raw billing data. Use a server-managed authorized view with usage_day DATE, project_id STRING, currency STRING, gross_cost NUMERIC, credits NUMERIC (signed). Aggregate each source row's credits before grouping, and restrict the authorized view to the approved project. Validate reconciliation against the provider export.
- Set ADMINERVA_BILLING_METRICS_ENABLED=true, ADMINERVA_BILLING_VIEW and ADMINERVA_BILLING_LOCATION through the reviewed configuration mechanism only after approval. The adapter caps each query at 100 MiB; if this is insufficient use an approved preaggregated source, not an unreviewed cap increase.
- Load cost metrics explicitly, verify currency, signed credits, completed UTC usage days and missing-data behavior against the export. No invoice or exact real-time expenditure claim.

## Acceptance and rollback

- Record merged SHA, successful backend deployment scope and revision, frontend published version, and authenticated test outcome separately. Packaging and source merge alone are not releases.
- Check platform landing, Registry, Users, reason-audited Logs, Maintenance & Research, Agency and release links on desktop and at 320px. Verify a School Admin cannot retrieve global operations and that school assist/preview remains in its school context until explicit exit.
- Check disabled/incomplete/configured-but-unverified labels, provider-denied and no-data responses, time-window preservation, stale-response discard and chart detail links. Do not use student records as fixture data.
- If needed, disable the affected adapter flag through the reviewed release path and verify that the callable returns not_configured. Revoke only the now-unneeded approved provider permission after review; no incident/history deletion.
- Presence is not implemented. Do not turn diagnostic consent into continuous presence consent or infer online users from refresh tokens. Separate authorization and an expiring, bounded lease design are required before activation.
