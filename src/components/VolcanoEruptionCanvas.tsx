import { memo, useEffect, useEffectEvent, useMemo, useRef } from "react";

type CubicBezierCurve = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

type OpacityStop = {
  ratio: number;
  opacity: number;
};

type ScalarStop = {
  ratio: number;
  value: number;
};

type VolcanoStreamGeometry = {
  lavaCubic: readonly [number, number, number, number, number, number, number, number];
  branchQuadratic: readonly [number, number, number, number, number, number] | null;
};

type VolcanoStrikeGeometry = {
  x: number;
  y: number;
  effect: "destroyed" | "downgraded" | "spared" | "none";
  affectedPlayerColor: string;
};

type VolcanoDestroyedRoadGeometry = {
  x: number;
  y: number;
  rotation: number;
  color: string;
};

type VolcanoEruptionCanvasProps = {
  cropBox: { x: number; y: number; width: number; height: number };
  eruptionId: number;
  craterHorizontal: number;
  craterVertical: number;
  streams: readonly VolcanoStreamGeometry[];
  strikes: readonly VolcanoStrikeGeometry[];
  destroyedRoads: readonly VolcanoDestroyedRoadGeometry[];
  citySilhouettePath: string;
  settlementSilhouettePath: string;
  onAnimationSettled: () => void;
};

const CRATER_EMBERS = [
  { horizontal: -18, vertical: -30, size: 2.3, delay: 40 },
  { horizontal: 16, vertical: -34, size: 2.1, delay: 75 },
  { horizontal: -27, vertical: -19, size: 1.8, delay: 110 },
  { horizontal: 25, vertical: -22, size: 1.9, delay: 90 },
  { horizontal: -7, vertical: -39, size: 2.2, delay: 55 },
  { horizontal: 9, vertical: -37, size: 1.7, delay: 130 },
  { horizontal: 0, vertical: -42, size: 2.4, delay: 20 },
] as const;

const CRATER_SMOKE_PUFFS = [
  { horizontal: -7, vertical: -26, radius: 9.5, delay: 30 },
  { horizontal: 6, vertical: -34, radius: 12, delay: 110 },
  { horizontal: -2, vertical: -44, radius: 14, delay: 190 },
] as const;

const IMPACT_SPARKS = [
  { horizontal: -20, vertical: -16, delay: 700 },
  { horizontal: 21, vertical: -14, delay: 730 },
  { horizontal: -23, vertical: 9, delay: 760 },
  { horizontal: 19, vertical: 15, delay: 720 },
  { horizontal: -6, vertical: -24, delay: 750 },
  { horizontal: 7, vertical: 21, delay: 780 },
] as const;

const DEBRIS_SHARDS = [
  { horizontal: -24, vertical: -22, rotate: -55, delay: 700 },
  { horizontal: 26, vertical: -18, rotate: 48, delay: 720 },
  { horizontal: -28, vertical: 6, rotate: -72, delay: 740 },
  { horizontal: 25, vertical: 12, rotate: 64, delay: 730 },
  { horizontal: -10, vertical: -30, rotate: -30, delay: 710 },
  { horizontal: 12, vertical: 24, rotate: 40, delay: 760 },
] as const;

const ROAD_DEBRIS_SHARDS = [
  { horizontal: -18, vertical: -14, rotate: -48, delay: 710 },
  { horizontal: 19, vertical: -12, rotate: 52, delay: 735 },
  { horizontal: -16, vertical: 14, rotate: -65, delay: 755 },
  { horizontal: 17, vertical: 13, rotate: 60, delay: 745 },
] as const;

const BUILDING_ASH_PUFFS = [
  { x: -4, y: -4, radius: 9, fill: "#3f2722", moveX: -8, moveY: -24, delay: 720 },
  { x: 5, y: -2, radius: 10.5, fill: "#5c3d36", moveX: 9, moveY: -30, delay: 790 },
] as const;

const IMPACT_POOL_PATH_DATA =
  "M-16 -2 C-17 -11, -8 -18, 2 -14 C11 -17, 19 -8, 16 1 C19 10, 10 18, 1 15 C-8 19, -18 11, -16 2 Z";
const DEBRIS_SHARD_PATH_DATA = "M-4 -2 L4 -3 L2 3 L-3 2 Z";
const ROAD_DEBRIS_SHARD_PATH_DATA = "M-3.5 -2 L3.5 -2.5 L2 2.5 L-2.5 2 Z";

