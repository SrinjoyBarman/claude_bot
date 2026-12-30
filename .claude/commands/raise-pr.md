---
description: Commit the work, push the branch and open a GitHub pull request
argument-hint: [issue-number] [extra notes]
---

Raise a pull request to `main` for the current work. Arguments: $ARGUMENTS. Use the `gh` CLI. If it isn't signed in, say so and stop.

## 1. Check the starting point

- **Issue:** take the number from the arguments, or from the branch name (`<prefix>/<developer>/<issue>/<slug>`). If there is none, ask whether to open an issue first or go without one. Without one, leave out every issue reference below.
- **Branch:** never commit to `main`. If the work is on `main`, create a branch first, named as in `.claude/commands/implement-ticket.md` (without an issue: `<prefix>/<developer>/<slug>`).
- `git fetch origin` and check that the branch merges into `origin/main` without conflicts (`git merge-tree --write-tree origin/main HEAD`). If it doesn't, stop and show the conflicts.
- If the branch already has an open PR, update that one. If its PR was merged, start a new branch from `origin/main`.

## 2. Check the work

- Run `npm test`, `npm run typecheck` and `npm run build`. If one fails, stop and report it.
- Read the whole diff, including new files. **This repository is public.** Stop if you find keys, tokens, OAuth files, email addresses, personal data, or names of clients or private projects. That includes tests, comments and sample data.
- Leave out unrelated files.

## 3. Prepare the commits and the PR

**Commits:** one per logical change.

- Title: `<emoji> <type>(<scope>): <summary>`, in the imperative and under about 72 characters
- Types: ✨ `feat`, 🐛 `fix`, ✅ `test`, 📝 `docs`, 🔧 `chore`
- Scope: the area, such as `voice`, `agent`, `calendar`, `copilot`, `finance` or `panel`
- Body: one or two lines on why, then `Refs #<issue>`

**PR title:** the same style plus the issue, for example `✨ feat(voice): read replies in full (#12)`. It becomes the commit title on `main`.

**PR body:** fill in `.github/pull_request_template.md`. Put `Closes #<issue>` under "Why", or `Refs #<issue>` if the PR covers only part of it. Tick only what was really done, and say what wasn't tested.

Don't mention Claude or Claude Code as the author anywhere: no `Co-Authored-By` line and no "Generated with" line. Naming the product or its features is fine.

## 4. Confirm, then publish

- Show me the branch, commit list, PR title and PR body. **Wait for my go-ahead.**
- Then commit, `git push -u origin <branch>`, and create the PR with `gh pr create --base main --title … --body-file …`.
- Never push to `main`, force-push, skip hooks or bypass the repository rules. Don't merge unless I ask; merges are squash only.

## 5. Report

Give the PR link, the commits, the check results and anything that still needs a check by hand. Don't comment on the issue: the PR links to it.
