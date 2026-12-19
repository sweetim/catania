module game_phase {
  // Formal state-machine specification of Catania's 12 GamePhase variants,
  // resource conservation (bank + players = 19), nested resume/return phases,
  // cancel-card invertibility, and deadlock freedom.

  pure val Players: Set[int] = Set(0, 1, 2)
  pure val TotalSupply: int = 19
  pure val VictoryTarget: int = 10

  // Single canonical resource projection (symmetric across all five resource types).
  var bank: int
  var hands: int -> int
  var scores: int -> int
  var phase: str
  var activePlayer: int
  var setupIndex: int
  var setupOrder: List[int]
  var turnNumber: int
  var fogBoard: bool
  var hasVolcano: bool
  var developmentPlayed: bool
  var winner: int // -1 when unfinished, otherwise player index

  // Phase payload state mirroring GamePhase discriminated union in src/game/types.ts
  var discardRequired: Set[int]
  var goldQueue: List[int]
  var goldResumePhase: str
  var goldResumePlayer: int // -1 when absent
  var returnPhase: str
  var pendingKnight: bool
  var pendingVolcanoGold: bool
  var knightCount: int -> int
  var prevDevelopmentPlayed: bool
  var prevLargestArmy: int
  var largestArmy: int
  var stealVictims: Set[int]
  var roadsRemaining: int

  pure def sumMap(values: int -> int): int =
    Players.fold(0, (acc, player) => acc + values.get(player))

  action init = {
    nondet isFog = Set(false, true).oneOf()
    nondet volcanoPresent = Set(false, true).oneOf()
    all {
      bank' = TotalSupply,
      hands' = Players.mapBy(_ => 0),
      scores' = Players.mapBy(_ => 0),
      fogBoard' = isFog,
      hasVolcano' = volcanoPresent,
      phase' = if (isFog) "setup-reveal" else "setup-settlement",
      activePlayer' = 0,
      setupIndex' = 0,
      setupOrder' = [0, 1, 2, 2, 1, 0],
      turnNumber' = 0,
      developmentPlayed' = false,
      winner' = -1,
      discardRequired' = Set(),
      goldQueue' = [],
      goldResumePhase' = "none",
      goldResumePlayer' = -1,
      returnPhase' = "none",
      pendingKnight' = false,
      pendingVolcanoGold' = false,
      knightCount' = Players.mapBy(_ => 0),
      prevDevelopmentPlayed' = false,
      prevLargestArmy' = -1,
      largestArmy' = -1,
      stealVictims' = Set(),
      roadsRemaining' = 0,
    }
  }

  action keepPayloads = all {
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    returnPhase' = returnPhase,
    pendingKnight' = pendingKnight,
    pendingVolcanoGold' = pendingVolcanoGold,
    knightCount' = knightCount,
    prevDevelopmentPlayed' = prevDevelopmentPlayed,
    prevLargestArmy' = prevLargestArmy,
    largestArmy' = largestArmy,
    stealVictims' = stealVictims,
    roadsRemaining' = roadsRemaining,
  }

  action keepMeta = all {
    setupIndex' = setupIndex,
    setupOrder' = setupOrder,
    turnNumber' = turnNumber,
    fogBoard' = fogBoard,
    hasVolcano' = hasVolcano,
    winner' = winner,
  }

  action setupRevealFindSea = all {
    phase == "setup-reveal",
    phase' = "setup-reveal",
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    developmentPlayed' = developmentPlayed,
    keepMeta,
    keepPayloads,
  }

  action setupRevealFindLand = {
    nondet foundGold = Set(false, true).oneOf()
    all {
      phase == "setup-reveal",
      if (foundGold and bank > 0) all {
        phase' = "gold",
        goldQueue' = [activePlayer],
        goldResumePhase' = "setup-settlement",
        goldResumePlayer' = activePlayer,
      } else all {
        phase' = "setup-settlement",
        goldQueue' = goldQueue,
        goldResumePhase' = goldResumePhase,
        goldResumePlayer' = goldResumePlayer,
      },
      bank' = bank,
      hands' = hands,
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      returnPhase' = returnPhase,
      pendingKnight' = pendingKnight,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action setupPlaceSettlement = {
    val rewardChoices = if (setupIndex >= 3 and bank > 0) Set(0, 1) else Set(0)
    nondet reward = rewardChoices.oneOf()
    all {
      phase == "setup-settlement",
      phase' = "setup-road",
      bank' = bank - reward,
      hands' = hands.set(activePlayer, hands.get(activePlayer) + reward),
      scores' = scores.set(activePlayer, scores.get(activePlayer) + 1),
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      keepMeta,
      keepPayloads,
    }
  }

  action setupPlaceRoad = {
    val nextSetupIndex = setupIndex + 1
    all {
      phase == "setup-road",
      setupIndex' = nextSetupIndex,
      if (nextSetupIndex == setupOrder.length()) all {
        activePlayer' = 0,
        phase' = "roll",
        turnNumber' = 1,
      } else all {
        activePlayer' = setupOrder[nextSetupIndex],
        phase' = if (fogBoard) "setup-reveal" else "setup-settlement",
        turnNumber' = turnNumber,
      },
      bank' = bank,
      hands' = hands,
      scores' = scores,
      setupOrder' = setupOrder,
      fogBoard' = fogBoard,
      hasVolcano' = hasVolcano,
      developmentPlayed' = developmentPlayed,
      winner' = winner,
      keepPayloads,
    }
  }

  action rollNormal = {
    nondet produceCount = Set(0, 1, 2).oneOf()
    nondet hasGold = Set(false, true).oneOf()
    val gained = if (produceCount <= bank) produceCount else bank
    all {
      phase == "roll",
      bank' = bank - gained,
      hands' = hands.set(activePlayer, hands.get(activePlayer) + gained),
      if (hasGold and bank - gained > 0) all {
        phase' = "gold",
        goldQueue' = [activePlayer],
        goldResumePhase' = "none",
        goldResumePlayer' = -1,
      } else all {
        phase' = "actions",
        goldQueue' = [],
        goldResumePhase' = "none",
        goldResumePlayer' = -1,
      },
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      returnPhase' = returnPhase,
      pendingKnight' = pendingKnight,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action rollSeven = {
    val overLimit = Players.filter(player => hands.get(player) > 7)
    all {
      phase == "roll",
      if (overLimit.size() > 0) all {
        phase' = "discard",
        discardRequired' = overLimit,
        returnPhase' = "none",
      } else all {
        phase' = "robber",
        discardRequired' = Set(),
        returnPhase' = "actions",
      },
      pendingKnight' = false,
      bank' = bank,
      hands' = hands,
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action resolveDiscard = {
    nondet player = discardRequired.oneOf()
    val amount = hands.get(player) / 2
    val remaining = discardRequired.exclude(Set(player))
    all {
      phase == "discard",
      discardRequired.size() > 0,
      bank' = bank + amount,
      hands' = hands.set(player, hands.get(player) - amount),
      discardRequired' = remaining,
      if (remaining.size() == 0) all {
        phase' = "robber",
        returnPhase' = "actions",
        pendingKnight' = false,
      } else all {
        phase' = "discard",
        returnPhase' = returnPhase,
        pendingKnight' = pendingKnight,
      },
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action resolveGold = all {
    phase == "gold",
    goldQueue.length() > 0,
    val player = goldQueue.head()
    val restQueue = goldQueue.tail()
    val gain = if (bank > 0) 1 else 0
    all {
      bank' = bank - gain,
      hands' = hands.set(player, hands.get(player) + gain),
      if (restQueue.length() == 0 or bank - gain == 0) all {
        goldQueue' = [],
        phase' = if (goldResumePhase == "none") "actions" else goldResumePhase,
        activePlayer' = if (goldResumePlayer == -1) activePlayer else goldResumePlayer,
        goldResumePhase' = "none",
        goldResumePlayer' = -1,
      } else all {
        goldQueue' = restQueue,
        phase' = "gold",
        activePlayer' = activePlayer,
        goldResumePhase' = goldResumePhase,
        goldResumePlayer' = goldResumePlayer,
      },
      scores' = scores,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      returnPhase' = returnPhase,
      pendingKnight' = pendingKnight,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    },
  }

  action playKnight = {
    val nextKnights = knightCount.get(activePlayer) + 1
    val nextLargest =
      if (nextKnights >= 3 and (largestArmy == -1 or nextKnights > knightCount.get(largestArmy))) activePlayer
      else largestArmy
    all {
      phase == "roll" or phase == "actions",
      not(developmentPlayed),
      prevDevelopmentPlayed' = developmentPlayed,
      prevLargestArmy' = largestArmy,
      developmentPlayed' = true,
      knightCount' = knightCount.set(activePlayer, nextKnights),
      largestArmy' = nextLargest,
      returnPhase' = phase,
      pendingKnight' = true,
      phase' = "robber",
      bank' = bank,
      hands' = hands,
      scores' = scores,
      activePlayer' = activePlayer,
      discardRequired' = discardRequired,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingVolcanoGold' = pendingVolcanoGold,
      stealVictims' = stealVictims,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action cancelKnight = all {
    phase == "robber",
    pendingKnight,
    phase' = returnPhase,
    returnPhase' = "none",
    pendingKnight' = false,
    developmentPlayed' = prevDevelopmentPlayed,
    knightCount' = knightCount.set(activePlayer, knightCount.get(activePlayer) - 1),
    largestArmy' = prevLargestArmy,
    prevDevelopmentPlayed' = false,
    prevLargestArmy' = -1,
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    pendingVolcanoGold' = pendingVolcanoGold,
    stealVictims' = stealVictims,
    roadsRemaining' = roadsRemaining,
    keepMeta,
  }

  action moveRobber = {
    nondet hasVictims = Set(false, true).oneOf()
    val victims = Players.exclude(Set(activePlayer))
    all {
      phase == "robber",
      if (hasVictims) all {
        phase' = "steal",
        stealVictims' = victims,
      } else all {
        phase' = returnPhase,
        stealVictims' = Set(),
      },
      pendingKnight' = false,
      returnPhase' = returnPhase,
      bank' = bank,
      hands' = hands,
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action steal = {
    nondet victim = stealVictims.oneOf()
    val stolen = if (hands.get(victim) > 0) 1 else 0
    all {
      phase == "steal",
      stealVictims.size() > 0,
      hands' = hands.set(victim, hands.get(victim) - stolen).set(activePlayer, hands.get(activePlayer) + stolen),
      bank' = bank,
      phase' = returnPhase,
      returnPhase' = "none",
      stealVictims' = Set(),
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingKnight' = pendingKnight,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      roadsRemaining' = roadsRemaining,
      keepMeta,
    }
  }

  action playRoadBuilding = all {
    phase == "roll" or phase == "actions",
    not(developmentPlayed),
    developmentPlayed' = true,
    returnPhase' = phase,
    phase' = "road-building",
    roadsRemaining' = 2,
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    pendingKnight' = pendingKnight,
    pendingVolcanoGold' = pendingVolcanoGold,
    knightCount' = knightCount,
    prevDevelopmentPlayed' = prevDevelopmentPlayed,
    prevLargestArmy' = prevLargestArmy,
    largestArmy' = largestArmy,
    stealVictims' = stealVictims,
    keepMeta,
  }

  action placeFreeRoad = {
    val left = roadsRemaining - 1
    all {
      phase == "road-building",
      roadsRemaining > 0,
      roadsRemaining' = left,
      if (left == 0) all {
        phase' = returnPhase,
        returnPhase' = "none",
      } else all {
        phase' = "road-building",
        returnPhase' = returnPhase,
      },
      bank' = bank,
      hands' = hands,
      scores' = scores,
      activePlayer' = activePlayer,
      developmentPlayed' = developmentPlayed,
      discardRequired' = discardRequired,
      goldQueue' = goldQueue,
      goldResumePhase' = goldResumePhase,
      goldResumePlayer' = goldResumePlayer,
      pendingKnight' = pendingKnight,
      pendingVolcanoGold' = pendingVolcanoGold,
      knightCount' = knightCount,
      prevDevelopmentPlayed' = prevDevelopmentPlayed,
      prevLargestArmy' = prevLargestArmy,
      largestArmy' = largestArmy,
      stealVictims' = stealVictims,
      keepMeta,
    }
  }

  action playVolcanoGold = all {
    phase == "roll" or phase == "actions",
    hasVolcano,
    not(developmentPlayed),
    prevDevelopmentPlayed' = developmentPlayed,
    developmentPlayed' = true,
    returnPhase' = phase,
    pendingVolcanoGold' = true,
    phase' = "volcano-gold",
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    pendingKnight' = pendingKnight,
    knightCount' = knightCount,
    prevLargestArmy' = prevLargestArmy,
    largestArmy' = largestArmy,
    stealVictims' = stealVictims,
    roadsRemaining' = roadsRemaining,
    keepMeta,
  }

  action cancelVolcanoGold = all {
    phase == "volcano-gold",
    pendingVolcanoGold,
    phase' = returnPhase,
    returnPhase' = "none",
    pendingVolcanoGold' = false,
    developmentPlayed' = prevDevelopmentPlayed,
    prevDevelopmentPlayed' = false,
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    pendingKnight' = pendingKnight,
    knightCount' = knightCount,
    prevLargestArmy' = prevLargestArmy,
    largestArmy' = largestArmy,
    stealVictims' = stealVictims,
    roadsRemaining' = roadsRemaining,
    keepMeta,
  }

  action gildVolcano = all {
    phase == "volcano-gold",
    phase' = returnPhase,
    returnPhase' = "none",
    pendingVolcanoGold' = false,
    bank' = bank,
    hands' = hands,
    scores' = scores,
    activePlayer' = activePlayer,
    developmentPlayed' = developmentPlayed,
    discardRequired' = discardRequired,
    goldQueue' = goldQueue,
    goldResumePhase' = goldResumePhase,
    goldResumePlayer' = goldResumePlayer,
    pendingKnight' = pendingKnight,
    knightCount' = knightCount,
    prevDevelopmentPlayed' = prevDevelopmentPlayed,
    prevLargestArmy' = prevLargestArmy,
    largestArmy' = largestArmy,
    stealVictims' = stealVictims,
    roadsRemaining' = roadsRemaining,
    keepMeta,
  }

  action buildAndMaybeWin = {
    val nextScore = scores.get(activePlayer) + 1
    all {
      phase == "actions",
      hands.get(activePlayer) >= 2,
      bank' = bank + 2,
      hands' = hands.set(activePlayer, hands.get(activePlayer) - 2),
      scores' = scores.set(activePlayer, nextScore),
      if (nextScore >= VictoryTarget) all {
        winner' = activePlayer,
        phase' = "finished",
      } else all {
        winner' = -1,
        phase' = "actions",
      },
      activePlayer' = activePlayer,
      setupIndex' = setupIndex,
      setupOrder' = setupOrder,
      turnNumber' = turnNumber,
      fogBoard' = fogBoard,
      hasVolcano' = hasVolcano,
      developmentPlayed' = developmentPlayed,
      keepPayloads,
    }
  }

  action endTurn = all {
    phase == "actions",
    if (scores.get(activePlayer) >= VictoryTarget) all {
      winner' = activePlayer,
      phase' = "finished",
      activePlayer' = activePlayer,
      turnNumber' = turnNumber,
    } else all {
      winner' = -1,
      phase' = "roll",
      activePlayer' = (activePlayer + 1) % 3,
      turnNumber' = turnNumber + 1,
    },
    developmentPlayed' = false,
    bank' = bank,
    hands' = hands,
    scores' = scores,
    setupIndex' = setupIndex,
    setupOrder' = setupOrder,
    fogBoard' = fogBoard,
    hasVolcano' = hasVolcano,
    keepPayloads,
  }

  action step = any {
    setupRevealFindSea,
    setupRevealFindLand,
    setupPlaceSettlement,
    setupPlaceRoad,
    rollNormal,
    rollSeven,
    resolveDiscard,
    resolveGold,
    playKnight,
    cancelKnight,
    moveRobber,
    steal,
    playRoadBuilding,
    placeFreeRoad,
    playVolcanoGold,
    cancelVolcanoGold,
    gildVolcano,
    buildAndMaybeWin,
    endTurn,
  }

  // Safety invariants.
  val conservationInvariant: bool =
    bank >= 0 and Players.forall(player => hands.get(player) >= 0) and (bank + sumMap(hands) == TotalSupply)

  val victoryBiconditionalInvariant: bool =
    (winner != -1) == (phase == "finished")

  val phaseWellFormedInvariant: bool = and {
    phase == "discard" implies discardRequired.size() > 0,
    phase == "gold" implies goldQueue.length() > 0,
    phase == "steal" implies stealVictims.size() > 0,
    phase == "road-building" implies roadsRemaining > 0,
    (phase == "robber" or phase == "steal" or phase == "road-building" or phase == "volcano-gold")
      implies (returnPhase == "roll" or returnPhase == "actions"),
    pendingKnight implies phase == "robber",
    pendingVolcanoGold implies phase == "volcano-gold",
  }

  val noDeadlockInvariant: bool =
    phase == "finished" or
    phase == "setup-reveal" or
    phase == "setup-settlement" or
    phase == "setup-road" or
    phase == "roll" or
    phase == "actions" or
    (phase == "discard" and discardRequired.size() > 0) or
    (phase == "gold" and goldQueue.length() > 0) or
    phase == "robber" or
    (phase == "steal" and stealVictims.size() > 0) or
    (phase == "road-building" and roadsRemaining > 0) or
    phase == "volcano-gold"

  val allInvariants: bool = and {
    conservationInvariant,
    victoryBiconditionalInvariant,
    phaseWellFormedInvariant,
    noDeadlockInvariant,
  }
}
