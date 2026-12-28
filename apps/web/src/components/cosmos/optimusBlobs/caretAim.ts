let ruler: CanvasRenderingContext2D | null = null;

/** Where the caret of the field is for a head beside it, -1..1 each way. Wrapped lines are a guess. */
export function caretAim(field: HTMLTextAreaElement, head: HTMLElement) {
  const style = getComputedStyle(field);
  ruler ??= document.createElement("canvas").getContext("2d");
  if (ruler === null) return null;
  ruler.font = style.font;
  const box = field.getBoundingClientRect();
  const face = head.getBoundingClientRect();
  const left = Number.parseFloat(style.paddingLeft);
  const room = box.width - left - Number.parseFloat(style.paddingRight);
  // Only the last part of a long line can hold the caret.
  const lines = field.value.slice(-4_000, field.selectionStart).split("\n");
  const widths = lines.map((line) => ruler!.measureText(line).width);
  const row = widths.reduce((rows, width) => rows + 1 + Math.floor(width / room), 0) - 0.5;
  const x = box.left + left + (widths.at(-1)! % room);
  const y =
    box.top +
    Number.parseFloat(style.paddingTop) +
    row * Number.parseFloat(style.lineHeight) -
    field.scrollTop;
  return {
    x: (x - face.left - face.width / 2) / (box.width * 0.9),
    y: (face.top + face.height * 0.55 - Math.min(y, box.bottom)) / 120,
  };
}
