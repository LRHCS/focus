---
name: plan-milestone
description: Plan a new feature or milestone before building it. Asks only the expensive questions, picks defaults for the rest, updates PLAN.md and waits for approval. Use before any new feature.
---
1. Read PLAN.md, CLAUDE.md and the code the feature touches.
2. Ask, in one message, only questions where a wrong guess is expensive (data model, what syncs or leaves the PC, anything the user sees every day). At most ~10.
3. Pick defaults for everything else and list them under "Defaults I picked (override any)".
4. Update PLAN.md:
   - Status line at the top: current milestone, its state, date. Keep it current.
   - Decisions table: | Topic | Decision |. Date any row you change.
   - Milestones: number, name, "Done when" (something the user can check), and the scope check "Who uses this in the next 2 weeks?" If nobody, put it under "Later" and don't plan it.
5. Show the PLAN.md diff and stop. No branch, no code until the user approves.
