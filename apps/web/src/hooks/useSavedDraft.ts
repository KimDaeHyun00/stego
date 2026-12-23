import { useState } from "react";

/**
 * The text of a field that saves itself. It follows the saved value until someone types, so a
 * change made on another device shows up here instead of being written back over.
 */
export function useSavedDraft(saved: string): readonly [string, (draft: string) => void] {
  const [seen, setSeen] = useState(saved);
  const [draft, setDraft] = useState(saved);
  if (saved !== seen) {
    setSeen(saved);
    if (draft === seen) setDraft(saved);
  }
  return [draft, setDraft];
}
