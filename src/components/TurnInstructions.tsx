import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { match } from "ts-pattern";
import { victoryTarget } from "../game/engine";
import { isFogWorld, isSeafarers, type GamePhase, type GameVariant } from "../game/types";
import { translate, type Language } from "../i18n";
import { useTranslation } from "../localization";
import { gameplayTranslations } from "../translations/gameplay";
import { ChevronDownIcon } from "./Icons";

export function getPhaseInstructions({
  phase,
  secondSettlement,
  pendingKnight = Boolean(phase.type === "robber" && phase.pendingKnight),
  pendingVolcanoGold = Boolean(phase.type === "volcano-gold" && phase.pendingVolcanoGold),
  sharedBoard = false,
  language = "en",
  variant = "original",
  victoryPointsToWin = victoryTarget(variant),
  fogWorld = false,
}: {
  phase: GamePhase;
  secondSettlement: boolean;
  pendingKnight?: boolean;
  pendingVolcanoGold?: boolean;
  sharedBoard?: boolean;
  language?: Language;
  variant?: GameVariant;
  victoryPointsToWin?: number;
  fogWorld?: boolean;
}) {
  const translateText = (message: keyof typeof gameplayTranslations, parameters?: Record<string, string | number>) =>
    translate(language, gameplayTranslations, message, parameters);
  const fogGame = isFogWorld(variant) || fogWorld;
  return match(phase)
    .with({ type: "setup-settlement" }, () => ({
      title: translateText(sharedBoard ? "Place your settlement on the shared board" : "Find a place to call home."),
      description: translateText(fogGame
        ? "Choose a highlighted node on the selected land cell for your settlement."
        : sharedBoard
          ? secondSettlement
            ? "Choose a highlighted intersection for your second settlement. Leave at least two edges between settlements."
            : "Choose a highlighted intersection for your first settlement. Leave at least two edges between settlements."
          : secondSettlement
            ? "Place your second settlement on a highlighted intersection. Leave at least two edges between settlements."
            : "Place your first settlement on a highlighted intersection. Leave at least two edges between settlements."),
    }))
    .with({ type: "setup-reveal" }, () => ({
      title: translateText(secondSettlement ? "Place your second settlement." : "Choose a starting cell."),
      description: translateText(secondSettlement
        ? "Place your second settlement directly on a highlighted node on revealed land, or reveal a new cell. Sea? Choose again."
        : "Reveal one cell. Sea? Choose again. Land? Place a settlement on that cell."),
    }))
    .with({ type: "setup-road" }, () => ({
      title: translateText("Every journey starts here."),
      description: fogGame
        ? translateText("Choose an edge bordering revealed land beside your new settlement, then choose Road or Ship.")
        : isSeafarers(variant) ? translateText("Choose a road or ship beside your new settlement.") : translateText(sharedBoard
          ? "Choose a highlighted edge connected to your new settlement on the shared board, then confirm your road."
          : "Choose a highlighted edge connected to your new settlement, then confirm your road."),
    }))
    .with({ type: "roll" }, () => ({
      title: translateText("Let the dice decide."),
      description: translateText("Roll two dice to gather resources. You may play an eligible development card before rolling."),
    }))
    .with({ type: "actions" }, () => ({
      title: translateText("Make your next move."),
      description: translateText("Trade with the bank or another player, build your island, or invest in a development card."),
    }))
    .with({ type: "discard" }, () => ({
      title: translateText("Make room in your hand."),
      description: translateText("A seven was rolled. Players with more than seven resource cards must return half, rounded down, to the bank."),
    }))
    .with({ type: "gold" }, () => ({
      title: translateText("Choose your gold resources"),
      description: translateText("Pick any available resource cards from the bank."),
    }))
    .with({ type: "robber" }, () => ({
      title: translateText(isSeafarers(variant) ? "Move the robber or pirate." : pendingKnight ? "Move the robber." : "The robber is on the move."),
      description: isSeafarers(variant) ? translateText("Move the robber to revealed land or the pirate to revealed sea, then choose a victim. Neither may enter fog.") : translateText(pendingKnight
        ? sharedBoard
          ? "Confirm a new hex on the shared board or cancel Knight."
          : "Confirm a new hex or cancel Knight."
        : sharedBoard
          ? "Select a different hex on the shared board. The robber stops that hex from producing until it moves again."
          : "Select a different hex. The robber stops that hex from producing until it moves again."),
    }))
    .with({ type: "steal" }, () => ({
      title: translateText("Choose a neighboring player."),
      description: translateText(isSeafarers(variant) ? "Choose an opponent beside the robber or pirate." : "Choose an opponent beside the robber. Take one random resource if they have any; an empty hand gives you nothing."),
    }))
    .with({ type: "road-building" }, phase => ({
      title: translateText("Take the road less traveled."),
      description: isSeafarers(variant) ? translateText("Place {count} more roads or ships for free.", { count: phase.remaining }) : translateText(sharedBoard
        ? phase.remaining === 1
          ? "Place {count} more road for free. Confirm each placement on the shared board."
          : "Place {count} more roads for free. Confirm each placement on the shared board."
        : phase.remaining === 1
          ? "Place {count} more road for free. Confirm each placement on the board."
          : "Place {count} more roads for free. Confirm each placement on the board.", { count: phase.remaining }),
    }))
    .with({ type: "volcano-gold" }, () => ({
      title: translateText("Transform a volcano into gold."),
      description: translateText(pendingVolcanoGold
        ? sharedBoard
          ? "Choose a highlighted volcano hex on the shared board or cancel Golden alchemy."
          : "Choose a highlighted volcano hex or cancel Golden alchemy."
        : "Choose a highlighted volcano hex to turn into gold."),
    }))
    .with({ type: "finished" }, () => ({
      title: translateText("An island. A new legend."),
      description: translateText("The first player to reach {points} victory points on their turn wins.", { points: victoryPointsToWin }),
    }))
    .exhaustive();
}

