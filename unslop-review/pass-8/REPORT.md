# Pass 8 — visuals

The source topology and candidate evidence are the visual moments in the existing evidence-workbench direction. Implemented in the consolidated checkout serving http://127.0.0.1:3106/. The default remains light; the existing dark theme was checked for compatibility.

- V01: Source nodes remain neutral. Their visible SVG rectangles are 44px tall, with 12px mono labels. Ordinary connections are 1px, and selected connections and their arrowheads use a 2px accent stroke. Selection and clearing remain keyboard-accessible; the sample-of-inspected-imports qualification and the full file name remain available.
- V02: A compact receipt shows the actual candidate commit, recorded check count and review outcome/commit. The existing strict `candidateVerified` rule alone enables the green success treatment. Missing or mismatched check commits and differing reviewed commits are explicitly identified. Repository questions and attempts with no candidate evidence omit the receipt. Detailed evidence and existing actions remain in place.

## Verification

- Production build (`next build --webpack`): passed.
- Typecheck (`tsc --noEmit --incremental false`): passed after the build completed. The first concurrent run encountered generated Next type files being replaced during the build.
- Full sequential suite: 272 passed, 0 failed, 0 skipped.
- Lint (`npm run lint`): unavailable; the package has no lint script.
- Focused receipt tests exercise verified, failed, skipped, missing and stale evidence; questions and runs without candidate evidence omit the receipt.
- Live browser: 32 captures of the Project map, selected map, verified receipt and unverified receipt, across 375/768/1280/1440px and both existing themes. No page-level horizontal overflow or uncaught page errors were recorded. The selected graph node measured 44px high with a 2px stroke; keyboard selection and clearing worked. The real saved verified run displayed matching commits and 2 of 2 recorded checks; the unreviewed run remained neutral. [Measurements](browser-result.json), [screenshots](after/), [receipt contrast](contrast.json).
- In the captured verified receipt, measured foreground contrast was at least 5.87:1 in light and 7.58:1 in dark. This checks that receipt state, not full application accessibility.
- Existing project analysis reported a timeout while keeping the previous static guide available; this visual pass does not change repository analysis.

No generated image or decorative illustration was added. This is a data-driven app interface, so the map and evidence itself carry the visual emphasis.

Before/after references: [Pass 7 project](../pass-7/after/project-light-1280.png) / [selected source map](after/project-selected-light-1280.png); [Pass 7 workbench](../pass-7/after/workbench-light-1280.png) / [verified receipt](after/candidate-light-1280.png). The saved project and selected run can differ between captures; the after images show the current live records.

Unslop method: Damir Sokolovsky (https://x.com/heydamir), CC BY 4.0.
