import { memo, type AnimationEventHandler, type CSSProperties } from "react";

type TornadoSurface = "land" | "sea";
type StreakTone = "bright" | "warm" | "shadow";
type Streak = { sweep: number; duration: number; delay: number; tone: StreakTone; opacity: number; width: number; path: string };

export const COMPOSITED_TORNADO_VIEWBOX_LEFT = -70;
export const COMPOSITED_TORNADO_VIEWBOX_TOP = -84;
export const COMPOSITED_TORNADO_VIEWBOX_WIDTH = 140;
export const COMPOSITED_TORNADO_VIEWBOX_HEIGHT = 132;

const FUNNEL_PATH =
  "M-15 -40C-16.12 -38.25 -14.73 -34.67 -14.2 -32C-13.67 -29.33 -12.87 -26.67 -11.8 -24C-10.73 -21.33 -9.37 -18.67 -7.8 -16C-6.23 -13.33 -4.47 -10.67 -2.4 -8C-0.33 -5.33 2.7 -2.67 4.6 0C6.5 2.67 7.87 5.33 9 8C10.13 10.67 11 13.5 11.4 16C11.8 18.5 11.77 21 11.4 23C11.03 25 9.09 26.63 9.2 28C9.31 29.37 10.43 30.67 12.08 31.2C13.73 31.73 17.47 31.73 19.12 31.2C20.77 30.67 21.75 29.37 22 28C22.25 26.63 20.97 25 20.6 23C20.23 21 20 18.5 19.8 16C19.6 13.5 19.47 10.67 19.4 8C19.33 5.33 19.7 2.67 19.4 0C19.1 -2.67 18.07 -5.33 17.6 -8C17.13 -10.67 16.97 -13.33 16.6 -16C16.23 -18.67 15.67 -21.33 15.4 -24C15.13 -26.67 15.07 -29.33 15 -32C14.93 -34.67 16.25 -38.25 15 -40C13.75 -41.75 11.25 -42.08 7.5 -42.5C3.75 -42.92 -3.75 -42.92 -7.5 -42.5C-11.25 -42.08 -13.88 -41.75 -15 -40Z";

const CAP_PATH =
  "M-31 -45C-29.33 -42.92 -25.5 -39.92 -22 -38.5C-18.5 -37.08 -14 -36.75 -10 -36.5C-6 -36.25 -2 -37 2 -37C6 -37 10.17 -36.17 14 -36.5C17.83 -36.83 22 -37.42 25 -39C28 -40.58 30.67 -43.83 32 -46C33.33 -48.17 34 -50.17 33 -52C32 -53.83 28.67 -56.25 26 -57C23.33 -57.75 19.83 -55.83 17 -56.5C14.17 -57.17 12 -60.42 9 -61C6 -61.58 2.17 -60.58 -1 -60C-4.17 -59.42 -7 -57.67 -10 -57.5C-13 -57.33 -16.17 -59.42 -19 -59C-21.83 -58.58 -24.83 -56.33 -27 -55C-29.17 -53.67 -31.33 -52.67 -32 -51C-32.67 -49.33 -32.67 -47.08 -31 -45Z";

const STREAKS: readonly Streak[] = [
  { sweep: 10.4, duration: 1.24, delay: -0.14, tone: "bright", opacity: 0.86, width: 2.05, path: "M-8.6 -27.4 Q3.4 -24.8 15.8 -31.4" },
  { sweep: 12.2, duration: 1.48, delay: -0.68, tone: "shadow", opacity: 0.34, width: 2.25, path: "M-12.4 -21.2 Q1.8 -19.2 16.4 -26.8" },
  { sweep: 11.4, duration: 1.32, delay: -0.39, tone: "warm", opacity: 0.86, width: 2.0, path: "M-11.2 -19.6 Q2.2 -18.2 16.8 -24.6" },
  { sweep: 13.8, duration: 1.66, delay: -1.04, tone: "bright", opacity: 0.88, width: 2.1, path: "M-6.4 -14.8 Q6.4 -12.1 19.6 -21.4" },
  { sweep: 10.6, duration: 1.78, delay: -1.32, tone: "shadow", opacity: 0.34, width: 2.2, path: "M-5.2 -9.4 Q5.6 -8.4 16.4 -17.6" },
  { sweep: 9.6, duration: 1.44, delay: -0.82, tone: "warm", opacity: 0.84, width: 1.85, path: "M-4.6 -6.8 Q7.2 -5.8 19.4 -14.2" },
  { sweep: 8.4, duration: 1.54, delay: -1.18, tone: "bright", opacity: 0.82, width: 2.05, path: "M-2.2 -2.4 Q6.8 -1.8 15.8 -9.4" },
  { sweep: 7.8, duration: 1.72, delay: -0.36, tone: "shadow", opacity: 0.38, width: 2.3, path: "M1.2 1.4 Q9.4 0.4 18.2 -6.4" },
  { sweep: 7.4, duration: 1.38, delay: -0.94, tone: "bright", opacity: 0.8, width: 1.9, path: "M4.6 3.8 Q11.8 2.2 19.6 -3.8" },
  { sweep: 6.8, duration: 1.56, delay: -1.48, tone: "shadow", opacity: 0.38, width: 2.1, path: "M7.8 9.2 Q14.2 7.2 20.6 -0.2" },
  { sweep: 5.4, duration: 1.34, delay: -0.56, tone: "warm", opacity: 0.92, width: 1.95, path: "M9.4 13.4 Q14.6 11.8 19.8 6.4" },
  { sweep: 4.4, duration: 1.68, delay: -1.08, tone: "bright", opacity: 0.88, width: 2.05, path: "M10.2 18.8 Q15.2 17.6 20.4 11.8" },
  { sweep: 4.2, duration: 1.46, delay: -0.74, tone: "shadow", opacity: 0.36, width: 2.2, path: "M10.8 23.4 Q15.0 20.6 19.4 14.8" },
  { sweep: 4.4, duration: 1.26, delay: -0.22, tone: "warm", opacity: 0.86, width: 1.95, path: "M10.8 29.8 Q15.4 26.8 20.2 19.8" },
];

