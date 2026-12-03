# Project Rules — نديم للحسابات

## Automatic Git Commit & Push to GitHub (Mandatory)
- **ALWAYS** commit and push changes to GitHub (`origin main`) automatically at the end of **every** task that modifies any file in `c:\Users\NADEEM\Desktop\نديم للحسابات` — **without waiting for the user to ask**.
- Before pushing:
  1. Run verification (`node .\node_modules\typescript\bin\tsc --noEmit`) to ensure there are no TypeScript errors.
  2. Check `git status` and stage the modified project files (never commit `.env`, `*.db`, logs, or `tsconfig.tsbuildinfo`).
  3. Commit with a clear, concise commit message summarizing the changes.
  4. Push to GitHub via `git push origin main` (if remote moved, integrate with `git pull --rebase origin main` and push again).
- Always confirm in your final reply that the commit was pushed to GitHub (including the short commit hash) so Render auto-deploys automatically.
