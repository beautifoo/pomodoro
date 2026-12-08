# Issue tracker: GitHub

The issues and specifications of this repository are GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for a body with more than one line.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with the applicable `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` after you make the issue (`gh` 2.94+). With a `gh` before 2.94: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (the database id, as in **Blocking** below). If sub-issues are not available, put `Part of #<parent>` at the top of the child body.
- **Blocking**: use the **native issue dependencies** of GitHub. They are the standard record, and the UI shows them. Add a link with `gh issue create --blocked-by <n>,<n> ...` or `gh issue edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). With a `gh` before 2.94: `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`. Here `<blocker-db-id>` is the numeric **database id** of the blocker (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or the `node_id`). If dependencies are not available, put a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is not blocked when all its blockers are closed.
- **Count open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (only the open blockers: 0 shows that you can start the ticket). `gh issue view <n> --json blockedBy` also gives the closed blockers. Thus, filter its output: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: first, give the cause in a comment: `gh issue comment <number> --body "..."`. Then run `gh issue close <number>`. On an issue that is closed, `gh issue close --comment` does not post the comment, but it exits with 0.

Get the repository from `git remote -v`. In a clone, `gh` does this automatically.

Make issues only in the repository of the user. Do not make issues in `mattpocock/skills` (the source repository of these skills), unless the user is its owner. In a fork, `gh` can use the upstream parent as its default. Thus, before the first `gh issue create` of a session, examine the target with `gh repo view --json nameWithOwner`. If it is not the repository of the user, make sure that the user agrees.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set it to `yes` if this repository uses external PRs as feature requests. `/triage` reads this flag.)_

When the flag is `yes`, PRs use the same labels and states as issues, with the equivalent `gh pr` commands:
- **Read a PR**: `gh pr view <number>`, then `gh pr view <number> --comments` (without a TTY, `--comments` prints only the comments, not the body), and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

Issues and PRs on GitHub use one set of numbers. Thus, a `#42` with no other text can be an issue or a PR. Run `gh pr view 42` first. If it fails, run `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Make a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

`/wayfinder` uses these operations. The **map** is one issue, and its **child** issues are the tickets.
- **Map**: one issue with the label `wayfinder:map`. Its body has the Notes / Decisions-so-far / Fog parts. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue that is a GitHub sub-issue of the map (refer to **Make an issue a sub-issue of a parent**). If sub-issues are not enabled, add the child to a task list in the map body. Then put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). After the claim, the assignee of the ticket is the dev who does the work.
- **Blocking**: refer to **Blocking** in Conventions.
- **Frontier query**: get the open children of the map (`gh issue list --state open`, only the sub-issues or the task list of the map). Remove each child that has an open blocker (refer to **Count open blockers**, or an open issue in the `Blocked by` line) or an assignee. Select the first remaining child in the sequence of the map.
- **Claim**: `gh issue edit <n> --add-assignee @me`. This is the first write of the session.
- **Resolve**: `gh issue comment <n> --body "<answer>"`, then `gh issue close <n>`. Then append a context pointer (gist + link) to the Decisions-so-far of the map.
