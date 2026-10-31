# Pass 7 — details

Implemented in the consolidated Documents checkout serving http://127.0.0.1:3106/. The existing light-default design remains; the existing dark theme was also checked.

- D01: Existing radius declarations in the four active stylesheets use the approved 4/8/12/16px tokens. Circular state markers retain their circular shape; the selected history row retains its inset selection indicator. Ordinary surface shadows are removed; dialogs use the existing neutral modal shadow.
- D02: Buttons, links, controls, summaries and keyboard-focusable elements use a 2px accent outline with a 2px offset. The graph node also has a visible selected stroke. Radix dialog trapping and Escape handling remain; the shared dialog now restores focus to its opening control, fixing a failure found during verification.
- D03: Modal action spacing is 16px, with a 24px separation for destructive actions where the row permits it; modal padding uses the existing 24px desktop/16px mobile token. Credential save and remove controls now have accessible names identifying their associated field. Each credential still has its own save action.
- D04: Existing empty/loading states use a maximum width of 480px and a 16px gap, 16/24px titles and 14/22px explanatory text. Empty-state buttons are at least 44px high. Existing status messages and retry actions remain.

## Verification

- TypeScript: `node node_modules/typescript/bin/tsc --noEmit --incremental false` passed.
- Full suite: 269 passed, 0 failed. The suite started before the final dialog focus-return correction; the correction was separately checked in the running browser and typechecked afterwards.
- Lint: `npm run lint` failed because package.json has no lint script.
- Production build: `next build --webpack` failed with `EPERM` creating `.next/static/chunks/next/dist`. An isolated copy could not be built because the sandbox denied creation of the node_modules junction. The running development server uses its own build directory and remains available.
- Browser: 48 screenshots covering six views, 375/768/1280/1440px and both themes. No page-level horizontal overflow or uncaught page errors were recorded. Keyboard focus was measured at 2px width and 2px offset. Repository dialog measured 16px radius and 24px desktop padding. A separate keyboard check verified initial focus, 12 Tab steps within the dialog, Escape and focus return. Browser tests blocked all non-GET API requests. [Browser measurements](browser-result.json) and [screenshots](after/).
- Source formatting: `git diff --check` passed.

The screenshot run covers the currently available states; it does not establish whole-app WCAG compliance or verify every empty/error variant. Passes 8 and 9 remain outside this change. The default light theme has not been changed.

Design method: Unslop by Damir Sokolovsky (https://x.com/heydamir), CC BY 4.0; Apple Design principles for accessible feedback and consistent interaction.
