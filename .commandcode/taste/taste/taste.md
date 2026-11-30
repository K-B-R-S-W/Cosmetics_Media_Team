# Taste
- Prefers small, incremental changes and no large refactors; before changing code, re-read the cited lines, confirm the bug still exists, write a failing test first, and if an item turns out not to be a bug, say so with evidence and skip it rather than "fixing" it. Confidence: 0.85
- Wants verification gates reported as pasted, real command output (full pytest, npm test, lint, build, Playwright) rather than summarized claims, and any number that differs from a previous report called out explicitly. Full suites should be run from a clean checkout of the branch, not a working folder carrying local leftovers or a populated `.env`. Confidence: 0.7
- Before editing or deleting any path a task names, verify whether it is tracked (`git ls-files`/`git status --untracked-files=all`) and state the verdict per path; only tracked files belong to the branch, while untracked leftovers should be removed locally and the removal reported. Confidence: 0.75
- The Fly worker stays on-demand: no extra polling and no permanently running worker. Confidence: 0.9
- Gemini direct only; verdict, must-fix count and prediction must never depend on AI suggestions. Confidence: 0.9
- The project is Gemini-only: never document, keep or re-add `LLM_PROVIDER`, `COMMANDCODE_*`, `openai_compat` providers or their modules/tests, even in `.env.example` or docs. Confidence: 0.9
- No destructive database changes (drops, destructive migrations) without explicit owner approval. Confidence: 0.85
- Never open, print, quote, commit or modify any `.env` file (they hold live secrets); inspect only key names/existence, and edit `*.example` files instead. Confidence: 0.9
- A skipped test is an invisible failure: when a required external tool (ffmpeg/ffprobe/PyMuPDF) is missing or broken, the suite must FAIL in CI with a clear reason and exit code rather than silently skip, while a plain local run may still skip. "Available" means the binary runs (`-version` exits 0), not that the path exists. Confidence: 0.8
- Latency is a hard constraint: no DB or network call may be added to a per-request or per-LLM-call hot path; if a fix needs a read there, cache it (short TTL) and state the cost in the report. Confidence: 0.75
- Wants blockers and surprises surfaced with a decision requested *before* any irreversible or out-of-scope step (merge, push, applying migrations); `main` stays untouched and goes out via a PR, not a direct push. Confidence: 0.6
- Green tests on a mocked harness are not accepted as evidence: verification must reach the real running app with real production data (a real-data browser pass at 1440/820/390, screenshots opened by the agent itself, findings fixed), and if such a pass cannot be run, state exactly why and what the owner must do. Confidence: 0.7
- Wants the file plan first — the exact files to add/change and what changes in each — stated *before* touching anything, then proceed without waiting unless something conflicts. Confidence: 0.7
- Frontend work stays inside the existing patterns — inline styles, App Router, current test layout — with no new UI libraries. Confidence: 0.7
nd what the owner must do. Confidence: 0.7
- Wants the file plan first — the exact files to add/change and what changes in each — stated *before* touching anything, then proceed without waiting unless something conflicts. Confidence: 0.65
- Frontend work stays inside the existing patterns — inline styles, App Router, current test layout — with no new UI libraries. Confidence: 0.7
