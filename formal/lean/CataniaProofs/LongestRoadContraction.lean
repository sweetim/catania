namespace CataniaProofs.LongestRoadContraction

inductive RouteKind where
  | road
  | ship
  deriving DecidableEq, Repr

/--
Weighted contracted edge matching `ContractedEdge` in `src/game/engine.ts:582-589`.
`firstKind` and `secondKind` record whether the edge acts as a road or ship at
each endpoint, allowing chains that switch at an owned settlement to stay contracted.
-/
structure WeightedEdge where
  firstVertex : Nat
  secondVertex : Nat
  firstKind : RouteKind
  secondKind : RouteKind
  weight : Nat
  deriving DecidableEq, Repr

def canTransition (previousKind nextKind : RouteKind) (allowsSwitch : Bool) : Prop :=
  previousKind = nextKind ∨ allowsSwitch = true

/--
Mirrors the degree-2 chain contraction rule in `src/game/engine.ts:717-745`:
given `edgeOne = (u, v)` with kinds `(kU, kV1)` and `edgeTwo = (v, w)` with kinds
`(kV2, kW)` meeting at non-blocking degree-2 vertex `v`, contraction combines them
into a single super-edge `(u, w)` with kinds `(kU, kW)` and weight `w1 + w2`.
-/
def contractEdgePair (edgeOne edgeTwo : WeightedEdge) : WeightedEdge :=
  {
    firstVertex := edgeOne.firstVertex
    secondVertex := edgeTwo.secondVertex
    firstKind := edgeOne.firstKind
    secondKind := edgeTwo.secondKind
    weight := edgeOne.weight + edgeTwo.weight
  }

/-- One directed traversal along a weighted edge. -/
structure DirectedStep where
  edge : WeightedEdge
  forward : Bool
  deriving DecidableEq, Repr

def DirectedStep.startVertex (step : DirectedStep) : Nat :=
  if step.forward then step.edge.firstVertex else step.edge.secondVertex

def DirectedStep.endVertex (step : DirectedStep) : Nat :=
  if step.forward then step.edge.secondVertex else step.edge.firstVertex

def DirectedStep.entryKind (step : DirectedStep) : RouteKind :=
  if step.forward then step.edge.firstKind else step.edge.secondKind

def DirectedStep.exitKind (step : DirectedStep) : RouteKind :=
  if step.forward then step.edge.secondKind else step.edge.firstKind

def DirectedStep.weight (step : DirectedStep) : Nat :=
  step.edge.weight

def stepTrailWeight : List DirectedStep → Nat
  | [] => 0
  | step :: rest => step.weight + stepTrailWeight rest

/-- Connectedness and road/ship switching legality between two consecutive steps. -/
def stepsLink (allowsSwitch : Nat → Bool) (first second : DirectedStep) : Prop :=
  first.endVertex = second.startVertex ∧
    canTransition first.exitKind second.entryKind (allowsSwitch first.endVertex)

/-- Theorem 1: Contraction preserves combined weight and both outer endpoint kinds. -/
theorem contractEdgePair_preserves_weight_and_endpoints (edgeOne edgeTwo : WeightedEdge) :
    (contractEdgePair edgeOne edgeTwo).weight = edgeOne.weight + edgeTwo.weight ∧
    (contractEdgePair edgeOne edgeTwo).firstVertex = edgeOne.firstVertex ∧
    (contractEdgePair edgeOne edgeTwo).secondVertex = edgeTwo.secondVertex ∧
    (contractEdgePair edgeOne edgeTwo).firstKind = edgeOne.firstKind ∧
    (contractEdgePair edgeOne edgeTwo).secondKind = edgeTwo.secondKind := by
  simp [contractEdgePair]

