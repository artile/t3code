const hiddenBy = new Set<string>();

/** The macOS window buttons stay hidden while any mode of the app asks for it. */
export function setWindowButtonsHiddenBy(mode: string, hidden: boolean) {
  if (hidden) hiddenBy.add(mode);
  else hiddenBy.delete(mode);
  void window.desktopBridge?.setWindowButtonsVisible?.(hiddenBy.size === 0);
}
