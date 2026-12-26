# AgentFlight Review Passport

Readiness: Ready for review
Next action: Share the Review Passport and handoff packet for scoped review.

## Summary

- Task: 18-pass hardening and bug fixes (v0.16.6)
- Session: af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6
- Changed files: 76
- Risk: medium
- Verification: 5 passed, 0 failed
- Proof gaps: 0

## Verification

- passed: npm run format:check (exit 0)
- passed: npm run typecheck (exit 0)
- passed: npm run lint (exit 0)
- passed: npm test (exit 0)
- passed: npm run build (exit 0)

## Review Focus

- package-lock.json: dependency metadata changed; proof current
- package.json: dependency metadata changed; proof current
- src/adapters/agentloopkit.ts: source code; proof current
- src/adapters/projscan.ts: source code; proof current
- src/adapters/tool-runner.ts: source code; proof current
- src/commands/baseframe-result.ts: source code; proof current
- src/commands/doctor.ts: source code; proof current
- src/commands/finalize.ts: source code; proof current

## Proof Gaps

- none

## Baseframe
- Task: agentflight-100pass-01
- Readiness: ready_for_review
- Result: .baseframe/evidence/agentflight-100pass-01/agentflight-result.json
- Gates: passed npm run format:check, passed npm run typecheck, passed npm run lint, passed npm test, passed npm run build, skipped projscan preflight --mode before_commit --format json, skipped projscan doctor --format json, skipped projscan bug-hunt --format json, skipped projscan file src/core/review-intelligence.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/core/review-intelligence.ts" --format json, skipped projscan quality-scorecard --format json, skipped projscan file src/commands/handoff.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/handoff.ts" --format json, skipped projscan file src/renderers/html-replay.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/renderers/html-replay.ts" --format json, skipped projscan file src/commands/status.ts --format json, skipped projscan simulate --plan "Reduce the risk behind Hotspot src/commands/status.ts" --format json, skipped projscan assess --mode fix-first --format json
## Artifacts

- passport-json: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-review-passport.json
- passport-markdown: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-review-passport.md
- handoff: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-handoff.md
- report: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-proof.md
- replay: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-replay.html
- resume: .agentflight/reports/af-20261226-143245-18-pass-hardening-and-bug-fixes-v0-16-6-resume.md
- baseframe-result: .baseframe/evidence/agentflight-100pass-01/agentflight-result.json

## Integrity

- Hash algorithm: sha256
- Fingerprint: 78aac793ee1e5a0a96547cfc990909f85eb7d8862dc5cb4e8ff8d852128aad34

Local only: no upload, no telemetry, no automatic PR comment.
