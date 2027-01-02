# Web UI

## Primitives

Controls come from [`components/ui`](../../apps/web/src/components/ui) (`shadcn/no-restyle` and
`eslint/no-restricted-imports` enforce using exports with `variant`/`size` rather than restyling or
borrowing variant class recipes; layout classes belong on the parent). Add a variant to the
primitive when a look is generic; keep feature-specific looks in that feature's component.

Don't style a raw `<button>`, `<input>`, `<select>`, or `<textarea>` to look like a control a
primitive provides. Raw elements are right when the element isn't that control: semantic rows, tabs,
resize handles, swatches, editor surfaces, anything whose behavior or geometry differs by design.

## Styles

Style with Tailwind classes in the component that renders the element.

- Global CSS, in [`index.css`](../../apps/web/src/index.css) or any other stylesheet, is only for
  what classes on the owning component can't express: generated Markdown or imperative DOM, custom
  elements and shadow roots, animations, runtime theme variables, and browser or Electron
  integration.
- No `style={{ ... }}` or inline `<style>` for static values a class covers. Values computed at
  runtime are fine.
- Theme-only rules use `@variant dark` and `@variant light`, not `.dark` selectors.
- No selector matches on `style` (`[style*="…"]`). The browser would restyle whatever that rule can
  reach below every element whose inline style changes, and the message list changes some on each
  scroll step and streamed update. Set a data attribute next to the style instead.

## Material

Everything raised, sunk or floating is one translucent material at different depths. It is mixed from
the theme's own text and surface colors, so custom themes keep their tint. The utilities and their
`--glass-*` tokens live in [`index.css`](../../apps/web/src/index.css); the primitives already use
them, so a feature names one only for a frame of its own.

| For                                           | Utility                                                 |
| --------------------------------------------- | ------------------------------------------------------- |
| Something to press                            | `glass-control` (`Button` `outline`, selects)           |
| One of a few things to pick, a card or a chip | `glass-choice` (`ChoiceCard`, `Toggle` `outline`)       |
| One of many small things in a grid            | `glass-cell`, flat until it is picked                   |
| The one button a view wants pressed           | `solid-lit` over `bg-message-action` (`Button` default) |
| Somewhere to type                             | `glass-field`, with `glass-field-focus` for a compound  |
| A card, or a group of rows on the page        | `glass-panel`                                           |
| A menu, popover, tooltip or toast             | `dropdown-glass`                                        |
| A dialog or an inset sheet, and what is under | `dialog-glass`, `dialog-backdrop`                       |
| The prompt box and what docks onto it         | `composer-glass`                                        |

- `glass-picked` is the one picked look. The two choice utilities turn it on from `aria-checked` or
  `aria-pressed`, so a feature sets the state and never the color.
- A frame around content (code, a picture, a terminal, a preview) keeps a plain hairline. A dashed
  outline is a place to drop something, or something that has not happened yet.
- Only what floats over moving content blurs its backdrop. Elsewhere blur costs frames and shows
  nothing.
- `topbar-scroll-fade` is a mask, so it goes on what scrolls inside a pane. On the pane it would fade
  the pane's own edge.
- A colored element inside a sheet that must be opaque takes `--glass-sheet`, not `--background`.
- In Tailwind 4 a single-property class wins over a multi-property utility, so `bg-*` next to one of
  these replaces its fill.
- `html[data-stego-frosted]` is the workspace glass a user can turn off. Every look must also hold
  without it, without `backdrop-filter`, with reduced transparency and in forced colors.
- In that workspace two lights lie on the window's ground: the start page's blue from below, and a
  second color from above. They are the same from side to side, so that the gap at the right looks like
  the rail at the left. The sidebar and the page beside it are one translucent sheet over them, which
  lets most light through at its left and closes until it is the page. A row on the sidebar therefore
  takes a translucent tint; only what has to cover something takes the opaque `bg-sidebar`.
- Nothing begins at the line where the sidebar and the page meet, or the line would show. A page's
  header has no fill of its own there, and a picture comes up from the line with a mask.
- The right panel belongs to that sheet too. Beside a chat or a bot's page it is a pane of its own,
  joined by one hairline. On a page without other panes, such as the issues, it is part of the page.
- Headers, rows, lists and trees in the panel lie straight on the glass, because a fill of their own
  would begin at the hairline. Only code, a terminal and a web page are a solid canvas, which fills its
  whole scroller, the scrollbar's strip included.
- A heading that content runs under takes `sticky-heading`. It covers only while it is stuck, and then
  looks like the pane around it. Content that is cut off fades with a mask (`mask-b-from-*`), because a
  gradient to `--background` would show on the glass.

## Start pages

