import { duration } from "./format";
import { t } from "./i18n";

/**
 * How long the machine is in its state, by meaning: "в простое 4 мин", "в работе 1 ч 12 мин" — not a bare
 * "04:48" that reads as minutes or as hours. The words are smaller, the duration large.
 */
export function StateDuration({
  state,
  seconds,
  wordsClass = "",
  valueClass = "",
}: {
  state: string;
  seconds: number | null;
  wordsClass?: string;
  valueClass?: string;
}) {
  if (seconds === null) return null;
  return (
    <span className="tabular whitespace-nowrap" data-testid="state-duration">
      <span className={wordsClass}>{t.stateFor[state] ?? ""}</span>{" "}
      <span className={valueClass}>{duration(seconds)}</span>
    </span>
  );
}
