import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { createBoard, getVerticesById, seededRandom } from "../../../src/game/board";
import { getLongestRoadLength } from "../../../src/game/engine";
import type { Board, Edge, GameVariant } from "../../../src/game/types";

/**
 * Simple, unoptimized mathematical reference definition of Longest Route:
 * maximum edge count over all edge-simple trails starting at any vertex,
 * never crossing an opponent's building, and switching between road and ship
 * only at the player's own building.
 */
function referenceLongestRoadLength(board: Board, playerId: string): number {
  const verticesById = getVerticesById(board.vertices);
  const incidentByVertex = new Map<string, Edge[]>();
  const playerEdges = board.edges.filter(edge => edge.playerId === playerId);
  for (const edge of playerEdges) {
    for (const vertexId of edge.vertexIds) {
      const list = incidentByVertex.get(vertexId) ?? [];
      list.push(edge);
      incidentByVertex.set(vertexId, list);
    }
  }

  let maximumLength = 0;
  const usedEdgeIds = new Set<string>();

  function search(vertexId: string, previousKind: "road" | "ship" | null, length: number): void {
    if (length > maximumLength) maximumLength = length;
    const building = verticesById.get(vertexId)!.building;
    if (previousKind !== null && building !== null && building.playerId !== playerId) return;
    const allowsSwitch = building !== null && building.playerId === playerId;
    const incident = incidentByVertex.get(vertexId);
    if (!incident) return;

    for (const edge of incident) {
      if (usedEdgeIds.has(edge.id)) continue;
      const edgeKind: "road" | "ship" = edge.kind === "ship" ? "ship" : "road";
      if (previousKind !== null && edgeKind !== previousKind && !allowsSwitch) continue;
      const nextVertexId = edge.vertexIds[0] === vertexId ? edge.vertexIds[1] : edge.vertexIds[0];
      usedEdgeIds.add(edge.id);
      search(nextVertexId, edgeKind, length + 1);
      usedEdgeIds.delete(edge.id);
    }
  }

  for (const vertexId of incidentByVertex.keys()) {
    search(vertexId, null, 0);
  }
  return maximumLength;
}

function buildSubgraphBoard(
  baseBoard: Board,
  playerId: string,
  opponentId: string,
  selectedEdgeIndices: number[],
  shipFlags: boolean[],
  buildingAssignments: Array<{ vertexId: string; owner: "self" | "opponent" }>,
): Board {
  const board = structuredClone(baseBoard);
  for (const edge of board.edges) {
    edge.playerId = null;
    delete edge.kind;
  }
  for (const vertex of board.vertices) {
    vertex.building = null;
  }
  for (let position = 0; position < selectedEdgeIndices.length; position++) {
    const edgeIndex = selectedEdgeIndices[position]! % board.edges.length;
    const edge = board.edges[edgeIndex]!;
    edge.playerId = playerId;
    if (shipFlags[position]) edge.kind = "ship";
    else delete edge.kind;
  }
  for (const assignment of buildingAssignments) {
    const vertex = board.vertices.find(candidate => candidate.id === assignment.vertexId);
    if (vertex) {
      vertex.building = {
        playerId: assignment.owner === "self" ? playerId : opponentId,
        kind: "settlement",
      };
    }
  }
  return board;
}

