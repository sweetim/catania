namespace CataniaProofs.Conservation

inductive Resource where
  | wood
  | brick
  | wool
  | grain
  | ore
  deriving DecidableEq, Repr

abbrev Hand := Resource → Nat

structure Economy where
  bank : Hand
  players : List Hand

def sumHands : List Hand → Resource → Nat
  | [], _ => 0
  | hand :: rest, resource => hand resource + sumHands rest resource

def totalSupply (economy : Economy) (resource : Resource) : Nat :=
  economy.bank resource + sumHands economy.players resource

def emptyHand : Hand := fun _ => 0

def updateResource (hand : Hand) (target : Resource) (newValue : Nat) : Hand :=
  fun resource => if resource = target then newValue else hand resource

def addResource (hand : Hand) (target : Resource) (amount : Nat) : Hand :=
  updateResource hand target (hand target + amount)

def subResource (hand : Hand) (target : Resource) (amount : Nat) : Hand :=
  updateResource hand target (hand target - amount)

def setAt : List Hand → Nat → Hand → List Hand
  | [], _, _ => []
  | _ :: rest, 0, value => value :: rest
  | head :: rest, index + 1, value => head :: setAt rest index value

def getAt : List Hand → Nat → Hand
  | [], _ => emptyHand
  | head :: _, 0 => head
  | _ :: rest, index + 1 => getAt rest index

def zeroResourceForOthers (players : List Hand) (collector : Nat) (target : Resource) : List Hand :=
  let rec go (remaining : List Hand) (currentIndex : Nat) : List Hand :=
    match remaining with
    | [] => []
    | hand :: rest =>
      let updated := if currentIndex = collector then hand else updateResource hand target 0
      updated :: go rest (currentIndex + 1)
  go players 0

def sumResourceForOthers (players : List Hand) (collector : Nat) (target : Resource) : Nat :=
  let rec go (remaining : List Hand) (currentIndex : Nat) : Nat :=
    match remaining with
    | [] => 0
    | hand :: rest =>
      let contribution := if currentIndex = collector then 0 else hand target
      contribution + go rest (currentIndex + 1)
  go players 0

theorem sumHands_setAt (players : List Hand) (index : Nat) (newHand : Hand) (resource : Resource)
    (hBound : index < players.length) :
    sumHands (setAt players index newHand) resource + getAt players index resource =
      sumHands players resource + newHand resource := by
  induction players generalizing index with
  | nil => cases hBound
  | cons head rest inductionHypothesis =>
    cases index with
    | zero =>
      simp [setAt, getAt, sumHands]
      omega
    | succ nextIndex =>
      have hNext : nextIndex < rest.length := Nat.lt_of_succ_lt_succ hBound
      have hStep := inductionHypothesis nextIndex hNext
      simp [setAt, getAt, sumHands]
      omega

theorem sumHands_addAt (players : List Hand) (index : Nat) (target resource : Resource) (amount : Nat)
    (hBound : index < players.length) :
    sumHands (setAt players index (addResource (getAt players index) target amount)) resource =
      sumHands players resource + (if resource = target then amount else 0) := by
  have hSet := sumHands_setAt players index (addResource (getAt players index) target amount) resource hBound
  by_cases hSame : resource = target
  · subst hSame
    simp [addResource, updateResource] at hSet ⊢
    omega
  · simp [addResource, updateResource, hSame] at hSet ⊢
    omega

theorem sumHands_subAt (players : List Hand) (index : Nat) (target resource : Resource) (amount : Nat)
    (hBound : index < players.length) (hEnough : amount ≤ getAt players index target) :
    sumHands (setAt players index (subResource (getAt players index) target amount)) resource +
      (if resource = target then amount else 0) =
      sumHands players resource := by
  have hSet := sumHands_setAt players index (subResource (getAt players index) target amount) resource hBound
  by_cases hSame : resource = target
  · subst hSame
    simp [subResource, updateResource] at hSet ⊢
    omega
  · simp [subResource, updateResource, hSame] at hSet ⊢
    omega

theorem setAt_length (players : List Hand) (index : Nat) (newHand : Hand) :
    (setAt players index newHand).length = players.length := by
  induction players generalizing index with
  | nil => simp [setAt]
  | cons _ rest inductionHypothesis =>
    cases index with
    | zero => simp [setAt]
    | succ nextIndex => simp [setAt, inductionHypothesis]

theorem getAt_setAt_ne (players : List Hand) (first second : Nat) (newHand : Hand)
    (hNe : first ≠ second) :
    getAt (setAt players first newHand) second = getAt players second := by
  induction players generalizing first second with
  | nil => simp [setAt, getAt]
  | cons head rest inductionHypothesis =>
    cases first with
    | zero =>
      cases second with
      | zero => exact absurd rfl hNe
      | succ nextSecond => simp [setAt, getAt]
    | succ nextFirst =>
      cases second with
      | zero => simp [setAt, getAt]
      | succ nextSecond =>
        simp [setAt, getAt]
        exact inductionHypothesis nextFirst nextSecond (by omega)

