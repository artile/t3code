import { DeskButton } from "@t3tools/optimus-desk-ui/primitives";
import { say } from "@t3tools/optimus-desk-ui/toast";

export const DECISION_HINT = "Скористайся кнопками «Схвалити» або «Відхилити» під карткою.";

// Only a Desk control may authorize outbound work. The sandboxed page supplies its own reply text.
export function DecisionButtons({ onAnswer }: { onAnswer: (label: string) => string | undefined }) {
  const choose = (label: string) => {
    const error = onAnswer(label);
    if (error) say(error, { tone: "error" });
  };
  return (
    <div className="mx-auto flex w-full max-w-240 justify-end gap-2 p-3">
      <DeskButton variant="outline" className="max-md:flex-1" onClick={() => choose("Відхилити")}>
        Відхилити
      </DeskButton>
      <DeskButton className="max-md:flex-1" onClick={() => choose("Схвалити")}>
        Схвалити
      </DeskButton>
    </div>
  );
}