const LAVA_CURVE: CubicBezierCurve = { x1: 0.24, y1: 0.82, x2: 0.3, y2: 1 };
const CRATER_CURVE: CubicBezierCurve = { x1: 0.16, y1: 1, x2: 0.3, y2: 1 };
const SMOKE_CURVE: CubicBezierCurve = { x1: 0.22, y1: 0.72, x2: 0.32, y2: 1 };
const EMBER_CURVE: CubicBezierCurve = { x1: 0.18, y1: 0.84, x2: 0.3, y2: 1 };
const POOL_CURVE: CubicBezierCurve = { x1: 0.18, y1: 0.82, x2: 0.28, y2: 1 };
const PIECE_CURVE: CubicBezierCurve = { x1: 0.22, y1: 0.8, x2: 0.32, y2: 1 };

const LAVA_MAIN_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.08, opacity: 0.95 },
  { ratio: 0.38, opacity: 0.96 },
  { ratio: 0.72, opacity: 0.72 },
  { ratio: 1, opacity: 0 },
];
const LAVA_CORE_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.1, opacity: 1 },
  { ratio: 0.42, opacity: 0.96 },
  { ratio: 0.68, opacity: 0.45 },
  { ratio: 1, opacity: 0 },
];
const LAVA_BRANCH_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.18, opacity: 0.75 },
  { ratio: 0.48, opacity: 0.65 },
  { ratio: 1, opacity: 0 },
];
const SMOKE_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.22, opacity: 0.56 },
  { ratio: 0.65, opacity: 0.34 },
  { ratio: 1, opacity: 0 },
];
const SMOKE_PROGRESS_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0 },
  { ratio: 0.22, value: 0.35 },
  { ratio: 0.65, value: 0.8 },
  { ratio: 1, value: 1 },
];
const SMOKE_SCALE_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0.35 },
  { ratio: 0.22, value: 0.85 },
  { ratio: 0.65, value: 1.25 },
  { ratio: 1, value: 1.55 },
];
const HEAT_RING_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.18, opacity: 0.9 },
  { ratio: 1, opacity: 0 },
];
const HEAT_RING_SCALE_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0.35 },
  { ratio: 0.18, value: 0.8 },
  { ratio: 1, value: 2.15 },
];
const CRATER_FLARE_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.18, opacity: 1 },
  { ratio: 0.48, opacity: 0.82 },
  { ratio: 1, opacity: 0 },
];
const CRATER_FLARE_SCALE_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0.35 },
  { ratio: 0.18, value: 1.32 },
  { ratio: 0.48, value: 1.05 },
  { ratio: 1, value: 0.65 },
];
const IMPACT_POOL_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.22, opacity: 0.95 },
  { ratio: 0.55, opacity: 0.78 },
  { ratio: 1, opacity: 0 },
];
const IMPACT_POOL_SCALE_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0.2 },
  { ratio: 0.22, value: 1.16 },
  { ratio: 0.55, value: 1.02 },
  { ratio: 1, value: 0.92 },
];
const DESTROYED_PIECE_OPACITY_STOPS: readonly OpacityStop[] = [
  { ratio: 0, opacity: 0 },
  { ratio: 0.1, opacity: 1 },
  { ratio: 0.24, opacity: 1 },
  { ratio: 0.38, opacity: 0.94 },
  { ratio: 1, opacity: 0 },
];
const DESTROYED_PIECE_X_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0 },
  { ratio: 0.1, value: -4 },
  { ratio: 0.24, value: 4 },
  { ratio: 0.38, value: -3 },
  { ratio: 1, value: 0 },
];
const DESTROYED_PIECE_Y_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0 },
  { ratio: 0.1, value: -2 },
  { ratio: 0.24, value: 2 },
  { ratio: 0.38, value: -1 },
  { ratio: 1, value: 14 },
];
const DESTROYED_PIECE_SCALE_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 1.04 },
  { ratio: 0.1, value: 1.1 },
  { ratio: 0.24, value: 1.08 },
  { ratio: 0.38, value: 0.96 },
  { ratio: 1, value: 0.38 },
];
const DESTROYED_PIECE_ROTATION_STOPS: readonly ScalarStop[] = [
  { ratio: 0, value: 0 },
  { ratio: 0.1, value: -6 },
  { ratio: 0.24, value: 6 },
  { ratio: 0.38, value: -5 },
  { ratio: 1, value: 14 },
];

function evaluateCubicBezierY(curve: CubicBezierCurve, input: number): number {
  const clamped = Math.max(0, Math.min(1, input));
  if (clamped <= 0) return 0;
  if (clamped >= 1) return 1;
  let low = 0;
  let high = 1;
  let parameter = clamped;
  for (let iteration = 0; iteration < 8; iteration++) {
    const inverse = 1 - parameter;
    const sampleX =
      3 * inverse * inverse * parameter * curve.x1 +
      3 * inverse * parameter * parameter * curve.x2 +
      parameter * parameter * parameter;
    if (sampleX < clamped) low = parameter;
    else high = parameter;
    parameter = (low + high) * 0.5;
  }
  const inverse = 1 - parameter;
  return (
    3 * inverse * inverse * parameter * curve.y1 +
    3 * inverse * parameter * parameter * curve.y2 +
    parameter * parameter * parameter
  );
}

