# UCLI licensing

Copyright (c) 2026 BlueRaddish. Updated December 16, 2026.

**UCLI is free software under the GNU General Public License, version 3 or,
at your option, any later version (SPDX: GPL-3.0-or-later), except material
whose own notices state another license.** The full, unmodified license is in
[LICENSE](LICENSE). There is no warranty; see its warranty and liability terms.
You may use, modify and redistribute covered UCLI material under those terms.

This license is the basis for incorporating compatible GPL-covered cmux code
into UCLI. Each imported file must still be eligible under its actual license.

## Existing and third-party rights

| Material | Applicable terms |
|---|---|
| This combined UCLI project and new UCLI contributions, unless marked otherwise | GPL-3.0-or-later |
| UCLI material previously released under MIT, including the tree through `c9baaa5` | Its existing MIT permission remains available; the original notice is preserved in [LICENSES/MIT.txt](LICENSES/MIT.txt). Modified/combined covered versions distributed as this UCLI version follow the GPL. |
| VSCodium / Code-OSS and its bundled components | Their own upstream licenses and notices remain intact. UCLI's GPL does not replace them. |
| Go dependencies, separately installed AI clients, models and other third-party material | Their own terms; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). |
| Any future copied cmux material | The specific file's GPL or other applicable terms, copyright notices and third-party exceptions. |

Preserving the earlier MIT grant does not make the entire current combined
project available under MIT. Earlier recipients keep the permissions already
granted for their MIT material. No third-party copyright or license is replaced
by this project-level change.

## Using cmux material

cmux's [current license](https://github.com/manaflow-ai/cmux/blob/main/LICENSE)
defaults to GPL-3.0-or-later with file-level and third-party exceptions. Its named
server subtrees, including `web/`, several `workers/` directories and relay
services, have separate BUSL-1.1 terms. UCLI's GPL does not grant permission to
copy those subtrees under GPL or use them in production contrary to their terms.
In particular, a public documentation link or schema URL is not proof that the
linked file has the same license as the main app.

For a selected implementation that copies or adapts upstream expression:

1. Identify the upstream repository, exact revision, paths and applicable notices.
2. Keep upstream copyright/license notices and required third-party attribution.
3. Record local destination paths, changes and dates in the copied material and
   [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), with required license texts.
4. Distribute the resulting covered work under compatible GPL terms and meet the
   applicable source, installation-information and notice requirements.

Independent implementations of behavior should be described as such. They must
not claim to include upstream code or remove notices from material actually used.
The feature shortlist does not itself import code. **No cmux implementation has
been copied into UCLI as of this licensing change.**

## Redistributing UCLI

Keep this licensing page, [LICENSE](LICENSE), [LICENSES](LICENSES) and the relevant
third-party notices with distributions. GPL-covered source distributions must
retain the applicable notices. Object-code distributions must provide the
matching Corresponding Source through a method permitted by GPL section 6,
including required build/install scripts and installation information where
applicable. Preserve any required interactive legal notices.

The UCLI IDE extension currently ships readable JavaScript/CSS and its legal
files in a VSIX; the separate official editor runtime retains its upstream legal
files. A link to an older public checkout is not a substitute for the matching
source of a newer binary. The project's build helper is `tools/ide.py`.

Unless explicitly stated otherwise, new contributions are submitted under
GPL-3.0-or-later. Contributors must have the right to submit their material and
retain any applicable upstream notices; this does not require assigning copyright.

Licensing does not provide service credentials, AI subscription entitlements or
rights to another product's name, logo or trademarks.

Primary references: [GNU GPLv3](https://www.gnu.org/licenses/gpl-3.0.html),
[SPDX GPL-3.0-or-later](https://spdx.org/licenses/GPL-3.0-or-later.html),
[cmux license](https://github.com/manaflow-ai/cmux/blob/main/LICENSE).
