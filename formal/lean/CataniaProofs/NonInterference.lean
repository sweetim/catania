namespace CataniaProofs.NonInterference

abbrev PlayerId := Nat
abbrev TileId := Nat

inductive Observer where
  | host
  | phone (playerId : PlayerId)
  deriving DecidableEq, Repr

structure ResourceHand where
  wood : Nat
  brick : Nat
  wool : Nat
  grain : Nat
  ore : Nat
  deriving DecidableEq, Repr

def ResourceHand.total (hand : ResourceHand) : Nat :=
  hand.wood + hand.brick + hand.wool + hand.grain + hand.ore

structure TileView where
  tileId : TileId
  isFog : Bool
  revealedTerrain : Nat
  deriving DecidableEq, Repr

structure FullGameState where
  turnNumber : Nat
  activePlayer : PlayerId
  bank : ResourceHand
  tiles : List TileView
  isFinished : Bool
  revealTornadoLocation : Bool
  playerHands : PlayerId → ResourceHand
  playerDevCardCount : PlayerId → Nat
  playerDevCards : PlayerId → List Nat
  playerVictoryPointCards : PlayerId → Nat
  developmentDeckOrder : List Nat
  developmentDeckCount : Nat
  fogDiscoveries : TileId → Nat
  tornadoTileId : Option TileId

structure PublicPlayerView where
  resourceCount : Nat
  developmentCount : Nat
  revealedVictoryPoints : Nat
  deriving DecidableEq, Repr

structure ProjectedSnapshot where
  turnNumber : Nat
  activePlayer : PlayerId
  bank : ResourceHand
  tiles : List TileView
  isFinished : Bool
  visibleTornadoTileId : Option TileId
  developmentRemaining : Nat
  publicPlayer : PlayerId → PublicPlayerView
  privateHand : Option ResourceHand
  privateDevCards : Option (List Nat)

def isTileFog (tiles : List TileView) (targetTileId : TileId) : Bool :=
  match tiles.find? (fun tile => tile.tileId = targetTileId) with
  | some tile => tile.isFog
  | none => false

def projectTornado (state : FullGameState) : Option TileId :=
  match state.tornadoTileId with
  | none => none
  | some tileId =>
    if state.revealTornadoLocation || !(isTileFog state.tiles tileId) then some tileId else none

def projectPublicPlayer (state : FullGameState) (playerId : PlayerId) : PublicPlayerView :=
  {
    resourceCount := (state.playerHands playerId).total
    developmentCount := state.playerDevCardCount playerId
    revealedVictoryPoints := if state.isFinished then state.playerVictoryPointCards playerId else 0
  }

def projectSnapshot (observer : Observer) (state : FullGameState) : ProjectedSnapshot :=
  {
    turnNumber := state.turnNumber
    activePlayer := state.activePlayer
    bank := state.bank
    tiles := state.tiles
    isFinished := state.isFinished
    visibleTornadoTileId := projectTornado state
    developmentRemaining := state.developmentDeckCount
    publicPlayer := projectPublicPlayer state
    privateHand := match observer with
      | .host => none
      | .phone playerId => some (state.playerHands playerId)
    privateDevCards := match observer with
      | .host => none
      | .phone playerId => some (state.playerDevCards playerId)
  }

/--
Two states are secret-equivalent for `observer` when all public state matches,
the observer's own private hand and development cards match, opponent totals
(resource count and development count) match, VP cards match once finished,
and `tornadoTileId` matches whenever it is publicly visible. Unobserved fields
(`developmentDeckOrder`, `fogDiscoveries`, opponent card breakdowns, hidden
tornado position under fog) may differ arbitrarily.
-/
structure SecretEquiv (observer : Observer) (first second : FullGameState) : Prop where
  sameTurn : first.turnNumber = second.turnNumber
  sameActive : first.activePlayer = second.activePlayer
  sameBank : first.bank = second.bank
  sameTiles : first.tiles = second.tiles
  sameFinished : first.isFinished = second.isFinished
  sameRevealTornado : first.revealTornadoLocation = second.revealTornadoLocation
  sameDeckCount : first.developmentDeckCount = second.developmentDeckCount
  sameResourceCounts : ∀ playerId, (first.playerHands playerId).total = (second.playerHands playerId).total
  sameDevCounts : ∀ playerId, first.playerDevCardCount playerId = second.playerDevCardCount playerId
  sameFinishedVp : first.isFinished = true → ∀ playerId, first.playerVictoryPointCards playerId = second.playerVictoryPointCards playerId
  sameVisibleTornado : projectTornado first = projectTornado second
  sameOwnSecrets : ∀ playerId, observer = .phone playerId →
    first.playerHands playerId = second.playerHands playerId ∧
    first.playerDevCards playerId = second.playerDevCards playerId

theorem publicPlayer_congr (observer : Observer) (first second : FullGameState)
    (hEquiv : SecretEquiv observer first second) :
    projectPublicPlayer first = projectPublicPlayer second := by
  funext playerId
  unfold projectPublicPlayer
  have hRes := hEquiv.sameResourceCounts playerId
  have hDev := hEquiv.sameDevCounts playerId
  have hFin := hEquiv.sameFinished
  by_cases hIsFinished : first.isFinished = true
  · have hSecondFinished : second.isFinished = true := hFin ▸ hIsFinished
    have hVp := hEquiv.sameFinishedVp hIsFinished playerId
    simp [hIsFinished, hSecondFinished, hRes, hDev, hVp]
  · have hFirstFalse : first.isFinished = false := by cases h : first.isFinished <;> simp_all
    have hSecondFalse : second.isFinished = false := hFin ▸ hFirstFalse
    simp [hFirstFalse, hSecondFalse, hRes, hDev]

/-- Main information-flow theorem: secret-equivalent states project identically for every observer. -/
theorem non_interference (observer : Observer) (first second : FullGameState)
    (hEquiv : SecretEquiv observer first second) :
    projectSnapshot observer first = projectSnapshot observer second := by
  have hPublic := publicPlayer_congr observer first second hEquiv
  cases observer with
  | host =>
    simp [projectSnapshot, hEquiv.sameTurn, hEquiv.sameActive, hEquiv.sameBank, hEquiv.sameTiles,
      hEquiv.sameFinished, hEquiv.sameVisibleTornado, hEquiv.sameDeckCount, hPublic]
  | phone playerId =>
    have ⟨hHand, hCards⟩ := hEquiv.sameOwnSecrets playerId rfl
    simp [projectSnapshot, hEquiv.sameTurn, hEquiv.sameActive, hEquiv.sameBank, hEquiv.sameTiles,
      hEquiv.sameFinished, hEquiv.sameVisibleTornado, hEquiv.sameDeckCount, hPublic, hHand, hCards]

theorem host_non_interference (first second : FullGameState)
    (hEquiv : SecretEquiv .host first second) :
    projectSnapshot .host first = projectSnapshot .host second :=
  non_interference .host first second hEquiv

theorem phone_non_interference (playerId : PlayerId) (first second : FullGameState)
    (hEquiv : SecretEquiv (.phone playerId) first second) :
    projectSnapshot (.phone playerId) first = projectSnapshot (.phone playerId) second :=
  non_interference (.phone playerId) first second hEquiv

end CataniaProofs.NonInterference