function interpolateScalarStops(ratio: number, curve: CubicBezierCurve, stops: readonly ScalarStop[]): number {
  if (ratio <= stops[0]!.ratio) return stops[0]!.value;
  for (let index = 1; index < stops.length; index++) {
    const previous = stops[index - 1]!;
    const current = stops[index]!;
    if (ratio <= current.ratio) {
      const localRatio = (ratio - previous.ratio) / (current.ratio - previous.ratio);
      const eased = evaluateCubicBezierY(curve, localRatio);
      return previous.value + (current.value - previous.value) * eased;
    }
  }
  return stops[stops.length - 1]!.value;
}

function interpolateOpacityStops(ratio: number, curve: CubicBezierCurve, stops: readonly OpacityStop[]): number {
  if (ratio <= stops[0]!.ratio) return stops[0]!.opacity;
  for (let index = 1; index < stops.length; index++) {
    const previous = stops[index - 1]!;
    const current = stops[index]!;
    if (ratio <= current.ratio) {
      const localRatio = (ratio - previous.ratio) / (current.ratio - previous.ratio);
      const eased = evaluateCubicBezierY(curve, localRatio);
      return previous.opacity + (current.opacity - previous.opacity) * eased;
    }
  }
  return stops[stops.length - 1]!.opacity;
}

function measureCubicArcLength(points: readonly [number, number, number, number, number, number, number, number]): number {
  const [startX, startY, firstControlX, firstControlY, secondControlX, secondControlY, endX, endY] = points;
  let length = 0;
  let previousX = startX;
  let previousY = startY;
  const steps = 24;
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    const inverse = 1 - t;
    const pointX =
      inverse * inverse * inverse * startX +
      3 * inverse * inverse * t * firstControlX +
      3 * inverse * t * t * secondControlX +
      t * t * t * endX;
    const pointY =
      inverse * inverse * inverse * startY +
      3 * inverse * inverse * t * firstControlY +
      3 * inverse * t * t * secondControlY +
      t * t * t * endY;
    length += Math.hypot(pointX - previousX, pointY - previousY);
    previousX = pointX;
    previousY = pointY;
  }
  return length;
}

function measureQuadraticArcLength(points: readonly [number, number, number, number, number, number]): number {
  const [startX, startY, controlX, controlY, endX, endY] = points;
  let length = 0;
  let previousX = startX;
  let previousY = startY;
  const steps = 20;
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    const inverse = 1 - t;
    const pointX = inverse * inverse * startX + 2 * inverse * t * controlX + t * t * endX;
    const pointY = inverse * inverse * startY + 2 * inverse * t * controlY + t * t * endY;
    length += Math.hypot(pointX - previousX, pointY - previousY);
    previousX = pointX;
    previousY = pointY;
  }
  return length;
}

function drawLavaPathStroke(
  context: CanvasRenderingContext2D,
  path: Path2D,
  arcLength: number,
  color: string,
  lineWidth: number,
  opacity: number,
  revealRatio: number,
) {
  if (opacity <= 0.005 || revealRatio <= 0.005) return;
  const dashLength = arcLength * 1.04;
  context.save();
  context.globalAlpha = opacity;
  context.strokeStyle = color;
  context.lineWidth = lineWidth;
  context.lineCap = "round";
  if (revealRatio < 0.999) {
    context.setLineDash([dashLength, dashLength]);
    context.lineDashOffset = dashLength * (1 - revealRatio);
  }
  context.stroke(path);
  context.restore();
}

