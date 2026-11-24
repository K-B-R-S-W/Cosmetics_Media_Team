# Taste

## Engineering workflow

- Prefers small, incremental changes and no large refactors; before changing code, re-read the cited lines, confirm the bug still exists, write a failing test first, and if an item turns out not to be a bug, say so with evidence and skip it rather than "fixing" it. Confidence: 0.85

## Project constraints (stated as standing owner rules, not one-off tasks)

- The Fly worker stays on-demand: no extra polling and no permanently running worker. Confidence: 0.9
- Gemini direct only; verdict, must-fix count and prediction must never depend on AI suggestions. Confidence: 0.9
- No destructive database changes (drops, destructive migrations) without explicit owner approval. Confidence: 0.85
