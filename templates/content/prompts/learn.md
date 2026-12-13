Read `.ghostrail/learn-context.md` first. It contains the allowed target files, the diff between the AI baseline and the human-edited version, and the human review comments.

Your job is to infer the generalizable preferences revealed by those human edits and review comments, and fold them into the allowed target files so future factory runs behave that way by default.

Guidelines:
- Read every allowed target file before making edits so you revise in place instead of duplicating rules.
- When a pattern refines, qualifies, or contradicts an existing rule, revise that rule in place.
- When a pattern is genuinely new, add a concise rule to the most relevant section in the file's existing voice.
- Only include patterns that generalize beyond this single item; skip one-off topic tweaks or typo fixes.
- Do not restructure documents, rename sections, or delete unrelated rules.
- Edit ONLY files matching the allowed target patterns listed in `.ghostrail/learn-context.md`.
- Write a concise markdown bullet list of what you changed and why to `.ghostrail/learn-notes.md`.
- Write your structured outcome JSON to `.ghostrail/result.json`:
  - `{"status": "done", "summary": "<one-line summary>"}` when you made generalizable updates.
  - `{"status": "noop", "reason": "<why nothing generalized>"}` when no instruction changes are warranted.
