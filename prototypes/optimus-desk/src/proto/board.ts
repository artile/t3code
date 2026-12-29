export type TodoState = "done" | "doing" | "todo" | "blocked" | "ask";

export interface Todo {
  readonly state: TodoState;
  readonly text: string;
}

const MARKS: Readonly<Record<string, TodoState>> = {
  "+": "done",
  ">": "doing",
  "-": "todo",
  "!": "blocked",
  "?": "ask",
  "~": "ask",
};

function todoOf(line: string): Todo {
  const first = line[0];
  const state = first === undefined ? undefined : MARKS[first];
  return state === undefined
    ? { state: "todo", text: line }
    : { state, text: line.slice(1).trim() };
}

export function parseTodos(text: string): readonly Todo[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map(todoOf);
}

export function todoCount(todos: readonly Todo[]) {
  let doing = 0;
  let open = 0;
  let asks = 0;
  let done = 0;
  for (const todo of todos) {
    if (todo.state === "doing") doing++;
    else if (todo.state === "todo" || todo.state === "blocked") open++;
    else if (todo.state === "ask") asks++;
    else if (todo.state === "done") done++;
  }
  return { doing, open, asks, done, total: todos.length };
}

export function newlyDone(before: readonly Todo[], after: readonly Todo[]): readonly string[] {
  const result: string[] = [];
  for (const todo of after) {
    if (
      todo.state === "done" &&
      !before.some((old) => old.text === todo.text && old.state === "done")
    ) {
      result.push(todo.text);
    }
  }
  return result;
}