/--
Theorem 2 (Expansion soundness): traversing the contracted super-edge in either
direction expands to a legal 2-step trail through vertex `v` of identical start,
end, entry kind, exit kind, and total weight.
-/
theorem expand_contracted_step (allowsSwitch : Nat → Bool) (edgeOne edgeTwo : WeightedEdge)
    (forward : Bool)
    (hShared : edgeOne.secondVertex = edgeTwo.firstVertex)
    (hContractable : canTransition edgeOne.secondKind edgeTwo.firstKind (allowsSwitch edgeOne.secondVertex)) :
    let contractedStep : DirectedStep := { edge := contractEdgePair edgeOne edgeTwo, forward := forward }
    let firstExpanded : DirectedStep :=
      if forward then { edge := edgeOne, forward := true } else { edge := edgeTwo, forward := false }
    let secondExpanded : DirectedStep :=
      if forward then { edge := edgeTwo, forward := true } else { edge := edgeOne, forward := false }
    stepsLink allowsSwitch firstExpanded secondExpanded ∧
    firstExpanded.startVertex = contractedStep.startVertex ∧
    secondExpanded.endVertex = contractedStep.endVertex ∧
    firstExpanded.entryKind = contractedStep.entryKind ∧
    secondExpanded.exitKind = contractedStep.exitKind ∧
    stepTrailWeight [firstExpanded, secondExpanded] = stepTrailWeight [contractedStep] := by
  cases forward with
  | true =>
    refine ⟨?_, rfl, rfl, rfl, rfl, by simp [stepTrailWeight, DirectedStep.weight, contractEdgePair]⟩
    refine ⟨by simpa [DirectedStep.endVertex, DirectedStep.startVertex] using hShared, ?_⟩
    simpa [DirectedStep.exitKind, DirectedStep.entryKind, DirectedStep.endVertex] using hContractable
  | false =>
    refine ⟨?_, rfl, rfl, rfl, rfl, ?_⟩
    · refine ⟨by simpa [DirectedStep.endVertex, DirectedStep.startVertex] using hShared.symm, ?_⟩
      unfold canTransition DirectedStep.exitKind DirectedStep.entryKind DirectedStep.endVertex
      simp only [Bool.false_eq_true, ↓reduceIte]
      rw [hShared.symm]
      cases hContractable with
      | inl hEq => exact Or.inl hEq.symm
      | inr hSwitch => exact Or.inr hSwitch
    · simp [stepTrailWeight, DirectedStep.weight, contractEdgePair, Nat.add_comm]

/--
Theorem 3 (Compression soundness): any legal 2-step traversal across `(edgeOne, edgeTwo)`
in either direction compresses to a single traversal of `contractEdgePair edgeOne edgeTwo`
preserving start, end, entry kind, exit kind, and total weight.
-/
theorem compress_original_pair (edgeOne edgeTwo : WeightedEdge) (forward : Bool) :
    let contractedStep : DirectedStep := { edge := contractEdgePair edgeOne edgeTwo, forward := forward }
    let firstOriginal : DirectedStep :=
      if forward then { edge := edgeOne, forward := true } else { edge := edgeTwo, forward := false }
    let secondOriginal : DirectedStep :=
      if forward then { edge := edgeTwo, forward := true } else { edge := edgeOne, forward := false }
    contractedStep.startVertex = firstOriginal.startVertex ∧
    contractedStep.endVertex = secondOriginal.endVertex ∧
    contractedStep.entryKind = firstOriginal.entryKind ∧
    contractedStep.exitKind = secondOriginal.exitKind ∧
    stepTrailWeight [contractedStep] = stepTrailWeight [firstOriginal, secondOriginal] := by
  cases forward with
  | true =>
    simp [contractEdgePair, DirectedStep.startVertex, DirectedStep.endVertex,
      DirectedStep.entryKind, DirectedStep.exitKind, DirectedStep.weight, stepTrailWeight]
  | false =>
    simp [contractEdgePair, DirectedStep.startVertex, DirectedStep.endVertex,
      DirectedStep.entryKind, DirectedStep.exitKind, DirectedStep.weight, stepTrailWeight, Nat.add_comm]

/--
Theorem 4 (No optimal trail starts strictly inside a contractable degree-2 vertex):
if a trail starts at the shared vertex `v` by taking `edgeTwo` forward (weight `w2`)
and has positive weight on the unused incident edge `edgeOne` (`w1 > 0`), prepending
`edgeOne` yields a strictly heavier legal trail.
-/
theorem interior_start_strictly_extendable (allowsSwitch : Nat → Bool)
    (edgeOne edgeTwo : WeightedEdge) (rest : List DirectedStep)
    (hShared : edgeOne.secondVertex = edgeTwo.firstVertex)
    (hContractable : canTransition edgeOne.secondKind edgeTwo.firstKind (allowsSwitch edgeOne.secondVertex))
    (hPositive : edgeOne.weight > 0) :
    let prefixStep : DirectedStep := { edge := edgeOne, forward := true }
    let startStep : DirectedStep := { edge := edgeTwo, forward := true }
    stepsLink allowsSwitch prefixStep startStep ∧
    stepTrailWeight (prefixStep :: startStep :: rest) > stepTrailWeight (startStep :: rest) := by
  refine ⟨?_, ?_⟩
  · exact ⟨by simpa [DirectedStep.endVertex, DirectedStep.startVertex] using hShared,
      by simpa [DirectedStep.exitKind, DirectedStep.entryKind, DirectedStep.endVertex] using hContractable⟩
  · simp [stepTrailWeight, DirectedStep.weight]
    omega

end CataniaProofs.LongestRoadContraction
