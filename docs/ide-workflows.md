# Local project workflows

The goal is to split a change into independent tasks, see what is blocked, then verify each output and return to the same run. Keep the project path, run selector, remaining capacity and pause control above the work. Use the dependency map for parallel branches or the compact list for comparing steps. Selecting a step shows its inputs, evidence requirement and attempt history. Selecting an input opens that prerequisite. Native Quick Picks handle names, choices and confirmations. Narrow windows put detail below the overview. Keyboard users can tab through the same actions.

## Start a run

1. Open Workflows in a trusted local project. Start with the review plan, or name a workflow and add steps. Use **Copy as new run** to keep the plan and start with empty attempts.
2. Choose a manual check, a review terminal, an Agent draft or a specific revision of a saved project command. Select required outputs. Independent steps have no prerequisites. Give each step a concrete evidence requirement. A changed command needs to be rebound using **Edit step**.
3. **Start ready tasks** lets you select independent commands and review terminals within the available limit. Approve each exact shell command and folder separately. Confirmations are sequential and accepted jobs can run concurrently. Declining a command skips later starts in that batch. Earlier starts stay active.
4. An Agent draft shows the task and prerequisite evidence for review. Optionally include files, patches, a selection or a question. Review the full text before appending it. Choose the destination model and send separately in Agent.
5. Inspect the result, then **Record evidence** or **Mark failed**. Evidence is your own verification note. Use a commit ID, test receipt or artifact path. A successful shell exit alone cannot satisfy a step. Only verified outputs unblock dependents.

## Build and reuse a delivery plan

Choose **Delivery plan** to try a short run. Use **Set brief** on the first step. Record the agreed scope as evidence after starting the check. The second step receives that scope under the name **approvedScope**. Its verified findings become the **summary** input for the final Agent draft. Review the exact addition and destination. The final step still needs evidence after you approve the append.

- **Add input** defines a required value for this run. Use **Set** to supply text, a whole number or a full Git commit ID. Values stay in local workspace storage. Keep credentials out of these fields.
- **Edit output** names the result and specifies the evidence type. Text accepts one line of up to 800 characters. Whole numbers must be safe integers. Git commit IDs require 40 or 64 hexadecimal digits. That check verifies format only. A file receipt requires **Verify file** and passes the reviewed receipt downstream, without file contents.
- **Connect output** highlights eligible destination cards. Choose one and name the downstream input. The new binding inherits the source type and adds a prerequisite. Both map and list show the same named links. Press Escape to cancel. **Disconnect** removes an automatically created dependency only when its last binding is removed. Dependencies chosen separately in **Edit step** remain.
- **Tools and account** selects a policy for each step. Local review and drafts allow manual checks and local draft preparation. Commands and terminals require owner review. Pin a native launcher with **Edit step**. An external CLI retains its own account, permissions and tools. UCLI cannot verify the account or enforce a sandbox there.
- For an Agent draft, pick permitted additions or leave the selection empty for instructions and evidence only. Choose the current draft at delivery or pin a saved conversation. A pinned destination must be open at delivery. Changing the draft or destination during review cancels the append.

**Check plan** validates required values, named connections, type compatibility, account policy, tools and saved command revisions. The same checks run before starting work. Circular connections are rejected during editing. Downstream inputs can wait for verified upstream results. A changed producer type requires reconnecting its affected inputs. Run-time checks still verify the live project, destination and launch approvals.

Connected values are review text. The command preview shows them separately and keeps the saved shell command unchanged. Native terminal previews include the expected output and inputs. UCLI never types the assignment into a terminal. Agent draft additions remain subject to the handoff size limit and explicit confirmation.

**Copy as new run** preserves settings, allowed tools, pinned destinations and named connections. It creates fresh step IDs and clears attempts, evidence and manually supplied run values. Existing plans without typed fields keep their original assignments and prerequisites. Each step supports one named output and up to 16 inputs.

## Review a pair of patches

1. Choose **Worktrees** and create two sibling checkouts from the same commit. Add each checkout to the workspace before creating the plan. Adding folders can reload the window and change workspace storage.
2. Return to the original project and select **Patch review**. Give the run a name, start **Define the change** and record the common base and acceptance criteria. Use **Edit step** to change required outputs or limit a review task to Codex, Claude Code, Antigravity or a manual shell. This choice survives copying the plan. Check the account and tool permissions separately in the selected CLI.
3. Choose **Start ready tasks**. Select the implementation and test tasks, then choose a distinct checkout for each. Inspect both results, commit each patch in its checkout and record evidence separately. A failure or skip holds the review until that branch succeeds. Earlier successful work stays verified.
4. Select **Review both patches** and **Prepare handoff**. Choose **Committed worktree patches** and select both branches. Read the branch names, exact commit IDs, text and prior decisions. The comparison starts at the common ancestor with the original project's current HEAD. Uncommitted changes are excluded. Binary and empty patches are refused. Check the commits against your evidence.
5. Approve the editable Agent draft. Verify the destination account and model in Agent before submitting. Record the reviewer's answer, check the combined change with your own tools, then prepare the final delivery draft. UCLI never merges branches or sends a message from this board.

