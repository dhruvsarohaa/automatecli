# Landing redesign — direction from your references

Date: 2026-12-04 · References: rezora.io, podium.com, scale.com, viewed live at 1440×900.
Companion to [UNSLOP-AUDIT.md](UNSLOP-AUDIT.md), which covers the whole app. This file covers only `/` (`patchrecall/src/app/page.tsx`, `landing.css`).

## What each reference does well

| | Rezora | Podium | Scale |
|---|---|---|---|
| **Hero** | Split layout: serif headline on the left, a framed interactive card on the right ("Call it yourself"), with two big proof figures under the copy | Dark cinematic page with warm light bleeding in from the edges, centered headline, one button | Full-bleed video inside a rounded inset frame, white headline centered over it, "Scroll to explore" |
| **Type** | Fraunces serif at **400**, 50–58px, slight negative tracking, with a plain sans for body text | Graphik Medium at 46–52px, with 52px stat figures | Aeonik at **400**, 64px, with an 11px mono for small labels |
| **The moment** | The real product dashboard set on a textured, grainy colour panel. Each step card has its own coloured field. | Product UI in motion: chat bubbles flow into a calendar as you scroll | Scroll-driven 3D wireframe panels, and a sentence that fills in word by word as you scroll |
| **Story** | "Live in three steps" as big alternating cards with one idea each | A sticky list of benefits on the left; the animation on the right changes for each item | A pinned scene that changes per section; huge statements with lots of black around them |
| **Rhythm** | Light page; colour appears only inside the framed panels | Dark sections alternating with one light section | Black canvas, a single green-tinted panel, then real photography |

**What they share, and what makes them feel premium:**

1. **Big display type at weight 400.** A confident size with a light weight. None of them shout with bold.
2. **One cinematic moment per section, built from the product itself:** a real UI, a real flow, real footage. It's large, framed and given room.
3. **Scroll tells a story.** Sections are pinned or sticky so they change in place, instead of a stack of similar cards.
4. **Changes of rhythm:** light against dark, full-bleed against contained, dense against empty.
5. **Very few words per screen,** with one action.
6. **Proof is shown as an artifact,** not as a paragraph.

**What not to take:** Rezora's glossy purple orb and Podium's "#1 / 60,000+" claims. These are exactly the slop signs from the audit. We take the framing and the restraint, not the orb or the unverifiable stats.

## Where the current landing falls short

- **Type:** the headline is Plex Sans at 72px, but everything else sits in a narrow 12–17px band, with 18 sizes in total. There's no second voice, nothing like Rezora's serif or Scale's 64px statements.
- **Hero:** text on the left and a terminal window below, on flat black. It's correct, but it's small. Nothing is framed, lit or alive.
- **Story:** "What it automates", "What it catches" and "How it works" all have the same shape (kicker, heading, paragraph, dark card). Nothing pins, nothing transforms.
- **Rhythm:** it's dark from top to bottom with the same card treatment throughout.
- **Proof:** the strongest story on the page ("CI went green because the agent deleted the test") is told at body size, halfway down.

## Proposed direction

- **Product:** AutomateCLI turns a bug, finding or issue into a patch on its own branch and proves it with before-and-after checks and a commit-bound review.
- **Character:** exact, calm, quietly confident.
- **World:** a night-shift engineering bench. Terminal light, revision ledgers, instrument readouts. Graphite, paper, one signal green.
- **Moments:** (1) the check table flipping from `1 failed` to `passed` against a commit stamp; (2) the source map with the changed path lit.
- **Signature:** the mono commit stamp `⎇ 9c2e7a1`, sitting beside whatever it proves.

### Type

- **Display: Newsreader 400** (already installed in `layout.tsx`, not used on the landing yet). Sizes 64 / 48 / 32, tracking −1%. This gives the Rezora editorial contrast against code.
- **Interface:** IBM Plex Sans 400/500 at 16 / 14.
- **Mono:** IBM Plex Mono at 13 / 12, for stamps, labels and code. It plays the part of Scale's small mono labels.
- The scale is exactly **64 · 48 · 32 · 20 · 16 · 14 · 12** and nothing else.

