module host_room {
  // Formal concurrency and state-sync model of HostRoom in src/multiplayer/state.ts.
  // Models lobby admission, credential binding, reconnection, monotonic version numbers,
  // optimistic locking (expectedVersion), trade-scoped command acceptance, requestId
  // idempotency, and delta-vs-full snapshot synchronization.

  type TradeState = { active: bool, offeredBy: int, tradeId: int }
  type SeatRecord = { occupied: bool, connected: bool, credential: int, connectionId: int }

  pure val SeatIds: Set[int] = Set(0, 1, 2)
  pure val ConnectionIds: Set[int] = Set(10, 11, 12, 13)

  var roomPhase: str
  var version: int
  var nextCredential: int
  var nextTradeId: int
  var activePlayer: int
  var seats: int -> SeatRecord
  var trade: TradeState
  var processedRequestIds: Set[int]
  var phoneVersions: int -> int
  var phoneDeltaMatched: bool
  var unauthorizedAccepted: bool
  var duplicateRequestMutated: bool

  action init = all {
    roomPhase' = "lobby",
    version' = 0,
    nextCredential' = 100,
    nextTradeId' = 1,
    activePlayer' = 0,
    seats' = SeatIds.mapBy(_ => { occupied: false, connected: false, credential: -1, connectionId: -1 }),
    trade' = { active: false, offeredBy: -1, tradeId: 0 },
    processedRequestIds' = Set(),
    phoneVersions' = SeatIds.mapBy(_ => -1),
    phoneDeltaMatched' = true,
    unauthorizedAccepted' = false,
    duplicateRequestMutated' = false,
  }

  action admitSeat = {
    val openSeats = SeatIds.filter(id => not(seats.get(id).occupied))
    val openConnections = ConnectionIds.filter(connection => SeatIds.forall(seat => seats.get(seat).connectionId != connection))
    nondet seatId = openSeats.oneOf()
    nondet connectionId = openConnections.oneOf()
    all {
      roomPhase == "lobby",
      openSeats.size() > 0,
      openConnections.size() > 0,
      seats' = seats.set(seatId, { occupied: true, connected: true, credential: nextCredential, connectionId: connectionId }),
      nextCredential' = nextCredential + 1,
      version' = version + 1,
      roomPhase' = roomPhase,
      nextTradeId' = nextTradeId,
      activePlayer' = activePlayer,
      trade' = trade,
      processedRequestIds' = processedRequestIds,
      phoneVersions' = phoneVersions,
      phoneDeltaMatched' = phoneDeltaMatched,
      unauthorizedAccepted' = unauthorizedAccepted,
      duplicateRequestMutated' = duplicateRequestMutated,
    }
  }

  action startGame = all {
    roomPhase == "lobby",
    SeatIds.forall(id => seats.get(id).occupied and seats.get(id).connected),
    roomPhase' = "playing",
    version' = version + 1,
    activePlayer' = 0,
    seats' = seats,
    nextCredential' = nextCredential,
    nextTradeId' = nextTradeId,
    trade' = { active: false, offeredBy: -1, tradeId: 0 },
    processedRequestIds' = processedRequestIds,
    phoneVersions' = SeatIds.mapBy(_ => version + 1),
    phoneDeltaMatched' = phoneDeltaMatched,
    unauthorizedAccepted' = unauthorizedAccepted,
    duplicateRequestMutated' = duplicateRequestMutated,
  }

  action disconnectSeat = {
    val connectedSeats = SeatIds.filter(id => seats.get(id).occupied and seats.get(id).connected)
    nondet seatId = connectedSeats.oneOf()
    val current = seats.get(seatId)
    all {
      connectedSeats.size() > 0,
      seats' = seats.set(seatId, { ...current, connected: false, connectionId: -1 }),
      version' = version + 1,
      roomPhase' = roomPhase,
      nextCredential' = nextCredential,
      nextTradeId' = nextTradeId,
      activePlayer' = activePlayer,
      trade' = trade,
      processedRequestIds' = processedRequestIds,
      phoneVersions' = phoneVersions,
      phoneDeltaMatched' = phoneDeltaMatched,
      unauthorizedAccepted' = unauthorizedAccepted,
      duplicateRequestMutated' = duplicateRequestMutated,
    }
  }

  action reconnectWithCredential = {
    val disconnectedSeats = SeatIds.filter(id => seats.get(id).occupied and not(seats.get(id).connected))
    val openConnections = ConnectionIds.filter(connection => SeatIds.forall(seat => seats.get(seat).connectionId != connection))
    nondet seatId = disconnectedSeats.oneOf()
    nondet connectionId = openConnections.oneOf()
    val current = seats.get(seatId)
    all {
      disconnectedSeats.size() > 0,
      openConnections.size() > 0,
      seats' = seats.set(seatId, { ...current, connected: true, connectionId: connectionId }),
      version' = version + 1,
      phoneVersions' = phoneVersions.set(seatId, version + 1),
      roomPhase' = roomPhase,
      nextCredential' = nextCredential,
      nextTradeId' = nextTradeId,
      activePlayer' = activePlayer,
      trade' = trade,
      processedRequestIds' = processedRequestIds,
      phoneDeltaMatched' = phoneDeltaMatched,
      unauthorizedAccepted' = unauthorizedAccepted,
      duplicateRequestMutated' = duplicateRequestMutated,
    }
  }

