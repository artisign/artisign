import { FREQUENCY_FACTORS } from "./constants.js";
import { journeyMetrics } from "./journey-metrics.js";
import { caseEntries } from "./model.js";
import { compareText } from "./refs.js";
import type { Metrics, Model } from "./types.js";

export function metrics(model: Model): Metrics {
  const entries = caseEntries(model);
  const use_cases: Metrics["use_cases"] = [];
  for (const item of model.cases) {
    const { useCase, variant, userSteps, main, branches } = item;
    if (variant !== undefined) continue;
    use_cases.push({
      id: useCase.id,
      user_steps: userSteps,
      steps: main.steps.length,
      branches: branches.length,
      entry_depth: entries.get(item)?.depth ?? null,
      basis: "proxy",
      ...(useCase.frequency !== undefined && {
        weighted_cost: {
          value: userSteps * FREQUENCY_FACTORS[useCase.frequency],
          basis: "estimate" as const,
        },
      }),
    });
  }
  const families = [...model.families].map(([screen, family]) => ({
    screen,
    variants: family.members.length - 1,
    use_cases: [...family.useCases].sort(),
  }));
  use_cases.sort((a, b) => compareText(a.id, b.id));
  families.sort((a, b) => compareText(a.screen, b.screen));
  return { use_cases, families, journeys: journeyMetrics(model) };
}