A page on which somebody starts has Stego's own picture behind it: a light behind the edge of a
planet. It is drawn in CSS from one color, `--horizon-light`, which is cobalt or the accent of a theme
with colors of its own. The ground keeps the pane's color. Lists, chats and settings stay plain.

- [`HomeBackdrop`](../../apps/web/src/components/HomeBackdrop.tsx) is for a page that fills its pane,
  with Stego standing on the edge. `HomeHorizon` is for one that goes on below: its parent, such as a
  row of bots, stands on the edge, and what follows reads on plain ground. It is also what the org
  chart and a live swarm hang in front of (`StageBackdrop`). Both follow the choice in the appearance
  settings.
- Words right on the sky take `data-on-sky`, because the muted colors are made for the pane.
- [`StartPage`](../../apps/web/src/components/StartPage.tsx) scrolls such a page up behind the window's
  bar. While its data is on its way, show
  [`HomeWaiting`](../../apps/web/src/components/HomeWaiting.tsx), or the page's own horizon as
  `BotsHomeWaiting` does, and not an empty pane.
  [`LoadingNote`](../../apps/web/src/components/LoadingNote.tsx) says so once that takes a moment.
- What a client may do is known a moment later than what the page shows, and a `permissionAtom` is false
  until then. A page that says that somebody lacks a permission asks `useEnvironmentScopeDenied`, or the
  sentence flashes up at every start.
- [`StegoFigure`](../../apps/web/src/components/StegoFigure.tsx) is made of whole pixels. Center it by
  layout, because a transform blurs it. `busy` is how it shows that something is loading.
- The loading screen in [`index.html`](../../apps/web/index.html) is the same picture, and the start
  page carries on where it stopped. `vite.config.ts` writes `Horizon.css` and `StegoFigure.css` into it,
  so these two know no Tailwind and no token from `index.css`.
- The desktop app shows a small copy while there is no server to load the client from:
  [`ConnectingSplash.ts`](../../apps/desktop/src/window/ConnectingSplash.ts).

## Title row

Everything in the window's top row sits on one line: the rail's logo, the sidebar's buttons, a pane's
title and buttons, and the caption buttons Windows draws over the page. The line is the middle of
`--window-bar-height`.

- A pane that starts below the window's edge makes up for it, so its header takes
  `--workspace-topbar-height` and never a height of its own.
- A control fixed to the window takes `--workspace-controls-top`. One placed inside a pane takes
  `top-0`: the pane already starts lower.
- The sidebar and all glass panes keep the same gap to the window at the top, the right and the bottom:
  `--pane-gap`.
- Without glass, or in a narrow window, the page runs on to the window's right edge, whose outermost
  pixels resize the window on Windows. A scrollbar of our own keeps clear of them with
  `--app-scrollbar-edge`. In a glass pane it ends above the round corner with `--app-scrollbar-end`.
- The desktop app asks Windows for caption buttons as tall as the row (`WORKSPACE_TOPBAR_HEIGHT` in
  [`DesktopWindow.ts`](../../apps/desktop/src/window/DesktopWindow.ts)). Change the two together.
- A list starts right under its page's title: `WorkspacePageContainer` with `width="expanded"`.

## Chat column

A conversation and the box under it share one column, in threads and with bots. It stands in the
middle of what is free, so the margins at its two sides are equal.

- An open details card takes its room from the chat as a panel would
  ([`chatCanvasLayout.ts`](../../apps/web/src/components/chat/chatCanvasLayout.ts)). The card is open
  or folded for all threads at once, so changing threads does not move the column.
- The comfortable width is 46, 51 or 56rem, whichever is nearest to 55% of the chat's pane. The pane is
  the size container `.chat-pane`, and not the window: a panel beside the chat leaves it less room.
- It grows in steps, because a width that follows the pane wraps the text anew in every frame while a
  panel slides, and the slide stutters.
- `--chat-content-max-width` holds the formula and not a length, so a new pane width restyles only the
  lanes that use it. Each of them measures its nearest size container, so no other one may stand
  between a lane and the pane, and the property must not be registered with `@property`.
- With panel animations on, the column glides while the card slides.

## Shared parts

Use these before drawing a form, a list or a status by hand.

- [`PromptBox`](../../apps/web/src/components/ui/prompt-box.tsx): text for a bot or an agent, with
  its name above and its choices below in one box. The choices are
  [`ComposerControl`](../../apps/web/src/components/chat/ComposerControl.tsx)s, one step smaller than
  the text and without a chevron.
- [`ChoiceCard` and `RadioCard`](../../apps/web/src/components/ui/choice-card.tsx) for one of a few
  things that need a line of explanation, and with `layout="line"` for one of many. One lone card is
  not a choice, so do not show it.
- [`SwitchRows`](../../apps/web/src/components/ui/switch-row.tsx) for options that are on or off.
- `Select` for a value, `SelectButton` where the value opens something other than a list, and
  `Button` `field` for a picker that stands among typed fields.
