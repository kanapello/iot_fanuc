import { SHOPFLOOR } from "./contrast";
import { number, signed } from "./format";
import { t } from "./i18n";

/**
 * Good parts of the shift against the plan by now: "279 · план 275" and the difference "+4" / "−12", its colour
 * by the sign. ``onColour``: the text stands on the colour of a state (a TV tile) — the difference then gets a
 * dark chip of its own, so that green and red stay readable on any state colour. ``stacked``: for a narrow card —
 * the fact large, "план 275 +4" on the next line in ``planClass``.
 */
export function PartsVsPlan({
  good,
  plan,
  onColour = false,
  stacked = false,
  planClass = "",
}: {
  good: number | null | undefined;
  plan: number | null | undefined;
  onColour?: boolean;
  stacked?: boolean;
  planClass?: string;
}) {
  if (good === null || good === undefined) return <span>—</span>;
  if (plan === null || plan === undefined) return <span className="tabular">{number(good)}</span>;
  const diff = good - plan;
  const colour = diff > 0 ? SHOPFLOOR.ahead : diff < 0 ? SHOPFLOOR.behind : SHOPFLOOR.even;
  const meaning = diff > 0 ? t.plan.ahead : diff < 0 ? t.plan.behind : t.plan.even;
  const difference = (
    <span
      className={`whitespace-nowrap rounded-md font-bold ${onColour ? "px-2" : ""}`}
      style={{ color: colour, backgroundColor: onColour ? SHOPFLOOR.chip : undefined }}
      title={meaning}
      data-testid="plan-diff"
    >
      {signed(diff)}
    </span>
  );
  if (stacked)
    return (
      <span className="tabular block" data-testid="parts">
        <span className="block">{number(good)}</span>
        <span className={`flex flex-wrap items-baseline gap-x-2 ${planClass}`}>
          <span className="whitespace-nowrap">
            {t.plan.word} {number(plan)}
          </span>
          {difference}
        </span>
      </span>
    );
  return (
    <span className="tabular inline-flex flex-wrap items-baseline gap-x-2" data-testid="parts">
      <span className="whitespace-nowrap">
        {number(good)} · {t.plan.word} {number(plan)}
      </span>
      {difference}
    </span>
  );
}
