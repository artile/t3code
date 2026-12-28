/* oxlint-disable shadcn/no-raw-colors -- an illustration: its paint is the same in both themes */
import type { ReactNode } from "react";

import "./optimusArt.css";

/** The pictures over the message to Optimus. A click on one shows the next. */
export const OPTIMUS_SCENES = ["desk", "truck", "shadow"] as const;
export type OptimusScene = (typeof OPTIMUS_SCENES)[number];

/** What stands on the edge of the message field: y = 382 in every scene. */
const DESK = 382;

function Mirror({ children }: { readonly children: ReactNode }) {
  return (
    <>
      <g>{children}</g>
      <g transform="scale(-1 1)">{children}</g>
    </>
  );
}

/** A flat piece of metal: corner points and a color. */
function Facet(props: { readonly at: string; readonly fill: string; readonly opacity?: number }) {
  return (
    <path d={`M${props.at.replaceAll(" ", "L")}Z`} fill={props.fill} opacity={props.opacity} />
  );
}

function Fade(props: {
  readonly id: string;
  readonly stops: ReadonlyArray<string>;
  readonly across?: boolean;
  readonly slant?: boolean;
}) {
  const { id, stops, across, slant } = props;
  return (
    <linearGradient id={id} x1="0" y1="0" x2={across || slant ? 1 : 0} y2={across ? 0 : 1}>
      {stops.map((color, index) => (
        <stop key={color} offset={index / (stops.length - 1)} stopColor={color} />
      ))}
    </linearGradient>
  );
}

function Blur(props: { readonly id: string; readonly by: number }) {
  return (
    <filter id={props.id} x="-1.5" y="-2" width="4" height="5">
      <feGaussianBlur stdDeviation={props.by} />
    </filter>
  );
}

const range = (count: number) => Array.from({ length: count }, (_, index) => index);

/** The waiting cards as a pile, or a mug when none waits; running work as toy cars. */
function DeskThings(props: { readonly cards: number; readonly work: number }) {
  const pile = Math.min(props.cards, 6);
  const cars = Math.min(props.work, 3);
  return (
    <g>
      {range(cars).map((index) => (
        <g key={index} transform={`translate(${-338 + index * 34} ${DESK})`} data-optimus="car">
          <path d="M0,-6L3,-13L9,-14L13,-20H22L27,-13L31,-12L32,-4H0Z" fill="#ffc83d" />
          <path d="M11,-14L14,-18H21L24,-14Z" fill="#24324f" />
          <circle cx="8" cy="-4" r="4" fill="#24272f" />
          <circle cx="25" cy="-4" r="4" fill="#24272f" />
          <circle cx="1.5" cy="-9" r="2" data-optimus="car-light" fill="#fff6cf" />
        </g>
      ))}
      {pile === 0 ? (
        <g transform={`translate(306 ${DESK})`}>
          <path d="M-15,-30H13V-6Q13,0 7,0H-9Q-15,0 -15,-6Z" fill="#2b57c9" />
          <path d="M-15,-30H-8V0H-9Q-15,0 -15,-6Z" fill="#5c8af6" />
          <path
            d="M13,-24Q24,-24 24,-16Q24,-7 13,-8"
            fill="none"
            stroke="#2b57c9"
            strokeWidth="4.5"
          />
          <path
            d="M-6,-37q-5,-7 0,-13q5,-6 0,-13M5,-37q-5,-7 0,-13q5,-6 0,-13"
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.5"
          />
        </g>
      ) : null}
      {range(pile).map((index) => (
        <g
          key={index}
          transform={`translate(308 ${DESK - 4 - index * 8}) rotate(${[-3, 4, -5, 3, -2, 5][index]})`}
        >
          <rect
            x="-29"
            y="-4"
            width="58"
            height="8"
            rx="2.5"
            fill={index % 2 ? "#d9dfe8" : "#f8fafc"}
            stroke="#8694a8"
          />
          <path
            d="M-22,0H-5"
            stroke={index === pile - 1 ? "#f0503f" : "#a9b4c4"}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </g>
      ))}
    </g>
  );
}

