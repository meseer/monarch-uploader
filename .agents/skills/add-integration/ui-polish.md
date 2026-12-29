# Live UI polish

The injected uploader should look like it belongs to the institution's site,
and stay small. Work on the real page in Chrome; decide by screenshot, not by
reading CSS.

## Match the institution, not a template

Each site has its own design language; copy it. Wealthsimple (dark, rounded,
its own typography) and iA (flat white panels, square corners, one brand
blue) need completely different treatments.

From the neighbouring cards and buttons, take: background, border, radius,
shadow, padding, font family, heading colour and size, and the primary action
colour. Map them to `containerStyle` (per page mode when the pages differ),
`buttonColor` and `manifest.brandColor`. Never leave the shared green button
on a site whose actions are another colour.

## Prototype in the page first

Before editing code, inject or restyle the existing container with
`javascript_tool` and look at it:

1. Insert at the candidate anchor (or move the existing container there).
2. Apply candidate styles and layout; add a temporary `<style>` for rules that
   need selectors.
3. Measure (`getBoundingClientRect` for height and width of the container and
   button) and take a zoomed screenshot.
4. Try the alternatives (another anchor, bar vs. card), compare, then write
   the winner into `injectionPoint.ts`.

Check a narrow window too (`resize_window`), and that the site's own menus and
layout still work.

For judgement calls (which placement, how much information to show), run the
`design:design-critique` skill on the screenshots; finish with
`design:accessibility-review` for contrast, focus and target size.

## Layout options (generic UI)

- `pageModes`: one per place the UI appears, each with its own selectors,
  `containerStyle` and `layout`. Patterns match `location.hash ||
  location.pathname` (not the host), so never put a person's or account's
  number in a pattern; use `\d+`.
- `layout: 'compact'`: narrow cards; title on top, status left, button right.
- `layout: 'bar'`: full-width strip; title and status left, button right.
- `layout: 'inline'`: one short row inside a page's own flex row or toolbar,
  sized to its content.
- `containerStyle.width: 'auto'` plus `margin: '0 0 0 auto'`: a card that sits
  at the right end of a page's flex row (TD WebBroker's account page).
- `injectionPoint.customCss`: a stylesheet for what `containerStyle` can't
  reach (title, status box, button shape), as on Questrade.
- `selectAccounts(accounts, url)`: limit an upload to the account(s) a page
  shows.
- `manifest.shortName`: keeps status lines short ("iA: Connected").
- `api.checkConnection()`: shows the button at once and verifies the session
  in the background instead of waiting for full account discovery.

## Things that went wrong before

- **Host CSS leaking in.** Site-wide rules (e.g. `label::before` drawing a
  checkmark box) can reach our dialogs. The theme stylesheet guards
  `label::before/::after` in our containers; check checkboxes, radios, inputs
  and buttons in every dialog on the real site.
- **Jumping button.** Busy labels are shorter; the button keeps its idle
  width while busy. Check it doesn't move when clicked.
- **Parallel syncs.** The button can be rebuilt mid-sync by a status refresh.
  Click twice quickly on the real page and confirm only one sync runs.
- **Blank gaps.** Anything slow between dialogs needs `withBusyOverlay`, and a new
  dialog before the sync needs `attachDialog`, so that both stay in the sync dialog.
- **Logo.** Settings use `manifest.logoUrl` when set (a small vector data URL
  is crisp and needs no network; check it loads under the site's CSP). New
  Monarch accounts get `logoCloudinaryId`: ask the user to upload the logo in
  Monarch and share the `Common_SetAccountLogo` payload
  (`variables.input.cloudinaryPublicId`). A lettermark reads better than a
  full logo at small sizes.
- **Tall cards.** Hide what repeats (a subtitle that the status line already
  says), stack status lines, put the button beside them.
