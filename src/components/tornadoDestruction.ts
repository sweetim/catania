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
  | { kind: "settlement" | "city"; playerColor: string; position: Point; funnel: Point; impactDelay: number; order: number; seed: number }
  | { kind: "road" | "ship"; playerColor: string; position: Point; funnel: Point; impactDelay: number; order: number; seed: number; rotation: number; route: { start: Point; end: Point } };

export type TornadoImpactPuff = { horizontal: number; vertical: number; radius: number; delay: number };

export const TORNADO_TRAVEL_DURATION = 800;
export const TORNADO_ENTER_DURATION = 520;
export const TORNADO_SHATTER_DELAY = 130;
export const TORNADO_FUNNEL_GROUND_HORIZONTAL_OFFSET = 15.6;
export const TORNADO_FUNNEL_GROUND_OFFSET = 29.5;
export const TORNADO_IMPACT_LIFETIME = 1150;
export const TORNADO_BURST_LIFETIME = 1850;
export const TORNADO_FRAGMENT_OUTLINE = "#3b1610";

const CREAM_FRAGMENT = "#fff7df";
const SHIP_SCALE = 0.65;
const SPIRAL_SAMPLES = [0.12, 0.477, 0.705, 1] as const;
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
  let state = seed >>> 0;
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

function rotatePoints(points: readonly Coordinate[], degrees: number, scale = 1): Point[] {
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return points.map(([horizontal, vertical]) => ({
    x: horizontal * scale * cosine - vertical * scale * sine,
    y: horizontal * scale * sine + vertical * scale * cosine,
  }));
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
  context: { index: number; rotation: number; scale: number; playerColor: string; funnel: Point; shatterDelay: number; random: () => number },
): TornadoFragment {
  const rotated = rotatePoints(source.points, context.rotation, context.scale);
  const centroid = polygonCentroid(rotated);
  const offsetX = centroid.x - context.funnel.x;
  const offsetY = centroid.y - context.funnel.y;
  const radius = Math.hypot(offsetX, offsetY) || 1;
  const outwardX = offsetX / radius;
  const outwardY = offsetY / radius;
  const reach = SCATTER_REACH.minimum + context.random() * SCATTER_REACH.span;
  const tangential = SCATTER_TANGENTIAL.minimum + context.random() * SCATTER_TANGENTIAL.span;
  const scatterX = outwardX * reach - outwardY * tangential;
  const scatterY = outwardY * reach + outwardX * tangential + (context.random() - 0.5) * SCATTER_JITTER;
  const spiralRadius = Math.hypot(offsetX + scatterX, offsetY + scatterY);
  const startAngle = Math.atan2(offsetY + scatterY, offsetX + scatterX);
  const turn = ((100 + context.random() * 50) * Math.PI) / 180;
  const lift = 26 + context.random() * 12;
  const spiral = SPIRAL_SAMPLES.map(sample => {
    const dive = smoothstep(sample);
    const angle = startAngle - turn * (0.15 * sample + 0.85 * dive);
    const sampleRadius = spiralRadius * (1 - dive) + 1.2 * dive;
    const rise = lift * smoothstep((sample - 0.45) / 0.55);
    return {
      x: context.funnel.x + Math.cos(angle) * sampleRadius,
      y: context.funnel.y + Math.sin(angle) * sampleRadius - rise,
    };
  });
  const spin = -(300 + context.random() * 280);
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
    "--spin": `${Math.round(spin)}deg`,
    "--spin-mid": `${Math.round(spin * 0.45)}deg`,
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
  const { rotation, scale, route } = match(input)
    .with({ kind: "road" }, ({ route: road }) => ({
      rotation: roadDirectionAngle(road.start, road.end),
      scale: 1,
      route: { start: { x: road.start.x - input.position.x, y: road.start.y - input.position.y }, end: { x: road.end.x - input.position.x, y: road.end.y - input.position.y } },
    }))
    .with({ kind: "ship" }, ({ rotation: shipRotation }) => ({ rotation: shipRotation, scale: SHIP_SCALE, route: null }))
    .otherwise(() => ({ rotation: 0, scale: 1, route: null }));
  const random = createRandom(input.seed);
  const pieceDelay = 80 + input.order * 40 + Math.floor(random() * 24);
  const shatterDelay = input.impactDelay + pieceDelay + TORNADO_SHATTER_DELAY;
  const context = { rotation, scale, playerColor: input.playerColor, funnel: { x: input.funnel.x - input.position.x, y: input.funnel.y - input.position.y }, shatterDelay, random };
  const isRoute = isTornadoRoute(input.kind);
  const fragments = (isRoute ? ROAD_FRAGMENTS : SETTLEMENT_FRAGMENTS).map((fragment, index) => planFragment(fragment, { ...context, index }));
  const debrisVerticalOffset = isRoute ? 0 : 7;
  for (const debris of DEBRIS_FRAGMENTS) {
    const scattered = rotatePoints(debris.points, random() * 360).map(point => ({
      x: point.x + (random() - 0.5) * 16,
      y: point.y + (random() - 0.5) * 8 + debrisVerticalOffset,
    }));
    fragments.push(planFragment({ role: debris.role, points: scattered.map(point => [point.x, point.y] as Coordinate) }, { ...context, index: fragments.length }));
  }
  return { pieceDelay, rotation, scale, route, fragments };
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
