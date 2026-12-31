/* oxlint-disable t3code/no-untranslated-copy -- CosmOS fork card stack is intentionally authored in Ukrainian */
import { effectiveTierOf, type CardTier } from "@t3tools/shared/cardPriority";
import { DeskPill } from "@t3tools/optimus-desk-ui";

import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";

const TIERS = {
  client: "Клієнт",
  product: "Продукт",
  internal: "Внутр.",
  personal: "Особ.",
} as const;

export function CardMetadata(props: {
  readonly cardId?: string | undefined;
  readonly ticketId?: string | undefined;
  readonly tier?: CardTier | undefined;
  readonly tierOverride?: CardTier | undefined;
  readonly onChange?: ((tier: CardTier | null) => void) | undefined;
}) {
  const label = TIERS[effectiveTierOf(props)];
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-1.5 text-(--desk-ink-2) text-xs">
      {props.cardId ? (
        <span className="rounded-full border border-(--desk-line) bg-(--desk-surface) px-2.5 py-0.5 font-medium tabular-nums">
          {props.cardId}
        </span>
      ) : null}
      {props.ticketId ? (
        <a
          href={`https://cosmos.warmdevs.com/task/${encodeURIComponent(props.ticketId)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full focus-visible:outline-2"
        >
          <DeskPill tone="info" className="hover:underline">
            {props.ticketId}
          </DeskPill>
        </a>
      ) : null}
      <span className="rounded-lg border border-(--desk-line) bg-(--desk-surface) font-medium text-(--desk-ink)">
        {props.onChange ? (
          <Select<CardTier | "auto">
            value={props.tierOverride ?? "auto"}
            onValueChange={(value) => props.onChange?.(value === "auto" ? null : value)}
          >
            <SelectTrigger variant="ghost" size="xs" aria-label={`Пріоритет картки · ${label}`}>
              {label}
              {props.tierOverride ? " •" : ""}
            </SelectTrigger>
            <SelectPopup matchTriggerWidth={false}>
              {Object.entries(TIERS).map(([tier, name]) => (
                <SelectItem key={tier} value={tier}>
                  {name}
                </SelectItem>
              ))}
              <SelectItem value="auto">Авто · {TIERS[props.tier ?? "internal"]}</SelectItem>
            </SelectPopup>
          </Select>
        ) : (
          <span className="inline-block px-2.5 py-0.5">{label}</span>
        )}
      </span>
    </div>
  );
}
