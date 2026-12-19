# Bugs Discovered by Mathematical & Formal Verification

This report documents every real bug and mathematical bound finding uncovered by the four-tier formal verification suite. **BUG-01 through BUG-04 are now fixed**, and their regression tests run as passing `test(...)` entries in [`tests/game/formal/discovered-bugs.test.ts`](../tests/game/formal/discovered-bugs.test.ts). **Audit T4c is resolved** by PR #26 raising the `gold.required` wire cap to `95` alongside 2×/4× volcano gold rewards.

## Summary

| ID | Discovered By | Component | Violated Mathematical Invariant | Severity | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-01** | Tier 1 (`fast-check` board fuzzer) | [`src/game/board.ts`](../src/game/board.ts#L241-L272) | Exported geometry function `portAnchor` must return finite coordinates (`Number.isFinite`) for every port on every generated board. | Medium | **Fixed** |
| **BUG-02** | Tier 1 / protocol concurrency probe | [`src/multiplayer/state.ts`](../src/multiplayer/state.ts#L525-L545) | Structural equality of resource vectors (`Resources`) must be invariant under object-key permutation. | Medium | **Fixed** |
| **BUG-03** | Tier 1 / phase-ordering audit | [`src/game/engine.ts`](../src/game/engine.ts#L1164-L1190) | `road-building` must not exit while `remaining > 0` and legal placement edges exist after the move's own `exploreFog` side effect. | High | **Fixed** |
| **BUG-04** | Tier 1 / protocol validator audit | [`src/multiplayer/protocol.ts`](../src/multiplayer/protocol.ts#L495-L512) | Wire validators (`validatePhoneSnapshot`, `parseServerMessage`, `decodeServerWireMessage`) must reject malformed inputs safely (returning `false` / throwing `GameError`), never throwing an unhandled `TypeError`. | Medium | **Fixed** |
| **Audit T4c** | Tier 3 (Z3 SMT solver) | [`src/multiplayer/protocol.ts`](../src/multiplayer/protocol.ts#L236-L237) | `gold.required` cap must exceed the maximum possible single-roll 2×/4× volcano gold reward (`78`). | Latent | **Resolved** (cap raised to `95` in PR #26; proved `UNSAT` in `formal/smt/verify.ts`) |

---

## Detailed Findings

### BUG-01: `portAnchor` divides `0 / 0` and returns `NaN` on center edge of 42-hex fog boards

- **Location:** [`src/game/board.ts:241-258`](../src/game/board.ts#L241-L258)
- **Tier / Tool:** Tier 1 `fast-check` property test in [`tests/game/formal/board-and-ai.test.ts`](../tests/game/formal/board-and-ai.test.ts)
- **Minimized Counterexample:** `variant = "mystery-world"`, `seed = "WBH5JGHW"`, `port = { edgeId: "edge-60", resource: "grain", awaitingCoast: true }`.
- **What Happens:** On the 42-hex Seafarers grid, `edge-60` joins vertices whose midpoint is the exact board origin `(0, 0)` between `tile-13` at `(+51.9615, 0)` and `tile-25` at `(-51.9615, 0)`. While both adjacent tiles are `"fog"`, `land` is `undefined`, so `portAnchor` computes:
  ```ts
  const distance = Math.hypot(0, 0); // 0
  const directionX = x / distance;     // 0 / 0 = NaN
  const directionY = y / distance;     // 0 / 0 = NaN
  ```
  returning `{ x: 0, y: 0, portX: NaN, portY: NaN }`.
- **Impact:** Current callers (`relocateFoggyWorldPorts` and `Board.tsx`) filter to `isPortRevealed`, where `land !== undefined` avoids `(0, 0)`, so the UI is shielded today. However, `portAnchor` is an exported public function with no `isPortRevealed` guard and violates finiteness for valid `board.ports` entries on fog boards.
- **Resolution:** Fixed in [`src/game/board.ts`](../src/game/board.ts#L254-L270). When `land` is absent and `distance === 0`, `portAnchor` falls back to pointing toward an adjacent `sea` tile, else perpendicular to the edge, else `(0, -1)`. The temporary bypass in `tests/game/formal/board-and-ai.test.ts` was removed and `tests/game/seafarers.test.ts` now asserts `Number.isFinite` for both coordinates.

---

### BUG-02: `HostRoom.command` trade-scoped identity check is sensitive to JSON key order

- **Location:** [`src/multiplayer/state.ts:523-532`](../src/multiplayer/state.ts#L523-L532)
- **Tier / Tool:** Tier 1 concurrency & trade-scoped command equivalence probe
- **Minimized Counterexample:**
  1. `player-1` opens a trade giving `{ wood: 1, brick: 0, wool: 0, grain: 0, ore: 0 }` and receiving `{ wood: 0, brick: 1, wool: 0, grain: 0, ore: 0 }`.
  2. An unrelated version bump occurs (e.g., player disconnect/reconnect or another responder answers).
  3. `player-2` submits `respond-trade` with `trade.give = { brick: 0, grain: 0, ore: 0, wood: 1, wool: 0 }` and `trade.receive = { brick: 1, grain: 0, ore: 0, wood: 0, wool: 0 }` — mathematically identical resource vectors, different property insertion order.
  4. `HostRoom.command` rejects the command with `"The game changed. Review the latest state and try again."` because it compares `JSON.stringify(trade.give) === JSON.stringify(command.trade.give)` (and likewise for `trade.receive` and `partnerPrice`).
- **Impact:** Any client, serializer, or test constructing equivalent `Resources` objects with keys in non-`RESOURCES` order (such as alphabetical order) silently fails trade-scoped optimistic-locking retries after unrelated version bumps.
- **Resolution:** Fixed in [`src/multiplayer/state.ts`](../src/multiplayer/state.ts#L33-L36) and [`src/multiplayer/state.ts`](../src/multiplayer/state.ts#L525-L545) by adding structural `sameResources(first, second)` iterating over `RESOURCES` and using it for `trade.give`, `trade.receive`, and `partnerPrice` checks (requiring `partnerResponse !== undefined && partnerResponse !== false`).

---

### BUG-03: `place-road` during `road-building` checks remaining legal edges before `exploreFog`

- **Location:** [`src/game/engine.ts:1419-1426`](../src/game/engine.ts#L1419-L1426)
- **Tier / Tool:** Tier 1 phase-transition & fog-exploration audit
- **Minimized Counterexample:** In `foggy-world`, `activePlayer` plays Road Building (`remaining: 2`), has 15 ships placed (so `legalShipEdges` is `[]`), and places free road #1 along a land-fog border edge reaching vertex `W` bordering two fog tiles (`F1` revealing as `"wood"`, `F2` revealing as `"sea"`), with all other edges of the starting land tile blocked by opponent roads.
  - **Before `exploreFog`:** `legalRoadEdges` is `[]` (because `isLand("fog")` is `false`) and `legalShipEdges` is `[]`, so line 1423 prematurely transitions `state.phase` to `{ type: "actions" }`.
  - **Immediately after (same `applyAction` call):** `exploreFog` reveals `F1` as `"wood"`, creating **2 legal road edges** (`["edge-8", "edge-9"]`) that the player can no longer build for free.
  - **Compounding effect:** If `F1` reveals as `"gold"`, `resolveExplorationGold` captures `resumePhase: { type: "actions" }` instead of `{ type: "road-building", remaining: 1, returnPhase: "actions" }`, permanently erasing the second free road.
- **Resolution:** Fixed in [`src/game/engine.ts`](../src/game/engine.ts#L1164-L1190) and [`src/game/engine.ts`](../src/game/engine.ts#L1413-L1433) by splitting `exploreFog` into `discoverFogAtEdge` (reveals fog hexes without changing `state.phase`) and `resolveExplorationGold`. `place-road` and `place-ship` now call `discoverFogAtEdge` before the `setup-road` / `road-building` phase transition and `resolveExplorationGold` after it.

---

### BUG-04: `validatePhoneSnapshot` and `parseServerMessage` crash with unhandled `TypeError` on `privatePlayer: null` with non-empty `privateMonopolies`

- **Location:** [`src/multiplayer/protocol.ts:492-501`](../src/multiplayer/protocol.ts#L492-L501)
- **Tier / Tool:** Tier 1 protocol validation audit
- **Minimized Counterexample:** Take any valid phone snapshot from `HostRoom.snapshot("conn-1")` and set:
  ```ts
  malformed.playerId = null;
  malformed.privatePlayer = null;
  malformed.privateScore = null;
  malformed.privateThefts = [];
  malformed.privateMonopolies = [{ id: 1, playerId: "player-1", resource: "wood", losses: { "player-2": 1 } }];
  ```
  - Calling `validatePhoneSnapshot(malformed)` throws `TypeError: null is not an object (evaluating 'value.privatePlayer.id')` instead of returning `false`.
  - Calling `parseServerMessage({ type: "snapshot", snapshot: malformed })` (and `decodeServerWireMessage`) throws the same unhandled `TypeError` instead of `GameError("The host sent an invalid network message.")`.
- **Root Cause:** In `validatePhoneSnapshot`, the `privateThefts` predicate (line 489) checks `!record(value.privatePlayer)`, whereas the immediately following `privateMonopolies` predicate (line 497) unconditionally reads `(value.privatePlayer as RecordValue).id`.
- **Resolution:** Fixed in [`src/multiplayer/protocol.ts`](../src/multiplayer/protocol.ts#L501-L511) by checking `!record(value.privatePlayer) || !record(value.game)` before reading `value.privatePlayer.id` in the `privateMonopolies` validator (matching `privateThefts`).

---

### SMT Audit Finding (`T4c`): `protocol.ts` `gold.required` cap under 2×/4× volcano gold — **Resolved**

- **Location:** [`src/multiplayer/protocol.ts:236-237`](../src/multiplayer/protocol.ts#L236-L237)
- **Tier / Tool:** Tier 3 Z3 SMT solver (`formal/smt/verify.ts`, theorem `T4c`)
- **History:** On pre-PR-#26 `master` (`39c6b7e`), `protocol.ts` shared a `47` cap between `discard` and `gold`, which held for 1×/2× gold (`max 39 ≤ 47`) but produced a `SAT` witness (`48 > 47`) under 2×/4× volcano gold.
- **Resolution:** PR #26 (`66c1743`) updated `collectVolcanoGold` to award 2 gold per settlement / 4 gold per city and split `protocol.ts` to `47` for `discard` and `95` for `gold`. `formal/smt/verify.ts` now checks `T4b` (`max 39 ≤ 95`) and `T4c` (`max 78 ≤ 95`) as hard theorems; both return `UNSAT (PROVED)`.

---

## Minor Observations (Not Classified as Bugs)

- **Empty-bank gold roll (`src/game/engine.ts:1462-1479`):** Rolling a producing gold hex when `resourceTotal(state.bank) === 0` enters `{ type: "gold", required: { [playerId]: 1 } }` (which both human UI and AI resolve cleanly with an all-zero `choose-gold`), whereas `resolveExplorationGold` skips the phase when the bank is empty. No deadlock or invariant violation occurs.

---

## Verified Clean Properties

Across all four verification tiers, the following mathematical properties held with **zero counterexamples**:

- **Resource conservation (`bank + Σ players = 19`):** Verified via Tier 1 `fast-check` stateful fuzzing across all 8 variants, Tier 2 Quint simulation, Tier 3 Z3 SMT (`T3: UNSAT`), and Tier 4 Lean 4 inductive proof (`reachable_preserves_supply`, 0 `sorry`s).
- **`getLongestRoadLength` correctness:** Verified via Tier 1 differential testing against a brute-force reference oracle (300 randomized 19-hex and 42-hex mixed road/ship graphs + 44-edge Eulerian and mixed `walkArray` `>30`-edge tests + algebraic monotonicity/anti-monotonicity/permutation invariance), Tier 3 Z3 SMT (`T5: UNSAT` degree-2 contraction equivalence), and Tier 4 Lean 4 proofs (`expand_contracted_step`, `compress_original_pair`, `interior_start_strictly_extendable`, 0 `sorry`s).
- **Multiplayer non-interference (information flow security):** Verified via Tier 1 secret-mutation invariance tests across 6 variants (opponents' hands, dev card kinds, `developmentDeck`, unrevealed fog discoveries, hidden tornado under fog), `privateThefts`/`privateMonopolies` isolation, `createBroadcastSnapshots` parity, and Tier 4 Lean 4 proof (`non_interference`, `host_non_interference`, `phone_non_interference`, 0 `sorry`s).
- **Delta sync round-trip soundness:** Verified across live multi-step `HostRoom` transitions for 6 variants (every emitted phone snapshot passed `validatePhoneSnapshot`, wire round-trip, and `applyRoomSnapshotDelta(prev, buildRoomSnapshotDelta(prev, next)) === next`), plus 150 `fast-check` log-trimming and optional-field toggle tests.
- **State-machine & room concurrency invariants:** Verified via Tier 2 Quint models (`formal/quint/game_phase.qnt` and `formal/quint/host_room.qnt`, 1000 samples × 50 steps each with 0 violations) and ITF trace replay against real TypeScript `applyAction` and `HostRoom`.
- **Board bounds & arithmetic:** Verified via Tier 3 Z3 SMT (`T1: mysteryWorldTerrainCounts`, `T2: isCustomMapConfig`, `T6: privateScore ≤ 30` all `UNSAT`) and Tier 1 graph incidence symmetry, determinism, and Custom World land-connectivity fuzzing.
- **AI legality & non-livelock:** Verified across all 8 variants (including `custom-world` with fog, sabotage, volcano, and tornado) with zero illegal actions and zero deadlocks.
