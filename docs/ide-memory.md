# Search notes and verify publication

## Find an exact passage

Open **Assistant → Notes → Search memory** in a trusted local project. Choose **Current project**, a specific notes folder, or the README of one PARA project. The current project is the destination for any draft addition. Selecting a notes source leaves the project unchanged.

- **All notes** searches the chosen directory for Markdown, including its project notes, sessions and digests.
- **Selected note files** reads up to 40 files you select inside that directory.
- **Session notes**, **Digests** and **Project notes only** narrow the search by path. Names such as `sessions/`, `worklog-2026.md` or `digests/` identify sessions and digests. Session and digest searches also accept UTF-8 text files ending in `.txt`.
- **Selected hub links** appears after selecting a PARA project's `README.md`. UCLI reads that hub, then offers up to 100 directly linked local notes from its wiki links and Markdown links. Only the destinations you select will be read. Links can point into a different PARA area. External URLs, recursive link traversal and vault-wide searches are excluded.

Enter literal text. Matching ignores case. Select a matching line to **Open original file** at that line or **Preview excerpt**. Choose one, three, eight or twenty lines starting at the match. Confirm the exact source label, line range, text and destination in the draft dialog. Up to 4,000 characters can be attached. UCLI checks the source and original project again before appending. Save any unsaved source edits and search again.

Each search is local and cancellable. It visits up to 3,000 directory entries, processes up to 240 files and 12 MiB of text, and lists up to 200 matching lines. Individual notes must be regular UTF-8 files up to 512 KiB. Hidden entries, symbolic links and dependency directories are excluded. The result title reports skips and limits. Narrow the directory if results are incomplete. No search index or query history is stored by this feature. **Browse Markdown folder** remains available for filename-only discovery.

## Publish a note or project worklog

Choose **Publish Note to PARA** and select a personal Assistant note. Private replies are excluded. Choose the owning project's README in the mounted vault. Pick **Inbox note** to capture for later filing or **Project worklog** to record results, decisions and next actions under that project’s sessions folder. Review the exact Markdown and unique destination path. **Publish once** approves that submission only. No assistant timer, model or hook can invoke the upload automatically.

The local helper and validator must support `para-write --prepare SOURCE VAULT_PATH OUTPUT`. This prepares the proposed file outside the vault. UCLI invokes the canonical helper with `OUTPUT VAULT_PATH` only after approval. It checks the approved bytes independently with `para-write --check VAULT_PATH OUTPUT` and requires the helper's matching destination and byte count. The helper compares checksums when available and can fall back to file size. The check relies on that helper and its configured Drive access.

A verified result covers one file. A worklog names the selected project and links its hub. The hub and other filing locations remain untouched. A source revision has one destination. Selecting the same revision again can only verify that destination. Use the normal filing process for those separate updates.

### Recover an uncertain result

- After an interruption, return to **Publish Note to PARA**. **Verify only** checks the recorded destination without sending another copy. **Verify previous submission** offers the original approved text when its note has since changed or disappeared.
- If Drive reports different content, missing coverage or an uncertain result, verify the original destination separately before deciding how to reconcile it. The helper can also report a missing file when Drive is unavailable. UCLI never treats that response as permission to repeat a write.
- Identical text for the same local note ID or the same captured project file and starting line shares a reservation in the editor profile. Timestamp-only changes do not create a new submission. A changed text revision has its own review. Separate devices, profiles and distinct note identities can have different records.
- The profile retains a small reservation with destination, owning hub and content fingerprint. Workspace state keeps approved text while verification is pending, including after source deletion. Successful comparison removes that pending copy. Keep this editor profile private and retain it until unresolved submissions have been checked.

On Windows, a mounted drive can reject the native final-path query. When that query returns UNKNOWN, UCLI resolves each component through the filesystem and retains the checks for links and paths outside the selection.

## Local verification

Run `node --test --test-concurrency=1 ide/tests/memory*.test.js` from the checkout. The tests use temporary Markdown, disposable workspace state, simulated editor prompts and a helper double. They exercise line fidelity, stale approvals, selection boundaries, skipped files, cancellation, conflicting submissions, missing or divergent readback and verify-only recovery.

To check the editor without a live vault, make a disposable project with `sessions/demo.md` and `digests/report.md` containing the same search term. Search all notes, open the matching session line, then repeat using **Digests**. Preview one line and cancel. Verify the Agent draft remains unchanged. Repeat and approve the passage. Verify the draft includes the expected digest filename, line range and text. No model or publication is required.
