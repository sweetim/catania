import type { CSSProperties } from "react";

type Streak = { sweep: number; duration: number; delay: number; color: string; opacity: number; width: number; path: string };

const FUNNEL_PATH =
  "M-15 -40C-16.12 -38.25 -14.73 -34.67 -14.2 -32C-13.67 -29.33 -12.87 -26.67 -11.8 -24C-10.73 -21.33 -9.37 -18.67 -7.8 -16C-6.23 -13.33 -4.47 -10.67 -2.4 -8C-0.33 -5.33 2.7 -2.67 4.6 0C6.5 2.67 7.87 5.33 9 8C10.13 10.67 11 13.5 11.4 16C11.8 18.5 11.77 21 11.4 23C11.03 25 9.09 26.63 9.2 28C9.31 29.37 10.43 30.67 12.08 31.2C13.73 31.73 17.47 31.73 19.12 31.2C20.77 30.67 21.75 29.37 22 28C22.25 26.63 20.97 25 20.6 23C20.23 21 20 18.5 19.8 16C19.6 13.5 19.47 10.67 19.4 8C19.33 5.33 19.7 2.67 19.4 0C19.1 -2.67 18.07 -5.33 17.6 -8C17.13 -10.67 16.97 -13.33 16.6 -16C16.23 -18.67 15.67 -21.33 15.4 -24C15.13 -26.67 15.07 -29.33 15 -32C14.93 -34.67 16.25 -38.25 15 -40C13.75 -41.75 11.25 -42.08 7.5 -42.5C3.75 -42.92 -3.75 -42.92 -7.5 -42.5C-11.25 -42.08 -13.88 -41.75 -15 -40Z";

const CAP_PATH =
  "M-31 -45C-29.33 -42.92 -25.5 -39.92 -22 -38.5C-18.5 -37.08 -14 -36.75 -10 -36.5C-6 -36.25 -2 -37 2 -37C6 -37 10.17 -36.17 14 -36.5C17.83 -36.83 22 -37.42 25 -39C28 -40.58 30.67 -43.83 32 -46C33.33 -48.17 34 -50.17 33 -52C32 -53.83 28.67 -56.25 26 -57C23.33 -57.75 19.83 -55.83 17 -56.5C14.17 -57.17 12 -60.42 9 -61C6 -61.58 2.17 -60.58 -1 -60C-4.17 -59.42 -7 -57.67 -10 -57.5C-13 -57.33 -16.17 -59.42 -19 -59C-21.83 -58.58 -24.83 -56.33 -27 -55C-29.17 -53.67 -31.33 -52.67 -32 -51C-32.67 -49.33 -32.67 -47.08 -31 -45Z";

