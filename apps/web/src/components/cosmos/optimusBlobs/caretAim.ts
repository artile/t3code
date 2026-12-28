let ruler: CanvasRenderingContext2D | null = null;

/** Where the caret of the field is for a head over it, -1..1 each way. Wrapped lines are a guess. */
export function caretAim(field: HTMLTextAreaElement, head: HTMLElement) {
  const style = getComputedStyle(field);
  ruler ??= document.createElement("canvas").getContext("2d");
  if (ruler === null) return null;
  ruler.font = style.font;
  const box = field.getBoundingClientRect();
  const face = head.getBoundingClientRect();
  const left = Number.parseFloat(style.paddingLeft);
  const room = box.width - left - Number.parseFloat(style.paddingRight);
  const line = field.value.slice(0, field.selectionStart).split("\n").at(-1)!;
  // Only the last part of a long line can hold the caret.
  const caret = box.left + left + (ruler.measureText(line.slice(-2_000)).width % room);
  return { x: (caret - face.left - face.width / 2) / (box.width / 2), y: -0.8 };
}
