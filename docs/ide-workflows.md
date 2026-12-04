# Local project workflows

The goal is to split a change into independent tasks, see what is blocked, then verify each output and return to the same run. Keep the project path, run selector, remaining capacity and pause control above the work. Use the dependency map for parallel branches or the compact list for comparing steps. Selecting a step shows its inputs, evidence requirement and attempt history. Selecting an input opens that prerequisite. Native Quick Picks handle names, choices and confirmations. Narrow windows put detail below the overview. Keyboard users can tab through the same actions.

## Start a run

1. Open Workflows in a trusted local project. Start with the review plan, or name a workflow and add steps. Use **Copy as new run** to keep the plan and start with empty attempts.
2. Choose a manual check, a review terminal, an Agent draft or a specific revision of a saved project command. Select required outputs. Independent steps have no prerequisites. Give each step a concrete evidence requirement. A changed command needs to be rebound using **Edit step**.
3. **Start ready tasks** lets you select independent commands and review terminals within the available limit. Approve each exact shell command and folder separately. Confirmations are sequential and accepted jobs can run concurrently. Declining a command skips later starts in that batch. Earlier starts stay active.
4. An Agent draft shows the task and prerequisite evidence for review. A standalone handoff can include a selection of up to 6,000 characters from the current project. Review the full text before appending it. Choose the destination model and send separately in Agent.
5. Inspect the result, then **Record evidence** or **Mark failed**. Evidence is your own verification note. Use a commit ID, test receipt or artifact path. A successful shell exit alone cannot satisfy a step. Only verified outputs unblock dependents.

## Independent agent reviews

Choose the parallel agent review template. Behavior and regression reviews can run together. Compare review findings becomes ready when both reviews have evidence. Copy the plan to reuse its assignments and checks with fresh attempts.

For each review, choose the current project or a linked Git worktree open in the same workspace. Verify the displayed folder and commit. Choose an installed native executable outside the project and checkout, or use a manual shell for wrappers and custom launchers. Approve each terminal separately. The plan stays with its original project. Each terminal is recorded under its chosen checkout.

Use **Show terminal** to return to the exact session. Enter your assignment there yourself. Independent terminals use their own CLI permissions. The board neither creates a provider team nor reads its progress. An open terminal indicates only that UCLI still sees the terminal. Inspect the result before returning to the board to review and enter evidence. After a restart or terminal closure, check that work has stopped before resolving an unknown result.

## Recovery

Each project keeps up to 24 named runs in local editor workspace state. Runs have up to 40 steps, five attempts per step, and a concurrency limit of one to six jobs per run. Avoid secrets in plan names, step descriptions and evidence.

**Pause** prevents new starts. Review and resolve existing attempts while paused. Failed steps can be edited and retried individually after checking for partial effects. Started steps retain their attempts. No timer submits commands, sends drafts or retries deliveries.

The board reconciles tracked shell results by project, pane and turn while visible. Reopen it after a restart. Missing outcomes need a manual check of the original job. **Resolve manually** requires confirmation that the job stopped and returns it to review. If uncertain, leave it blocked. Closing the board never cancels a shell.

## Isolate edits

Use **Worktrees → New task worktree** in a trusted local Git root. Choose the branch suffix and committed base. Review the pinned commit and sibling path before creating a checkout with branch `ucli/<task>`. Open the checkout in its own window. Commands always target their selected project. A worktree is a separate project with its own workflow state.

Review committed differences from the common ancestor in a diff editor. Merge using your usual Git tools. Cleanup is available only for a tracked UCLI checkout whose directory identity and branch still match. Git must report it merged into the active HEAD with no changes, untracked or ignored files. Close other windows using the checkout first. Removal uses Git without force and keeps the branch.

## Verification

Run `node --test ide/tests/workflows.test.js` for graph, evidence, interruption and approval checks with simulated terminals and checkouts.

Exercise two independent commands and a dependent handoff, edit one command between selection and confirmation, restart with one missing result, and verify a retry keeps the other output. Check keyboard use, narrow views, themes, conflicts, dirty worktrees and interrupted operations on disposable data. No native team coordination, automated merging, unattended dispatch or cross-account transfer is provided by this board.
