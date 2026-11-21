# UCLI IDE foundation

December 16, 2026. The owner selected UCLI as the home for all continued work across the earlier CLI, companion, voice and personal-work projects. Preserve those projects and working installations. The combined feature checklist is [ide-roadmap.md](ide-roadmap.md).

## Foundation decision

Use **Code-OSS through a pinned VSCodium Windows portable distribution**, with a UCLI-owned extension and the existing Go execution core. The editor remains upstream source; retain its license, notices and branding. This first development distribution adds UCLI views and an isolated launch/profile rather than maintaining an unnecessary editor fork.

| Foundation | Fit and tradeoff |
|---|---|
| VSCodium / Code-OSS | Selected. MIT editor distribution, established file editing, workbench, terminal, Git/diff and extension API; no need to rebuild editor fundamentals. The first build retains VSCodium's editor branding. |
| Code-OSS source build | Same editor foundation with complete product/build control; a full local editor build and rebasing the entire product are unnecessary costs for the first slice. Keep a future custom distribution possible. |
| Eclipse Theia | Established open framework expressly designed for custom desktop/browser IDEs. Strong alternative when extensive workbench replacement or shared browser deployment justifies its different build/runtime stack. |
| cmux | Borrow workspace/surface identity, visible agent attention and exact-target actions. It is an interaction/control reference; this Windows build uses the cross-platform Code-OSS editor foundation. |

Sources checked December 16: [VSCodium](https://vscodium.com/), [upstream source](https://github.com/microsoft/vscode), [Theia composition](https://theia-ide.org/docs/composing_applications/), [cmux API](https://cmux.com/docs/api), [webview API](https://code.visualstudio.com/api/extension-guides/webview), [extension tests](https://code.visualstudio.com/api/working-with-extensions/testing-extension).

## First usable loop

Open a project → open/edit/save a file → open UCLI Chat beside it → explicitly select a model/account/effort → submit a request → inspect its actual saved attempt/events → return to code with the draft and task selection intact.

Keep editor/explorer/terminal native. UCLI adds a left activity destination with recent tasks and durable activity, a full editor chat panel, and a read-only attempt inspector. Compare a chat-only center, a permanently compressed editor/chat split and an optional side-by-side chat: choose the optional split so code and sustained conversation can each take the full editor area when needed. Use native theme/typography tokens, compact sidebar rows and a spacious transcript. Preserve dark/light contrast, keyboard operation and reduced motion.

Chat has an editable draft, visible model/account/effort choices, explicit Send and exact-run Stop. Changing a view never sends work. Empty submit does nothing. Source text is rendered literally and cannot create executable UI. Errors preserve the draft; uncertain submission keeps the original command ID for recovery. Each request retains UCLI's existing permission and native-admission rules. Initial supported native turns still use fresh model context; saved display history must not claim persistent provider memory. Demo execution is explicit and labelled simulated.

## Additive bridge contract

The extension launches an owned `ucli-ide` Go process over private stdin/stdout. No internet listener or new credential store is introduced. New version-1 JSONL messages have `{id, method, params}` and matching `{id, result}` / `{id, error}` replies; events are separate notifications. Methods cover cached catalog, workspace-filtered task list/detail, run start, exact owned-run cancel and durable event pages. Accepted work uses `app.Start`, `Execution.Follow/Wait/Cancel` and the existing SQLite store. No shared application/state format is changed for this first consumer.

The process lifetime remains the existing in-process ownership boundary. Closing its host requests stop of its own workers; a closed chat view detaches presentation while the extension/backend stays alive. Restart does not adopt or silently replay an old run. Unknown outcomes stay unknown. The extension validates workspace trust and binds work to a selected folder. Opening a file grants no model access; sending selected editor context is explicit.

## Provenance and packaging

Initial Windows base: VSCodium `1.143.17232`, `VSCodium-win32-x64-1.143.17232.zip`, release asset SHA-256 `a1090868af8ac0ac04c22d79fdd02246fa115a78daf38a741d8db06df1753c1d`. Download only from the official release; verify before extraction. Development runtime/downloads/proofs live under ignored `.build/ide`. UCLI extension source and launcher recipes remain in this repository. Do not distribute restricted Microsoft Marketplace extensions as part of this skeleton; upstream VSCodium uses Open VSX.

This is the first integration slice. Voice, assistant attention, ParaDesk scheduling/memory, cloud workers, phone access and broader adapters remain on the consolidated checklist until migrated and verified.