const STREAKS: Streak[] = [
  { sweep: 9.94, duration: 1.22, delay: -0.13, color: "#ffffff", opacity: 0.84, width: 1.96, path: "M-7.46 -25.45 Q4.33 -21.51 16.11 -32.15" },
  { sweep: 10.16, duration: 1.12, delay: -0.71, color: "#fff6dd", opacity: 0.82, width: 2.07, path: "M-9.28 -28.93 Q1.78 -29.13 12.84 -22.27" },
  { sweep: 11.81, duration: 1.28, delay: -0.37, color: "#ffffff", opacity: 0.85, width: 2.05, path: "M-13.72 -17.8 Q2.95 -16.66 19.62 -27" },
  { sweep: 16.76, duration: 1.52, delay: -0.79, color: "#5c7787", opacity: 0.33, width: 2.07, path: "M-6.41 -15.86 Q7 -11.75 20.41 -22.54" },
  { sweep: 9.27, duration: 1.59, delay: -0.31, color: "#5c7787", opacity: 0.33, width: 2.38, path: "M-13.14 -17.74 Q0.51 -17.09 14.17 -23.86" },
  { sweep: 13.24, duration: 1.87, delay: -0.46, color: "#ffffff", opacity: 0.9, width: 2.17, path: "M-12.05 -20.99 Q-0.46 -21.05 11.14 -14.21" },
  { sweep: 11.85, duration: 1.93, delay: -1.25, color: "#5c7787", opacity: 0.31, width: 2.09, path: "M-4.28 -8.69 Q5.05 -7.51 14.38 -20.11" },
  { sweep: 8.85, duration: 1.49, delay: -1.96, color: "#fff6dd", opacity: 0.89, width: 1.66, path: "M-8.46 -7.73 Q6.87 -5.71 22.19 -14.67" },
  { sweep: 10.68, duration: 1.49, delay: -1.61, color: "#fff6dd", opacity: 0.75, width: 1.81, path: "M2.21 -9.31 Q11.51 -9.39 20.8 -16.29" },
  { sweep: 7.77, duration: 1.51, delay: -1.17, color: "#ffffff", opacity: 0.88, width: 1.95, path: "M-3.9 -13.38 Q4.36 -12.78 12.63 -5.82" },
  { sweep: 8.58, duration: 1.74, delay: -1.81, color: "#ffffff", opacity: 0.78, width: 2.17, path: "M-3.66 -2.82 Q4.71 -1.61 13.07 -9.98" },
  { sweep: 7.5, duration: 1.9, delay: -0.33, color: "#5c7787", opacity: 0.39, width: 2.53, path: "M0.47 0.66 Q8.52 0.41 16.57 -7.06" },
  { sweep: 8.97, duration: 1.15, delay: -1.08, color: "#ffffff", opacity: 0.78, width: 1.87, path: "M5.09 -0.78 Q12.9 -1.91 20.71 -8.82" },
  { sweep: 5.24, duration: 1.29, delay: -1.94, color: "#5c7787", opacity: 0.29, width: 2.25, path: "M4.1 -4.19 Q11.29 -4.89 18.49 0.99" },
  { sweep: 9.05, duration: 1.53, delay: -0.04, color: "#5c7787", opacity: 0.34, width: 1.86, path: "M0.84 5.77 Q9.82 3.75 18.79 -2.57" },
  { sweep: 7.01, duration: 1.47, delay: -0.82, color: "#5c7787", opacity: 0.4, width: 2.16, path: "M9.05 9.61 Q14.7 7.77 20.35 -0.01" },
  { sweep: 6.72, duration: 1.99, delay: -1.78, color: "#5c7787", opacity: 0.36, width: 1.67, path: "M9.4 8.1 Q15.78 5.09 22.16 -1.7" },
  { sweep: 4.59, duration: 1.34, delay: -1.82, color: "#fff6dd", opacity: 0.76, width: 2.32, path: "M5.65 3.47 Q12.18 4.26 18.71 9.33" },
  { sweep: 6.41, duration: 1.58, delay: -0.56, color: "#fff6dd", opacity: 0.96, width: 1.7, path: "M9.63 12.93 Q14.24 11.53 18.85 6.27" },
  { sweep: 4.66, duration: 1.84, delay: -0.59, color: "#ffffff", opacity: 0.85, width: 1.77, path: "M9.07 16.45 Q13.3 15.31 17.53 9.15" },
  { sweep: 3.24, duration: 1.33, delay: -1.01, color: "#fff6dd", opacity: 0.96, width: 2.23, path: "M12.4 14.21 Q16.73 12.68 21.06 8.19" },
  { sweep: 5.04, duration: 1.76, delay: -1.26, color: "#fff6dd", opacity: 0.84, width: 1.95, path: "M12.55 11.33 Q16.92 12.55 21.29 17.47" },
  { sweep: 3.41, duration: 1.36, delay: -0.96, color: "#ffffff", opacity: 0.9, width: 2.3, path: "M9.91 20.11 Q15.44 19.45 20.97 15.09" },
  { sweep: 3.03, duration: 1.9, delay: -0.46, color: "#ffffff", opacity: 0.91, width: 1.92, path: "M11.17 26.7 Q15.55 22.07 19.93 14.9" },
  { sweep: 4.57, duration: 1.53, delay: -1.76, color: "#5c7787", opacity: 0.37, width: 2.46, path: "M10.32 22.6 Q14.47 19.98 18.62 13.8" },
  { sweep: 3.69, duration: 1.23, delay: -0.51, color: "#ffffff", opacity: 0.81, width: 2.15, path: "M10.41 18.98 Q14.46 19.65 18.51 23.82" },
  { sweep: 4.11, duration: 1.87, delay: -0.16, color: "#fff6dd", opacity: 0.92, width: 1.9, path: "M11.36 30.19 Q15.08 26.62 18.8 19.01" },
  { sweep: 4.59, duration: 1.19, delay: -0.9, color: "#fff6dd", opacity: 0.74, width: 2.08, path: "M10.5 33 Q15.72 30.08 20.93 22.6" },
];

const DARK_STREAK_COLOR = "#5c7787";

const ORBIT_SPECKS = [
  { angle: 0, radius: 1.6, fill: "#d9c9a8" },
  { angle: 62, radius: 1.1, fill: "#fff6dd" },
  { angle: 128, radius: 2, fill: "#c9b893" },
  { angle: 196, radius: 1.2, fill: "#a9bcc7" },
  { angle: 258, radius: 1.4, fill: "#e3d6b8" },
  { angle: 318, radius: 1, fill: "#fff6dd" },
];

