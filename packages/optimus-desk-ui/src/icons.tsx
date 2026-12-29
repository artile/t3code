import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  LaptopIcon,
  type LucideIcon,
  MonitorIcon,
  ScaleIcon,
  ServerIcon,
  ShieldAlertIcon,
  SirenIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { cn } from "./cn.ts";
import type { DeskCardKind } from "./types.ts";

export function OptimusHeadIcon({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true" className={className}>
      <path
        fillRule="evenodd"
        d="M20 10.5Q50 0.5 80 10.5L76.5 19.5L50 30.5L23.5 19.5ZM39 14.5Q50 11 61 14.5L50 21.5Z"
      />
      <path
        fillRule="evenodd"
        d="M6 8L17 8L20.5 21.5L38.5 29L41.5 46.5L22.5 46.5L11.5 37ZM14.5 22L33.5 30L34.3 33.5L15.3 25.5ZM16.3 29.5L35.2 37.5L35.8 41L17.2 33Z"
      />
      <path
        fillRule="evenodd"
        d="M94 8L83 8L79.5 21.5L61.5 29L58.5 46.5L77.5 46.5L88.5 37ZM85.5 22L66.5 30L65.7 33.5L84.7 25.5ZM83.7 29.5L64.8 37.5L64.2 41L82.8 33Z"
      />
      <path d="M42 30.5L50 34.5L58 30.5L55.2 46.5L54.6 73L45.4 73L44.8 46.5Z" />
      <path d="M12 41.5L19 47L20.5 54.5L31 61L31 89.5L14.5 82.5Z" />
      <path d="M88 41.5L81 47L79.5 54.5L69 61L69 89.5L85.5 82.5Z" />
      <path d="M33.5 60.5L42.5 54L42.5 75.5L57.5 75.5L57.5 54L66.5 60.5L66.5 90.5L60.5 93.2L58 80L42 80L39.5 93.2L33.5 90.5Z" />
      <path d="M43.8 83L56.2 83L58.2 95L41.8 95Z" />
    </svg>
  );
}

export interface DeskKindSpec {
  readonly label: string;
  readonly className: string;
  readonly pillClassName: string;
  readonly Icon: LucideIcon;
}

export const DESK_KIND: Readonly<Record<DeskCardKind, DeskKindSpec>> = {
  urgent: {
    label: "Терміново",
    className: "text-destructive-foreground",
    pillClassName: "bg-destructive/15 text-destructive-foreground",
    Icon: SirenIcon,
  },
  blocker: {
    label: "Блокер руху",
    className: "text-warning-foreground",
    pillClassName: "bg-warning/15 text-warning-foreground",
    Icon: ShieldAlertIcon,
  },
  decision: {
    label: "Рішення",
    className: "text-info-foreground",
    pillClassName: "bg-info/15 text-info-foreground",
    Icon: ScaleIcon,
  },
  alert: {
    label: "Увага",
    className: "text-warning-foreground",
    pillClassName: "bg-warning/15 text-warning-foreground",
    Icon: TriangleAlertIcon,
  },
  result: {
    label: "Результат",
    className: "text-success-foreground",
    pillClassName: "bg-success/15 text-success-foreground",
    Icon: CircleCheckIcon,
  },
  current: {
    label: "Цей тред",
    className: "text-muted-foreground",
    pillClassName: "bg-muted text-muted-foreground",
    Icon: CircleDotIcon,
  },
};

export const NOT_SENT: DeskKindSpec = {
  label: "Не надіслано",
  className: "text-destructive-foreground",
  pillClassName: "bg-destructive/15 text-destructive-foreground",
  Icon: CircleAlertIcon,
};

export function DeskBadge({
  label,
  className,
  Icon,
}: {
  readonly label: string;
  readonly className: string;
  readonly Icon: LucideIcon;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
    >
      <Icon className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
    </span>
  );
}

export function DeskKindPill({
  spec,
  className,
}: {
  readonly spec: DeskKindSpec;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-medium text-2xs",
        spec.pillClassName,
        className,
      )}
    >
      {spec.label}
    </span>
  );
}

export function DeskEnvIcon({
  label,
  className,
}: {
  readonly label: string;
  readonly className?: string;
}) {
  const name = label.toLowerCase();
  const glyph = name.includes("mac") ? (
    <LaptopIcon className="size-full" aria-hidden="true" />
  ) : name.includes("cosmobox") || name.includes("server") || name.includes("linux") ? (
    <ServerIcon className="size-full" aria-hidden="true" />
  ) : (
    <MonitorIcon className="size-full" aria-hidden="true" />
  );
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("inline-flex shrink-0 items-center", className)}
    >
      {glyph}
    </span>
  );
}
