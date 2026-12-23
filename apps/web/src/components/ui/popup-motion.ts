/**
 * How a menu, a select or a list of suggestions opens: out of what was pressed, and at once. It
 * closes without a farewell, so the next thing pressed is never waiting for it.
 */
export const popupOpeningClassName =
  "origin-(--transform-origin) transition-[scale,opacity] duration-150 ease-out starting:scale-96 starting:opacity-0 motion-reduce:transition-none";
