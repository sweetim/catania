import { match } from "ts-pattern";
import type { RollOutcome, VolcanoStrikeOutcome } from "../rollPresentation";
import { RESOURCES } from "../game/engine";
import type { Resource, Resources } from "../game/types";
import { resourceName } from "../i18n";
import { useLanguage, useTranslation } from "../localization";
import { gameplayTranslations } from "../translations/gameplay";
import { ResourceCard } from "./GameUi";
import { GoldIcon } from "./Icons";

export function volcanoStrikeMessageKey(outcome: VolcanoStrikeOutcome) {
  return match(outcome)
    .with("blessed", () => "Protected by Blessing — no gold on struck corner." as const)
    .with("spared", () => "Last settlement spared — no gold on struck corner." as const)
    .with("struck", () => "Struck by lava — no gold produced." as const)
    .exhaustive();
}

export function RollRewardList({ gains, gainedResources, goldCount = 0 }: {
  gains?: Resources | null;
  gainedResources: readonly Resource[];
  goldCount?: number;
}) {
  const { language } = useLanguage();
  const translateText = useTranslation(gameplayTranslations);
  return (
    <div className="roll-summary-private">
      <p className="roll-summary-label">{translateText("You received")}</p>
      <ul className="roll-summary-rewards" aria-label={translateText("Your roll rewards")}>
        {gains && gainedResources.map(resource => (
          <li key={resource} aria-label={translateText("{resource} +{count}", { resource: resourceName(language, resource), count: gains[resource] })} title={translateText("You received +{count} {resource}", { count: gains[resource], resource: resourceName(language, resource) })}>
            <ResourceCard resource={resource} iconClassName="h-4 w-4" className="roll-summary-resource" />
            <strong aria-hidden="true" className="roll-summary-gain">+{gains[resource]}</strong>
          </li>
        ))}
        {goldCount > 0 && (
          <li
            key="gold"
            aria-label={translateText("Gold +{count}", { count: goldCount })}
            title={translateText(goldCount === 1 ? "Choose +{count} gold resource" : "Choose +{count} gold resources", { count: goldCount })}
          >
            <span
              aria-hidden="true"
              className="resource-card roll-summary-resource roll-summary-gold-card relative inline-flex flex-col items-center justify-center rounded-xl p-[3px] shadow-sm"
            >
              <span className="flex h-full w-full flex-col items-center justify-center gap-0.5 rounded-lg border border-[#b5831d]/45 px-0.5">
                <GoldIcon className="h-4 w-4 text-[#7a520d]" />
                <span className="w-full truncate text-center text-[7px] font-bold uppercase leading-tight tracking-[.12em] text-[#5e430e]">
                  {translateText("Gold")}
                </span>
              </span>
            </span>
            <strong aria-hidden="true" className="roll-summary-gain">+{goldCount}</strong>
          </li>
        )}
      </ul>
    </div>
  );
}

export type RollStage = "rolling" | "production" | "received" | "complete";

const DIE_PIPS = [
  [], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8],
];