const LAND_ORBIT_SPECKS = [
  { angle: 0, radius: 1.6, fill: "#d9c9a8" },
  { angle: 62, radius: 1.1, fill: "#fff6dd" },
  { angle: 128, radius: 2, fill: "#c9b893" },
  { angle: 196, radius: 1.2, fill: "#a9bcc7" },
  { angle: 258, radius: 1.4, fill: "#e3d6b8" },
  { angle: 318, radius: 1, fill: "#fff6dd" },
];

const SEA_ORBIT_SPECKS = [
  { angle: 0, radius: 1.7, fill: "#eef8fb" },
  { angle: 62, radius: 1.2, fill: "#ffffff" },
  { angle: 128, radius: 2.0, fill: "#9bc9dc" },
  { angle: 196, radius: 1.3, fill: "#7db4cc" },
  { angle: 258, radius: 1.5, fill: "#d6eef6" },
  { angle: 318, radius: 1.1, fill: "#ffffff" },
];

const CAP_HIGHLIGHTS = [
  { x: 8, y: -56, rx: 5.5, ry: 2.6, opacity: 0.42 },
  { x: -2, y: -55, rx: 7.5, ry: 3.2, opacity: 0.38 },
  { x: -20, y: -54, rx: 5.5, ry: 2.6, opacity: 0.34 },
  { x: -11, y: -52.5, rx: 7.5, ry: 3.2, opacity: 0.3 },
  { x: 25, y: -52, rx: 5.5, ry: 2.6, opacity: 0.26 },
];

function streakColor(tone: StreakTone, surface: TornadoSurface) {
  if (tone === "bright") return "#ffffff";
  if (tone === "warm") return surface === "sea" ? "#e4f7ff" : "#fff6dd";
  return surface === "sea" ? "#416e84" : "#5c7787";
}

function TornadoGroundDefinitions({ idPrefix }: { idPrefix: string }) {
  return (
    <>
      <radialGradient id={`${idPrefix}-dust`}>
        <stop offset="0" stopColor="#f1e9d6" stopOpacity="0.95" />
        <stop offset="0.5" stopColor="#d9c9a8" stopOpacity="0.72" />
        <stop offset="1" stopColor="#d9c9a8" stopOpacity="0" />
      </radialGradient>
      <radialGradient id={`${idPrefix}-spray`}>
        <stop offset="0" stopColor="#f4fcff" stopOpacity="0.95" />
        <stop offset="0.52" stopColor="#a6d2e4" stopOpacity="0.74" />
        <stop offset="1" stopColor="#7bb4cb" stopOpacity="0" />
      </radialGradient>
    </>
  );
}

