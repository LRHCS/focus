import { HISTORY_INSIGHTS } from "./history";
import { SESSION_INSIGHTS } from "./session";
import type { HistoryContext, Insight, SessionContext } from "./types";

export type { Insight, HistoryContext, SessionContext } from "./types";

/** Run all insights; drop the ones without enough data; most important first. */
function run<C>(fns: ((ctx: C) => Insight | null)[], ctx: C): Insight[] {
  return fns
    .map((f) => f(ctx))
    .filter((i): i is Insight => i !== null)
    .sort((a, b) => b.weight - a.weight);
}

export const sessionInsights = (ctx: SessionContext) => run(SESSION_INSIGHTS, ctx);
export const historyInsights = (ctx: HistoryContext) => run(HISTORY_INSIGHTS, ctx);