/** Optimus leans on the message field as on a desk. */
function DeskScene() {
  return (
    <>
      <defs>
        <Fade id="optimus-blue" stops={["#5c8af6", "#2b57c9", "#1f41a0"]} />
        <Fade id="optimus-silver" stops={["#f4f7fb", "#a9b4c4"]} />
        <Fade id="optimus-red" stops={["#f0503f", "#b3231f"]} />
        <Fade id="optimus-glass" stops={["#a5ecff", "#3f9fd6", "#1c5d96"]} slant />
        <Fade id="optimus-pipe" stops={["#6e7b8f", "#f4f7fb", "#7f8ca0"]} across />
        <radialGradient id="optimus-aura">
          <stop stopColor="#4f7dff" stopOpacity="0.34" />
          <stop offset="1" stopColor="#4f7dff" stopOpacity="0" />
        </radialGradient>
        <Blur id="optimus-blur" by={7} />
        <clipPath id="optimus-desk">
          <path d={`M-370,-40H370V${DESK}H-370Z`} />
        </clipPath>
      </defs>
      <ellipse data-optimus="aura" cy="200" rx="320" ry="200" fill="url(#optimus-aura)" />
      <g clipPath="url(#optimus-desk)">
        <g data-optimus="smoke" fill="var(--muted-foreground)">
          <Mirror>
            <circle cx="186" cy="92" r="9" />
            <circle cx="193" cy="70" r="13" />
            <circle cx="184" cy="44" r="17" />
          </Mirror>
        </g>
        <Mirror>
          <rect x="176" y="112" width="22" height="160" rx="4" fill="url(#optimus-pipe)" />
          <path
            d="M176,124H198M180,150H194M180,160H194M180,170H194M180,180H194"
            stroke="#3d4757"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <Facet at="0,214 24,214 32,262 0,266" fill="#2a3240" />
          <Facet at="24,214 34,226 42,262 32,262" fill="#1b212c" />
          <Facet at="142,268 206,250 246,272 258,326 246,400 150,400" fill="url(#optimus-red)" />
          <Facet at="206,250 246,272 258,326 246,400 232,400 238,326 226,284" fill="#8a1a1a" />
          <Facet at="142,268 206,250 226,284 158,298" fill="#ff7a66" />
          <Facet at="0,266 34,250 112,250 152,270 160,310 150,400 0,400" fill="url(#optimus-red)" />
          <Facet at="34,250 112,250 152,270 146,276 108,262 34,262 0,277 0,266" fill="#ff8a76" />
          <Facet at="10,284 118,284 110,350 10,350" fill="#3d0d10" />
          <Facet at="15,289 112,289 105,345 15,345" fill="url(#optimus-glass)" />
          <Facet at="15,289 58,289 26,345 15,345" fill="#fff" opacity={0.28} />
          <Facet at="70,289 82,289 50,345 38,345" fill="#fff" opacity={0.2} />
          <Facet at="0,358 100,358 94,400 0,400" fill="#d9dfe8" />
          <path d="M0,368H96M0,378H94" stroke="#6e7b8f" strokeWidth="4" />
        </Mirror>
        <path d="M-5,284H5V352H-5Z" fill="#e9edf4" />
        <g transform="scale(-1 1)">
          <Forearm />
        </g>
        <g data-optimus="hand-down">
          <Forearm />
        </g>
        <g data-optimus="head">
          <Mirror>
            <Facet at="78,158 78,66 85,34 93,30 98,66 98,158" fill="#1b3788" />
            <Facet at="85,34 93,30 98,66 98,158 90,158 90,66" fill="#5684f0" />
            <Facet
              at="0,50 26,50 56,70 72,106 76,172 62,204 44,190 44,132 0,116"
              fill="url(#optimus-blue)"
            />
            <Facet at="56,70 72,106 76,172 62,204 58,190 60,120 44,84" fill="#1b3788" />
            <Facet at="26,50 56,70 44,84 20,62" fill="#7da2ff" />
            <Facet at="0,118 40,130 48,146 46,196 32,222 0,230" fill="#3d4757" />
            <Facet at="0,38 13,48 17,96 9,124 0,130" fill="#e9edf4" />
            <Facet at="9,124 17,96 40,120 50,138 44,146 14,144" fill="#c3ccd9" />
            <Facet at="0,170 9,166 14,174 40,168 44,192 31,219 0,228" fill="url(#optimus-silver)" />
            <Facet at="14,174 40,168 44,192 31,219 27,216 36,192 33,178" fill="#8694a8" />
            <path
              d="M0,190H30M0,201H27M0,212H22"
              stroke="#6e7b8f"
              strokeWidth="2.4"
              strokeLinecap="round"
            />
            <circle cx="87" cy="158" r="21" fill="#12235a" />
            <circle cx="87" cy="158" r="15" fill="#a9b4c4" />
            <circle cx="87" cy="158" r="7" fill="#3d4757" />
          </Mirror>
          <path d="M0,38V130M0,170V228" stroke="#8694a8" strokeWidth="1.6" />
          <g data-optimus="eyes" style={{ transformOrigin: "0 156px" }}>
            <Mirror>
              <path
                data-optimus="glow"
                d="M13,150L42,149L39,162L17,164Z"
                fill="#4fd8ff"
                filter="url(#optimus-blur)"
              />
              <path d="M13,150L42,149L39,162L17,164Z" fill="#8beeff" />
              <path d="M18,153L38,152L36,158L20,160Z" fill="#fff" />
            </Mirror>
          </g>
          <g data-optimus="smile" fill="none" stroke="#8beeff" strokeWidth="6">
            <Mirror>
              <path d="M14,163Q27,143 41,161" strokeLinecap="round" />
            </Mirror>
          </g>
        </g>
      </g>
      <g transform="scale(-1 1)">
        <Fingers />
      </g>
      <g data-optimus="hand-down">
        <Fingers />
      </g>
      <g data-optimus="hand-up">
        <Facet at={`196,${DESK} 192,330 238,330 236,${DESK}`} fill="#1f41a0" />
        <Facet at="192,330 238,330 238,342 192,342" fill="#5c8af6" />
        <path d="M200,298L206,262Q209,250 218,253Q227,256 224,268L219,292Z" fill="#5c8af6" />
        <rect x="190" y="286" width="50" height="46" rx="10" fill="url(#optimus-blue)" />
        <path
          d="M212,297H238M212,308H239M212,319H238"
          stroke="#12235a"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </g>
    </>
  );
}

