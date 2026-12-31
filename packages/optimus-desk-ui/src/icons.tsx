import {
  BoxIcon,
  BriefcaseIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  type DeskIconComponent,
  LaptopIcon,
  MonitorIcon,
  ScaleIcon,
  ServerIcon,
  ShieldAlertIcon,
  SirenIcon,
  TriangleAlertIcon,
  UserIcon,
  WrenchIcon,
} from "./hugeicons.tsx";

import { cn } from "./cn.ts";
import { DeskPill, type DeskTone } from "./primitives.tsx";
import type { DeskCardKind, DeskTier } from "./types.ts";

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
  readonly tone: DeskTone;
  readonly Icon: DeskIconComponent;
}

export const DESK_KIND: Readonly<Record<DeskCardKind, DeskKindSpec>> = {
  urgent: {
    label: "Терміново",
    className: "text-(--desk-danger)",
    tone: "urgent",
    Icon: SirenIcon,
  },
  blocker: {
    label: "Блокер руху",
    className: "text-(--desk-danger)",
    tone: "blocker",
    Icon: ShieldAlertIcon,
  },
  decision: {
    label: "Рішення",
    className: "text-(--desk-ask)",
    tone: "decision",
    Icon: ScaleIcon,
  },
  alert: {
    label: "Увага",
    className: "text-(--desk-warn)",
    tone: "alert",
    Icon: TriangleAlertIcon,
  },
  result: {
    label: "Результат",
    className: "text-(--desk-ok)",
    tone: "result",
    Icon: CircleCheckIcon,
  },
  current: {
    label: "Цей тред",
    className: "text-(--desk-ink-3)",
    tone: "current",
    Icon: CircleDotIcon,
  },
};

export const NOT_SENT: DeskKindSpec = {
  label: "Не надіслано",
  className: "text-(--desk-danger)",
  tone: "blocker",
  Icon: CircleAlertIcon,
};

export function DeskBadge({
  label,
  className,
  Icon,
}: {
  readonly label: string;
  readonly className: string;
  readonly Icon: DeskIconComponent;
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
    <DeskPill tone={spec.tone} className={className}>
      {spec.label}
    </DeskPill>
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

const DESK_TIER_SPEC: Readonly<
  Record<DeskTier, { readonly label: string; readonly Icon: DeskIconComponent }>
> = {
  client: { label: "Клієнт", Icon: BriefcaseIcon },
  product: { label: "Продукт", Icon: BoxIcon },
  internal: { label: "Внутр.", Icon: WrenchIcon },
  personal: { label: "Особ.", Icon: UserIcon },
};

export function deskTierLabel(tier: DeskTier): string {
  return DESK_TIER_SPEC[tier].label;
}

export function DeskTierIcon({
  tier,
  className,
  decorative = false,
}: {
  readonly tier: DeskTier;
  readonly className?: string;
  readonly decorative?: boolean;
}) {
  const { label, Icon } = DESK_TIER_SPEC[tier];
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className={cn("inline-flex shrink-0 items-center justify-center", className)}
    >
      <Icon className="size-full" strokeWidth={2} aria-hidden="true" />
    </span>
  );
}

const PROJECT_ACCENTS = [
  "text-(--desk-info)",
  "text-(--desk-ok)",
  "text-(--desk-ask)",
  "text-(--desk-warn)",
  "text-(--desk-danger)",
  "text-(--desk-ink-2)",
] as const;

function projectMonogramOf(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "?";
  const words = trimmed.split(/[\s/_-]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${Array.from(words[0]!)[0] ?? ""}${Array.from(words[1]!)[0] ?? ""}`.toUpperCase();
  }
  const caps = Array.from(trimmed).filter((ch) => ch >= "A" && ch <= "Z");
  if (caps.length >= 2) return `${caps[0]}${caps[1]}`;
  return Array.from(trimmed).slice(0, 2).join("").toUpperCase();
}

function projectAccentOf(label: string): string {
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  return PROJECT_ACCENTS[hash % PROJECT_ACCENTS.length]!;
}

export function DeskProjectIcon({
  label,
  className,
}: {
  readonly label: string;
  readonly className?: string;
}) {
  const text = projectMonogramOf(label);
  const single = Array.from(text).length === 1;
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] font-mono select-none",
          projectAccentOf(label),
        )}
        style={{ backgroundColor: "color-mix(in oklab, currentColor 14%, transparent)" }}
      >
        <text
          x="8"
          y="10.8"
          textAnchor="middle"
          fill="currentColor"
          className="font-mono"
          fontSize="8.25"
          fontWeight="700"
          textLength={single ? 6 : 12}
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}
