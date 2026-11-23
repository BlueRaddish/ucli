# Third-party components

The combined UCLI project is GPL-3.0-or-later, except separately noticed material;
see [LICENSING.md](LICENSING.md). The prior UCLI MIT grant and copyright notice are
preserved in [LICENSES/MIT.txt](LICENSES/MIT.txt). Dependencies retain their own
licenses. Go module versions and checksums are
recorded in `go.mod` and `go.sum`; no dependency source is vendored here.

Native AI clients, Python packages and speech models are separate products. They
are not bundled in the base executable or this source checkout, and UCLI's license
does not relicense them. Optional preparation downloads from the pinned upstream
source only after an explicit request; upstream terms and authorization still
apply. Preparing files does not grant account access or model entitlement.

Claude Code and Murmur informed interaction and voice-flow research. Their
implementation bundles are not included in UCLI. The public tree excludes the
private installed-program reference probe and its source anchors. The protocol
adapters and voice helper are UCLI implementations with synthetic test fixtures.

## Editor distribution

The IDE uses official VSCodium / Code-OSS. The pinned Windows runtime is VSCodium
`1.143.17232`; its source/release references are [VSCodium](https://github.com/VSCodium/vscodium)
and [Code-OSS](https://github.com/microsoft/vscode). Upstream editor license files,
copyright notices and bundled component notices remain in the extracted runtime.
They are not replaced by the UCLI extension's license. The build's runtime receipt
records the official archive URL and SHA-256. A distributor must preserve those
upstream files when supplying the editor with UCLI.

## cmux reference and future imports

No cmux implementation is currently bundled or copied into UCLI. The existing
panes use Code-OSS APIs; the [candidate list](docs/cmux-feature-candidates.md)
is research for the owner's selection.

For any later import, add an entry here identifying upstream revision and paths,
local paths, copyright holders, exact license texts and local modifications.
Check the [upstream license](https://github.com/manaflow-ai/cmux/blob/main/LICENSE)
and file-level notices. Its GPL default does not cover its separately BUSL-licensed
server directories or override third-party notices. Do not copy its `web/` schema
or documentation implementation into this project on the assumption it is GPL.
