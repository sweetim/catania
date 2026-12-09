import { memo, useMemo } from "react";
import type { DevelopmentKind, GameVariant, Player } from "../game/types";
import { useLanguage, useTranslation } from "../localization";
import { gameplayTranslations } from "../translations/gameplay";
import { Arrow, DevelopmentCardIcon } from "./GameUi";
import { getDevelopmentDescriptions, getDevelopmentNames } from "./GameplayDialogs";

export const DevelopmentHand = memo(function DevelopmentHand({
  variant = "original",
  victoryPointsToWin,
  cards,
  turnNumber,
  inert,
  onSelect,
}: {
  variant?: GameVariant;
  victoryPointsToWin?: number;
  cards: Player["developmentCards"];
  turnNumber: number;
  inert?: boolean;
  onSelect: (cardId: string) => void;
}) {
  const { language } = useLanguage();
  const translateText = useTranslation(gameplayTranslations);
  const developmentNames = getDevelopmentNames(language);
  const developmentDescriptions = getDevelopmentDescriptions(language, variant, victoryPointsToWin);
  const groupedCards = useMemo(() => {
    const groups = new Map<DevelopmentKind, { count: number; preferredCard: Player["developmentCards"][number] }>();
    for (const card of cards) {
      const existing = groups.get(card.kind);
      if (!existing) {
        groups.set(card.kind, { count: 1, preferredCard: card });
      } else {
        existing.count++;
        if (existing.preferredCard.purchasedTurn >= turnNumber && card.purchasedTurn < turnNumber) {
          existing.preferredCard = card;
        }
      }
    }
    return [...groups.entries()];
  }, [cards, turnNumber]);
  if (cards.length === 0) return null;

  return (
    <section
      inert={inert}
      className="development-hand"
      aria-label={translateText("Your development cards")}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium">{translateText("Your development cards")}</h2>
        <span className="rounded-md bg-moss px-2 py-1 text-xs">
          {cards.length}
        </span>
      </div>
      <ul className="flex flex-col gap-2">
        {groupedCards.map(([kind, group]) => (
          <li key={kind}>
            <button
              className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-line bg-white/40 px-3 py-2 text-left hover:bg-moss/60"
              aria-haspopup="dialog"
              onClick={() => onSelect(group.preferredCard.id)}
            >
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-moss text-forest">
                <DevelopmentCardIcon kind={kind} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold">{developmentNames[kind]}</span>
                  <span className="shrink-0 rounded-md bg-moss px-2 py-1 text-xs tabular-nums">
                    <span aria-hidden="true">{group.count}</span><span className="sr-only">{translateText(group.count === 1 ? "{count} card" : "{count} cards", { count: group.count })}</span>
                  </span>
                </span>
                <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted">
                  {developmentDescriptions[kind]}
                </span>
              </span>
              <Arrow className="h-4 w-4 shrink-0 text-muted" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
});
