import { createStore, DeskKbd, Sheet, useStore } from "@t3tools/optimus-desk-ui";

export const helpStore = createStore(false);

const KEYS = [
  [["←", "→"], "попередня і наступна картка"],
  [["↑", "↓"], "вибір варіанта"],
  [["Tab"], "наступне питання"],
  [["Space"], "позначити варіант"],
  [["Enter"], "надіслати відповідь"],
  [["c"], "коментар; просто друкуй або диктуй, текст піде туди ж"],
  [["/", "$"], "команди й скіли в чаті та коментарях"],
  [["1", "2"], "розгорнути деталі й прогрес; у простій картці це номер варіанта"],
  [["⌥↑", "⌥↓"], "гортати довгу картку, також PageUp і PageDown"],
  [["⌫"], "меню «Відкласти» або повернути відкладену картку"],
  [["⌘W", "⇧⌘S"], "виконано (або середня кнопка миші по картці у списку)"],
  [["n"], "написати Optimus"],
  [["⌘G"], "картки або розмова"],
  [["⌘1", "⌘9"], "картка за номером, у вікні застосунку"],
  [["?"], "ця підказка"],
] as const;

export function Help() {
  const open = useStore(helpStore);
  return (
    <Sheet open={open} title="Клавіші карток" onClose={() => helpStore.set(false)}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 px-2 py-1 text-sm">
        {KEYS.map(([keys, label]) => (
          <div key={label} className="contents">
            <dt className="flex justify-end gap-1">
              {keys.map((key) => (
                <DeskKbd key={key}>{key}</DeskKbd>
              ))}
            </dt>
            <dd>{label}</dd>
          </div>
        ))}
      </dl>
      <p className="px-2 pt-2 text-muted-foreground text-xs leading-relaxed">
        ⌘W, ⌘1–⌘9 і ⌘~ у вкладці забирає браузер. Вони працюють, якщо встановити сторінку як
        застосунок.
      </p>
    </Sheet>
  );
}
