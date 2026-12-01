import type { CSSProperties } from "react";
import { match } from "ts-pattern";

export type TornadoBurstKind = "settlement" | "city" | "road" | "ship";

type Point = { x: number; y: number };
type Coordinate = readonly [number, number];
type FragmentRole = "player" | "shade" | "cream" | "brown";
type FragmentSource = { role: FragmentRole; points: readonly Coordinate[] };

export type TornadoFragment = {
  points: string;
  fill: string;
  strokeWidth: number;
  style: CSSProperties;
};

export type TornadoBurstPlan = {
  pieceDelay: number;
  rotation: number;
  scale: number;
  route: { start: Point; end: Point } | null;
  fragments: TornadoFragment[];
};

export type TornadoBurstInput =
  | { kind: "settlement" | "city"; playerColor: string; position: Point; funnel: Point; impactDelay: number; order: number; seed: number; mirrored?: boolean }
  | { kind: "road" | "ship"; playerColor: string; position: Point; funnel: Point; impactDelay: number; order: number; seed: number; mirrored?: boolean; rotation: number; route: { start: Point; end: Point } };

export type TornadoTouchdown = {
  horizontal: number;
  vertical: number;
  mirrored: boolean;
};

export type TornadoImpactPuff = { horizontal: number; vertical: number; radius: number; delay: number };

export const TORNADO_TRAVEL_DURATION = 800;
export const TORNADO_ENTER_DURATION = 760;
export const TORNADO_EXIT_DURATION = 760;
export const TORNADO_SPARED_DURATION = 480;
export const TORNADO_SHATTER_DELAY = 120;
export const TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET = 15.6;
export const TORNADO_FUNNEL_GROUND_OFFSET = 29.5;
export const TORNADO_IMPACT_LIFETIME = 1150;
export const TORNADO_BURST_LIFETIME = 1850;
export const TORNADO_FRAGMENT_OUTLINE = "#3b1610";

export const SHIP_SILHOUETTE_PATH =
  "M-19 6H19L12 18H-12ZM3-20L18 2H3ZM-4-15L-16 2H-4Z";

const CREAM_FRAGMENT = "#fff7df";
const SHIP_SCALE = 0.65;
const SPIRAL_SAMPLES = [0.16, 0.34, 0.52, 0.7, 0.86, 1] as const;
const SCATTER_REACH = { minimum: 2.2, span: 2.2 };
const SCATTER_TANGENTIAL = { minimum: 1.0, span: 1.5 };
const SCATTER_JITTER = 0.8;
const FRAGMENT_STAGGER_STEP = 3;

const SETTLEMENT_FRAGMENTS: readonly FragmentSource[] = [
  { role: "player", points: [[-13.3, -1.6], [-3.5, -14], [0, -11], [-6, -1.6]] },
  { role: "player", points: [[-3.5, -14], [4, -17.5], [6.4, -14.5], [4, -9], [0, -11]] },
  { role: "player", points: [[6.4, -14.5], [6.4, -16.9], [9.7, -16.9], [9.7, -10.3], [8, -9]] },
  { role: "shade", points: [[8, -9], [9.7, -10.3], [13.8, -5.1], [12, -5.1], [9, -3]] },
  { role: "player", points: [[-6, -1.6], [0, -11], [4, -9], [8, -9], [9, -3], [4.5, -1.6]] },
  { role: "player", points: [[-11.5, -1.6], [-4, -1.6], [-4, 10.5], [-11.5, 10.5]] },
  { role: "player", points: [[1.5, -1.6], [4.5, -1.6], [4.5, 10.5], [1.5, 10.5]] },
  { role: "shade", points: [[4.5, -1.6], [12, -5.1], [12, 7], [4.5, 10.5]] },
  { role: "cream", points: [[-7.9, 10.2], [-7.9, 4], [-3.5, -0.4], [0.9, 4], [0.9, 10.2]] },
  { role: "cream", points: [[-13.3, -1.6], [-11.5, -1.6], [-12.2, -3.4]] },
];