describe("getLongestRoadLength differential and algebraic proofs", () => {
  test("matches brute-force reference definition across randomized 19-hex and 42-hex mixed road/ship graphs", () => {
    const originalBoard = createBoard(seededRandom("LROAD019"), "original");
    const seafarersBoard = createBoard(seededRandom("LROAD042"), "seafarers");

    fc.assert(
      fc.property(
        fc.constantFrom<GameVariant>("original", "seafarers"),
        fc.integer({ min: 0, max: 5000 }),
        fc.array(fc.integer({ min: 0, max: 14 }), { minLength: 1, maxLength: 13 }),
        fc.array(fc.boolean(), { minLength: 13, maxLength: 13 }),
        fc.array(
          fc.record({
            step: fc.integer({ min: 0, max: 100 }),
            owner: fc.constantFrom<"self" | "opponent">("self", "opponent"),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        (variant, startSeed, walkChoices, shipFlags, buildingSpecs) => {
          const base = variant === "original" ? originalBoard : seafarersBoard;
          // Grow a connected-ish subgraph so cycles, branches, and degree-2 chains occur frequently.
          const edgeCount = base.edges.length;
          const adjacency = new Map<string, number[]>();
          base.edges.forEach((edge, index) => {
            for (const vertexId of edge.vertexIds) {
              const list = adjacency.get(vertexId) ?? [];
              list.push(index);
              adjacency.set(vertexId, list);
            }
          });
          const picked: number[] = [];
          const pickedSet = new Set<number>();
          const frontier: number[] = [startSeed % edgeCount];
          for (let step = 0; step < walkChoices.length && frontier.length > 0; step++) {
            const pick = frontier.splice(walkChoices[step]! % frontier.length, 1)[0]!;
            if (pickedSet.has(pick)) continue;
            pickedSet.add(pick);
            picked.push(pick);
            const edge = base.edges[pick]!;
            for (const vertexId of edge.vertexIds) {
              for (const neighbor of adjacency.get(vertexId) ?? []) {
                if (!pickedSet.has(neighbor)) frontier.push(neighbor);
              }
            }
          }
          const touchedVertices = [...new Set(picked.flatMap(index => base.edges[index]!.vertexIds))];
          const buildingAssignments = buildingSpecs
            .filter(() => touchedVertices.length > 0)
            .map(spec => ({
              vertexId: touchedVertices[spec.step % touchedVertices.length]!,
              owner: spec.owner,
            }));

          const board = buildSubgraphBoard(
            base,
            "player-1",
            "player-2",
            picked,
            variant === "original" ? shipFlags.map(() => false) : shipFlags,
            buildingAssignments,
          );
          const actual = getLongestRoadLength({ board }, "player-1");
          const expected = referenceLongestRoadLength(board, "player-1");
          expect(actual).toBe(expected);
          expect(actual).toBeGreaterThanOrEqual(0);
          expect(actual).toBeLessThanOrEqual(picked.length);
        },
      ),
      { numRuns: 300, seed: 20261220 },
    );
  });

  test("handles dense mixed graphs with >30 uncontracted edges (walkArray branch)", () => {
    // Build a synthetic 34-edge graph where every vertex has degree 3+ so contraction leaves >30 active edges.
    // Ladder graph with 12 rungs: 2 * 11 = 22 rail edges + 12 rung edges = 34 edges.
    // In a ladder with R rungs (R = 12), there are 2R vertices and 3R-2 = 34 edges.
    // Simple path lower bound is Hamiltonian path = 2R - 1 = 23.
    // Even better: build a wheel/fan-like or 2x12 ladder? Let's test exact value with a known graph:
    // A 32-edge cycle (all degree 2 except we attach 1-edge spurs to force >30 active edges).
    // Even simpler: 12-node star-augmented graph: 3-regular prism-like or 11 triangles sharing a hub?
    // Better: 11 hexagons sharing nothing? No, union-find splits disconnected components.
    // Build a single connected component with >30 active edges:
    // Chain of 16 3-edge "diamond/parallel" gadgets (4-cycle? No, 16 disjoint triangles joined by bridges = 16*3 + 15 = 63 edges!).
    // Wait: we want exact known longest trail with zero ambiguity:
    // A single chain of k triangles joined sequentially at distinct bridge vertices (no edge reuse, every triangle shares 1 vertex with left/right):
    // Each triangle has 3 edges; traversing from entry vertex to exit vertex visits all 3 edges of the triangle!
    // Wait: at vertex v_i joining T_i and T_{i+1}, v_i has degree 4 (cannot be contracted!).
    // Therefore ALL 3*k edges remain uncontracted active edges in ONE component!
    // With k = 11 triangles: 33 active edges, all degree >= 2 with 10 degree-4 vertices,
    // and every edge can be visited in a single Eulerian-like trail? Wait: each triangle has an entry, apex, exit.
    // From entry -> apex -> exit uses 2 edges, OR entry -> exit -> apex -> entry uses all 3 and gets stuck at entry!
    // Wait: start at apex_1 -> entry_1 -> exit_1 -> ...? No, better:
    // Use 11 4-cycles joined in a chain (each shares 1 vertex with next): no, still 2 vertices of degree 4.
    // Even cleaner for exact trail length: a chain of 11 triangles connected at vertices v_0..v_11:
    // Total edges = 33. At each interior vertex v_i (1 <= i <= 10), degree = 4 (even).
    // At v_0 and v_11, degree = 2 (even)! Every vertex has EVEN degree, so the connected graph is Eulerian!
    // Therefore an edge-simple trail visiting ALL 33 edges exists! Longest trail length === 33!
    const triangleCount = 11;
    const vertices = [];
    const edges: Edge[] = [];
    const incident = new Map<string, string[]>();
    const addEdge = (id: string, first: string, second: string, kind?: "road" | "ship") => {
      edges.push({ id, vertexIds: [first, second], playerId: "player-1", ...(kind ? { kind } : {}) });
      incident.set(first, [...(incident.get(first) ?? []), id]);
      incident.set(second, [...(incident.get(second) ?? []), id]);
    };
    for (let index = 0; index < triangleCount; index++) {
      const left = `vertex-${index}`;
      const right = `vertex-${index + 1}`;
      const apex = `vertex-${triangleCount + 1 + index}`;
      // Connect left-right, left-apex, apex-right (all degree 2 or 4 except apex=2).
      // To prevent contracting the apex degree-2 vertex, place an own building or ship-switch?
      // Wait: placing an own building at apex does NOT prevent contraction!
      // Instead, attach two extra edges? No, connect apex_i to apex_{i+1} with a cycle!
      // If we connect apex_0 - apex_1 - ... - apex_10 - apex_0: every vertex has degree 4!
      // Still ALL even degrees -> graph is Eulerian -> exact longest edge-simple trail === total edge count!
      addEdge(`edge-${edges.length}`, left, right, "road");
      addEdge(`edge-${edges.length}`, left, apex, "road");
      addEdge(`edge-${edges.length}`, apex, right, "road");
    }
    for (let index = 0; index < triangleCount; index++) {
      const currentApex = `vertex-${triangleCount + 1 + index}`;
      const nextApex = `vertex-${triangleCount + 1 + ((index + 1) % triangleCount)}`;
      addEdge(`edge-${edges.length}`, currentApex, nextApex, "road");
    }
    // Every vertex has degree 4 (except vertex-0 and vertex-11 have degree 2). Wait:
    // Actually apex_0 has 2 triangle edges + 2 apex-ring edges = 4.
    // Interior chain vertex_i has 4 edges. vertex-0 and vertex-11 have 2 edges.
    // All 44 edges? Wait 3*11 + 11 = 44 edges, 22+1=23 vertices, only 2 degree-2 vertices -> >=42 active edges > 30!
    // Every vertex has even degree -> Eulerian circuit exists -> longest trail === 44!
    for (const vertexId of incident.keys()) {
      vertices.push({ id: vertexId, x: 0, y: 0, tileIds: [], edgeIds: incident.get(vertexId)!, building: null });
    }
    const board: Board = { tiles: [], vertices, edges, ports: [] };
    expect(edges.length).toBe(44);
    expect(getLongestRoadLength({ board }, "player-1")).toBe(44);

    // Also test a >30-edge graph where switching is REQUIRED at a vertex (blocked if no own building).
    const mixedBoard = structuredClone(board);
    // Make the apex ring edges ships; without own buildings on apexes, road component and ship component cannot merge.
    for (const edge of mixedBoard.edges.slice(triangleCount * 3)) {
      edge.kind = "ship";
    }
    // Without own buildings: road subgraph has 33 Eulerian edges, ship ring has 11 edges -> max is 33.
    expect(getLongestRoadLength({ board: mixedBoard }, "player-1")).toBe(33);
    // Place one own building at apex_0: still Eulerian? Wait: entering ship ring at apex_0 uses 11 ships and returns to apex_0,
    // so we can splice the 11-edge ship cycle into the 33-edge road Eulerian trail at apex_0 -> 44!
    const apexZero = mixedBoard.vertices.find(vertex => vertex.id === `vertex-${triangleCount + 1}`)!;
    apexZero.building = { playerId: "player-1", kind: "settlement" };
    expect(getLongestRoadLength({ board: mixedBoard }, "player-1")).toBe(44);
  });

  test("satisfies edge monotonicity, opponent-blocking anti-monotonicity, and permutation invariance", () => {
    const base = createBoard(seededRandom("ALGPROP1"), "seafarers");
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: base.edges.length - 1 }), { minLength: 2, maxLength: 10 }),
        fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }),
        fc.integer({ min: 0, max: base.vertices.length - 1 }),
        fc.integer({ min: 0, max: 1000 }),
        (rawIndices, shipFlags, blockIndex, shuffleSeed) => {
          const edgeIndices = [...new Set(rawIndices)];
          const board = buildSubgraphBoard(base, "player-1", "player-2", edgeIndices, shipFlags, []);
          const baseLength = getLongestRoadLength({ board }, "player-1");

          // Permutation invariance of edges and vertices arrays.
          const permuted = structuredClone(board);
          const random = seededRandom(`PERM${shuffleSeed}`);
          permuted.edges.sort(() => random() - 0.5);
          permuted.vertices.sort(() => random() - 0.5);
          expect(getLongestRoadLength({ board: permuted }, "player-1")).toBe(baseLength);

          // Adding one more edge never decreases longest road.
          const extraEdgeIndex = board.edges.findIndex(edge => edge.playerId === null);
          if (extraEdgeIndex !== -1) {
            const expanded = structuredClone(board);
            expanded.edges[extraEdgeIndex]!.playerId = "player-1";
            expect(getLongestRoadLength({ board: expanded }, "player-1")).toBeGreaterThanOrEqual(baseLength);
          }

          // Adding an opponent building never increases longest road.
          const blocked = structuredClone(board);
          const targetVertex = blocked.vertices[blockIndex % blocked.vertices.length]!;
          targetVertex.building = { playerId: "player-2", kind: "settlement" };
          expect(getLongestRoadLength({ board: blocked }, "player-1")).toBeLessThanOrEqual(baseLength);
        },
      ),
      { numRuns: 100, seed: 20261221 },
    );
  });
});