export function Dice({ dice, rolling = false }: {
  dice?: readonly [number, number] | null;
  rolling?: boolean;
}) {
  const translateText = useTranslation(gameplayTranslations);
  return (
    <div
      role="img"
      aria-label={!dice ? translateText("Dice at rest") : rolling ? translateText("Dice rolling") : translateText("Dice: {first} and {second}", { first: dice[0], second: dice[1] })}
      className={`roll-summary-dice flex shrink-0 gap-1.5 ${rolling ? "dice-rolling" : ""} ${dice ? "" : "opacity-60"}`}
    >
      {(dice ?? [0, 0]).map((value, index) => (
        <svg key={index} aria-hidden="true" viewBox="0 0 48 48" className="roll-die">
          <rect x="2" y="4" width="44" height="42" rx="10" fill={dice ? "#c9b983" : "#ddd4be"} />
          <rect x="2" y="2" width="44" height="42" rx="10" fill={dice ? "#fffaf0" : "#faf6ec"} stroke={dice ? "#b8a777" : "#c6bba1"} strokeDasharray={dice ? undefined : "4 3"} />
          {dice ? (
            <>
              <path d="M12 5.5h24" stroke="#ffffff" strokeOpacity="0.85" strokeWidth="1.5" strokeLinecap="round" />
              {DIE_PIPS[value]!.map(position => (
                <circle key={position} cx={14 + (position % 3) * 10} cy={13 + Math.floor(position / 3) * 10} r="3" fill="#315e49" />
              ))}
            </>
          ) : (
            <path d="M19.5 18a4.8 4.8 0 0 1 9.2 1.8c0 2.6-3.7 3.2-3.7 5.7M24 30.2v.6" fill="none" stroke="#7d8072" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </svg>
      ))}
    </div>
  );
}

export function RollSummary({ outcome, stage = "complete", viewerId, seafarers = false }: {
  outcome?: RollOutcome;
  stage?: RollStage;
  viewerId?: string;
  seafarers?: boolean;
}) {
  const { language } = useLanguage();
  const translateText = useTranslation(gameplayTranslations);
  const rolling = Boolean(outcome) && stage === "rolling";
  const received = Boolean(outcome) && (stage === "received" || stage === "complete");
  const dice = outcome?.dice ?? [1, 1];
  const total = dice[0]! + dice[1]!;
  const title = !outcome
    ? translateText("Waiting for the next roll.")
    : rolling
      ? translateText("{player} is rolling...", { player: outcome.playerName })
      : translateText("{player} rolled {first} + {second} = {total}.", { player: outcome.playerName, first: dice[0]!, second: dice[1]!, total });
  const result = !outcome
    ? translateText("The next roll will appear here.")
    : total === 7
      ? translateText(seafarers ? "No resources produced. Resolve any discards, then move the robber or pirate." : "No resources produced. Resolve any discards, then move the robber.")
      : outcome.totalReceived
        ? translateText(outcome.totalReceived === 1 ? "The island supplied {count} resource card." : "The island supplied {count} resource cards.", { count: outcome.totalReceived })
        : outcome.pendingGold ? translateText("{count} resource choices await gold production.", { count: outcome.pendingGold }) : translateText("No resources produced this roll.");
  const viewerPendingGold = viewerId ? (outcome?.pendingGoldByPlayer?.[viewerId] ?? 0) : 0;
  const viewerVolcanoStrike = viewerId ? outcome?.volcanoStrikeOutcomeByPlayer?.[viewerId] : undefined;
  const details = [
    result,
    outcome?.totalReceived && outcome.pendingGold ? translateText("{count} resource choices await gold production.", { count: outcome.pendingGold }) : "",
    outcome?.blockedTileIds.length ? translateText("The robber blocked a matching hex.") : "",
    outcome?.tornadoBlockedTileIds?.length ? translateText("The tornado blocked a matching hex.") : "",
    viewerVolcanoStrike ? translateText(volcanoStrikeMessageKey(viewerVolcanoStrike)) : "",
    outcome?.shortages.length
      ? translateText("Bank shortage: {resources}. Not all resources could be supplied.", { resources: outcome.shortages.map(resource => resourceName(language, resource)).join(language === "ja" ? "、" : ", ") })
      : "",
  ].filter(Boolean).join(" ");
  const gains = viewerId ? outcome?.gains[viewerId] : undefined;
  const gainedResources = gains ? RESOURCES.filter(resource => gains[resource] > 0) : [];

  return (
    <>
      {/* Keep announcements mounted when reduced motion skips timed stages. */}
      <p role="status" aria-label={translateText("Roll announcement")} aria-atomic="true" className="sr-only">
        {received ? `${title} ${details}` : ""}
      </p>
      <section
        aria-label={translateText(outcome ? "Roll result" : "Dice tray")}
        data-stage={outcome ? stage : "idle"}
        className="roll-summary"
      >
        <Dice dice={outcome?.dice} rolling={rolling} />
        <div className="roll-summary-content">
          {received && gains && total !== 7 && (gainedResources.length > 0 || viewerPendingGold > 0) ? (
            <RollRewardList gains={gains} gainedResources={gainedResources} goldCount={viewerPendingGold} />
          ) : received && gains && total !== 7 && viewerVolcanoStrike ? (
            <p className="roll-summary-title text-clay">{translateText(volcanoStrikeMessageKey(viewerVolcanoStrike))}</p>
          ) : received && gains && total !== 7 ? (
            <p className="roll-summary-title">{translateText("You received no resources this roll.")}</p>
          ) : !outcome || rolling ? (
            <p className="roll-summary-title">{translateText(rolling ? "Rolling..." : "Waiting for the next roll.")}</p>
          ) : null}
        </div>
      </section>
    </>
  );
}