### Handoff scope

A standalone handoff starts with a question. A workflow handoff includes the task and verified prerequisite notes. Leave the additions empty for instructions only. Select up to eight saved UTF-8 project files, including text patch files, or add the active editor selection. You can also add a decision or an open question. The complete addition must fit within 32 KiB. Review the preview for secrets. Changing the project, conversation or draft invalidates approval.

Each workflow step records a receipt for its exact draft addition. Retrying the same text offers to reuse the receipt without appending it again. A receipt confirms local insertion only. Check the original conversation if you subsequently edited or removed its contents. Copying the plan creates a fresh run with new step identities.

### Evidence

**Verify file** records the project-relative path, byte length and SHA-256 of a nonempty saved artifact up to 8 MiB. Confirm the file meets the requirement. UCLI checks the fingerprint again before saving. The receipt describes a snapshot and does not track later changes. **Skip check** requires a reason and leaves dependent work blocked. Skipped and failed checks can be edited and retried within the same five-attempt budget.

## Independent agent reviews

Choose the parallel agent review template. Behavior and regression reviews can run together. Compare review findings becomes ready when both reviews have evidence. Copy the plan to reuse its assignments and checks with fresh attempts.

For each review, choose the current project or a linked Git worktree open in the same workspace. Verify the displayed folder and commit. Choose an installed native executable outside the project and checkout, or use a manual shell for wrappers and custom launchers. Approve each terminal separately. The plan stays with its original project. Each terminal is recorded under its chosen checkout.

Use **Show terminal** to return to the exact session. Enter your assignment there yourself. Independent terminals use their own CLI permissions. The board neither creates a provider team nor reads its progress. An open terminal indicates only that UCLI still sees the terminal. Inspect the result before returning to the board to review and enter evidence. After a restart or terminal closure, check that work has stopped before resolving an unknown result.

## Recovery

Each project keeps up to 24 named runs in local editor workspace state. Runs have up to 40 steps, five attempts per step, and a concurrency limit of one to six jobs per run. Avoid secrets in plan names, step descriptions and evidence.

**Pause** prevents new starts. Review and resolve existing attempts while paused. Failed steps can be edited and retried individually after checking for partial effects. Started steps retain their attempts. No timer submits commands, sends drafts or retries deliveries.

The board reconciles tracked shell results by project, pane and turn while visible. Reopen it after a restart. Missing outcomes need a manual check of the original job. **Resolve manually** requires confirmation that the job stopped and returns it to review. If uncertain, leave it blocked. Closing the board never cancels a shell.

## Isolate edits

Use **Worktrees → New task worktree** in a trusted local Git root. Choose the branch suffix and committed base. Review the pinned commit and sibling path before creating a checkout with branch `ucli/<task>`. Open the checkout in its own window or choose **Add to workspace** to make it available for review tasks. Commands always target their selected project. A worktree is a separate project with its own workflow state.

Review committed differences from the common ancestor in a diff editor. Merge using your usual Git tools. Cleanup is available only for a tracked UCLI checkout whose directory identity and branch still match. Git must report it merged into the active HEAD with no changes, untracked or ignored files. Cleanup also rejects assume-unchanged and skip-worktree entries that could hide local edits. Close other windows using the checkout first. Removal uses Git without force and keeps the branch.

## Verification

Run `node --test --test-concurrency=1 ide/tests/workflow*.test.js` for workflow checks. The suite creates disposable Git repositories and linked worktrees using the installed Git executable. It checks creation, comparison, dirty and unmerged cleanup refusal, removal after merge, and assembling two committed patches into a single reviewed draft. The editor API and terminal launches use test doubles. It exercises the board's message handler through pause, restart, retry exhaustion and artifact verification.

For the separate Windows editor route, open Workflows, choose **Patch review**, accept the name and start **Define the change**. Skip the check with a reason. Verify the reason appears, the action changes to **Retry step** and both patch tasks remain blocked. No native CLI, remote account or provider is needed for that path.