const CITY_FRAGMENTS: readonly FragmentSource[] = [
  { role: "player", points: [[0.5, -19.7], [3.1, -19.7], [3.1, -16.8], [4.7, -16.8], [4.7, -19.7], [7.3, -19.7], [7.3, -14.5], [0.5, -14.5]] },
  { role: "player", points: [[7.3, -19.7], [8.9, -19.7], [11.5, -19.7], [11.5, -14.5], [7.3, -14.5]] },
  { role: "shade", points: [[11.5, -19.7], [13.6, -20.7], [15.6, -18.9], [17.7, -22.6], [17.7, -14.5], [11.5, -14.5]] },
  { role: "player", points: [[0.5, -14.5], [11.5, -14.5], [11.5, -5.5], [0.5, -5.5]] },
  { role: "shade", points: [[11.5, -14.5], [17.7, -16.7], [17.7, -3.5], [11.5, -5.5]] },
  { role: "player", points: [[0.5, -5.5], [11.5, -5.5], [11.5, 4.5], [0.5, 4.5]] },
  { role: "shade", points: [[11.5, -5.5], [17.7, -3.5], [17.7, 7.6], [11.5, 10.5]] },
  { role: "player", points: [[-18.2, -1.8], [-8, -12.6], [-1.8, -15.5], [0.5, -13.1], [-6, -1.8]] },
  { role: "cream", points: [[3.2, -11.8], [8.4, -11.8], [8.4, -6.4], [3.2, -6.4]] },
  { role: "cream", points: [[4.1, 1.2], [8.1, 1.2], [8.1, 8.8], [4.1, 8.8]] },
];

const ROAD_FRAGMENTS: readonly FragmentSource[] = [
  { role: "player", points: [[-29, -3.6], [-22, -4.4], [-21.5, 3.9], [-29, 4.2]] },
  { role: "player", points: [[-22, -4.4], [-15.5, -4.5], [-15, 4.4], [-21.5, 3.9]] },
  { role: "player", points: [[15, -4.5], [21.5, -4.4], [22, 3.8], [15.5, 4.4]] },
  { role: "player", points: [[21.5, -4.4], [29, -3.8], [29, 4.1], [22, 3.8]] },
  { role: "cream", points: [[-3.9, -3.9], [0, -5.3], [3.9, -3.9], [5.3, 0], [3.9, 3.9], [0, 5.3], [-3.9, 3.9], [-5.3, 0]] },
  { role: "player", points: [[-6.4, 0], [-4.6, -4.6], [-2.6, -5.4], [-2.1, -4.1], [-4.1, -2.4], [-4.9, 0], [-4.1, 2.4], [-2.1, 4.1], [-2.6, 5.4], [-4.6, 4.6]] },
  { role: "cream", points: [[-26, -6.5], [-16, -6.5], [-17, -4.9], [-27, -4.9]] },
  { role: "cream", points: [[16, 4.9], [27, 4.9], [26, 6.5], [15, 6.5]] },
];

const SHIP_FRAGMENTS: readonly FragmentSource[] = [
  { role: "player", points: [[-19, 6], [-5, 6], [-4, 18], [-12, 18]] },
  { role: "shade", points: [[-5, 6], [6, 6], [5, 18], [-4, 18]] },
  { role: "player", points: [[6, 6], [19, 6], [12, 18], [5, 18]] },
  { role: "player", points: [[3, -20], [11.5, -7.5], [3, -7.5]] },
  { role: "cream", points: [[3, -7.5], [11.5, -7.5], [18, 2], [3, 2]] },
  { role: "player", points: [[-4, -15], [-16, 2], [-4, 2]] },
  { role: "brown", points: [[-1.4, -22], [1.4, -22], [1.4, -8], [-1.4, -8]] },
  { role: "brown", points: [[-1.5, -8], [1.5, -8], [1.5, 6], [-1.5, 6]] },
];

const DEBRIS_FRAGMENTS: readonly FragmentSource[] = [
  { role: "brown", points: [[-2.8, -0.7], [2.6, -1.1], [2.9, 0.8], [-2.5, 1.1]] },
  { role: "cream", points: [[-2.2, -1.5], [1.8, -2.1], [2.3, 1.4], [-1.6, 2]] },
];

export function isTornadoRoute(kind: TornadoBurstKind) {
  return kind === "road" || kind === "ship";
}

export function orderTornadoBursts<T extends { kind: TornadoBurstKind }>(bursts: readonly T[]): T[] {
  return [...bursts].sort((first, second) => Number(isTornadoRoute(second.kind)) - Number(isTornadoRoute(first.kind)));
}

export function hashText(text: string) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function createRandom(seed: number) {
  let state = Math.imul((seed ^ 0x9e3779b9) >>> 0, 2246822507) >>> 0;
  state = Math.imul((state ^ (state >>> 15)) >>> 0, 3266489917) >>> 0;
  state = (state ^ (state >>> 16)) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function formatNumber(value: number) {
  return Number(value.toFixed(2));
}

function formatLength(value: number) {
  return `${formatNumber(value)}px`;
}

function smoothstep(value: number) {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped * clamped * (3 - 2 * clamped);
}

function polygonCentroid(points: readonly Point[]): Point {
  let twiceArea = 0;
  let centroidX = 0;
  let centroidY = 0;
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]!;
    const cross = point.x * next.y - next.x * point.y;
    twiceArea += cross;
    centroidX += (point.x + next.x) * cross;
    centroidY += (point.y + next.y) * cross;
  });
  if (Math.abs(twiceArea) < 1e-9) {
    const total = points.reduce((sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }), { x: 0, y: 0 });
    return { x: total.x / points.length, y: total.y / points.length };
  }
  return { x: centroidX / (3 * twiceArea), y: centroidY / (3 * twiceArea) };
}

