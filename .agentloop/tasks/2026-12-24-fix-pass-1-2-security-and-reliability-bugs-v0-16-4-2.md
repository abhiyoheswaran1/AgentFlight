# Fix Pass 1+2 security and reliability bugs (v0.16.4)

- Created date: 2026-12-24
- Task type: feature
- Status: in-progress

## Problem Statement
caution: watch: 5 proof-backed action(s), projected risk delta +12

## Desired Outcome
Define scoped AgentLoopKit work for: Fix 19 Pass 1+2 security and reliability bugs and release agentflight 0.16.4

## Constraints
- Use ProjScan assessment .baseframe/evidence/agentflight-marathon-01/projscan-assessment.json as risk input.
- Do not treat ProjScan as a source of complete acceptance criteria.
- Keep work inside allowed paths unless a human updates the task scope.

## Non-Goals
- Do not import ProjScan or AgentFlight internals.

## Assumptions
- ProjScan verdict: caution
- Repository type: TypeScript repository (Playwright, Vitest; npm)

## Likely Files or Areas
- .agentflight/config.json
- .agentflight/current/session.json
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-1.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-10.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-2.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-3.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-4.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-5.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-6.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-7.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-8.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-9.claim
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stdout.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stderr.txt
- .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stdout.txt
- .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.json
- .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.md
- .agentflight/sessions/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli.json
- .agentloop/tasks/2026-12-24-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentflight.md
- .baseframe/agent-workflow.json
- .baseframe/config.json
- .baseframe/evidence/agentflight-dogfood-baseframe-01/agentflight-result.json
- .baseframe/evidence/agentflight-dogfood-baseframe-01/agentloopkit-task.json
- src/commands/handoff.ts
- src/commands/status.ts
- src/core/review-intelligence.ts
- src/renderers/html-replay.ts
- src/**
- tests/**
- CHANGELOG.md
- package.json
- package-lock.json

## Files or Areas Not to Touch
- .github/workflows/**

## Acceptance Criteria
- All 35 test files, ESLint, TypeScript typecheck, build, and Prettier format check pass with exit code 0

## Verification Commands
- npm run typecheck
- npm run lint
- npm test
- npm run build
- npm run format:check
- projscan preflight --mode before_commit --format json
- projscan doctor --format json
- projscan bug-hunt --format json
- projscan file src/core/review-intelligence.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/core/review-intelligence.ts" --format json
- projscan quality-scorecard --format json
- projscan file src/commands/handoff.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/commands/handoff.ts" --format json
- projscan file src/renderers/html-replay.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/renderers/html-replay.ts" --format json
- projscan file src/commands/status.ts --format json
- projscan simulate --plan "Reduce the risk behind Hotspot src/commands/status.ts" --format json
- projscan assess --mode fix-first --format json

## Post-Verification Gates
- No post-verification gate recorded. Use this for commands that need a fresh AgentLoop verification report.

## Implementation Plan
- Inspect relevant files before editing.
- Keep changes focused on this contract.
- Record any architecture decision in DECISIONS.md.

## Risk Notes
- [warning] Resolve preflight coordination signal Files: .agentflight/config.json, .agentflight/current/session.json, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-1.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-10.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-2.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-3.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-4.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-5.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-6.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-7.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-8.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-9.claim, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stdout.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stderr.txt, .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stdout.txt, .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.json, .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.md, .agentflight/sessions/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli.json, .agentloop/tasks/2026-12-24-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentflight.md, .baseframe/agent-workflow.json, .baseframe/config.json, .baseframe/evidence/agentflight-dogfood-baseframe-01/agentflight-result.json, .baseframe/evidence/agentflight-dogfood-baseframe-01/agentloopkit-task.json. Suggested action: Close the preflight blocker or document the required manual sign-off.
- [warning] Hotspot src/core/review-intelligence.ts Files: src/core/review-intelligence.ts. Suggested action: Reduce the risk behind "Hotspot src/core/review-intelligence.ts" with one focused extraction or test first.
- [warning] Hotspot src/commands/handoff.ts Files: src/commands/handoff.ts. Suggested action: Reduce the risk behind "Hotspot src/commands/handoff.ts" with one focused extraction or test first.
- [warning] Hotspot src/renderers/html-replay.ts Files: src/renderers/html-replay.ts. Suggested action: Reduce the risk behind "Hotspot src/renderers/html-replay.ts" with one focused extraction or test first.
- [warning] Hotspot src/commands/status.ts Files: src/commands/status.ts. Suggested action: Reduce the risk behind "Hotspot src/commands/status.ts" with one focused extraction or test first.
- Review first: .agentflight/config.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/current/session.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-1.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-10.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-2.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-3.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-4.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-5.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-6.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-7.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-8.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/.verification-9.claim - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-1.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-10.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-2.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-3.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-4.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-5.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-6.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-7.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-8.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stderr.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/evidence/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli/verification-9.stdout.txt - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/reports/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli-review-passport.md - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentflight/sessions/af-20261224-075634-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentfli.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .agentloop/tasks/2026-12-24-dogfood-baseframe-verify-suite-and-merge-gate-action-on-agentflight.md - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .baseframe/agent-workflow.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .baseframe/config.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .baseframe/evidence/agentflight-dogfood-baseframe-01/agentflight-result.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: .baseframe/evidence/agentflight-dogfood-baseframe-01/agentloopkit-task.json - Resolve preflight coordination signal; Swarm collision risk across 2 in-flight worktrees: 2 high / 0 medium. Run `projscan coordinate` before merging.
- Review first: src/commands/handoff.ts - Hotspot src/commands/handoff.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/commands/status.ts - Hotspot src/commands/status.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/core/review-intelligence.ts - Hotspot src/core/review-intelligence.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.
- Review first: src/renderers/html-replay.ts - Hotspot src/renderers/html-replay.ts; This file concentrates churn, complexity, issue, or ownership risk and deserves a bounded review before broad changes.

## Rollback Notes
Revert changes made for this task and regenerate Baseframe evidence if scope changes.

## Handoff Requirements
- Summarize files changed.
- Include verification commands and results.
- State unverified areas honestly.
- Include risks, rollback notes, and reviewer checklist.
