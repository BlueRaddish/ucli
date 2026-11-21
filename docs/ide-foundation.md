# UCLI IDE foundation

December 16, 2026. The owner selected UCLI as the home for all continued work across the earlier CLI, companion, voice and personal-work projects. Preserve those projects and working installations. The combined feature checklist is [ide-roadmap.md](ide-roadmap.md).

## Foundation decision

Use **Code-OSS through a pinned VSCodium Windows portable distribution**, with a UCLI-owned extension. The editor remains upstream source; retain its license, notices and branding. This first development distribution adds UCLI views and an isolated launch/profile rather than maintaining an unnecessary editor fork.

The owner clarified during this implementation that the old UCLI model layer has not been working and should be left aside for now. The first milestone therefore has no dependency on that layer. Model/account integration will be a fresh, separately verified slice.

| Foundation | Fit and tradeoff |
|---|---|
| VSCodium / Code-OSS | Selected. MIT editor distribution, established file editing, workbench, terminal, Git/diff and extension API; no need to rebuild editor fundamentals. The first build retains VSCodium's editor branding. |
| Code-OSS source build | Same editor foundation with complete product/build control; a full local editor build and rebasing the entire product are unnecessary costs for the first slice. Keep a future custom distribution possible. |
| Eclipse Theia | Established open framework expressly designed for custom desktop/browser IDEs. Strong alternative when extensive workbench replacement or shared browser deployment justifies its different build/runtime stack. |
| cmux | Borrow workspace/surface identity, visible agent attention and exact-target actions. It is an interaction/control reference; this Windows build uses the cross-platform Code-OSS editor foundation. |

Sources checked December 16: [VSCodium](https://vscodium.com/), [upstream source](https://github.com/microsoft/vscode), [Theia composition](https://theia-ide.org/docs/composing_applications/), [cmux API](https://cmux.com/docs/api), [webview API](https://code.visualstudio.com/api/extension-guides/webview), [extension tests](https://code.visualstudio.com/api/working-with-extensions/testing-extension).

## First usable loop

Open a project → open/edit/save a file → open UCLI Chat beside it → prepare/save a prompt or attach selected source → open a native agent terminal → inspect its terminal/files/source changes → return to code with drafts and conversation selection intact.

Keep editor/explorer/terminal native. UCLI adds a left activity destination with saved conversations and agent terminals, a full editor chat panel and a workspace inspector. Compare a chat-only center, a permanently compressed editor/chat split and an optional side-by-side chat: choose the optional split so code and sustained conversation can each take the full editor area when needed. Use native theme/typography tokens, compact sidebar rows and a spacious transcript. Preserve dark/light contrast, keyboard operation and reduced motion.

Chat has an editable draft and an explicit Save prompt action. The screen states that no model is connected. Changing a view never sends work; empty submission does nothing. Source text is rendered literally and cannot create executable UI. Drafts survive navigation and editor restart. Earlier conversations can be reopened without discarding their drafts. No assistant response or task progress is simulated.

## Native agent inspection and deferred model API

The initial extension uses native editor terminals and explicit agent selection. It shows open/closed terminal state and links to the native source-control view and output/log files. Terminal state does not establish model admission, task progress or success. Closing a chat view never stops a terminal. No old UCLI provider/database process, credential store or internet listener is started by the extension.

A later shared API can add connections, accounts/models/effort, typed runs/events, exact identity/ownership, attention and tools. Its owner/transport and fresh provider adapters remain to be decided. A preliminary bridge experiment was deferred outside delivered source after the owner's clarification; passing an isolated bridge test is not evidence of working live models.

## Provenance and packaging

Initial Windows base: VSCodium `1.143.17232`, `VSCodium-win32-x64-1.143.17232.zip`, release asset SHA-256 `a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d`. Download only from the official release; verify before extraction. Development runtime/downloads/proofs live under ignored `.build/ide`. UCLI extension source and launcher recipes remain in this repository. Do not distribute restricted Microsoft Marketplace extensions as part of this skeleton; upstream VSCodium uses Open VSX.

This is the first integration slice. Voice, assistant attention, ParaDesk scheduling/memory, cloud workers, phone access and broader adapters remain on the consolidated checklist until migrated and verified.
