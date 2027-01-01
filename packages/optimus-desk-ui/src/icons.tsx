import { createElement, lazy, Suspense, useState } from "react";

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
import { deriveDeskProjectMonogram, deskProjectColorClassName } from "./projectIcon.ts";
import type { DeskCardKind, DeskProjectIconSpec, DeskTier } from "./types.ts";

export function DeskWorkingIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M10.1 2.182a10 10 0 0 1 3.8 0" />
      <path d="M13.9 21.818a10 10 0 0 1-3.8 0" />
      <path d="M17.609 3.721a10 10 0 0 1 2.69 2.7" />
      <path d="M2.182 13.9a10 10 0 0 1 0-3.8" />
      <path d="M20.279 17.609a10 10 0 0 1-2.7 2.69" />
      <path d="M21.818 10.1a10 10 0 0 1 0 3.8" />
      <path d="M3.721 6.391a10 10 0 0 1 2.7-2.69" />
      <path d="M6.391 20.279a10 10 0 0 1-2.69-2.7" />
    </svg>
  );
}

export function DeskWaitingIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M10.1 2.18a9.93 9.93 0 0 1 3.8 0" />
      <path d="M17.6 3.71a9.95 9.95 0 0 1 2.69 2.7" />
      <path d="M21.82 10.1a9.93 9.93 0 0 1 0 3.8" />
      <path d="M20.29 17.6a9.95 9.95 0 0 1-2.7 2.69" />
      <path d="M13.9 21.82a9.94 9.94 0 0 1-3.8 0" />
      <path d="M6.4 20.29a9.95 9.95 0 0 1-2.69-2.7" />
      <path d="M2.18 13.9a9.93 9.93 0 0 1 0-3.8" />
      <path d="M3.71 6.4a9.95 9.95 0 0 1 2.7-2.69" />
      <circle cx="12" cy="12" r="1" />
    </svg>
  );
}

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
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <Icon className="size-full" strokeWidth={2} aria-hidden="true" />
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

const LucideProjectIcon = lazy(() =>
  import("./lucideIconByName.ts").then(({ lucideIconByName }) => ({
    default: function LucideProjectIcon(props: {
      readonly name: string;
      readonly className: string;
      readonly fallbackText: string;
      readonly fallbackColor: string;
    }) {
      const Icon = lucideIconByName(props.name);
      if (!Icon) {
        return (
          <MonogramBadge
            text={props.fallbackText}
            color={props.fallbackColor}
            className="size-full"
          />
        );
      }
      return createElement(Icon, { className: props.className });
    },
  })),
);

function MonogramBadge({
  text,
  color,
  className,
}: {
  readonly text: string;
  readonly color: string;
  readonly className?: string | undefined;
}) {
  const single = Array.from(text).length === 1;
  return (
    <span
      aria-hidden="true"
      data-slot="project-monogram"
      className={cn("inline-flex size-4 shrink-0 items-center justify-center", className)}
    >
      <svg
        viewBox="0 0 16 16"
        className={cn(
          "size-full overflow-hidden rounded-[25%] font-mono select-none",
          deskProjectColorClassName(color),
        )}
        style={{ backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
      >
        <text
          x="8"
          y="8.4"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          className="font-mono"
          fontSize="7.75"
          fontWeight="700"
          textLength={single ? 5.5 : 10.8}
          lengthAdjust="spacingAndGlyphs"
          textRendering="geometricPrecision"
        >
          {text}
        </text>
      </svg>
    </span>
  );
}

export function DeskProjectIcon({
  label,
  icon,
  className,
}: {
  readonly label: string;
  readonly icon?: DeskProjectIconSpec | null | undefined;
  readonly className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const fallback = deriveDeskProjectMonogram(label);

  if (icon?.kind === "image" && icon.src !== "" && failedSrc !== icon.src) {
    return (
      <img
        src={icon.src}
        alt=""
        aria-hidden="true"
        className={cn("size-4 shrink-0 rounded-[25%] object-contain", className)}
        onError={() => setFailedSrc(icon.src)}
      />
    );
  }

  if (icon?.kind === "emoji") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center leading-none [container-type:size]",
          className,
        )}
      >
        <span className="text-[length:80cqh] leading-none">{icon.emoji}</span>
      </span>
    );
  }

  if (icon?.kind === "lucide") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center",
          deskProjectColorClassName(icon.color),
          className,
        )}
      >
        <Suspense
          fallback={
            <MonogramBadge text={fallback.text} color={fallback.color} className="size-full" />
          }
        >
          <LucideProjectIcon
            name={icon.name}
            className="size-full"
            fallbackText={fallback.text}
            fallbackColor={fallback.color}
          />
        </Suspense>
      </span>
    );
  }

  const spec = icon?.kind === "monogram" ? icon : fallback;
  return <MonogramBadge text={spec.text} color={spec.color} className={className} />;
}

