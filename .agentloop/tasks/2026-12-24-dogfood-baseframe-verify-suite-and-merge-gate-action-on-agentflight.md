# Dogfood Baseframe Verify suite and merge-gate Action on AgentFlight

- Created date: 2026-12-24
- Task type: feature
- Status: in-progress

## Problem Statement
caution: watch: 5 proof-backed action(s), projected risk delta +12

## Desired Outcome
Define scoped AgentLoopKit work for: Dogfood Baseframe Verify suite and merge-gate Action on AgentFlight

## Constraints
- Use ProjScan assessment .baseframe/evidence/agentflight-dogfood-baseframe-01/projscan-assessment.json as risk input.
- Do not treat ProjScan as a source of complete acceptance criteria.
- Keep work inside allowed paths unless a human updates the task scope.

## Non-Goals
- Do not import ProjScan or AgentFlight internals.

## Assumptions
- ProjScan verdict: caution
- Repository type: TypeScript repository (Playwright, Vitest; npm)

## Likely Files or Areas
- src/commands/handoff.ts
- src/commands/status.ts
- src/core/review-intelligence.ts
- src/renderers/html-replay.ts
- tests/commands/evidence-output.test.ts
- .baseframe/config.json
- .veris/config.json
- .veris/.gitignore
- .agentflight/config.json
- .prettierignore
- eslint.config.js
- .github/workflows/baseframe-gate.yml
- AGENTS.md

## Files or Areas Not to Touch
- package-lock.json

## Acceptance Criteria
- Typecheck, lint, tests, build, format check, and baseframe-gate.yml pass with exit code 0

## Verification Commands
- npm run typecheck
- npm run lint
- npm test
- npm run build
- npm run format:check
- projscan file src/core/review-intelligence.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/core/review-intelligence.ts" --format json
- projscan quality-scorecard --format json
- projscan file src/commands/handoff.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/commands/handoff.ts" --format json
- projscan file src/renderers/html-replay.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/renderers/html-replay.ts" --format json
- projscan file src/commands/status.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/commands/status.ts" --format json
- projscan file tests/commands/evidence-output.test.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot tests/commands/evidence-output.test.ts" --format json
- projscan assess --mode fix-first --format json
- projscan preflight --mode before_commit --format json

## Post-Verification Gates
- No post-verification gate recorded. Use this for commands that need a fresh AgentLoop verification report.

## Implementation Plan
- Inspect relevant files before editing.
- Keep changes focused on this contract.
- Record any architecture decision in DECISIONS.md.

## Risk Notes
- [warning] Hotspot src/core/review-intelligence.ts Files: src/core/review-intelligence.ts. Suggested action: Reduce the risk behind "Hotspot src/core/review-intelligence.ts" with one focused extraction or test first.
- [warning] Hotspot src/commands/handoff.ts Files: src/commands/handoff.ts. Suggested action: Reduce the risk behind "Hotspot src/commands/handoff.ts" with one focused extraction or test first.
- [warning] Hotspot src/renderers/html-replay.ts Files: src/renderers/html-replay.ts. Suggested action: Reduce the risk behind "Hotspot src/renderers/html-replay.ts" with one focused extraction or test first.
- [warning] Hotspot src/commands/status.ts Files: src/commands/status.ts. Suggested action: Reduce the risk behind "Hotspot src/commands/status.ts" with one focused extraction or test first.
- [warning] Hotspot tests/commands/evidence-output.test.ts Files: tests/commands/evidence-output.test.ts. Suggested action: Reduce the risk behind "Hotspot tests/commands/evidence-output.test.ts" with one focused extraction or test first.
- Review first: src/commands/handoff.ts - Hotspot src/commands/handoff.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/commands/status.ts - Hotspot src/commands/status.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/core/review-intelligence.ts - Hotspot src/core/review-intelligence.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/renderers/html-replay.ts - Hotspot src/renderers/html-replay.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: tests/commands/evidence-output.test.ts - Hotspot tests/commands/evidence-output.test.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.

## Rollback Notes
Revert changes made for this task and regenerate Baseframe evidence if scope changes.

## Handoff Requirements
- Summarize files changed.
- Include verification commands and results.
- State unverified areas honestly.
- Include risks, rollback notes, and reviewer checklist.