### Section plan (same sections and order; new treatment)

| # | Section now | Redesign | Borrowed quality |
|---|---|---|---|
| 1 | **Hero:** headline, paragraph, CTA, `npm run dev`, terminal | **A framed stage that fills the viewport** (Scale's inset rounded frame, 16px from the edges). Inside: the graphite bench with a faint grain, the headline at 64px Newsreader in the upper-left calm area, one CTA plus the copy command. The product window rises from the bottom edge and runs past it. On load, the run plays once: worktree → baseline `1 failed` → patch → `passed` → stamp `⎇ 9c2e7a1`. | Scale frame + Rezora split + Podium motion |
| 2 | Proof strip (127.0.0.1 only / Separate worktree / …) | Kept as a quiet 4-column ledger in mono. No change apart from spacing. | Restraint |
| 3 | **What it automates:** three kinds of work | **Sticky story:** the left column lists *Bug fixing / Vulnerabilities / Open issues*, and the active item is set in display type. The right column is one product panel that swaps its content as you scroll (failing-check table → advisory list → ranked issue queue). | Podium's sticky list |
| 4 | **What it catches:** "CI went green because the agent deleted the test" | **The statement section.** The sentence at 48px fills in word by word on scroll, then the before/after receipt appears beneath it on a **light paper surface**. This is the one light section on the page and the trust moment. | Scale's word fill + Podium's light/dark rhythm |
| 5 | **How it works:** Understand / Fix / Verify, eight phases | **Pinned walkthrough:** one large product window stays put while three stages change inside it (source map lights its path → composer and phase rail advance → check table flips). Replaces three stacked cards. | Scale's pinned scene |
| 6 | Guardrails | Rezora-style **alternating step cards**, each with one idea and one small real artifact (worktree path, review stamp, local-only badge). No grain fields; graphite surfaces. | Rezora's step cards |
| 7 | Final CTA | Short, at 48px display: "Point it at a failing check" with one button and the copy command. The framed stage returns as a bookend. | Scale's ending |

### Colour

- Graphite ramp, `#0b0c0d` → `#f4f3ef`, plus a warm "paper" `#efece4` for section 4 only.
- **One accent:** signal green, used for the `passed` state, the active story item and the primary button focus. Red is used only for `failed`.
- Texture: one subtle grain over the hero frame only. That is the single place we allow it; it replaces the current radial wash.

### Motion (fixes the "floaty" feel)

- **Remove Lenis** from the landing too. Native scroll plus CSS `animation-timeline: view()` for the word fill and the pinned stages, with an IntersectionObserver fallback.
- One easing, `cubic-bezier(.2,.8,.2,1)`; 160ms for feedback, 480ms for entrances.
- The hero run plays **once**, with no loop. Everything is static under `prefers-reduced-motion`.
- Only `transform` and `opacity` animate.

### Proof — numbers I need from you

All three references lean on big stat figures (`3s`, `4.1x`, `80%`). The repo has no claim like that which I can verify. The runbook's verified run took about 25 minutes on CPU, which isn't a selling point. So the plan shows **proof as artifacts** (check table, commit stamp, `0 review findings`) rather than inventing numbers. If you have real figures (benchmark pass rate, runs completed, median time on a GPU model), send them and they get the Podium-style stat row.

### Not changing

The product name, the sections and their order, the claims already on the page, the `/workspace` links, and the copy command.

## Build plan once you approve

1. Type and tokens: Newsreader display, the seven-step scale, graphite ramp, remove Lenis.
2. Hero stage with the one-time run animation.
3. Sticky story (section 3) and pinned walkthrough (section 5).
4. Statement section with the light receipt (section 4).
5. Guardrails cards and final CTA; mobile pass at 375 (stacked order, no pinning, a menu button).
6. Check at 1440, 768 and 375 with reduced motion on and off; screenshots before and after.
