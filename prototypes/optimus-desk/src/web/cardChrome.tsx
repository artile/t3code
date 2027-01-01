import { t3ThreadHref } from "@t3tools/optimus-desk-ui/deeplink";
import {
  DESK_KIND,
  DeskBadge,
  DeskEnvIcon,
  DeskModelIcon,
  DeskProjectIcon,
  NOT_SENT,
} from "@t3tools/optimus-desk-ui/icons";
import { ageOf } from "@t3tools/optimus-desk-ui/store";

import { CardMetadata } from "~/components/cosmos/CardMetadata";
import type { DeskCard } from "../shared/protocol.ts";
import { cn } from "./cn.ts";

export function CardHeaderBar(props: {
  readonly card: DeskCard;
  readonly failed: boolean;
  readonly className?: string;
}) {
  const { card } = props;
  const href = t3ThreadHref(card.environmentId, card.threadId);
  const badge = props.failed ? NOT_SENT : DESK_KIND[card.kind];
  return (
    <div
      className={cn(
        "flex min-h-12 min-w-0 items-center gap-2 border-(--desk-line-subtle) border-b px-4 py-1 text-(--desk-ink-2) text-sm",
        props.className,
      )}
    >
      <DeskProjectIcon label={card.label} icon={card.projectIcon} className="size-5 shrink-0" />
      <DeskModelIcon model={card.model} className="size-4 shrink-0" />
      <DeskEnvIcon
        label={card.environmentLabel}
        className="size-3.5 shrink-0 text-(--desk-ink-3)"
      />
      {href ? (
        <a
          href={href}
          target="_top"
          rel="noreferrer"
          aria-label={`Відкрити в T3: ${card.threadTitle}`}
          className="min-w-0 flex-1 truncate font-medium text-(--desk-ink) underline-offset-2 hover:underline"
        >
          {card.threadTitle}
        </a>
      ) : (
        <span className="min-w-0 flex-1 truncate font-medium text-(--desk-ink)">
          {card.threadTitle}
        </span>
      )}
      <DeskBadge {...badge} />
    </div>
  );
}

export function CardFooterMeta(props: {
  readonly card: DeskCard;
  readonly now: number;
  readonly className?: string;
}) {
  const { card } = props;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-1.5 text-(--desk-ink-3) text-2xs",
        props.className,
      )}
    >
      <CardMetadata
        cardId={card.cardId}
        ticketId={card.ticketId}
        tier={card.tier}
        tierOverride={card.tierOverride}
        placement="top-end"
      />
      <span className="tabular-nums">{ageOf(card.createdAt, props.now)}</span>
    </div>
  );
}
