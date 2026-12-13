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
