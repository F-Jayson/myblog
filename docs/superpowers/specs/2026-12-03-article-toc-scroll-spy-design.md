# Article TOC Scroll Spy Design

## Goal

Keep the article page's right-hand table of contents synchronized with the reading position while preserving its existing sticky layout and anchor navigation.

## Approach

- Reuse the existing `toc-N` ids generated for h2–h4 headings; do not change Markdown rendering.
- On article scroll, resize, and article DOM changes, select the last heading at or above a reading line just below the navbar. Before the first heading, select the first item; at the page bottom, select the last item.
- Highlight the active link and expose it with `aria-current="location"`.
- When the active item changes in an overflowing TOC, scroll only the TOC container so the item is centered. Respect reduced-motion preferences.
- Keep the implementation inside the existing right sidebar and add small pure helpers for selection and scroll-position calculations.

## Error Handling

- Missing heading elements are ignored until the article finishes rendering.
- An empty TOC renders nothing, as before.
- Every scroll, resize, and mutation observer is disconnected on cleanup.

## Verification

- Unit-test reading-position selection, empty/missing headings, bottom-of-page behavior, and centered/clamped TOC scrolling.
- Run the web type check and production build.
- Inspect the article page in the browser at the top, middle, and bottom, including a long TOC and a clicked anchor.