export const TurnInstructions = memo(function TurnInstructions({
  title,
  description,
  computerActivity,
  onCancelKnight,
  onCancelVolcanoGold,
  disabled,
  expandable = false,
}: {
  title: string;
  description: string;
  computerActivity?: boolean;
  onCancelKnight?: () => void;
  onCancelVolcanoGold?: () => void;
  disabled?: boolean;
  expandable?: boolean;
}) {
  const translateText = useTranslation(gameplayTranslations);
  const titleReference = useRef<HTMLHeadingElement>(null);
  const descriptionReference = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [title, description]);

  useLayoutEffect(() => {
    if (!expandable || expanded) return;
    const titleElement = titleReference.current;
    const descriptionElement = descriptionReference.current;
    if (!titleElement || !descriptionElement) return;
    const measure = () => {
      const titleClipped = titleElement.scrollWidth > titleElement.clientWidth + 1;
      const descriptionClipped = descriptionElement.scrollHeight > descriptionElement.clientHeight + 1;
      setTruncated(titleClipped || descriptionClipped);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(titleElement);
    observer.observe(descriptionElement);
    return () => observer.disconnect();
  }, [expandable, expanded, title, description]);

  return (
    <div className="turn-card rounded-2xl border border-forest/70 bg-moss text-ink" data-expanded={expanded ? "true" : undefined}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 ref={titleReference} className="turn-title font-serif text-xl leading-tight" title={title}>
            {title}
          </h1>
          <p ref={descriptionReference} role={computerActivity ? "status" : undefined} aria-label={computerActivity ? translateText("Computer activity") : undefined} title={description} className="turn-description text-xs leading-4 text-ink/75">
            {description}
          </p>
        </div>
        {expandable && (truncated || expanded) && (
          <button
            type="button"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink/75 transition-colors hover:bg-forest/35"
            aria-expanded={expanded}
            aria-label={translateText(expanded ? "Collapse instructions" : "Expand instructions")}
            title={translateText(expanded ? "Collapse instructions" : "Expand instructions")}
            onClick={() => setExpanded(current => !current)}
          >
            <ChevronDownIcon className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`} />
          </button>
        )}
        {onCancelKnight && (
          <button className="button-secondary shrink-0 px-3 text-xs" disabled={disabled} onClick={onCancelKnight}>
            {translateText("Cancel Knight")}
          </button>
        )}
      </div>
      {onCancelVolcanoGold && (
        <div className="mt-2 flex justify-end">
          <button className="button-secondary h-9 px-3 py-0 text-xs" disabled={disabled} onClick={onCancelVolcanoGold}>
            {translateText("Cancel Golden alchemy")}
          </button>
        </div>
      )}
    </div>
  );
});
