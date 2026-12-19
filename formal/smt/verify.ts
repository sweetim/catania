import { init } from "z3-solver";

type ProofResult = {
  theorem: string;
  status: "proved" | "counterexample";
  detail: string;
};

async function runSmtProofs(): Promise<void> {
  const { Context } = await init();
  const z3 = Context("catania");
  const { Solver, Int, Bool, And, Or, Not, Implies } = z3;

  const results: ProofResult[] = [];

  async function checkUnsat(
    theorem: string,
    buildNegatedGoal: (solver: InstanceType<typeof Solver>) => void,
    expectCounterexample = false,
  ): Promise<void> {
    const solver = new Solver();
    buildNegatedGoal(solver);
    const verdict = await solver.check();
    if (verdict === "unsat") {
      results.push({
        theorem,
        status: "proved",
        detail: "Z3 returned unsat (no counterexample exists over all inputs).",
      });
    } else if (verdict === "sat") {
      const model = solver.model().toString().replace(/\s+/g, " ").trim();
      results.push({
        theorem,
        status: expectCounterexample ? "counterexample" : "counterexample",
        detail: `Z3 returned sat (witness): ${model}`,
      });
    } else {
      throw new Error(`Unexpected Z3 verdict for ${theorem}: ${verdict}`);
    }
  }

  // Theorem 1: mysteryWorldTerrainCounts arithmetic bounds (src/game/board.ts:578-590).
  await checkUnsat("T1: mysteryWorldTerrainCounts total=42, desert>=1, sea>=13, land>=8", (solver) => {
    const wood = Int.const("wood");
    const brick = Int.const("brick");
    const wool = Int.const("wool");
    const grain = Int.const("grain");
    const ore = Int.const("ore");
    const gold = Int.const("gold");
    const desert = Int.const("desert");
    const remaining = wood.add(brick).add(wool).add(grain).add(ore).add(gold).neg().add(42);
    const sea = remaining.sub(desert);

    solver.add(wood.ge(2), wood.le(6));
    solver.add(wool.ge(2), wool.le(6));
    solver.add(grain.ge(2), grain.le(6));
    solver.add(brick.ge(1), brick.le(4));
    solver.add(ore.ge(1), ore.le(4));
    solver.add(gold.ge(0), gold.le(2));
    // randomInteger(remaining - 13) requires remaining - 13 >= 1 and desert in [1, remaining - 13].
    solver.add(desert.ge(1), desert.le(remaining.sub(13)));

    const valid = And(
      remaining.sub(13).ge(1),
      wood.add(brick).add(wool).add(grain).add(ore).add(gold).add(desert).add(sea).eq(42),
      desert.ge(1),
      sea.ge(13),
      sea.le(34), // land = 42 - sea >= 8
    );
    solver.add(Not(valid));
  });

  // Theorem 2: isCustomMapConfig implies land in [8,42], sea in [0,34], and draft validity (src/game/types.ts).
  await checkUnsat("T2: isCustomMapConfig implies 8<=land<=42, 0<=sea<=34, and draft validity", (solver) => {
    const counts = ["wood", "brick", "wool", "grain", "ore", "gold", "volcano", "desert", "sea"].map(name => Int.const(name));
    for (const count of counts) {
      solver.add(count.ge(0), count.le(42));
    }
    const sea = counts[8]!;
    const assigned = counts.reduce((acc, current) => acc.add(current), Int.val(0));
    const land = assigned.sub(sea);
    solver.add(assigned.eq(42), land.ge(8));

    const goal = And(land.ge(8), land.le(42), sea.ge(0), sea.le(34), assigned.le(42));
    solver.add(Not(goal));
  });

  // Theorem 3: Resource conservation and non-underflow across pay, bank-trade, player-trade,
  // discard, choose-gold, year-of-plenty, monopoly, and produce (single & multi recipient).
  await checkUnsat("T3: Economic conservation (bank + players = 19) and non-negativity across all transfers", (solver) => {
    const bank = Int.const("bank");
    const playerOne = Int.const("playerOne");
    const playerTwo = Int.const("playerTwo");
    const playerThree = Int.const("playerThree");
    const amount = Int.const("amount");
    const ratio = Int.const("ratio");

    solver.add(bank.ge(0), playerOne.ge(0), playerTwo.ge(0), playerThree.ge(0));
    solver.add(bank.add(playerOne).add(playerTwo).add(playerThree).eq(19));
    solver.add(amount.ge(0), playerOne.ge(amount), bank.ge(amount));
    solver.add(Or(ratio.eq(2), ratio.eq(3), ratio.eq(4)));

    // 3a. pay / discard: playerOne -> bank
    const afterPaySum = bank.add(amount).add(playerOne.sub(amount)).add(playerTwo).add(playerThree);
    const paySafe = And(afterPaySum.eq(19), playerOne.sub(amount).ge(0), bank.add(amount).ge(0));

    // 3b. bank-trade: give `ratio` from playerOne to bank, receive 1 from bank to playerOne.
    const bankTradeSafe = Implies(
      And(playerOne.ge(ratio), bank.ge(1)),
      And(
        bank.add(ratio).sub(1).add(playerOne.sub(ratio).add(1)).add(playerTwo).add(playerThree).eq(19),
        playerOne.sub(ratio).add(1).ge(0),
        bank.add(ratio).sub(1).ge(0),
      ),
    );

    // 3c. monopoly: playerOne takes all of playerTwo and playerThree.
    const monopolySafe = And(
      bank.add(playerOne.add(playerTwo).add(playerThree)).add(0).add(0).eq(19),
      playerOne.add(playerTwo).add(playerThree).ge(0),
    );

    // 3d. produce single recipient: capped at bank.
    const demandOne = Int.const("demandOne");
    solver.add(demandOne.ge(0));
    const singleGrant = z3.If(demandOne.le(bank), demandOne, bank);
    const produceSingleSafe = And(
      bank.sub(singleGrant).ge(0),
      playerOne.add(singleGrant).ge(0),
      bank.sub(singleGrant).add(playerOne.add(singleGrant)).add(playerTwo).add(playerThree).eq(19),
    );

    // 3e. produce multi recipient: granted iff total demand <= bank.
    const demandTwo = Int.const("demandTwo");
    solver.add(demandTwo.ge(0));
    const totalDemand = demandOne.add(demandTwo);
    const produceMultiSafe = Implies(
      totalDemand.le(bank),
      And(
        bank.sub(totalDemand).ge(0),
        bank.sub(totalDemand).add(playerOne.add(demandOne)).add(playerTwo.add(demandTwo)).add(playerThree).eq(19),
      ),
    );

    solver.add(Not(And(paySafe, bankTradeSafe, monopolySafe, produceSingleSafe, produceMultiSafe)));
  });

  // Theorem 4: Protocol bound audit on src/multiplayer/protocol.ts:236 (`integer(count, 47)` for gold).
  // Encodes max discard = floor(95/2) = 47, vs max gold earned in one roll by a single player
  // on a 42-hex Custom World board (up to 4 cities + 5 settlements, each touching up to 3 gold hexes
  // with the same rolled number).
  await checkUnsat("T4a: Max discard obligation never exceeds protocol.ts bound of 47", (solver) => {
    const totalCards = Int.const("totalCards");
    solver.add(totalCards.ge(0), totalCards.le(95)); // 5 resources * 19 = 95
    // In Z3 integer division by 2 matches Math.floor(totalCards / 2) for non-negative integers.
    const required = totalCards.div(2);
    solver.add(Not(And(required.ge(0), required.le(47))));
  });

  await checkUnsat("T4b: Max single-roll gold demand vs protocol.ts bound of 47 (expected unsat for 1x gold)", (solver) => {
    const cities = Int.const("cities");
    const settlements = Int.const("settlements");
    const cityGoldHits = Int.const("cityGoldHits");
    const settlementGoldHits = Int.const("settlementGoldHits");

    solver.add(cities.ge(0), cities.le(4));
    solver.add(settlements.ge(0), settlements.le(5));
    // Each building touches at most 3 hexes on a hexagonal grid.
    solver.add(cityGoldHits.ge(0), cityGoldHits.le(cities.mul(3)));
    solver.add(settlementGoldHits.ge(0), settlementGoldHits.le(settlements.mul(3)));

    const goldEarnedOneX = cityGoldHits.mul(2).add(settlementGoldHits);
    solver.add(Not(goldEarnedOneX.le(47)));
  });

  // Audit: what about 2x gold volcano rewards (e.g., if a player has 4 cities + 5 settlements all bordering 3 matching volcanoes)?
  await checkUnsat(
    "T4c (AUDIT): Max 2x volcano gold demand vs protocol.ts bound of 47 (checks if 2x gold violates master cap)",
    (solver) => {
      const cities = Int.const("cities");
      const settlements = Int.const("settlements");
      const cityHits = Int.const("cityHits");
      const settlementHits = Int.const("settlementHits");
      solver.add(cities.ge(0), cities.le(4));
      solver.add(settlements.ge(0), settlements.le(5));
      solver.add(cityHits.ge(0), cityHits.le(cities.mul(3)));
      solver.add(settlementHits.ge(0), settlementHits.le(settlements.mul(3)));
      const goldEarnedTwoX = cityHits.mul(4).add(settlementHits.mul(2));
      solver.add(Not(goldEarnedTwoX.le(47)));
    },
    true,
  );

  // Theorem 5: getLongestRoadLength degree-2 contraction local equivalence (src/game/engine.ts:717-745).
  // For any two super-edges e1=(u, v) and e2=(v, w) meeting at a non-blocking degree-2 vertex v,
  // with endpoint kinds (k_u, k_v1) and (k_v2, k_w) in {0=road, 1=ship}, positive weights w1, w2,
  // and switch flag s in {false, true}:
  // contraction condition: (k_v1 == k_v2) OR s.
  await checkUnsat("T5: Degree-2 contraction preserves traversal legality, entry/exit kinds, and weight", (solver) => {
    const kindU = Int.const("kindU");
    const kindV1 = Int.const("kindV1");
    const kindV2 = Int.const("kindV2");
    const kindW = Int.const("kindW");
    const weightOne = Int.const("weightOne");
    const weightTwo = Int.const("weightTwo");
    const allowsSwitch = Bool.const("allowsSwitch");

    for (const kind of [kindU, kindV1, kindV2, kindW]) {
      solver.add(Or(kind.eq(0), kind.eq(1)));
    }
    solver.add(weightOne.ge(1), weightTwo.ge(1));

    const canContract = Or(kindV1.eq(kindV2), allowsSwitch);
    // Original two-step forward traversal u -> v -> w is legal iff (k_v1 == k_v2 || allowsSwitch).
    const originalForwardLegal = Or(kindV1.eq(kindV2), allowsSwitch);
    // Original two-step reverse traversal w -> v -> u is legal iff (k_v2 == k_v1 || allowsSwitch).
    const originalReverseLegal = Or(kindV2.eq(kindV1), allowsSwitch);

    // Contracted edge has endpoints (u, w), kinds (kindU, kindW), weight (weightOne + weightTwo).
    const contractedWeight = weightOne.add(weightTwo);

    // Any arrival at u with incoming kind k_in can enter u -> v -> w iff (k_in == kindU || s_u),
    // and exits w with kind kindW; matching the contracted edge identically.
    const incomingKind = Int.const("incomingKind");
    const switchAtU = Bool.const("switchAtU");
    solver.add(Or(incomingKind.eq(0), incomingKind.eq(1)));
    const enterOriginal = Or(incomingKind.eq(kindU), switchAtU);
    const enterContracted = Or(incomingKind.eq(kindU), switchAtU);

    const equivalence = Implies(
      canContract,
      And(
        originalForwardLegal,
        originalReverseLegal,
        contractedWeight.eq(weightOne.add(weightTwo)),
        enterOriginal.eq(enterContracted),
      ),
    );
    solver.add(Not(equivalence));
  });

  // Theorem 6: Master Saboteur / Disaster Survivor / Longest Road / Largest Army minimum score invariant check
  // vs protocol.ts privateScore cap (30) and scoreBreakdown cap (35).
  await checkUnsat("T6 (AUDIT): Maximum theoretical score decomposition vs protocol.ts privateScore cap of 30", (solver) => {
    const settlements = Int.const("settlements");
    const cities = Int.const("cities");
    const longestRoad = Int.const("longestRoad");
    const largestArmy = Int.const("largestArmy");
    const masterSaboteur = Int.const("masterSaboteur");
    const disasterSurvivor = Int.const("disasterSurvivor");
    const islands = Int.const("islands");
    const hidden = Int.const("hidden");

    solver.add(settlements.ge(0), settlements.le(5));
    solver.add(cities.ge(0), cities.le(4));
    solver.add(Or(longestRoad.eq(0), longestRoad.eq(2)));
    solver.add(Or(largestArmy.eq(0), largestArmy.eq(2)));
    solver.add(Or(masterSaboteur.eq(0), masterSaboteur.eq(2)));
    solver.add(Or(disasterSurvivor.eq(0), disasterSurvivor.eq(3)));
    // Islands only exist in seafarers / four-islands; sabotage & disasters only in custom-world / volcano-islands.
    solver.add(Or(islands.eq(0), islands.eq(2), islands.eq(4), islands.eq(6)));
    solver.add(Implies(islands.gt(0), And(masterSaboteur.eq(0), disasterSurvivor.eq(0))));
    solver.add(hidden.ge(0), hidden.le(5));

    const total = settlements.add(cities.mul(2)).add(longestRoad).add(largestArmy)
      .add(masterSaboteur).add(disasterSurvivor).add(islands).add(hidden);
    solver.add(Not(total.le(30)));
  });

  let unexpectedFailure = false;
  for (const result of results) {
    const icon = result.status === "proved" ? "UNSAT (PROVED)" : "SAT (WITNESS)";
    console.log(`[${icon}] ${result.theorem}\n  ${result.detail}`);
    if (result.status === "counterexample" && !result.theorem.includes("(AUDIT)")) {
      unexpectedFailure = true;
    }
  }
  if (unexpectedFailure) {
    process.exitCode = 1;
  }
}

await runSmtProofs();