theorem zero_plus_sum_others_go (players : List Hand) (collector currentIndex : Nat)
    (target resource : Resource) :
    sumHands (zeroResourceForOthers.go collector target players currentIndex) resource +
      (if resource = target then sumResourceForOthers.go collector target players currentIndex else 0) =
      sumHands players resource := by
  induction players generalizing currentIndex with
  | nil =>
    simp [zeroResourceForOthers.go, sumResourceForOthers.go, sumHands]
  | cons head rest inductionHypothesis =>
    have hRest := inductionHypothesis (currentIndex + 1)
    by_cases hIsCollector : currentIndex = collector
    · by_cases hSame : resource = target
      · subst hSame
        simp [zeroResourceForOthers.go, sumResourceForOthers.go, sumHands, hIsCollector] at hRest ⊢
        omega
      · simp [zeroResourceForOthers.go, sumResourceForOthers.go, sumHands, hIsCollector, hSame] at hRest ⊢
        omega
    · by_cases hSame : resource = target
      · subst hSame
        simp [zeroResourceForOthers.go, sumResourceForOthers.go, sumHands, updateResource, hIsCollector] at hRest ⊢
        omega
      · simp [zeroResourceForOthers.go, sumResourceForOthers.go, sumHands, updateResource, hIsCollector, hSame] at hRest ⊢
        omega

theorem zero_collector_hand (players : List Hand) (collector currentIndex : Nat) (target : Resource)
    (hBound : collector < currentIndex + players.length) (hLower : currentIndex ≤ collector) :
    getAt (zeroResourceForOthers.go collector target players currentIndex) (collector - currentIndex) =
      getAt players (collector - currentIndex) := by
  induction players generalizing currentIndex with
  | nil =>
    simp at hBound
    omega
  | cons head rest inductionHypothesis =>
    by_cases hIsCollector : currentIndex = collector
    · subst hIsCollector
      simp [zeroResourceForOthers.go, getAt]
    · have hLt : currentIndex < collector := Nat.lt_of_le_of_ne hLower hIsCollector
      have hSub : collector - currentIndex = (collector - (currentIndex + 1)) + 1 := by omega
      rw [hSub]
      simp [zeroResourceForOthers.go, getAt]
      exact inductionHypothesis (currentIndex + 1) (by simp at hBound; omega) (by omega)

theorem zero_length (players : List Hand) (collector currentIndex : Nat) (target : Resource) :
    (zeroResourceForOthers.go collector target players currentIndex).length = players.length := by
  induction players generalizing currentIndex with
  | nil => simp [zeroResourceForOthers.go]
  | cons _ rest inductionHypothesis =>
    simp [zeroResourceForOthers.go, inductionHypothesis]

/-- Initial Catania economy with 19 cards of each resource in the bank and empty player hands. -/
def initialEconomy (playerCount : Nat) : Economy :=
  { bank := fun _ => 19, players := List.replicate playerCount emptyHand }

/-- Inductive step relation mirroring all resource-moving actions in `src/game/engine.ts`. -/
inductive Step : Economy → Economy → Prop where
  | payToBank (economy : Economy) (playerIndex : Nat) (target : Resource) (amount : Nat)
      (hBound : playerIndex < economy.players.length)
      (hEnough : amount ≤ getAt economy.players playerIndex target) :
      Step economy {
        bank := addResource economy.bank target amount
        players := setAt economy.players playerIndex (subResource (getAt economy.players playerIndex) target amount)
      }
  | takeFromBank (economy : Economy) (playerIndex : Nat) (target : Resource) (amount : Nat)
      (hBound : playerIndex < economy.players.length)
      (hEnough : amount ≤ economy.bank target) :
      Step economy {
        bank := subResource economy.bank target amount
        players := setAt economy.players playerIndex (addResource (getAt economy.players playerIndex) target amount)
      }
  | bankTrade (economy : Economy) (playerIndex : Nat) (give receive : Resource) (ratio : Nat)
      (hBound : playerIndex < economy.players.length)
      (hDistinct : give ≠ receive)
      (hRatio : ratio = 2 ∨ ratio = 3 ∨ ratio = 4)
      (hPlayerEnough : ratio ≤ getAt economy.players playerIndex give)
      (hBankEnough : 1 ≤ economy.bank receive) :
      Step economy {
        bank := addResource (subResource economy.bank receive 1) give ratio
        players := setAt economy.players playerIndex
          (addResource (subResource (getAt economy.players playerIndex) give ratio) receive 1)
      }
  | playerTransfer (economy : Economy) (fromIndex toIndex : Nat) (target : Resource) (amount : Nat)
      (hFrom : fromIndex < economy.players.length)
      (hTo : toIndex < economy.players.length)
      (hDistinct : fromIndex ≠ toIndex)
      (hEnough : amount ≤ getAt economy.players fromIndex target) :
      Step economy {
        bank := economy.bank
        players :=
          let afterDebit := setAt economy.players fromIndex (subResource (getAt economy.players fromIndex) target amount)
          setAt afterDebit toIndex (addResource (getAt afterDebit toIndex) target amount)
      }
  | monopoly (economy : Economy) (collectorIndex : Nat) (target : Resource)
      (hBound : collectorIndex < economy.players.length) :
      Step economy {
        bank := economy.bank
        players :=
          let cleared := zeroResourceForOthers economy.players collectorIndex target
          let gained := sumResourceForOthers economy.players collectorIndex target
          setAt cleared collectorIndex (addResource (getAt cleared collectorIndex) target gained)
      }