const CAP_HIGHLIGHTS = [
  { x: 8, y: -56, rx: 5.5, ry: 2.6, opacity: 0.42 },
  { x: -2, y: -55, rx: 7.5, ry: 3.2, opacity: 0.38 },
  { x: -20, y: -54, rx: 5.5, ry: 2.6, opacity: 0.34 },
  { x: -11, y: -52.5, rx: 7.5, ry: 3.2, opacity: 0.3 },
  { x: 25, y: -52, rx: 5.5, ry: 2.6, opacity: 0.26 },
];

export function TornadoTokenDefinitions({ idPrefix }: { idPrefix: string }) {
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
      <linearGradient id={`${idPrefix}-outline`} gradientUnits="userSpaceOnUse" x1="0" y1="-40" x2="0" y2="29">
        <stop offset="0" stopColor="#fff6dd" stopOpacity="0.9" />
        <stop offset="0.6" stopColor="#fff6dd" stopOpacity="0.5" />
        <stop offset="1" stopColor="#fff6dd" stopOpacity="0.12" />
      </linearGradient>
      <radialGradient id={`${idPrefix}-dust`}>
        <stop offset="0" stopColor="#f1e9d6" stopOpacity="0.95" />
        <stop offset="0.5" stopColor="#d9c9a8" stopOpacity="0.72" />
        <stop offset="1" stopColor="#d9c9a8" stopOpacity="0" />
      </radialGradient>
      <clipPath id={`${idPrefix}-funnel-clip`}><path d={FUNNEL_PATH} /></clipPath>
      <clipPath id={`${idPrefix}-cap-clip`}><path d={CAP_PATH} /></clipPath>
    </>
  );
}

