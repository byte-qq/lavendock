# Third-party notices

## Lucide

The interface icons in `public/codex-icons.js` use the exact Lucide icon path data bundled with the locally installed Codex.app (`lucide-react` 0.456.0).

ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

Source verification: `/Applications/Codex.app/Contents/Resources/THIRD_PARTY_NOTICES.txt`, entry `lucide-react (0.456.0)`.

OpenAI, Codex, and related marks are trademarks of their respective owners. This project is not affiliated with or endorsed by OpenAI.

## Moby security profiles

`deploy/sandbox/seccomp.json` and `deploy/sandbox/lezi-bwrap.apparmor` are modified versions of the Moby Authors' Docker security profiles, distributed under Apache License 2.0. The source revision and modifications are recorded in `deploy/sandbox/README.md`. See `deploy/sandbox/LICENSE-moby` for the license.

## Monaco Editor

Monaco Editor is copyright Microsoft Corporation and distributed under the MIT license. The pinned npm package includes its license and third-party notices, which are served at `/workspace-editor/LICENSE` and `/workspace-editor/ThirdPartyNotices.txt`.

## Browser libraries

The browser bundles include [DOMPurify](licenses/browser/dompurify.txt) under Apache-2.0,
[KaTeX](licenses/browser/katex.txt), [Marked](licenses/browser/marked.md),
[xterm.js](licenses/browser/xterm.txt), the [xterm.js fit add-on](licenses/browser/xterm-addon-fit.txt),
and [@vscode/diff](licenses/browser/vscode-diff.txt). The linked files preserve the license terms
and notices from the npm distributions. See `bun.lock` for the versions used to build the bundles.
