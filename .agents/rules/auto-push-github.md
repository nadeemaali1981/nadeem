---
trigger: always_on
---

# Automatic Git Commit & Push to GitHub (Mandatory)

After completing ANY task that creates, edits, or deletes files in `c:\Users\NADEEM\Desktop\نديم للحسابات`:

1. Verify the code compiles cleanly (`node .\node_modules\typescript\bin\tsc --noEmit`).
2. Stage all relevant project changes (`git add -A`, ensuring `.env`, `*.db`, and `tsconfig.tsbuildinfo` remain ignored).
3. Commit with a descriptive commit message (e.g., `fix(daily): ...` or `feat(...): ...`).
4. Push automatically to GitHub (`git push origin main`) **without waiting for the user to request it**. If rejected because remote moved, run `git pull --rebase origin main` and push again.
5. Report the pushed commit hash in the final response.
