/** Focus mode (Mod+D) marks the root element; notifications check it to stay quiet. */
export function isFocusModeActive(): boolean {
  return (
    typeof document !== "undefined" && document.documentElement.hasAttribute("data-focus-mode")
  );
}