theorem step_preserves_supply (before after : Economy) (hStep : Step before after) (resource : Resource) :
    totalSupply after resource = totalSupply before resource := by
  cases hStep with
  | payToBank playerIndex target amount hBound hEnough =>
    have hSub := sumHands_subAt before.players playerIndex target resource amount hBound hEnough
    unfold totalSupply
    by_cases hSame : resource = target
    · subst hSame
      simp [addResource, updateResource] at hSub ⊢
      omega
    · simp [addResource, updateResource, hSame] at hSub ⊢
      omega
  | takeFromBank playerIndex target amount hBound hEnough =>
    have hAdd := sumHands_addAt before.players playerIndex target resource amount hBound
    unfold totalSupply
    by_cases hSame : resource = target
    · subst hSame
      simp [subResource, updateResource] at hAdd ⊢
      omega
    · simp [subResource, updateResource, hSame] at hAdd ⊢
      omega
  | bankTrade playerIndex give receive ratio hBound hDistinct _hRatio hPlayerEnough hBankEnough =>
    have hSet := sumHands_setAt before.players playerIndex
      (addResource (subResource (getAt before.players playerIndex) give ratio) receive 1) resource hBound
    unfold totalSupply
    by_cases hGive : resource = give
    · subst hGive
      have hNotReceive : resource ≠ receive := hDistinct
      simp [addResource, subResource, updateResource, hNotReceive] at hSet ⊢
      omega
    · by_cases hReceive : resource = receive
      · subst hReceive
        simp [addResource, subResource, updateResource, hGive] at hSet ⊢
        omega
      · simp [addResource, subResource, updateResource, hGive, hReceive] at hSet ⊢
        omega
  | playerTransfer fromIndex toIndex target amount hFrom hTo hDistinct hEnough =>
    let afterDebit := setAt before.players fromIndex (subResource (getAt before.players fromIndex) target amount)
    have hToAfter : toIndex < afterDebit.length := by
      simpa [afterDebit, setAt_length] using hTo
    have hAdd := sumHands_addAt afterDebit toIndex target resource amount hToAfter
    have hSub := sumHands_subAt before.players fromIndex target resource amount hFrom hEnough
    unfold totalSupply
    change before.bank resource + sumHands (setAt afterDebit toIndex (addResource (getAt afterDebit toIndex) target amount)) resource =
      before.bank resource + sumHands before.players resource
    rw [hAdd]
    change before.bank resource + (sumHands (setAt before.players fromIndex (subResource (getAt before.players fromIndex) target amount)) resource +
      (if resource = target then amount else 0)) =
      before.bank resource + sumHands before.players resource
    omega
  | monopoly collectorIndex target hBound =>
    let cleared := zeroResourceForOthers before.players collectorIndex target
    let gained := sumResourceForOthers before.players collectorIndex target
    have hClearedLen : cleared.length = before.players.length := zero_length before.players collectorIndex 0 target
    have hCollectorCleared : collectorIndex < cleared.length := by omega
    have hAdd := sumHands_addAt cleared collectorIndex target resource gained hCollectorCleared
    have hZero := zero_plus_sum_others_go before.players collectorIndex 0 target resource
    unfold totalSupply
    simp only
    change before.bank resource + sumHands (setAt cleared collectorIndex (addResource (getAt cleared collectorIndex) target gained)) resource =
      before.bank resource + sumHands before.players resource
    rw [hAdd]
    simp only [cleared, gained, zeroResourceForOthers, sumResourceForOthers]
    omega

inductive Reachable : Economy → Economy → Prop where
  | refl (economy : Economy) : Reachable economy economy
  | step {start middle finish : Economy} : Reachable start middle → Step middle finish → Reachable start finish

theorem sumHands_replicate_empty (count : Nat) (resource : Resource) :
    sumHands (List.replicate count emptyHand) resource = 0 := by
  induction count with
  | zero => simp [sumHands]
  | succ nextCount inductionHypothesis =>
    simp [List.replicate_succ, sumHands, emptyHand, inductionHypothesis]

theorem initial_supply_nineteen (playerCount : Nat) (resource : Resource) :
    totalSupply (initialEconomy playerCount) resource = 19 := by
  simp [totalSupply, initialEconomy, sumHands_replicate_empty]

theorem reachable_preserves_supply (playerCount : Nat) (final : Economy)
    (hReach : Reachable (initialEconomy playerCount) final) (resource : Resource) :
    totalSupply final resource = 19 := by
  induction hReach with
  | refl => exact initial_supply_nineteen playerCount resource
  | step _ hStep inductionHypothesis =>
    rw [step_preserves_supply _ _ hStep resource, inductionHypothesis]

end CataniaProofs.Conservation