- [`DateTimeField`](../../apps/web/src/components/DateTimeField.tsx) and
  [`ScheduleFields`](../../apps/web/src/components/ScheduleFields.tsx): times, dates, weekdays and
  intervals. The browser's own pickers do not follow the theme.
- [`Segmented`](../../apps/web/src/components/Segmented.tsx) for two or three views of one thing
  (`size="sm"` in a title row; a tab whose number is still being counted takes `counting`), `Toggle`
  `size="chip"` for filters, and
  [`SlidingHighlight`](../../apps/web/src/components/SlidingHighlight.tsx) for the selected row.
- [`WizardSteps`](../../apps/web/src/components/ui/wizard.tsx): where a setup stands, as bars that
  fill.
- [`Empty`](../../apps/web/src/components/ui/empty.tsx): nothing here yet, or nothing found
  (`size="inline"`). `Alert` for what went wrong or needs to be known first.
- [`DotMatrix`](../../apps/web/src/components/DotMatrix.tsx): how something stands.
- [`TaskSteps` and `TaskProgress`](../../apps/web/src/components/TaskSteps.tsx): the steps of a piece of
  work, and how far it is with them.
- [`SidebarFolderRow`](../../apps/web/src/components/sidebar/SidebarFolderRow.tsx): a project above
  its rows in a sidebar. Closed, it hides all of them, the open one too, and says how many there are
  and whether one needs somebody. Only a move to a row inside opens it again without a click. Without
  rows there is nothing to unfold, so a press adds the first one.

A row reads the same everywhere: a 16px mark, one line of title, its age on the right, and a muted
second line for the rest. No filled circle behind an icon, and no icon where a word already says it.

In settings, on or off is a switch, a choice is a select, and a row that opens a page ends in a
chevron. What adds an item to a section is a small outlined button with a plus beside its title.

Groups in a sidebar stack from the top in the order they need somebody: what waits for the user, what
is at work, everything else, what is done. No group docks at the bottom, apart from its list.

## Dialogs

- Buttons go into `DialogFooter`, at the end of the row: Cancel as `outline`, then the one solid
  button. A full-width button in the body is not a dialog's button.
- The footer draws the line above itself when there is a `DialogPanel` to divide from. A bare question
  has none, so do not pass a border or a fill.
- The solid button says what it does. `requestConfirmDialog` and `dialogs.confirm` take
  `confirmLabel` for that ("Delete", "Archive", "Sign out"), and `cancelLabel` where "Cancel" could
  mean two things ("Keep running").
- What loads after a dialog opens arrives in a space that was already held for it.

## Windows over the page

Settings, Usage, the work record and the marketplace have an address of their own but open over the page
the user is on, with an X of their own. A screen that replaces everything leaves one X in sight, the app's.

- [`AppRouteModal`](../../apps/web/src/components/AppRouteModal.tsx) draws the window;
  `size="medium"` is for one without its own navigation. Add its path to `appModalOf` in
  [`mainAppLocation.ts`](../../apps/web/src/components/sidebar/mainAppLocation.ts).
- The page under it stays mounted, inert and where it was scrolled to: threads through
  `ThreadRouteView background`, the rest through
  [`KeptPage`](../../apps/web/src/components/KeptPage.tsx). What stands beside the page (the rail, a
  sidebar, a title) reads where the user is with `usePageInView`, never from the router's location,
  or it changes under the window.
- Esc takes one step: out of an open entry, out of a search, out of the window. `onEscape` takes the
  steps inside and says so.
- An entry opens inside the window, under its own address, and replaces the list without unmounting
  it. Going back returns the scroll position and the focus.
- `AppRouteModalBack` leads from one window to the one it was opened from. The X always leads to the
  page.

A backdrop cannot reach the caption buttons Windows and Linux draw over the page, so each one asks the
desktop shell to dim them (`renderBackdrop` in [`dialog.tsx`](../../apps/web/src/components/ui/dialog.tsx)).
Closing the app's own window quits the servers it runs, so
[`WindowCloseQuestion`](../../apps/web/src/components/desktop/WindowCloseQuestion.tsx) asks first while
they have work. A page that does not answer never keeps the window open.

## Recommended bots

The first screen of bot mode and the "Create a bot" dialog read one catalog,
[`botRecipes.ts`](../../apps/web/src/components/bots/botRecipes.ts).

- A recipe is one job. Its purpose says what the bot hands in and where it stops, and its first ask
  waits in the composer: creating a bot never sends anything.
- Its schedule starts paused unless the recipe says `on`. Once the bot finished a task, its chat offers
  to turn the schedule on. Only a job that reads and reports may start `on`.