export const VolcanoEruptionCanvas = memo(function VolcanoEruptionCanvas({
  cropBox,
  eruptionId,
  craterHorizontal,
  craterVertical,
  streams,
  strikes,
  destroyedRoads,
  citySilhouettePath,
  settlementSilhouettePath,
  onAnimationSettled,
}: VolcanoEruptionCanvasProps) {
  const canvasReference = useRef<HTMLCanvasElement>(null);
  const handleSettled = useEffectEvent(onAnimationSettled);

  const preparedGeometry = useMemo(() => {
    const impactPoolPath = new Path2D(IMPACT_POOL_PATH_DATA);
    const cityPath = new Path2D(citySilhouettePath);
    const settlementPath = new Path2D(settlementSilhouettePath);
    const debrisShardPath = new Path2D(DEBRIS_SHARD_PATH_DATA);
    const roadDebrisShardPath = new Path2D(ROAD_DEBRIS_SHARD_PATH_DATA);
    const buildingCrackPath = new Path2D("M-5 -8 L1 -1 L-3 3 L4 9");
    const roadCrackPath = new Path2D("M-3 -6 L2 0 L-2 6");

    const streamPaths = streams.map((stream) => {
      const [startX, startY, firstControlX, firstControlY, secondControlX, secondControlY, endX, endY] = stream.lavaCubic;
      const lavaPath = new Path2D();
      lavaPath.moveTo(startX, startY);
      lavaPath.bezierCurveTo(firstControlX, firstControlY, secondControlX, secondControlY, endX, endY);
      const lavaLength = Math.max(1, measureCubicArcLength(stream.lavaCubic));

      let branchPath: Path2D | null = null;
      let branchLength = 0;
      if (stream.branchQuadratic) {
        const [branchStartX, branchStartY, branchControlX, branchControlY, branchEndX, branchEndY] = stream.branchQuadratic;
        branchPath = new Path2D();
        branchPath.moveTo(branchStartX, branchStartY);
        branchPath.quadraticCurveTo(branchControlX, branchControlY, branchEndX, branchEndY);
        branchLength = Math.max(1, measureQuadraticArcLength(stream.branchQuadratic));
      }
      return { lavaPath, lavaLength, branchPath, branchLength };
    });

    return {
      impactPoolPath,
      cityPath,
      settlementPath,
      debrisShardPath,
      roadDebrisShardPath,
      buildingCrackPath,
      roadCrackPath,
      streamPaths,
    };
  }, [streams, citySilhouettePath, settlementSilhouettePath]);

  const latestFrameStateReference = useRef({
    cropBox,
    craterHorizontal,
    craterVertical,
    strikes,
    destroyedRoads,
    preparedGeometry,
  });
  latestFrameStateReference.current = {
    cropBox,
    craterHorizontal,
    craterVertical,
    strikes,
    destroyedRoads,
    preparedGeometry,
  };

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      handleSettled();
      return;
    }

    const canvas = canvasReference.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let frameHandle = 0;
    let settledNotified = false;
    const startTime = performance.now();

    const renderFrame = (now: number) => {
      const elapsed = now - startTime;
      if (elapsed >= 2160 && !settledNotified) {
        settledNotified = true;
        handleSettled();
      }

      const {
        cropBox: currentCropBox,
        craterHorizontal: currentCraterHorizontal,
        craterVertical: currentCraterVertical,
        strikes: currentStrikes,
        destroyedRoads: currentDestroyedRoads,
        preparedGeometry: currentPreparedGeometry,
      } = latestFrameStateReference.current;

      const clientWidth = canvas.clientWidth;
      const clientHeight = canvas.clientHeight;
      if (clientWidth > 0 && clientHeight > 0) {
        const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        const targetWidth = Math.max(1, Math.round(clientWidth * pixelRatio));
        const targetHeight = Math.max(1, Math.round(clientHeight * pixelRatio));
        if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
          canvas.width = targetWidth;
          canvas.height = targetHeight;
        }
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.clearRect(0, 0, canvas.width, canvas.height);

        if (elapsed >= 2450) {
          return;
        }

        const scaleHorizontal = targetWidth / currentCropBox.width;
        const scaleVertical = targetHeight / currentCropBox.height;
        context.setTransform(
          scaleHorizontal,
          0,
          0,
          scaleVertical,
          -currentCropBox.x * scaleHorizontal,
          -currentCropBox.y * scaleVertical,
        );

        // 1. Curved molten lava streams and side branches
        for (const stream of currentPreparedGeometry.streamPaths) {
          if (stream.branchPath && elapsed >= 360 && elapsed <= 2110) {
            const branchRatio = (elapsed - 360) / 1750;
            const branchOpacity = interpolateOpacityStops(branchRatio, LAVA_CURVE, LAVA_BRANCH_OPACITY_STOPS);
            const branchReveal = branchRatio >= 0.48
              ? 1
              : evaluateCubicBezierY(LAVA_CURVE, branchRatio / 0.48);
            drawLavaPathStroke(context, stream.branchPath, stream.branchLength, "#ff6b1a", 6.4, branchOpacity * 0.36, branchReveal);
            drawLavaPathStroke(context, stream.branchPath, stream.branchLength, "#e84812", 2.8, branchOpacity, branchReveal);
          }

          if (elapsed >= 120 && elapsed <= 2220) {
            const crustRatio = (elapsed - 120) / 2100;
            const crustOpacity = interpolateOpacityStops(crustRatio, LAVA_CURVE, LAVA_MAIN_OPACITY_STOPS);
            const crustReveal = crustRatio >= 0.38
              ? 1
              : evaluateCubicBezierY(LAVA_CURVE, crustRatio / 0.38);
            drawLavaPathStroke(context, stream.lavaPath, stream.lavaLength, "#4a160c", 8.2, crustOpacity, crustReveal);
          }

          if (elapsed >= 150 && elapsed <= 2150) {
            const bodyRatio = (elapsed - 150) / 2000;
            const bodyOpacity = interpolateOpacityStops(bodyRatio, LAVA_CURVE, LAVA_MAIN_OPACITY_STOPS);
            const bodyReveal = bodyRatio >= 0.38
              ? 1
              : evaluateCubicBezierY(LAVA_CURVE, bodyRatio / 0.38);
            drawLavaPathStroke(context, stream.lavaPath, stream.lavaLength, "#ff6b1a", 10, bodyOpacity * 0.42, bodyReveal);
            drawLavaPathStroke(context, stream.lavaPath, stream.lavaLength, "#e84812", 5.2, bodyOpacity, bodyReveal);
          }

          if (elapsed >= 190 && elapsed <= 1990) {
            const coreRatio = (elapsed - 190) / 1800;
            const coreOpacity = interpolateOpacityStops(coreRatio, LAVA_CURVE, LAVA_CORE_OPACITY_STOPS);
            const coreReveal = coreRatio >= 0.42
              ? 1
              : evaluateCubicBezierY(LAVA_CURVE, coreRatio / 0.42);
            drawLavaPathStroke(context, stream.lavaPath, stream.lavaLength, "#ffe26a", 2.0, coreOpacity, coreReveal);
          }
        }

        // 2. Crater flare, rising ash smoke plume, and arcing embers
        if (elapsed <= 1150) {
          const flareRatio = elapsed / 1150;
          const flareOpacity = interpolateOpacityStops(flareRatio, CRATER_CURVE, CRATER_FLARE_OPACITY_STOPS);
          const flareScale = interpolateScalarStops(flareRatio, CRATER_CURVE, CRATER_FLARE_SCALE_STOPS);
          if (flareOpacity > 0.005) {
            context.save();
            context.translate(currentCraterHorizontal, currentCraterVertical);
            context.scale(flareScale, flareScale * 0.5);
            context.globalAlpha = flareOpacity;
            const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 22);
            gradient.addColorStop(0, "rgba(255, 251, 224, 1)");
            gradient.addColorStop(0.38, "rgba(255, 179, 44, 0.92)");
            gradient.addColorStop(0.72, "rgba(255, 77, 10, 0.58)");
            gradient.addColorStop(1, "rgba(255, 77, 10, 0)");
            context.fillStyle = gradient;
            context.beginPath();
            context.arc(0, 0, 22, 0, Math.PI * 2);
            context.fill();
            context.restore();
          }
        }

        for (let index = 0; index < CRATER_SMOKE_PUFFS.length; index++) {
          const puff = CRATER_SMOKE_PUFFS[index]!;
          if (elapsed < puff.delay || elapsed > puff.delay + 1650) continue;
          const smokeRatio = (elapsed - puff.delay) / 1650;
          const smokeOpacity = interpolateOpacityStops(smokeRatio, SMOKE_CURVE, SMOKE_OPACITY_STOPS);
          const smokeOffsetProgress = interpolateScalarStops(smokeRatio, SMOKE_CURVE, SMOKE_PROGRESS_STOPS);
          const smokeScale = interpolateScalarStops(smokeRatio, SMOKE_CURVE, SMOKE_SCALE_STOPS);
          if (smokeOpacity > 0.005) {
            context.save();
            context.globalAlpha = smokeOpacity;
            context.fillStyle = index % 2 === 0 ? "#47302c" : "#6b4d46";
            context.beginPath();
            context.arc(
              currentCraterHorizontal + puff.horizontal * smokeOffsetProgress,
              currentCraterVertical - 2 + puff.vertical * smokeOffsetProgress,
              puff.radius * smokeScale,
              0,
              Math.PI * 2,
            );
            context.fill();
            context.restore();
          }
        }

        for (let index = 0; index < CRATER_EMBERS.length; index++) {
          const ember = CRATER_EMBERS[index]!;
          if (elapsed < ember.delay || elapsed > ember.delay + 1100) continue;
          const emberRatio = (elapsed - ember.delay) / 1100;
          let emberOpacity = 0;
          let offsetX = 0;
          let offsetY = 0;
          let emberScale = 0.4;
          if (emberRatio <= 0.16) {
            const eased = evaluateCubicBezierY(EMBER_CURVE, emberRatio / 0.16);
            emberOpacity = eased;
            offsetX = ember.horizontal * 0.35 * eased;
            offsetY = ember.vertical * 0.5 * eased;
            emberScale = 0.4 + 0.75 * eased;
          } else if (emberRatio <= 0.7) {
            const eased = evaluateCubicBezierY(EMBER_CURVE, (emberRatio - 0.16) / 0.54);
            emberOpacity = 1 - 0.15 * eased;
            offsetX = ember.horizontal * (0.35 + 0.53 * eased);
            offsetY = ember.vertical * (0.5 + 0.46 * eased);
            emberScale = 1.15 - 0.3 * eased;
          } else {
            const eased = evaluateCubicBezierY(EMBER_CURVE, (emberRatio - 0.7) / 0.3);
            emberOpacity = 0.85 * (1 - eased);
            offsetX = ember.horizontal * (0.88 + 0.12 * eased);
            offsetY = ember.vertical * 0.96 + (ember.vertical * 0.04 + 8) * eased;
            emberScale = 0.85 - 0.55 * eased;
          }
          if (emberOpacity > 0.005) {
            context.save();
            context.globalAlpha = emberOpacity;
            context.fillStyle = index % 2 === 0 ? "#ffe26a" : "#ff7a1a";
            context.beginPath();
            context.arc(
              currentCraterHorizontal + offsetX,
              currentCraterVertical - 2 + offsetY,
              ember.size * emberScale,
              0,
              Math.PI * 2,
            );
            context.fill();
            context.restore();
          }
        }

        // 3. Destroyed roads connected to struck corners
        for (const road of currentDestroyedRoads) {
          if (elapsed >= 690 && elapsed <= 1640) {
            const ringRatio = (elapsed - 690) / 950;
            const ringOpacity = interpolateOpacityStops(ringRatio, CRATER_CURVE, HEAT_RING_OPACITY_STOPS);
            const ringScale = interpolateScalarStops(ringRatio, CRATER_CURVE, HEAT_RING_SCALE_STOPS);
            if (ringOpacity > 0.005) {
              context.save();
              context.globalAlpha = ringOpacity;
              context.strokeStyle = "#ff6b1a";
              context.lineWidth = 2.2;
              context.beginPath();
              context.arc(road.x, road.y, 16 * ringScale, 0, Math.PI * 2);
              context.stroke();
              context.restore();
            }
          }

          if (elapsed >= 640 && elapsed <= 1540) {
            const pieceRatio = (elapsed - 640) / 900;
            const pieceOpacity = interpolateOpacityStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_OPACITY_STOPS);
            if (pieceOpacity > 0.005) {
              const offsetX = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_X_STOPS);
              const offsetY = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_Y_STOPS);
              const pieceScale = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_SCALE_STOPS);
              const pieceRotate = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_ROTATION_STOPS);
              context.save();
              context.globalAlpha = pieceOpacity;
              context.translate(road.x + offsetX, road.y + offsetY);
              context.rotate(((pieceRotate + road.rotation) * Math.PI) / 180);
              context.scale(pieceScale, pieceScale);
              context.fillStyle = road.color;
              context.strokeStyle = "#3b120a";
              context.lineWidth = 1.5;
              context.beginPath();
              context.roundRect(-22, -5, 44, 10, 4);
              context.fill();
              context.stroke();
              context.strokeStyle = "#ffe26a";
              context.lineWidth = 2;
              context.lineCap = "round";
              context.lineJoin = "round";
              context.stroke(currentPreparedGeometry.roadCrackPath);
              context.restore();
            }
          }

          for (let index = 0; index < ROAD_DEBRIS_SHARDS.length; index++) {
            const shard = ROAD_DEBRIS_SHARDS[index]!;
            if (elapsed < shard.delay || elapsed > shard.delay + 920) continue;
            const shardRatio = (elapsed - shard.delay) / 920;
            let shardOpacity = 0;
            let progress = 0;
            let shardScale = 0.6;
            let rotateFactor = 0;
            if (shardRatio <= 0.16) {
              const eased = evaluateCubicBezierY(CRATER_CURVE, shardRatio / 0.16);
              shardOpacity = eased;
              progress = 0.3 * eased;
              shardScale = 0.6 + 0.5 * eased;
              rotateFactor = 0.4 * eased;
            } else {
              const eased = evaluateCubicBezierY(CRATER_CURVE, (shardRatio - 0.16) / 0.84);
              shardOpacity = 1 - eased;
              progress = 0.3 + 0.7 * eased;
              shardScale = 1.1 - 0.75 * eased;
              rotateFactor = 0.4 + 0.6 * eased;
            }
            if (shardOpacity > 0.005) {
              context.save();
              context.globalAlpha = shardOpacity;
              context.translate(road.x + shard.horizontal * progress, road.y + shard.vertical * progress);
              context.rotate(((shard.rotate * rotateFactor) * Math.PI) / 180);
              context.scale(shardScale, shardScale);
              context.fillStyle = index % 2 === 0 ? road.color : "#ff7a1a";
              context.strokeStyle = "#3b120a";
              context.lineWidth = 0.9;
              context.fill(currentPreparedGeometry.roadDebrisShardPath);
              context.stroke(currentPreparedGeometry.roadDebrisShardPath);
              context.restore();
            }
          }

          if (elapsed >= 740 && elapsed <= 1940) {
            const ashRatio = (elapsed - 740) / 1200;
            const ashOpacity = interpolateOpacityStops(ashRatio, SMOKE_CURVE, SMOKE_OPACITY_STOPS);
            const ashProgress = interpolateScalarStops(ashRatio, SMOKE_CURVE, SMOKE_PROGRESS_STOPS);
            const ashScale = interpolateScalarStops(ashRatio, SMOKE_CURVE, SMOKE_SCALE_STOPS);
            if (ashOpacity > 0.005) {
              context.save();
              context.globalAlpha = ashOpacity;
              context.fillStyle = "#47302c";
              context.beginPath();
              context.arc(road.x + 4 * ashProgress, road.y - 2 - 22 * ashProgress, 8.5 * ashScale, 0, Math.PI * 2);
              context.fill();
              context.restore();
            }
          }
        }

        // 4. Corner impacts, splash pools, sparks, and destroyed buildings
        for (const strike of currentStrikes) {
          const severeImpact = strike.effect === "destroyed" || strike.effect === "downgraded";
          const sparedImpact = strike.effect === "spared";

          if (elapsed >= 690 && elapsed <= 1640) {
            const ringRatio = (elapsed - 690) / 950;
            const ringOpacity = interpolateOpacityStops(ringRatio, CRATER_CURVE, HEAT_RING_OPACITY_STOPS);
            const ringScale = interpolateScalarStops(ringRatio, CRATER_CURVE, HEAT_RING_SCALE_STOPS);
            if (ringOpacity > 0.005) {
              context.save();
              context.globalAlpha = ringOpacity;
              context.strokeStyle = sparedImpact ? "#f5d76e" : "#ff6b1a";
              context.lineWidth = severeImpact ? 3 : 2.2;
              context.beginPath();
              context.arc(strike.x, strike.y, (severeImpact ? 22 : 17) * ringScale, 0, Math.PI * 2);
              context.stroke();
              context.restore();
            }
          }

          if (severeImpact && elapsed >= 800 && elapsed <= 1650) {
            const ringRatio = (elapsed - 800) / 850;
            const ringOpacity = interpolateOpacityStops(ringRatio, CRATER_CURVE, HEAT_RING_OPACITY_STOPS);
            const ringScale = interpolateScalarStops(ringRatio, CRATER_CURVE, HEAT_RING_SCALE_STOPS);
            if (ringOpacity > 0.005) {
              context.save();
              context.globalAlpha = ringOpacity;
              context.strokeStyle = "#ffe169";
              context.lineWidth = 2;
              context.beginPath();
              context.arc(strike.x, strike.y, 15 * ringScale, 0, Math.PI * 2);
              context.stroke();
              context.restore();
            }
          }

          if (elapsed >= 660 && elapsed <= 2110) {
            const poolRatio = (elapsed - 660) / 1450;
            const poolOpacity = interpolateOpacityStops(poolRatio, POOL_CURVE, IMPACT_POOL_OPACITY_STOPS);
            const poolScale = interpolateScalarStops(poolRatio, POOL_CURVE, IMPACT_POOL_SCALE_STOPS);
            if (poolOpacity > 0.005) {
              context.save();
              context.globalAlpha = poolOpacity;
              context.translate(strike.x, strike.y);
              context.scale(poolScale, poolScale);
              const poolGradient = context.createRadialGradient(0, -0.7, 0, 0, -0.7, 17.5);
              poolGradient.addColorStop(0, "rgba(255, 245, 189, 0.96)");
              poolGradient.addColorStop(0.34, "rgba(255, 150, 36, 0.9)");
              poolGradient.addColorStop(0.7, "rgba(217, 56, 12, 0.72)");
              poolGradient.addColorStop(1, "rgba(79, 20, 8, 0)");
              context.fillStyle = poolGradient;
              context.fill(currentPreparedGeometry.impactPoolPath);
              context.restore();
            }
          }

          for (let index = 0; index < IMPACT_SPARKS.length; index++) {
            const spark = IMPACT_SPARKS[index]!;
            if (elapsed < spark.delay || elapsed > spark.delay + 820) continue;
            const sparkRatio = (elapsed - spark.delay) / 820;
            let sparkOpacity = 0;
            let progress = 0;
            let sparkScale = 0.4;
            if (sparkRatio <= 0.2) {
              const eased = evaluateCubicBezierY(CRATER_CURVE, sparkRatio / 0.2);
              sparkOpacity = eased;
              progress = 0.4 * eased;
              sparkScale = 0.4 + 0.75 * eased;
            } else {
              const eased = evaluateCubicBezierY(CRATER_CURVE, (sparkRatio - 0.2) / 0.8);
              sparkOpacity = 1 - eased;
              progress = 0.4 + 0.6 * eased;
              sparkScale = 1.15 - 0.9 * eased;
            }
            if (sparkOpacity > 0.005) {
              context.save();
              context.globalAlpha = sparkOpacity;
              context.fillStyle = index % 2 === 0 ? "#ffe26a" : "#ff6b1a";
              context.beginPath();
              context.arc(
                strike.x + spark.horizontal * progress,
                strike.y + spark.vertical * progress,
                (index % 2 === 0 ? 2.1 : 1.5) * sparkScale,
                0,
                Math.PI * 2,
              );
              context.fill();
              context.restore();
            }
          }

          if (severeImpact) {
            if (elapsed >= 640 && elapsed <= 1540) {
              const pieceRatio = (elapsed - 640) / 900;
              const pieceOpacity = interpolateOpacityStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_OPACITY_STOPS);
              if (pieceOpacity > 0.005) {
                const offsetX = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_X_STOPS);
                const offsetY = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_Y_STOPS);
                const pieceScale = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_SCALE_STOPS);
                const pieceRotate = interpolateScalarStops(pieceRatio, PIECE_CURVE, DESTROYED_PIECE_ROTATION_STOPS);
                const silhouette = strike.effect === "downgraded"
                  ? currentPreparedGeometry.cityPath
                  : currentPreparedGeometry.settlementPath;
                context.save();
                context.globalAlpha = pieceOpacity;
                context.translate(strike.x + offsetX, strike.y + offsetY);
                context.rotate((pieceRotate * Math.PI) / 180);
                context.scale(pieceScale, pieceScale);
                context.fillStyle = strike.affectedPlayerColor;
                context.strokeStyle = "#3b120a";
                context.lineWidth = 1.6;
                context.fill(silhouette);
                context.stroke(silhouette);
                context.strokeStyle = "#ffe26a";
                context.lineWidth = 2;
                context.lineCap = "round";
                context.lineJoin = "round";
                context.stroke(currentPreparedGeometry.buildingCrackPath);
                context.restore();
              }
            }

            for (let index = 0; index < DEBRIS_SHARDS.length; index++) {
              const shard = DEBRIS_SHARDS[index]!;
              if (elapsed < shard.delay || elapsed > shard.delay + 920) continue;
              const shardRatio = (elapsed - shard.delay) / 920;
              let shardOpacity = 0;
              let progress = 0;
              let shardScale = 0.6;
              let rotateFactor = 0;
              if (shardRatio <= 0.16) {
                const eased = evaluateCubicBezierY(CRATER_CURVE, shardRatio / 0.16);
                shardOpacity = eased;
                progress = 0.3 * eased;
                shardScale = 0.6 + 0.5 * eased;
                rotateFactor = 0.4 * eased;
              } else {
                const eased = evaluateCubicBezierY(CRATER_CURVE, (shardRatio - 0.16) / 0.84);
                shardOpacity = 1 - eased;
                progress = 0.3 + 0.7 * eased;
                shardScale = 1.1 - 0.75 * eased;
                rotateFactor = 0.4 + 0.6 * eased;
              }
              if (shardOpacity > 0.005) {
                context.save();
                context.globalAlpha = shardOpacity;
                context.translate(strike.x + shard.horizontal * progress, strike.y + shard.vertical * progress);
                context.rotate(((shard.rotate * rotateFactor) * Math.PI) / 180);
                context.scale(shardScale, shardScale);
                context.fillStyle = index % 2 === 0 ? strike.affectedPlayerColor : "#ff7a1a";
                context.strokeStyle = "#3b120a";
                context.lineWidth = 0.9;
                context.fill(currentPreparedGeometry.debrisShardPath);
                context.stroke(currentPreparedGeometry.debrisShardPath);
                context.restore();
              }
            }

            for (const puff of BUILDING_ASH_PUFFS) {
              if (elapsed < puff.delay || elapsed > puff.delay + 1200) continue;
              const ashRatio = (elapsed - puff.delay) / 1200;
              const ashOpacity = interpolateOpacityStops(ashRatio, SMOKE_CURVE, SMOKE_OPACITY_STOPS);
              const ashProgress = interpolateScalarStops(ashRatio, SMOKE_CURVE, SMOKE_PROGRESS_STOPS);
              const ashScale = interpolateScalarStops(ashRatio, SMOKE_CURVE, SMOKE_SCALE_STOPS);
              if (ashOpacity > 0.005) {
                context.save();
                context.globalAlpha = ashOpacity;
                context.fillStyle = puff.fill;
                context.beginPath();
                context.arc(
                  strike.x + puff.x + puff.moveX * ashProgress,
                  strike.y + puff.y + puff.moveY * ashProgress,
                  puff.radius * ashScale,
                  0,
                  Math.PI * 2,
                );
                context.fill();
                context.restore();
              }
            }
          }
        }
      }

      frameHandle = window.requestAnimationFrame(renderFrame);
    };

    frameHandle = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(frameHandle);
    };
  }, [eruptionId]);

  return (
    <canvas
      ref={canvasReference}
      className="board-volcano-canvas pointer-events-none absolute inset-0 block h-full w-full"
      aria-hidden="true"
    />
  );
});