function rotatePoints(points: readonly Coordinate[], degrees: number, scale = 1, localOffsetY = 0): Point[] {
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return points.map(([horizontal, vertical]) => {
    const shiftedVertical = (vertical + localOffsetY) * scale;
    const scaledHorizontal = horizontal * scale;
    return {
      x: scaledHorizontal * cosine - shiftedVertical * sine,
      y: scaledHorizontal * sine + shiftedVertical * cosine,
    };
  });
}

function mixColors(first: string, second: string, amount: number) {
  const channels = [1, 3, 5].map(offset => {
    const start = parseInt(first.slice(offset, offset + 2), 16);
    const target = parseInt(second.slice(offset, offset + 2), 16);
    return Math.round(start + (target - start) * amount).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

function fragmentColor(role: FragmentRole, playerColor: string) {
  return match(role)
    .with("player", () => playerColor)
    .with("shade", () => mixColors(playerColor, "#1a2620", 0.3))
    .with("cream", () => CREAM_FRAGMENT)
    .with("brown", () => "#8a5a2b")
    .exhaustive();
}

export function roadDirectionAngle(start: Point, end: Point) {
  let angle = (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI;
  if (angle > 90) angle -= 180;
  else if (angle < -90) angle += 180;
  return angle;
}

function planFragment(
  source: { points: readonly Coordinate[]; role: FragmentRole },
  context: {
    index: number;
    rotation: number;
    scale: number;
    localOffsetY: number;
    playerColor: string;
    funnel: Point;
    shatterDelay: number;
    mirrored: boolean;
    random: () => number;
  },
): TornadoFragment {
  const rotated = rotatePoints(source.points, context.rotation, context.scale, context.localOffsetY);
  const centroid = polygonCentroid(rotated);
  const offsetX = centroid.x - context.funnel.x;
  const offsetY = centroid.y - context.funnel.y;
  const radius = Math.hypot(offsetX, offsetY) || 1;
  const outwardX = offsetX / radius;
  const outwardY = offsetY / radius;
  const spiralDirection = context.mirrored ? 1 : -1;
  const reach = SCATTER_REACH.minimum + context.random() * SCATTER_REACH.span;
  const tangential = SCATTER_TANGENTIAL.minimum + context.random() * SCATTER_TANGENTIAL.span;
  const scatterX = outwardX * reach + spiralDirection * outwardY * tangential;
  const scatterY = outwardY * reach - spiralDirection * outwardX * tangential + (context.random() - 0.5) * SCATTER_JITTER;
  const spiralRadius = Math.hypot(offsetX + scatterX, offsetY + scatterY);
  const startAngle = Math.atan2(offsetY + scatterY, offsetX + scatterX);
  const turn = ((220 + context.random() * 110) * Math.PI) / 180;
  const lift = 58 + context.random() * 18;
  const funnelTopOffset = (context.mirrored ? 11 : -11) + (context.random() - 0.5) * 6;
  const spiral = SPIRAL_SAMPLES.map(sample => {
    const dive = smoothstep(sample);
    const angle = startAngle + spiralDirection * turn * (0.12 * sample + 0.88 * dive);
    const baseRadius = spiralRadius * (1 - dive) + 4.5 * dive;
    const capFlare = 4.2 * smoothstep((sample - 0.65) / 0.35);
    const sampleRadius = baseRadius + capFlare;
    const rise = lift * smoothstep((sample - 0.16) / 0.84);
    const axisDrift = funnelTopOffset * smoothstep((sample - 0.2) / 0.8);
    return {
      x: context.funnel.x + axisDrift + Math.cos(angle) * sampleRadius,
      y: context.funnel.y + Math.sin(angle) * sampleRadius * (1 - 0.45 * dive) - rise,
    };
  });
  const spin = spiralDirection * (420 + context.random() * 340);
  const stagger = Math.round(context.index * FRAGMENT_STAGGER_STEP + context.random() * 10);
  const style = {
    "--fx": formatLength(centroid.x),
    "--fy": formatLength(centroid.y),
    "--scatter-x": formatLength(centroid.x + scatterX),
    "--scatter-y": formatLength(centroid.y + scatterY),
    "--p1x": formatLength(spiral[0]!.x),
    "--p1y": formatLength(spiral[0]!.y),
    "--p2x": formatLength(spiral[1]!.x),
    "--p2y": formatLength(spiral[1]!.y),
    "--p3x": formatLength(spiral[2]!.x),
    "--p3y": formatLength(spiral[2]!.y),
    "--p4x": formatLength(spiral[3]!.x),
    "--p4y": formatLength(spiral[3]!.y),
    "--p5x": formatLength(spiral[4]!.x),
    "--p5y": formatLength(spiral[4]!.y),
    "--p6x": formatLength(spiral[5]!.x),
    "--p6y": formatLength(spiral[5]!.y),
    "--spin": `${Math.round(spin)}deg`,
    "--spin-mid": `${Math.round(spin * 0.48)}deg`,
    "--fragment-delay": `${context.shatterDelay + stagger}ms`,
  } as CSSProperties;
  return {
    points: rotated.map(point => `${formatNumber(point.x - centroid.x)},${formatNumber(point.y - centroid.y)}`).join(" "),
    fill: fragmentColor(source.role, context.playerColor),
    strokeWidth: source.role === "cream" ? 0.8 : 0.9,
    style,
  };
}

export function planTornadoBurst(input: TornadoBurstInput): TornadoBurstPlan {
  const { rotation, scale, localOffsetY, route } = match(input)
    .with({ kind: "road" }, ({ route: road }) => ({
      rotation: roadDirectionAngle(road.start, road.end),
      scale: 1,
      localOffsetY: 0,
      route: { start: { x: road.start.x - input.position.x, y: road.start.y - input.position.y }, end: { x: road.end.x - input.position.x, y: road.end.y - input.position.y } },
    }))
    .with({ kind: "ship" }, ({ rotation: shipRotation }) => ({
      rotation: shipRotation,
      scale: SHIP_SCALE,
      localOffsetY: shipRotation === 0 ? 0 : -12,
      route: null,
    }))
    .otherwise(() => ({ rotation: 0, scale: 1, localOffsetY: 0, route: null }));
  const random = createRandom(input.seed);
  const pieceDelay = 20 + input.order * 35 + Math.floor(random() * 18);
  const shatterDelay = input.impactDelay + pieceDelay + TORNADO_SHATTER_DELAY;
  const context = {
    rotation,
    scale,
    localOffsetY,
    playerColor: input.playerColor,
    funnel: { x: input.funnel.x - input.position.x, y: input.funnel.y - input.position.y },
    shatterDelay,
    mirrored: Boolean(input.mirrored),
    random,
  };
  const sourceFragments = match(input.kind)
    .with("road", () => ROAD_FRAGMENTS)
    .with("ship", () => SHIP_FRAGMENTS)
    .with("city", () => CITY_FRAGMENTS)
    .with("settlement", () => SETTLEMENT_FRAGMENTS)
    .exhaustive();
  const fragments = sourceFragments.map((fragment, index) => planFragment(fragment, { ...context, index }));
  const debrisVerticalOffset = isTornadoRoute(input.kind) ? 0 : 7;
  for (const debris of DEBRIS_FRAGMENTS) {
    const scattered = rotatePoints(debris.points, random() * 360).map(point => ({
      x: point.x + (random() - 0.5) * 16,
      y: point.y + (random() - 0.5) * 8 + debrisVerticalOffset,
    }));
    fragments.push(planFragment({ role: debris.role, points: scattered.map(point => [point.x, point.y] as Coordinate) }, {
      ...context,
      rotation: 0,
      scale: 1,
      localOffsetY: 0,
      index: fragments.length,
    }));
  }
  return { pieceDelay, rotation, scale, route, fragments };
}

export type TornadoTravelWeave = {
  midFirst: Point;
  midSecond: Point;
  leanAngle: number;
  puffs: { horizontal: number; vertical: number; delay: number; radius: number; fromSource: boolean }[];
  windArcs: { path: string; delay: number; fromSource: boolean }[];
};

const TRAIL_STEPS = [
  { share: 0.14, delay: 112, radius: 5.6, lateral: 1 },
  { share: 0.34, delay: 272, radius: 6.6, lateral: -0.9 },
  { share: 0.54, delay: 432, radius: 7.4, lateral: 0.8 },
  { share: 0.72, delay: 576, radius: 8.1, lateral: -0.7 },
  { share: 0.88, delay: 704, radius: 8.6, lateral: 0.45 },
] as const;

export function planTornadoTouchdown(seed: number, hasNumberToken: boolean): TornadoTouchdown {
  const random = createRandom(seed);
  if (hasNumberToken) {
    // Keep numbered hexes clear of the center number disc (and the funnel column above it)
    // by sampling across both left and right arcs inside the hex.
    const mirrored = random() < 0.5;
    const horizontalMagnitude = 13 + random() * 14;
    const horizontal = formatNumber(mirrored ? -horizontalMagnitude : horizontalMagnitude);
    const vertical = formatNumber(6 + random() * 26);
    return { horizontal, vertical, mirrored };
  }
  const angle = (0.05 + random() * 0.9) * Math.PI;
  const radius = 6 + random() * 24;
  const horizontal = formatNumber(Math.max(-26, Math.min(26, Math.cos(angle) * radius)));
  const vertical = formatNumber(Math.max(6, Math.min(31, Math.sin(angle) * radius)));
  return { horizontal, vertical, mirrored: horizontal < 0 };
}

export function tornadoTokenOrigin(tile: Point, touchdown: TornadoTouchdown): Point {
  const tipOffsetX = touchdown.mirrored
    ? -TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET
    : TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET;
  return {
    x: formatNumber(tile.x + touchdown.horizontal - tipOffsetX),
    y: formatNumber(tile.y + touchdown.vertical - TORNADO_FUNNEL_GROUND_OFFSET),
  };
}

export function planTornadoTravelWeave(
  horizontal: number,
  vertical: number,
  seed = 1,
  mirrored = false,
): TornadoTravelWeave {
  const random = createRandom(seed);
  const distance = Math.hypot(horizontal, vertical) || 1;
  const perpendicularX = -vertical / distance;
  const perpendicularY = horizontal / distance;
  const weaveSign = random() < 0.5 ? 1 : -1;
  const swayScale = 0.7 + random() * 0.55;
  const sway = Math.min(11.5, distance * 0.13) * swayScale * weaveSign;
  const horizontalRatio = Math.abs(horizontal) / distance;
  // FUNNEL_PATH bends naturally top-left (~-12 deg), so balance left vs. right lean in local space.
  const effectiveHorizontal = mirrored ? -horizontal : horizontal;
  const leanAngle = effectiveHorizontal === 0
    ? 0
    : effectiveHorizontal < 0
      ? -Math.round(80 * horizontalRatio) / 10
      : Math.round(135 * horizontalRatio) / 10;

  const pointAtShare = (share: number): Point => {
    const remaining = 1 - share;
    const wave = Math.sin(share * Math.PI * 2) * sway * 0.78;
    return {
      x: horizontal * remaining + perpendicularX * wave,
      y: vertical * remaining + perpendicularY * wave,
    };
  };

  const midFirst = pointAtShare(0.34);
  const midSecond = pointAtShare(0.68);
  const puffs = TRAIL_STEPS.map(step => {
    const point = pointAtShare(step.share);
    const jitter = (random() - 0.5) * 3.2;
    return {
      horizontal: formatNumber(point.x + perpendicularX * (step.lateral * 3 * weaveSign + jitter)),
      vertical: formatNumber(point.y + perpendicularY * (step.lateral * 3 * weaveSign + jitter)),
      delay: step.delay,
      radius: step.radius,
      fromSource: step.share < 0.5,
    };
  });

  const windArcs = [0.28, 0.64].map((share, index) => {
    const start = pointAtShare(share - 0.12);
    const control = pointAtShare(share);
    const end = pointAtShare(share + 0.12);
    const bend = (index === 0 ? 1 : -1) * weaveSign * (7 + random() * 3);
    const cx = formatNumber(control.x + perpendicularX * bend);
    const cy = formatNumber(control.y + perpendicularY * bend);
    return {
      path: `M${formatNumber(start.x)} ${formatNumber(start.y)} Q${cx} ${cy} ${formatNumber(end.x)} ${formatNumber(end.y)}`,
      delay: Math.round(share * TORNADO_TRAVEL_DURATION) - 60,
      fromSource: share < 0.5,
    };
  });

  return { midFirst, midSecond, leanAngle, puffs, windArcs };
}

export function planTornadoImpact(seed: number): TornadoImpactPuff[] {
  const random = createRandom(seed);
  return Array.from({ length: 4 }, () => {
    const angle = random() * Math.PI * 2;
    const distance = 8 + random() * 12;
    const delay = Math.round(random() * 90);
    const radius = 8 + random() * 5;
    return {
      horizontal: Math.cos(angle) * distance,
      vertical: TORNADO_FUNNEL_GROUND_OFFSET + Math.sin(angle) * distance * 0.4 - 2,
      radius,
      delay,
    };
  });
}