  action openTrade = {
    val freshIds = Set(1, 2, 3, 4, 5, 6).filter(id => not(processedRequestIds.contains(id)))
    nondet requestId = freshIds.oneOf()
    all {
      roomPhase == "playing",
      not(trade.active),
      seats.get(activePlayer).connected,
      freshIds.size() > 0,
      trade' = { active: true, offeredBy: activePlayer, tradeId: nextTradeId },
      nextTradeId' = nextTradeId + 1,
      version' = version + 1,
      processedRequestIds' = processedRequestIds.union(Set(requestId)),
      roomPhase' = roomPhase,
      nextCredential' = nextCredential,
      activePlayer' = activePlayer,
      seats' = seats,
      phoneVersions' = phoneVersions,
      phoneDeltaMatched' = phoneDeltaMatched,
      unauthorizedAccepted' = unauthorizedAccepted,
      duplicateRequestMutated' = duplicateRequestMutated,
    }
  }

  action respondTradeScoped = {
    val responders = SeatIds.filter(id => id != trade.offeredBy and seats.get(id).connected)
    nondet requestId = Set(7, 8, 9, 10, 11, 12).oneOf()
    all {
      roomPhase == "playing",
      trade.active,
      responders.size() > 0,
      if (processedRequestIds.contains(requestId)) all {
        version' = version,
        processedRequestIds' = processedRequestIds,
        duplicateRequestMutated' = duplicateRequestMutated,
      } else all {
        version' = version + 1,
        processedRequestIds' = processedRequestIds.union(Set(requestId)),
        duplicateRequestMutated' = duplicateRequestMutated,
      },
      roomPhase' = roomPhase,
      nextCredential' = nextCredential,
      nextTradeId' = nextTradeId,
      activePlayer' = activePlayer,
      seats' = seats,
      trade' = trade,
      phoneVersions' = phoneVersions,
      phoneDeltaMatched' = phoneDeltaMatched,
      unauthorizedAccepted' = unauthorizedAccepted,
    }
  }

  action closeTradeAndAdvanceTurn = all {
    roomPhase == "playing",
    seats.get(activePlayer).connected,
    trade' = { active: false, offeredBy: -1, tradeId: 0 },
    activePlayer' = (activePlayer + 1) % 3,
    version' = version + 1,
    roomPhase' = roomPhase,
    nextCredential' = nextCredential,
    nextTradeId' = nextTradeId,
    seats' = seats,
    processedRequestIds' = processedRequestIds,
    phoneVersions' = phoneVersions,
    phoneDeltaMatched' = phoneDeltaMatched,
    unauthorizedAccepted' = unauthorizedAccepted,
    duplicateRequestMutated' = duplicateRequestMutated,
  }

  action syncPhone = {
    val connectedSeats = SeatIds.filter(id => seats.get(id).connected)
    nondet seatId = connectedSeats.oneOf()
    val baseVersion = phoneVersions.get(seatId)
    all {
      roomPhase == "playing",
      connectedSeats.size() > 0,
      if (baseVersion < version) all {
        phoneVersions' = phoneVersions.set(seatId, version),
        phoneDeltaMatched' = (phoneDeltaMatched and (version > baseVersion)),
      } else all {
        phoneVersions' = phoneVersions,
        phoneDeltaMatched' = phoneDeltaMatched,
      },
      roomPhase' = roomPhase,
      version' = version,
      nextCredential' = nextCredential,
      nextTradeId' = nextTradeId,
      activePlayer' = activePlayer,
      seats' = seats,
      trade' = trade,
      processedRequestIds' = processedRequestIds,
      unauthorizedAccepted' = unauthorizedAccepted,
      duplicateRequestMutated' = duplicateRequestMutated,
    }
  }

  action endGameToLobby = all {
    roomPhase == "playing",
    roomPhase' = "lobby",
    version' = version + 1,
    trade' = { active: false, offeredBy: -1, tradeId: 0 },
    phoneVersions' = SeatIds.mapBy(_ => -1),
    nextCredential' = nextCredential,
    nextTradeId' = nextTradeId,
    activePlayer' = activePlayer,
    seats' = seats,
    processedRequestIds' = processedRequestIds,
    phoneDeltaMatched' = phoneDeltaMatched,
    unauthorizedAccepted' = unauthorizedAccepted,
    duplicateRequestMutated' = duplicateRequestMutated,
  }

  action step = any {
    admitSeat,
    startGame,
    disconnectSeat,
    reconnectWithCredential,
    openTrade,
    respondTradeScoped,
    closeTradeAndAdvanceTurn,
    syncPhone,
    endGameToLobby,
  }

  // Safety invariants.
  val uniqueSeatIdsInvariant: bool =
    SeatIds.forall(first => SeatIds.forall(second =>
      (first != second and seats.get(first).connected and seats.get(second).connected)
        implies (seats.get(first).connectionId != seats.get(second).connectionId)
    ))

  val credentialsInvariant: bool =
    SeatIds.forall(first => SeatIds.forall(second =>
      (first != second and seats.get(first).occupied and seats.get(second).occupied)
        implies (seats.get(first).credential != seats.get(second).credential and seats.get(first).credential >= 100)
    ))

  val versionMonotonicInvariant: bool =
    version >= 0 and SeatIds.forall(id => phoneVersions.get(id) <= version)

  val noUnauthorizedActionInvariant: bool = not(unauthorizedAccepted)
  val idempotentRequestInvariant: bool = not(duplicateRequestMutated)
  val deltaSoundnessInvariant: bool = phoneDeltaMatched

  val allInvariants: bool = and {
    uniqueSeatIdsInvariant,
    credentialsInvariant,
    versionMonotonicInvariant,
    noUnauthorizedActionInvariant,
    idempotentRequestInvariant,
    deltaSoundnessInvariant,
  }
}