function TornadoFunnelDefinitions({ idPrefix }: { idPrefix: string }) {
  return (
    <>
      <linearGradient id={`${idPrefix}-funnel`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#95acb9" stopOpacity="0.96" />
        <stop offset="0.42" stopColor="#95acb9" stopOpacity="0.92" />
        <stop offset="0.66" stopColor="#c6d7e0" stopOpacity="0.76" />
        <stop offset="0.86" stopColor="#c6d7e0" stopOpacity="0.54" />
        <stop offset="1" stopColor="#c6d7e0" stopOpacity="0.54" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-funnel-shade`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#6d8797" stopOpacity="0.56" />
        <stop offset="0.6" stopColor="#6d8797" stopOpacity="0.32" />
        <stop offset="1" stopColor="#6d8797" stopOpacity="0.128" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-funnel-light`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#ffffff" stopOpacity="0.3" />
        <stop offset="0.6" stopColor="#ffffff" stopOpacity="0.14" />
        <stop offset="1" stopColor="#ffffff" stopOpacity="0.07" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-outline`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#fff6dd" stopOpacity="0.9" />
        <stop offset="0.6" stopColor="#fff6dd" stopOpacity="0.5" />
        <stop offset="1" stopColor="#fff6dd" stopOpacity="0.12" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-sea-funnel`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#6f9fb5" stopOpacity="0.95" />
        <stop offset="0.42" stopColor="#7eb0c6" stopOpacity="0.9" />
        <stop offset="0.68" stopColor="#b0d6e6" stopOpacity="0.76" />
        <stop offset="0.88" stopColor="#d2ebf5" stopOpacity="0.58" />
        <stop offset="1" stopColor="#d2ebf5" stopOpacity="0.54" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-sea-funnel-shade`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#3e6f85" stopOpacity="0.56" />
        <stop offset="0.6" stopColor="#3e6f85" stopOpacity="0.32" />
        <stop offset="1" stopColor="#3e6f85" stopOpacity="0.14" />
      </linearGradient>
      <linearGradient id={`${idPrefix}-sea-outline`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#e8f9ff" stopOpacity="0.92" />
        <stop offset="0.6" stopColor="#e8f9ff" stopOpacity="0.55" />
        <stop offset="1" stopColor="#e8f9ff" stopOpacity="0.16" />
      </linearGradient>
      <clipPath id={`${idPrefix}-funnel-clip`}><path d={FUNNEL_PATH} /></clipPath>
    </>
  );
}

function TornadoCapDefinitions({ idPrefix }: { idPrefix: string }) {
  return (
    <>
      <radialGradient id={`${idPrefix}-cap`} gradientUnits="userSpaceOnUse" cx="-13.5" cy="-67" r="58">
        <stop offset="0" stopColor="#f6fafb" />
        <stop offset="0.4" stopColor="#e3ecf1" />
        <stop offset="0.74" stopColor="#c6d7e0" />
        <stop offset="1" stopColor="#95acb9" />
      </radialGradient>
      <linearGradient id={`${idPrefix}-cap-shade`} gradientUnits="userSpaceOnUse" x1="0" y1="-51" x2="0" y2="-37">
        <stop offset="0" stopColor="#6d8797" stopOpacity="0" />
        <stop offset="1" stopColor="#6d8797" stopOpacity="0.5" />
      </linearGradient>
      <radialGradient id={`${idPrefix}-sea-cap`} gradientUnits="userSpaceOnUse" cx="-13.5" cy="-67" r="58">
        <stop offset="0" stopColor="#f5fbfd" />
        <stop offset="0.4" stopColor="#d9edf4" />
        <stop offset="0.74" stopColor="#a7ccdc" />
        <stop offset="1" stopColor="#74a0b5" />
      </radialGradient>
      <clipPath id={`${idPrefix}-cap-clip`}><path d={CAP_PATH} /></clipPath>
    </>
  );
}

export const TornadoTokenDefinitions = memo(function TornadoTokenDefinitions({ idPrefix }: { idPrefix: string }) {
  return (
    <>
      <TornadoGroundDefinitions idPrefix={idPrefix} />
      <TornadoFunnelDefinitions idPrefix={idPrefix} />
      <TornadoCapDefinitions idPrefix={idPrefix} />
    </>
  );
});

export const TornadoToken = memo(function TornadoToken({
  idPrefix,
  surface = "land",
  leanAngle = 0,
  leanDuration,
  leaning = false,
  active = false,
  entering = false,
  mirrored = false,
}: {
  idPrefix: string;
  surface?: TornadoSurface;
  leanAngle?: number;
  leanDuration?: number;
  leaning?: boolean;
  active?: boolean;
  entering?: boolean;
  mirrored?: boolean;
}) {
  const isSea = surface === "sea";
  const baseFill = `url(#${idPrefix}-${isSea ? "spray" : "dust"})`;
  const funnelFill = `url(#${idPrefix}-${isSea ? "sea-funnel" : "funnel"})`;
  const funnelShadeFill = `url(#${idPrefix}-${isSea ? "sea-funnel-shade" : "funnel-shade"})`;
  const capFill = `url(#${idPrefix}-${isSea ? "sea-cap" : "cap"})`;
  const outlineStroke = `url(#${idPrefix}-${isSea ? "sea-outline" : "outline"})`;
  const capOutline = isSea ? "#e8f9ff" : "#fff6dd";
  const haloFill = isSea ? "#a7d2e4" : "#c6d7e0";
  const wispStroke = isSea ? "#dff4fc" : "#e8f1f5";
  const orbitSpecks = isSea ? SEA_ORBIT_SPECKS : LAND_ORBIT_SPECKS;
  const speedScale = active ? 0.54 : 1;
  const orbitDuration = active ? "1.18s" : "2.8s";
  const tokenClassName = [
    "board-tornado-token",
    active ? "board-tornado-token-active" : "",
    entering ? "board-tornado-token-entering" : "",
  ].filter(Boolean).join(" ");

  return (
    <g
      className={tokenClassName}
      data-tornado-surface={surface}
      data-tornado-intensity={active ? "active" : "calm"}
      data-tornado-mirrored={mirrored ? "true" : "false"}
    >
      <g transform={mirrored ? "scale(-1 1)" : undefined}>
        <g className="board-tornado-ground">
        <ellipse
          className="board-tornado-shadow"
          cx="17.1"
          cy="30.5"
          rx="16"
          ry="4.6"
          fill={isSea ? "#143140" : "#22362b"}
          opacity={isSea ? "0.22" : "0.2"}
        />
        <ellipse cx="15.1" cy="29" rx="15" ry="5.2" fill={baseFill} />
        <g className="board-tornado-dust">
          <circle cx="5.6" cy="27" r="4.6" fill={baseFill} />
          <circle cx="26.1" cy="28" r="5" fill={baseFill} />
          <circle cx="15.1" cy="32" r="5.4" fill={baseFill} />
        </g>
        <g transform="translate(15.6 29.5) scale(1 0.3)">
          <g className="board-tornado-orbit" style={{ "--orbit-duration": orbitDuration } as CSSProperties}>
            <circle r="22" fill="none" />
            {orbitSpecks.map(speck => (
              <g key={speck.angle} transform={`rotate(${speck.angle}) translate(18 0) scale(1 3.33)`}>
                <circle r={speck.radius} fill={speck.fill} />
              </g>
            ))}
          </g>
        </g>
      </g>
      <g
        className={leaning ? "board-tornado-lean" : undefined}
        style={leaning ? ({
          "--tornado-lean": `${leanAngle}deg`,
          ...(leanDuration !== undefined ? { "--lean-duration": `${leanDuration}ms` } : {}),
        } as CSSProperties) : undefined}
      >
        <g className="board-tornado-sway">
          <rect className="board-tornado-bounds" x="-38" y="-64" width="76" height="98" fill="none" />
          <path
            className="board-tornado-halo board-tornado-halo-funnel"
            d="M-18 -40C-19.62 -38 -17.73 -34.67 -17.2 -32C-16.67 -29.33 -15.87 -26.67 -14.8 -24C-13.73 -21.33 -12.37 -18.67 -10.8 -16C-9.23 -13.33 -7.47 -10.67 -5.4 -8C-3.33 -5.33 -0.3 -2.67 1.6 0C3.5 2.67 4.87 5.33 6 8C7.13 10.67 8 13.5 8.4 16C8.8 18.5 8.77 21 8.4 23C8.03 25 5.59 26.38 6.2 28C6.81 29.62 9.93 31.92 12.08 32.7C14.23 33.48 16.97 33.48 19.12 32.7C21.27 31.92 24.25 29.62 25 28C25.75 26.38 23.97 25 23.6 23C23.23 21 23 18.5 22.8 16C22.6 13.5 22.47 10.67 22.4 8C22.33 5.33 22.7 2.67 22.4 0C22.1 -2.67 21.07 -5.33 20.6 -8C20.13 -10.67 19.97 -13.33 19.6 -16C19.23 -18.67 18.67 -21.33 18.4 -24C18.13 -26.67 18.07 -29.33 18 -32C17.93 -34.67 19.75 -38 18 -40C16.25 -42 11.75 -43.33 7.5 -44C3.25 -44.67 -3.25 -44.67 -7.5 -44C-11.75 -43.33 -16.38 -42 -18 -40Z"
            fill={haloFill}
          />
          <path
            className="board-tornado-halo board-tornado-halo-cap"
            d="M-34.15 -44.56C-32.32 -42.02 -28.1 -38.36 -24.25 -36.63C-20.4 -34.9 -15.45 -34.49 -11.05 -34.19C-6.65 -33.88 -2.25 -34.8 2.15 -34.8C6.55 -34.8 11.13 -33.78 15.35 -34.19C19.57 -34.6 24.15 -35.31 27.45 -37.24C30.75 -39.17 33.68 -43.14 35.15 -45.78C36.62 -48.42 37.35 -50.86 36.25 -53.1C35.15 -55.34 31.48 -58.29 28.55 -59.2C25.62 -60.12 21.77 -57.78 18.65 -58.59C15.53 -59.4 13.15 -63.37 9.85 -64.08C6.55 -64.79 2.33 -63.57 -1.15 -62.86C-4.63 -62.15 -7.75 -60.01 -11.05 -59.81C-14.35 -59.61 -17.83 -62.15 -20.95 -61.64C-24.07 -61.13 -27.37 -58.39 -29.75 -56.76C-32.13 -55.13 -34.52 -53.91 -35.25 -51.88C-35.98 -49.85 -35.98 -47.1 -34.15 -44.56Z"
            fill={haloFill}
          />
          <g className="board-tornado-funnel">
            <path d={FUNNEL_PATH} fill={funnelFill} />
            <g clipPath={`url(#${idPrefix}-funnel-clip)`}>
              <path d={FUNNEL_PATH} fill={funnelShadeFill} transform="translate(8 0)" />
              <path d={FUNNEL_PATH} fill={`url(#${idPrefix}-funnel-light)`} transform="translate(-9 0)" />
              {STREAKS.map(streak => (
                <path
                  key={streak.path}
                  className={streak.tone === "shadow" ? "board-tornado-streak board-tornado-streak-dark" : "board-tornado-streak"}
                  style={{
                    "--sweep": `${streak.sweep}px`,
                    "--streak-duration": `${Number((streak.duration * speedScale).toFixed(2))}s`,
                    "--streak-delay": `${Number((streak.delay * speedScale).toFixed(2))}s`,
                  } as CSSProperties}
                  d={streak.path}
                  fill="none"
                  stroke={streakColor(streak.tone, surface)}
                  strokeOpacity={streak.opacity}
                  strokeWidth={streak.width}
                  strokeLinecap="round"
                />
              ))}
            </g>
            <path d="M-13.5 -38 L-12.7 -32 L-10.3 -24 L-6.3 -16 L-0.9 -8" fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="1.6" strokeLinecap="round" />
            <path d={FUNNEL_PATH} fill="none" stroke={outlineStroke} strokeWidth="1.5" strokeLinejoin="round" />
          </g>
          <g className="board-tornado-cap">
            <path d={CAP_PATH} fill={capFill} />
            <g clipPath={`url(#${idPrefix}-cap-clip)`}>
              <ellipse cx="0" cy="-37.5" rx="31.35" ry="8.5" fill={`url(#${idPrefix}-cap-shade)`} />
              {CAP_HIGHLIGHTS.map(highlight => (
                <ellipse key={highlight.x} cx={highlight.x} cy={highlight.y} rx={highlight.rx} ry={highlight.ry} fill="#ffffff" opacity={highlight.opacity} />
              ))}
              <path className="board-tornado-cap-curl" d="M-23.76 -43.5 Q-10 -38 4 -42.5 T28.05 -44.5" fill="none" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="1.5" strokeLinecap="round" />
              <path className="board-tornado-cap-curl board-tornado-cap-curl-late" d="M-19.8 -47.5 Q-6 -43 8 -47.5 T23.1 -48.5" fill="none" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="1.3" strokeLinecap="round" />
            </g>
            <path d={CAP_PATH} fill="none" stroke={capOutline} strokeOpacity="0.9" strokeWidth="1.7" strokeLinejoin="round" />
          </g>
          <path className="board-tornado-wisp" d="M-32 -47 Q-37 -50 -42 -46" fill="none" stroke={wispStroke} strokeOpacity="0.7" strokeWidth="1.4" strokeLinecap="round" />
          <path className="board-tornado-wisp board-tornado-wisp-late" d="M32 -50 Q38 -54 43 -51" fill="none" stroke={wispStroke} strokeOpacity="0.6" strokeWidth="1.3" strokeLinecap="round" />
        </g>
      </g>
      </g>
    </g>
  );
});

const FUNNEL_HALO_PATH =
  "M-18 -40C-19.62 -38 -17.73 -34.67 -17.2 -32C-16.67 -29.33 -15.87 -26.67 -14.8 -24C-13.73 -21.33 -12.37 -18.67 -10.8 -16C-9.23 -13.33 -7.47 -10.67 -5.4 -8C-3.33 -5.33 -0.3 -2.67 1.6 0C3.5 2.67 4.87 5.33 6 8C7.13 10.67 8 13.5 8.4 16C8.8 18.5 8.77 21 8.4 23C8.03 25 5.59 26.38 6.2 28C6.81 29.62 9.93 31.92 12.08 32.7C14.23 33.48 16.97 33.48 19.12 32.7C21.27 31.92 24.25 29.62 25 28C25.75 26.38 23.97 25 23.6 23C23.23 21 23 18.5 22.8 16C22.6 13.5 22.47 10.67 22.4 8C22.33 5.33 22.7 2.67 22.4 0C22.1 -2.67 21.07 -5.33 20.6 -8C20.13 -10.67 19.97 -13.33 19.6 -16C19.23 -18.67 18.67 -21.33 18.4 -24C18.13 -26.67 18.07 -29.33 18 -32C17.93 -34.67 19.75 -38 18 -40C16.25 -42 11.75 -43.33 7.5 -44C3.25 -44.67 -3.25 -44.67 -7.5 -44C-11.75 -43.33 -16.38 -42 -18 -40Z";

const CAP_HALO_PATH =
  "M-34.15 -44.56C-32.32 -42.02 -28.1 -38.36 -24.25 -36.63C-20.4 -34.9 -15.45 -34.49 -11.05 -34.19C-6.65 -33.88 -2.25 -34.8 2.15 -34.8C6.55 -34.8 11.13 -33.78 15.35 -34.19C19.57 -34.6 24.15 -35.31 27.45 -37.24C30.75 -39.17 33.68 -43.14 35.15 -45.78C36.62 -48.42 37.35 -50.86 36.25 -53.1C35.15 -55.34 31.48 -58.29 28.55 -59.2C25.62 -60.12 21.77 -57.78 18.65 -58.59C15.53 -59.4 13.15 -63.37 9.85 -64.08C6.55 -64.79 2.33 -63.57 -1.15 -62.86C-4.63 -62.15 -7.75 -60.01 -11.05 -59.81C-14.35 -59.61 -17.83 -62.15 -20.95 -61.64C-24.07 -61.13 -27.37 -58.39 -29.75 -56.76C-32.13 -55.13 -34.52 -53.91 -35.25 -51.88C-35.98 -49.85 -35.98 -47.1 -34.15 -44.56Z";

const COMPOSITED_VIEWBOX =
  `${COMPOSITED_TORNADO_VIEWBOX_LEFT} ${COMPOSITED_TORNADO_VIEWBOX_TOP} ${COMPOSITED_TORNADO_VIEWBOX_WIDTH} ${COMPOSITED_TORNADO_VIEWBOX_HEIGHT}`;

export const TornadoTokenSemanticMarkers = memo(function TornadoTokenSemanticMarkers({
  surface = "land",
  leaning = false,
  active = false,
  entering = false,
  mirrored = false,
}: {
  surface?: TornadoSurface;
  leaning?: boolean;
  active?: boolean;
  entering?: boolean;
  mirrored?: boolean;
}) {
  const tokenClassName = [
    "board-tornado-token",
    active ? "board-tornado-token-active" : "",
    entering ? "board-tornado-token-entering" : "",
  ].filter(Boolean).join(" ");

  return (
    <g
      className={tokenClassName}
      data-tornado-marker="true"
      data-tornado-surface={surface}
      data-tornado-intensity={active ? "active" : "calm"}
      data-tornado-mirrored={mirrored ? "true" : "false"}
    >
      <rect className="board-tornado-bounds" x="-38" y="-64" width="76" height="98" fill="transparent" />
      <g className="board-tornado-ground" />
      <g className={leaning ? "board-tornado-lean" : undefined}>
        <g className="board-tornado-funnel">
          {STREAKS.map(streak => (
            <path key={streak.path} className="board-tornado-streak" d={streak.path} fill="none" stroke="none" />
          ))}
        </g>
      </g>
    </g>
  );
});

export const CompositedTornadoToken = memo(function CompositedTornadoToken({
  idPrefix,
  surface = "land",
  leanAngle = 0,
  leanDuration,
  leaning = false,
  active = false,
  mirrored = false,
  hostClassName,
  hostStyle,
  motionKey,
  motionClassName,
  motionStyle,
  fadeClassName,
  onMotionAnimationEnd,
}: {
  idPrefix: string;
  surface?: TornadoSurface;
  leanAngle?: number;
  leanDuration?: number;
  leaning?: boolean;
  active?: boolean;
  mirrored?: boolean;
  hostClassName?: string;
  hostStyle: CSSProperties;
  motionKey: string;
  motionClassName?: string;
  motionStyle?: CSSProperties;
  fadeClassName?: string;
  onMotionAnimationEnd?: AnimationEventHandler<HTMLDivElement>;
}) {
  const isSea = surface === "sea";
  const groundPrefix = `${idPrefix}-ground`;
  const dustPrefix = `${idPrefix}-dust`;
  const funnelPrefix = `${idPrefix}-funnel`;
  const capPrefix = `${idPrefix}-cap`;
  const groundFill = `url(#${groundPrefix}-${isSea ? "spray" : "dust"})`;
  const dustFill = `url(#${dustPrefix}-${isSea ? "spray" : "dust"})`;
  const funnelFill = `url(#${funnelPrefix}-${isSea ? "sea-funnel" : "funnel"})`;
  const funnelShadeFill = `url(#${funnelPrefix}-${isSea ? "sea-funnel-shade" : "funnel-shade"})`;
  const outlineStroke = `url(#${funnelPrefix}-${isSea ? "sea-outline" : "outline"})`;
  const capFill = `url(#${capPrefix}-${isSea ? "sea-cap" : "cap"})`;
  const capOutline = isSea ? "#e8f9ff" : "#fff6dd";
  const haloFill = isSea ? "#a7d2e4" : "#c6d7e0";
  const wispStroke = isSea ? "#dff4fc" : "#e8f1f5";
  const orbitSpecks = isSea ? SEA_ORBIT_SPECKS : LAND_ORBIT_SPECKS;
  const orbitDuration = active ? "1.18s" : "2.8s";
  const pivotHorizontal = mirrored ? -15.6 : 15.6;
  const pivotHorizontalPercent = ((pivotHorizontal - COMPOSITED_TORNADO_VIEWBOX_LEFT) / COMPOSITED_TORNADO_VIEWBOX_WIDTH) * 100;
  const pivotVerticalPercent = ((29.5 - COMPOSITED_TORNADO_VIEWBOX_TOP) / COMPOSITED_TORNADO_VIEWBOX_HEIGHT) * 100;
  const pivotOrigin = `${pivotHorizontalPercent}% ${pivotVerticalPercent}%`;
  const orbitWidthPercent = (52 / COMPOSITED_TORNADO_VIEWBOX_WIDTH) * 100;
  const orbitHeightPercent = (52 / COMPOSITED_TORNADO_VIEWBOX_HEIGHT) * 100;
  const orbitLeftPercent = pivotHorizontalPercent - orbitWidthPercent / 2;
  const orbitTopPercent = pivotVerticalPercent - orbitHeightPercent / 2;
  const leanStyle: CSSProperties = leaning
    ? ({
      transformOrigin: pivotOrigin,
      "--tornado-lean": `${leanAngle}deg`,
      ...(leanDuration !== undefined ? { "--lean-duration": `${leanDuration}ms` } : {}),
    } as CSSProperties)
    : { transformOrigin: pivotOrigin };
  const resolvedHostClassName = [
    "board-tornado-composited-host",
    active ? "board-tornado-composited-active" : "",
    hostClassName ?? "",
  ].filter(Boolean).join(" ");

  return (
    <div className={resolvedHostClassName} style={hostStyle} aria-hidden="true">
      <div
        key={motionKey}
        className={`board-tornado-composited-travel ${motionClassName ?? ""}`}
        style={motionStyle}
        onAnimationEnd={onMotionAnimationEnd}
      >
        <div className={`board-tornado-composited-fade ${fadeClassName ?? ""}`}>
          <svg
            viewBox={COMPOSITED_VIEWBOX}
            className="board-tornado-composited-layer block h-full w-full select-none"
          >
            <defs>
              <TornadoGroundDefinitions idPrefix={groundPrefix} />
            </defs>
            <g transform={mirrored ? "scale(-1 1)" : undefined}>
              <ellipse
                cx="17.1"
                cy="30.5"
                rx="16"
                ry="4.6"
                fill={isSea ? "#143140" : "#22362b"}
                opacity={isSea ? "0.22" : "0.2"}
              />
              <ellipse cx="15.1" cy="29" rx="15" ry="5.2" fill={groundFill} />
            </g>
          </svg>

          <div className="board-tornado-composited-dust" style={{ transformOrigin: pivotOrigin }}>
            <svg viewBox={COMPOSITED_VIEWBOX} className="block h-full w-full select-none">
              <defs>
                <TornadoGroundDefinitions idPrefix={dustPrefix} />
              </defs>
              <g transform={mirrored ? "scale(-1 1)" : undefined}>
                <circle cx="5.6" cy="27" r="4.6" fill={dustFill} />
                <circle cx="26.1" cy="28" r="5" fill={dustFill} />
                <circle cx="15.1" cy="32" r="5.4" fill={dustFill} />
              </g>
            </svg>
          </div>

          <div
            className="board-tornado-composited-orbit-plane"
            style={{
              left: `${orbitLeftPercent}%`,
              top: `${orbitTopPercent}%`,
              width: `${orbitWidthPercent}%`,
              height: `${orbitHeightPercent}%`,
              transform: "scaleY(0.3)",
            }}
          >
            <div
              className="board-tornado-composited-orbit"
              style={{ "--orbit-duration": orbitDuration } as CSSProperties}
            >
              <svg viewBox="-26 -26 52 52" className="block h-full w-full select-none">
                {orbitSpecks.map(speck => (
                  <g key={speck.angle} transform={`rotate(${speck.angle})`}>
                    <ellipse cx="18" cy="0" rx={speck.radius} ry={speck.radius * 2.2} fill={speck.fill} />
                  </g>
                ))}
              </svg>
            </div>
          </div>

          <div
            className={leaning ? "board-tornado-composited-lean" : "board-tornado-composited-layer"}
            style={leanStyle}
          >
            <div className="board-tornado-composited-sway" style={{ transformOrigin: pivotOrigin }}>
              <svg
                viewBox={COMPOSITED_VIEWBOX}
                className="board-tornado-composited-layer block h-full w-full select-none"
              >
                <defs>
                  <TornadoFunnelDefinitions idPrefix={funnelPrefix} />
                </defs>
                <g transform={mirrored ? "scale(-1 1)" : undefined}>
                  <path d={FUNNEL_HALO_PATH} fill={haloFill} fillOpacity={active ? "0.18" : "0.12"} />
                  <path d={CAP_HALO_PATH} fill={haloFill} fillOpacity={active ? "0.26" : "0.19"} />
                  <path d={FUNNEL_PATH} fill={funnelFill} />
                  <g clipPath={`url(#${funnelPrefix}-funnel-clip)`}>
                    <path d={FUNNEL_PATH} fill={funnelShadeFill} transform="translate(8 0)" />
                    <path d={FUNNEL_PATH} fill={`url(#${funnelPrefix}-funnel-light)`} transform="translate(-9 0)" />
                    {STREAKS.map(streak => (
                      <path
                        key={streak.path}
                        d={streak.path}
                        fill="none"
                        stroke={streakColor(streak.tone, surface)}
                        strokeOpacity={streak.opacity}
                        strokeWidth={streak.width}
                        strokeLinecap="round"
                      />
                    ))}
                  </g>
                  <path d="M-13.5 -38 L-12.7 -32 L-10.3 -24 L-6.3 -16 L-0.9 -8" fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="1.6" strokeLinecap="round" />
                  <path d={FUNNEL_PATH} fill="none" stroke={outlineStroke} strokeWidth="1.5" strokeLinejoin="round" />
                  <path d="M-32 -47 Q-37 -50 -42 -46" fill="none" stroke={wispStroke} strokeOpacity="0.58" strokeWidth="1.4" strokeLinecap="round" />
                  <path d="M32 -50 Q38 -54 43 -51" fill="none" stroke={wispStroke} strokeOpacity="0.52" strokeWidth="1.3" strokeLinecap="round" />
                </g>
              </svg>

              <div className="board-tornado-composited-cap">
                <svg viewBox={COMPOSITED_VIEWBOX} className="block h-full w-full select-none">
                  <defs>
                    <TornadoCapDefinitions idPrefix={capPrefix} />
                  </defs>
                  <g transform={mirrored ? "scale(-1 1)" : undefined}>
                    <path d={CAP_PATH} fill={capFill} />
                    <g clipPath={`url(#${capPrefix}-cap-clip)`}>
                      <ellipse cx="0" cy="-37.5" rx="31.35" ry="8.5" fill={`url(#${capPrefix}-cap-shade)`} />
                      {CAP_HIGHLIGHTS.map(highlight => (
                        <ellipse key={highlight.x} cx={highlight.x} cy={highlight.y} rx={highlight.rx} ry={highlight.ry} fill="#ffffff" opacity={highlight.opacity} />
                      ))}
                      <path d="M-23.76 -43.5 Q-10 -38 4 -42.5 T28.05 -44.5" fill="none" stroke="#ffffff" strokeOpacity="0.45" strokeWidth="1.5" strokeLinecap="round" />
                      <path d="M-19.8 -47.5 Q-6 -43 8 -47.5 T23.1 -48.5" fill="none" stroke="#ffffff" strokeOpacity="0.3" strokeWidth="1.3" strokeLinecap="round" />
                    </g>
                    <path d={CAP_PATH} fill="none" stroke={capOutline} strokeOpacity="0.9" strokeWidth="1.7" strokeLinejoin="round" />
                  </g>
                </svg>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