function Forearm() {
  return (
    <>
      <Facet at="186,336 246,330 262,400 178,400" fill="#1f41a0" />
      <Facet at="186,336 246,330 248,342 185,350" fill="#5c8af6" />
    </>
  );
}

/** They hang over the edge of the field. */
function Fingers() {
  return range(4).map((index) => {
    const y = DESK - 8 - (index === 1 || index === 2 ? 4 : 0);
    return (
      <g key={index}>
        <rect
          x={184 + index * 18}
          y={y}
          width="16.5"
          height="32"
          rx="6"
          fill="url(#optimus-blue)"
        />
        <rect x={186 + index * 18} y={y + 3} width="12.5" height="11" rx="3" fill="#8fb0ff" />
      </g>
    );
  });
}

/** His other shape comes down the night road, and its lights fall on the message. */
function TruckScene() {
  return (
    <>
      <defs>
        <Fade id="optimus-sky" stops={["#141b4d", "#6b2f7d", "#ff8a5c"]} />
        <Fade id="optimus-sun" stops={["#ffe08a", "#ff6a4d"]} />
        <Fade id="optimus-red" stops={["#ff5b48", "#a81d1c"]} />
        <Fade id="optimus-glass" stops={["#243a6b", "#0c1430"]} slant />
        <Fade id="optimus-pipe" stops={["#6e7b8f", "#f4f7fb", "#7f8ca0"]} across />
        <linearGradient id="optimus-beam" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fff3c4" stopOpacity="0.75" />
          <stop offset="1" stopColor="#fff3c4" stopOpacity="0" />
        </linearGradient>
        <Blur id="optimus-blur" by={8} />
        <clipPath id="optimus-disc">
          <path d={`M-207.3,${DESK}A220,220 0 1 1 207.3,${DESK}Z`} />
        </clipPath>
      </defs>
      <g clipPath="url(#optimus-disc)">
        <rect x="-230" y="60" width="460" height="330" fill="url(#optimus-sky)" />
        <g fill="#fff" opacity="0.8">
          <circle cx="-104" cy="142" r="1.6" />
          <circle cx="-52" cy="106" r="1.2" />
          <circle cx="80" cy="112" r="1.8" />
          <circle cx="136" cy="156" r="1.3" />
          <circle cx="-148" cy="182" r="1.3" />
          <circle cx="24" cy="92" r="1.1" />
        </g>
        <circle cy="232" r="118" fill="url(#optimus-sun)" />
        <path
          d="M-230,262L-160,206L-118,238L-66,196L-30,242L40,220L96,186L148,232L230,196V400H-230Z"
          fill="#2c1a4f"
        />
        <path d="M-230,276H230V400H-230Z" fill="#170f30" />
        <path d="M-36,276H36L190,400H-190Z" fill="#2a1f48" />
      </g>
      <g data-optimus="truck">
        <Mirror>
          <rect x="96" y="92" width="15" height="196" rx="4" fill="url(#optimus-pipe)" />
          <Facet at="0,120 62,120 78,132 88,214 88,300 0,300" fill="url(#optimus-red)" />
          <Facet at="62,120 78,132 88,214 88,300 80,300 78,214 68,134" fill="#7e1616" />
          <Facet at="8,140 58,140 68,204 8,204" fill="url(#optimus-glass)" />
          <Facet at="88,206 104,206 104,236 88,240" fill="#c3ccd9" />
          <Facet at="0,216 92,216 104,232 108,330 0,330" fill="url(#optimus-red)" />
          <Facet at="0,216 92,216 104,232 0,232" fill="#ff8a76" />
          <Facet at="0,240 44,240 40,322 0,322" fill="#e9edf4" />
          <path
            d="M6,248V316M14,248V316M22,248V316M30,248V316"
            stroke="#6e7b8f"
            strokeWidth="3.4"
          />
          <Facet at="74,350 116,350 116,382 74,382" fill="#11131a" />
          <Facet at="0,324 118,324 122,354 0,354" fill="#d9dfe8" />
          <path d="M0,339H120" stroke="#8694a8" strokeWidth="3" />
          <g data-optimus="lamps">
            <path d="M58,292H106L200,424H14Z" fill="url(#optimus-beam)" />
            <circle cx="78" cy="276" r="26" fill="#ffe9a3" filter="url(#optimus-blur)" />
          </g>
          <circle cx="78" cy="276" r="18" fill="#3d4757" />
          <circle cx="78" cy="276" r="14" fill="#fffbe6" />
          <circle cx="22" cy="113" r="4" fill="#ffd36a" />
          <circle cx="46" cy="115" r="4" fill="#ffd36a" />
        </Mirror>
        <g data-optimus="eyes" style={{ transformOrigin: "0 172px" }}>
          <Mirror>
            <path d="M20,166L52,163L50,177L24,179Z" fill="#8beeff" />
          </Mirror>
        </g>
      </g>
    </>
  );
}