- `recipeOfBot` finds a bot's recipe by comparing its purpose with the catalog in the reader's
  language, so rewording a purpose cuts that link for the bots that already have it.

## Status and color

`DotMatrix` has a drawing for each state. A state that lasts moves until it changes; one that is over
draws itself once and rests. It is silent to assistive technology, so the state also stands beside it
in words. Its 25 dots land on whole pixels at 16px and at multiples of it, so draw it at no other
size.

One state has one name on every screen. "Needs approval" waits for a yes or no, "Answer needed" waits
for words, and "Needs you" is the group that holds both. Work that waits for somebody never also says
that it is working.

A count that ticks inside a button is `aria-hidden` (`WorkElapsed` has `inButton` for it). A name that
changes every second cannot be followed by a screen reader, by voice control or by a test.

| Color         | Means                                                          |
| ------------- | -------------------------------------------------------------- |
| Amber         | An approval is needed, or something is paused or has a problem |
| Blue          | An answer is needed. Otherwise selection, focus and links      |
| Red           | Failed                                                         |
| Green         | A result somebody or something checked                         |
| The bot's own | Work under way, in the mark only                               |
| Muted         | Everything else, including finished work nobody checked        |

Text needs 4.5:1 against what is painted behind it. Muted text is already near that, so do not fade
it further with an opacity modifier; keep those for icons and rules.

## Motion

Motion says that something is at work, arrived, or went somewhere. It is never decoration.

- Loops animate `translate`, `scale`, `rotate` or `opacity`, so they stay on the compositor. Put them
  under an element with `ref={observeVisibleAnimation}` and take `animation-play-state` from
  `--visible-animation-state`: they stop off screen, in a hidden tab and with reduced motion.
- Small marks move in steps of 50ms or a multiple of it, `BEAT_MS` in `visibleAnimation.ts`, which lines
  them up. Everything that moves then changes in the same frame, 20 times a second however much of it
  is on screen. A step of another length has the screen drawn again for that mark alone.
- Lists do not animate height. [`useListMotion`](../../apps/web/src/hooks/useListMotion.ts) and
  [`useGridMotion`](../../apps/web/src/hooks/useGridMotion.ts) move rows and cards to their new place.
- What was there when a screen opened does not animate in. `enableMotionAfterPaint` marks the point
  from which arrivals may.

## Composition

The composer banners are the reference.

- [`ComposerBanner.tsx`](../../apps/web/src/components/chat/ComposerBanner.tsx) exports one object
  of small slots. Slots own their classes, take `className`, and spread the rest of their props,
  merging classes with `cn`. Variants and density are props on `Root`. A slot that needs a control
  renders `Button`.
- [`ComposerBannerStack.tsx`](../../apps/web/src/components/chat/ComposerBannerStack.tsx) composes
  the slots and owns only stack behavior: priority, expand and collapse, dismiss transitions.

Build new UI the same way. Compose or extend a component instead of copying its markup and classes.
When a call site repeats a treatment another one already uses, make it a variant or a slot on the
shared component. A new composer banner or notice uses the `ComposerBanner` slots.

## Handlers in large components

V8 gives every closure created in one render a single shared scope. A memoized handler keeps
the scope of the render that created it, and that scope holds the other memoized values of that
render. When handlers in one component change at different times, each keeps an older scope that
holds older handlers, and old renders, with their server config and thread data, stay in memory
for as long as the component is mounted. React Compiler's memoized closures do the same.

In large, long-lived components such as `ChatView` and `ChatComposer`, write handlers as plain
functions and wrap them with [`useStableCallback`](../../apps/web/src/hooks/useStableCallback.ts)
only where they leave the component: props, hook dependency arrays, and effect or memo bodies.
Calls inside the component keep the plain function, so work that resumes after an `await` still
acts on the render it started in. A function that a child calls during render, or after an
`await`, comes from a module-level factory memoized on its inputs, so its closure keeps only
those inputs.

## React Compiler

Every file under `apps/web/src` must compile without bailouts. Enforced by `react/*` errors,
`stego/no-manual-memo` (bans `useMemo`/`useCallback`/`"use memo"`), `stego/no-hookless-use-function`,
and [`reactCompilerCoverage.test.ts`](../../apps/web/src/reactCompilerCoverage.test.ts) (catches
bailouts lint misses, such as `try`/`finally` and `throw` inside `try`).

- **Hook ordering:** Plain uses of a value on both sides of a hook call prevent a cache scope; put
  plain uses before the hook or inline the helper rather than hiding it behind `"use memo"`.
- **Derived helpers:** A `use*` helper that calls no hook caches nothing; read the source hook
  inside the helper instead of passing the value in.
- **Async handlers:** Atom commands settle into a result, so cleanup can usually follow `await`
  without `try`/`finally`. `useStableCallback` still marks handlers that leave a large component,
  as described above.
