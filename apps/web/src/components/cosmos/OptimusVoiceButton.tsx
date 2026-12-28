/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork Optimus screen is intentionally authored in Ukrainian */
import { Volume2Icon, VolumeXIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { OPTIMUS_VOICES, playOptimus, storedVoice, storeVoice } from "./optimusSound";

/** The next set of his sounds, with a word of it; the last one is silence. */
export function OptimusVoiceButton(props: { readonly className?: string }) {
  const [voice, setVoice] = useState(storedVoice);
  const index = OPTIMUS_VOICES.findIndex(({ id }) => id === voice);
  const Icon = voice === "off" ? VolumeXIcon : Volume2Icon;
  return (
    <button
      type="button"
      aria-label={`Звук Optimus: ${OPTIMUS_VOICES[index]!.name}. Змінити`}
      // The caret stays in the field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const next = OPTIMUS_VOICES[(index + 1) % OPTIMUS_VOICES.length]!.id;
        storeVoice(next);
        setVoice(next);
        playOptimus("sent", next);
      }}
      className={cn(
        "flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-muted-foreground text-xs opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/head:opacity-100",
        props.className,
      )}
    >
      <Icon className="size-3.5" />
      {OPTIMUS_VOICES[index]!.name}
    </button>
  );
}