const SHADOW_EDGES =
  "M0,12L26,34L34,140L82,206L102,248M0,40H52L112,82L146,160L152,400M150,400V120L163,34L176,22L188,120V400M18,292L30,308L84,296L92,350";

/** Only his eyes and the edges of his face show; the field hides his mouth. */
function ShadowScene() {
  return (
    <>
      <defs>
        <Fade id="optimus-body" stops={["#1a2342", "#090c18"]} />
        <Fade id="optimus-mask" stops={["#3a4668", "#141a2e"]} />
        <Blur id="optimus-blur" by={14} />
        <clipPath id="optimus-desk">
          <path d={`M-370,-40H370V${DESK}H-370Z`} />
        </clipPath>
      </defs>
      <g clipPath="url(#optimus-desk)">
        <g data-optimus="head">
          <Mirror>
            <Facet at="150,420 150,120 163,34 176,22 188,120 188,420" fill="url(#optimus-body)" />
            <Facet at="0,40 52,40 112,82 146,160 152,420 0,420" fill="url(#optimus-body)" />
            <Facet at="0,196 84,222 98,254 92,420 0,420" fill="#05070f" />
            <Facet at="0,12 26,34 34,140 18,206 0,216" fill="url(#optimus-mask)" />
            <Facet at="18,206 34,140 82,206 102,248 90,258 28,252" fill="#26304f" />
            <Facet at="0,300 18,292 30,308 84,296 92,350 80,420 0,420" fill="url(#optimus-mask)" />
            <path d="M0,342H62M0,366H58" stroke="#05070f" strokeWidth="6" strokeLinecap="round" />
          </Mirror>
          <g fill="none" strokeWidth="3" strokeLinejoin="round">
            <path d={SHADOW_EDGES} stroke="#ff5a4c" />
            <path d={SHADOW_EDGES} stroke="#6d95ff" transform="scale(-1 1)" />
          </g>
          <g data-optimus="eyes" style={{ transformOrigin: "0 273px" }}>
            <Mirror>
              <path
                data-optimus="glow"
                d="M26,264L86,258L80,284L34,290Z"
                fill="#35d0ff"
                filter="url(#optimus-blur)"
              />
              <path d="M26,264L86,258L80,284L34,290Z" fill="#7feaff" />
              <path d="M36,269L78,264L74,278L41,282Z" fill="#fff" />
            </Mirror>
          </g>
        </g>
      </g>
    </>
  );
}

const SCENES = { desk: DeskScene, truck: TruckScene, shadow: ShadowScene };

/**
 * Fork: the picture over the message to Optimus. It hangs a little over the field below it; the
 * CSS moves it by the `data-mood` of the parent and by the focus inside that parent.
 */
export function OptimusArt(props: {
  readonly scene: OptimusScene;
  readonly cards: number;
  readonly work: number;
}) {
  const Scene = SCENES[props.scene];
  return (
    <svg viewBox="-370 0 740 424" aria-hidden="true" data-optimus="art">
      <Scene />
      <DeskThings cards={props.cards} work={props.work} />
      <path data-optimus="hit" d={`M-370,0H370V${DESK - 14}H-370Z`} fill="none" />
    </svg>
  );
}