const OPENAI_LOGO_PATH =
  "M252.794 108.802C289.191 99.0484 326.265 110.305 351.148 135.135C385.113 126.072 422.85 134.862 449.492 161.505C476.136 188.149 484.925 225.888 475.862 259.85V259.854C500.696 284.735 511.95 321.81 502.198 358.207C492.447 394.602 464.161 421.084 430.215 430.217C421.083 464.162 394.603 492.448 358.206 502.199C321.812 511.951 284.734 500.693 259.852 475.864C225.887 484.927 188.15 476.137 161.507 449.495C134.864 422.851 126.073 385.111 135.136 351.149C110.304 326.266 99.0496 289.192 108.801 252.795C118.552 216.4 146.84 189.918 180.784 180.785C189.917 146.841 216.396 118.553 252.794 108.802ZM374.292 407.145C374.292 411.271 372.092 415.086 368.517 417.148L283.723 466.102C302.487 480.585 327.555 486.459 352.217 479.852C386.997 470.532 410.068 439.312 410.555 405.006V317.717C410.555 315.08 409.125 312.621 406.843 311.303L374.292 292.509V407.145ZM251.868 415.897C248.296 417.959 243.893 417.959 240.317 415.897L155.526 366.942C152.366 390.436 159.811 415.08 177.866 433.136H177.863C203.325 458.594 241.896 462.962 271.85 446.232L347.449 402.586C349.735 401.268 351.148 398.8 351.148 396.163V358.579L251.868 415.897ZM368.602 220.628C366.319 219.309 363.474 219.318 361.191 220.637L328.641 239.431L427.921 296.749C431.496 298.811 433.697 302.627 433.697 306.752V404.661C455.622 395.654 473.244 376.881 479.851 352.218C489.169 317.442 473.668 281.85 444.201 264.274L368.602 220.628ZM177.303 206.34C155.377 215.348 137.756 234.122 131.148 258.783C121.832 293.561 137.331 329.153 166.799 346.727L242.398 390.373C244.68 391.692 247.525 391.684 249.807 390.366L282.357 371.572L183.078 314.253C179.504 312.189 177.303 308.375 177.303 304.251V206.34ZM259.849 279.145V331.858L305.5 358.213L351.15 331.858V279.145L305.5 252.789L259.849 279.145ZM327.276 144.9C308.512 130.418 283.445 124.543 258.782 131.15C224.002 140.471 200.931 171.691 200.445 205.995V293.286C200.445 295.923 201.875 298.381 204.158 299.7L236.707 318.493V203.856C236.707 199.731 238.909 195.916 242.483 193.853L327.276 144.9ZM433.137 177.867C407.675 152.407 369.103 148.038 339.149 164.769L263.55 208.415C261.265 209.734 259.852 212.202 259.852 214.838V252.423L359.132 195.105C362.703 193.041 367.108 193.041 370.682 195.105L455.473 244.06C458.635 220.567 451.189 195.922 433.135 177.867H433.137Z";

const CLAUDE_LOGO_PATH =
  "m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z";

type DeskModelVendor = "anthropic" | "openai" | "google" | "deepseek";

export function resolveDeskModelVendor(model: string | undefined): DeskModelVendor | null {
  if (!model) return null;
  const s = model.toLowerCase();
  if (
    s.includes("claude") ||
    s.includes("anthropic") ||
    s.includes("sonnet") ||
    s.includes("opus") ||
    s.includes("haiku")
  ) {
    return "anthropic";
  }
  if (s.includes("gemini") || s.includes("google") || s.includes("antigravity")) {
    return "google";
  }
  if (s.includes("deepseek")) {
    return "deepseek";
  }
  if (s.includes("gpt") || s.includes("codex") || s.includes("openai") || /\bo[134]\b/.test(s)) {
    return "openai";
  }
  return null;
}

export function DeskModelIcon({
  model,
  className,
}: {
  readonly model?: string | undefined;
  readonly className?: string;
}) {
  const vendor = resolveDeskModelVendor(model);
  if (vendor === null) return null;
  const label =
    vendor === "anthropic"
      ? "Claude"
      : vendor === "google"
        ? "Gemini"
        : vendor === "deepseek"
          ? "DeepSeek"
          : "OpenAI";
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center opacity-85",
        className,
      )}
    >
      {vendor === "anthropic" ? (
        <svg viewBox="0 0 256 257" className="size-full fill-[#d97757]" aria-hidden="true">
          <path d={CLAUDE_LOGO_PATH} />
        </svg>
      ) : vendor === "google" ? (
        <svg viewBox="0 0 24 24" className="size-full" aria-hidden="true">
          <path
            fill="#4f8df7"
            d="M12 0c.6 6.3 5.7 11.4 12 12-6.3.6-11.4 5.7-12 12-.6-6.3-5.7-11.4-12-12C6.3 11.4 11.4 6.3 12 0Z"
          />
        </svg>
      ) : vendor === "deepseek" ? (
        <svg viewBox="0 0 24 24" className="size-full" aria-hidden="true">
          <path
            fill="#4d6bfe"
            d="M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588Z"
          />
        </svg>
      ) : (
        <svg
          viewBox="100 100 411 411"
          className="size-full fill-current text-(--desk-ink-2)"
          aria-hidden="true"
        >
          <path fillRule="evenodd" clipRule="evenodd" d={OPENAI_LOGO_PATH} />
        </svg>
      )}
    </span>
  );
}