export function TornadoToken({ idPrefix }: { idPrefix: string }) {
  return (
    <g className="board-tornado-token">
      <ellipse className="board-tornado-shadow" cx="17.1" cy="30.5" rx="16" ry="4.6" fill="#22362b" opacity="0.2" />
      <ellipse cx="15.1" cy="29" rx="15" ry="5.2" fill={`url(#${idPrefix}-dust)`} />
      <g className="board-tornado-dust">
        <circle cx="5.6" cy="27" r="4.6" fill={`url(#${idPrefix}-dust)`} />
        <circle cx="26.1" cy="28" r="5" fill={`url(#${idPrefix}-dust)`} />
        <circle cx="15.1" cy="32" r="5.4" fill={`url(#${idPrefix}-dust)`} />
      </g>
      <g transform="translate(15.6 29.5) scale(1 0.3)">
        <g className="board-tornado-orbit" style={{ "--orbit-duration": "2.8s" } as CSSProperties}>
          <circle r="22" fill="none" />
          {ORBIT_SPECKS.map(speck => (
            <g key={speck.angle} transform={`rotate(${speck.angle}) translate(18 0) scale(1 3.33)`}>
              <circle r={speck.radius} fill={speck.fill} />
            </g>
          ))}
        </g>
      </g>
      <g className="board-tornado-sway">
        <rect className="board-tornado-bounds" x="-38" y="-64" width="76" height="98" fill="none" />
        <path
          className="board-tornado-halo"
          d="M-18 -40C-19.62 -38 -17.73 -34.67 -17.2 -32C-16.67 -29.33 -15.87 -26.67 -14.8 -24C-13.73 -21.33 -12.37 -18.67 -10.8 -16C-9.23 -13.33 -7.47 -10.67 -5.4 -8C-3.33 -5.33 -0.3 -2.67 1.6 0C3.5 2.67 4.87 5.33 6 8C7.13 10.67 8 13.5 8.4 16C8.8 18.5 8.77 21 8.4 23C8.03 25 5.59 26.38 6.2 28C6.81 29.62 9.93 31.92 12.08 32.7C14.23 33.48 16.97 33.48 19.12 32.7C21.27 31.92 24.25 29.62 25 28C25.75 26.38 23.97 25 23.6 23C23.23 21 23 18.5 22.8 16C22.6 13.5 22.47 10.67 22.4 8C22.33 5.33 22.7 2.67 22.4 0C22.1 -2.67 21.07 -5.33 20.6 -8C20.13 -10.67 19.97 -13.33 19.6 -16C19.23 -18.67 18.67 -21.33 18.4 -24C18.13 -26.67 18.07 -29.33 18 -32C17.93 -34.67 19.75 -38 18 -40C16.25 -42 11.75 -43.33 7.5 -44C3.25 -44.67 -3.25 -44.67 -7.5 -44C-11.75 -43.33 -16.38 -42 -18 -40Z"
          fill="#c6d7e0"
          opacity="0.15"
        />
        <path
          className="board-tornado-halo"
          d="M-34.15 -44.56C-32.32 -42.02 -28.1 -38.36 -24.25 -36.63C-20.4 -34.9 -15.45 -34.49 -11.05 -34.19C-6.65 -33.88 -2.25 -34.8 2.15 -34.8C6.55 -34.8 11.13 -33.78 15.35 -34.19C19.57 -34.6 24.15 -35.31 27.45 -37.24C30.75 -39.17 33.68 -43.14 35.15 -45.78C36.62 -48.42 37.35 -50.86 36.25 -53.1C35.15 -55.34 31.48 -58.29 28.55 -59.2C25.62 -60.12 21.77 -57.78 18.65 -58.59C15.53 -59.4 13.15 -63.37 9.85 -64.08C6.55 -64.79 2.33 -63.57 -1.15 -62.86C-4.63 -62.15 -7.75 -60.01 -11.05 -59.81C-14.35 -59.61 -17.83 -62.15 -20.95 -61.64C-24.07 -61.13 -27.37 -58.39 -29.75 -56.76C-32.13 -55.13 -34.52 -53.91 -35.25 -51.88C-35.98 -49.85 -35.98 -47.1 -34.15 -44.56Z"
          fill="#c6d7e0"
          opacity="0.22"
        />
        <g className="board-tornado-funnel">
          <path d={FUNNEL_PATH} fill={`url(#${idPrefix}-funnel)`} />
          <path d={FUNNEL_PATH} fill={`url(#${idPrefix}-funnel-shade)`} transform="translate(8 0)" clipPath={`url(#${idPrefix}-funnel-clip)`} />
          <path d={FUNNEL_PATH} fill={`url(#${idPrefix}-funnel-light)`} transform="translate(-9 0)" clipPath={`url(#${idPrefix}-funnel-clip)`} />
          <g clipPath={`url(#${idPrefix}-funnel-clip)`}>
            {STREAKS.map(streak => (
              <path
                key={streak.path}
                className={streak.color === DARK_STREAK_COLOR ? "board-tornado-streak board-tornado-streak-dark" : "board-tornado-streak"}
                style={{
                  "--sweep": `${streak.sweep}px`,
                  "--streak-duration": `${streak.duration}s`,
                  "--streak-delay": `${streak.delay}s`,
                } as CSSProperties}
                d={streak.path}
                fill="none"
                stroke={streak.color}
                strokeOpacity={streak.opacity}
                strokeWidth={streak.width}
                strokeLinecap="round"
              />
            ))}
          </g>
          <path d="M-13.5 -38 L-12.7 -32 L-10.3 -24 L-6.3 -16 L-0.9 -8" fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="1.6" strokeLinecap="round" />
          <path d={FUNNEL_PATH} fill="none" stroke={`url(#${idPrefix}-outline)`} strokeWidth="1.5" strokeLinejoin="round" />
        </g>
        <g className="board-tornado-cap">
          <path d={CAP_PATH} fill={`url(#${idPrefix}-cap)`} />
          <g clipPath={`url(#${idPrefix}-cap-clip)`}>
            <ellipse cx="0" cy="-37.5" rx="31.35" ry="8.5" fill={`url(#${idPrefix}-cap-shade)`} />
            {CAP_HIGHLIGHTS.map(highlight => (
              <ellipse key={highlight.x} cx={highlight.x} cy={highlight.y} rx={highlight.rx} ry={highlight.ry} fill="#ffffff" opacity={highlight.opacity} />
            ))}
            <path className="board-tornado-cap-curl" d="M-23.76 -43.5 Q-10 -38 4 -42.5 T28.05 -44.5" fill="none" stroke="#ffffff" strokeOpacity="0.5" strokeWidth="1.5" strokeLinecap="round" />
            <path className="board-tornado-cap-curl board-tornado-cap-curl-late" d="M-19.8 -47.5 Q-6 -43 8 -47.5 T23.1 -48.5" fill="none" stroke="#ffffff" strokeOpacity="0.32" strokeWidth="1.3" strokeLinecap="round" />
          </g>
          <path d={CAP_PATH} fill="none" stroke="#fff6dd" strokeOpacity="0.9" strokeWidth="1.7" strokeLinejoin="round" />
        </g>
        <path className="board-tornado-wisp" d="M-32 -47 Q-37 -50 -42 -46" fill="none" stroke="#e8f1f5" strokeOpacity="0.7" strokeWidth="1.4" strokeLinecap="round" />
        <path className="board-tornado-wisp board-tornado-wisp-late" d="M32 -50 Q38 -54 43 -51" fill="none" stroke="#e8f1f5" strokeOpacity="0.6" strokeWidth="1.3" strokeLinecap="round" />
      </g>
    </g>
  );
}
