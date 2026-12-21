# Plan — AI learning (feedback, outcomes, learned rules)

Status: approved by the user (2026-12-19). Branch: `feat/social-scan`.

**Implementer:** read `AGENTS.md` first. All output for the user (reports, commit messages,
the PR) must be in ASD-STE100 style.

## 1. Goal

The AI report did not improve over time. The user's Hermes agent improves, because it writes
lessons back into its skills. This plan gives the app the same loop, without Claude and
without a database:

1. **Ticker lessons** for the social search (see `docs/SOCIAL_SCAN_PLAN.md`, section 11).
2. **Feedback:** 👍/👎 and an optional comment on each analysis and each social search.
3. **Outcome check:** the server checks on the daily bars whether each featured plan reached
   T1 or the stop first.
4. **Skill review:** DeepSeek reads the feedback and the outcomes and proposes learned rules.
   The user approves or rejects each proposal in the app.

Other users do not need Claude: the app does every step with its own model (DeepSeek).

## 2. Where the data is

Everything is in the gitignored data folder (`AI_LEARNING_DIR`, default `data`). An approved
rule never changes the worktree or the `main` branch.

| File | Content |
|---|---|
| `data/ai-feedback.json` | Feedback, newest first, at most 500. One item for each answer. |
| `data/ai-outcomes.json` | The featured plans of each analysis and their status, at most 1000. |
| `data/skills/<skill>.json` | The learned versions, the active version, the proposal, the last review. |
| `data/social-lessons.json` | The learned ticker lessons. |

The base skills stay in git (`server/ai/skills/*.md`). The server adds the active learned rules
as a "Learned rules" section after the base text, so the base rules win in a conflict.

## 3. Outcome check (`server/ai/outcomes.ts`)

- Each `POST /api/ai/analyze` saves the featured plan of each side (the plan that the chart
  draws) with a new `analysisId`. The `facts` event carries the `analysisId`.
- `GET /api/ai/outcomes` and each review check the open plans on the daily bars after the
  analysis day, at most 15 symbols for each check:
  - A market plan is in at once. A limit entry is in when a bar touches it; a stop entry when
    a bar trades through it.
  - From the entry bar on, the stop is checked before T1. A bar that touches both is a stop.
  - After 20 sessions: `timeout` (in, no result) or `not-entered`.
- The summary gives the counts, the T1 hit rate, and the mean R.

## 4. Skill review (`server/ai/review.ts`, skill `skill-review`)

- **Start:** the "Review now" button, or the weekly check (`AI_REVIEW_DAYS`, default 7, 0 = off).
  The weekly check runs only when there is no open proposal and at least 3 new feedback items.
- **Input:** the base skill text, the current learned rules, the feedback (rating, date,
  symbol, the user's question, the user's comment), and for `trade-check` the outcome counts
  for each side and plan kind.
- **Output:** a summary and the complete new list of rules (at most 12).
- **Approval:** the proposal waits in the Learning view. "Approve" makes a new version and uses
  it. "Reject" removes the proposal. "Use" on a version goes back to it; "Base skill only"
  removes the learned rules. At most 30 versions are kept.
- **Limit:** 10 reviews a day.

## 5. Protection against injection

A social post can contain text written to steer a model. The model has no tools, so such
text cannot run code or reach the server. The risk is a false claim or a lasting rule. So:

1. **Before the model** (`server/social/guard.ts`): invisible and direction-control characters
   are removed, and a post that looks like an instruction to a model is removed and counted.
2. **After the model:** every line must be plain text: no link, no markup, no instruction
   pattern. Links come from the server's list and go to `x.com` or `www.reddit.com` only.
3. **Lessons:** plain text, safe query characters, at most 3 for each ticker, 90 days, and the
   user can delete them. The model gets them as data.
4. **Skill rules:** the review never gets answer text or post text, only the user's own words
   and numbers. The server checks each rule, the rules come after the base text, and the user
   approves each version.

## 6. Not in this plan

- Outcome checks on intraday bars.
- A score for the social search (it has no price levels to check).
