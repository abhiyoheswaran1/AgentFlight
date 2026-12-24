# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: Dogfood Baseframe Verify suite and merge-gate Action on AgentFlight
- Session: af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli
- Changed files: 6
- Risk: high
- Verification: 10 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)
- passed: npm run format:check (exit 0)
- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)
- passed: npm run format:check (exit 0)

## Review Focus

- .github/workflows/baseframe-gate.yml: configuration or CI path; proof current
- .prettierignore: configuration or CI path; proof current
- eslint.config.js: configuration or CI path; proof current
- .baseframe/config.json: unknown file; proof current
- .agentflight/config.json: AgentFlight project config
- AGENTS.md: docs file

## Proof Gaps

- none

## Baseframe
- Task: agentflight-dogfood-baseframe-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/agentflight-dogfood-baseframe-01/agentflight-result.json
- Gates: passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, passed npm run format:check, skipped projscan file src/core/review-intelligence.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/core/review-intelligence.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan file src/commands/handoff.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/handoff.ts" --format json, skipped projscan file src/renderers/html-replay.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/renderers/html-replay.ts" --format json, skipped projscan file src/commands/status.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/status.ts" --format json, skipped projscan file tests/commands/evidence-output.test.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot tests/commands/evidence-output.test.ts" --format json, skipped projscan assess --mode fix-first --format json, skipped projscan preflight --mode before_commit --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.json
- passport-markdown: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.md
- handoff: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-handoff.md
- report: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-proof.md
- replay: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-replay.html
- resume: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-resume.md
- baseframe-result: .baseframe/evidence/agentflight-dogfood-baseframe-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: 123361a013012daf14030f63e42f99a02202113468a2b2afb4516601a72600d2

Local only: no upload, no telemetry, no automatic PR comment.
