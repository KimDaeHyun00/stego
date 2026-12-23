import { createContext } from "react";

/**
 * True for a thread or page kept mounted under a modal page, or a thread shown as a side chat in
 * its parent's panel; its global shortcuts and listeners stand down.
 */
export const BackgroundThreadContext = createContext(false);

/** True only for a thread kept mounted out of reach under a modal page. */
export const HiddenThreadContext = createContext(false);
