# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: Fix pilot tamper, scope-drift, and gitignore issues (v0.16.5)
- Session: af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5
- Changed files: 12
- Risk: medium
- Verification: 5 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)
- passed: npm run format:check (exit 0)

## Review Focus

- package-lock.json: dependency metadata changed; proof current
- package.json: dependency metadata changed; proof current
- src/commands/guard.ts: source code; proof current
- src/core/baseframe.ts: source code; proof current
- src/core/config.ts: source code; proof current
- src/core/guard.ts: source code; proof current
- src/core/proof-snapshot.ts: source code; proof current
- src/core/review-passport.ts: source code; proof current

## Proof Gaps

- none

## Baseframe
- Task: agentflight-pilot-fixes-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/agentflight-pilot-fixes-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, passed npm run format:check, skipped projscan file src/core/review-intelligence.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/core/review-intelligence.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan file src/commands/handoff.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/handoff.ts" --format json, skipped projscan file src/renderers/html-replay.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/renderers/html-replay.ts" --format json, skipped projscan file src/commands/status.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/status.ts" --format json, skipped projscan file src/commands/history.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/history.ts" --format json, skipped projscan assess --mode fix-first --format json, skipped projscan preflight --mode before_commit --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-review-passport.json
- passport-markdown: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-review-passport.md
- handoff: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-handoff.md
- report: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-proof.md
- replay: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-replay.html
- resume: .agentflight/reports/af-20261225-192144-fix-pilot-tamper-scope-drift-and-gitignore-issues-v0-16-5-resume.md
- baseframe-result: .baseframe/evidence/agentflight-pilot-fixes-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: a85fb08e3b671b15d610dfbfe1ecf65ae0f4d298c9e5645b72fe247028a9b924

Local only: no upload, no telemetry, no automatic PR comment.
