import { invoke } from "@tauri-apps/api/core";

export type RuleKind = "app" | "domain";
export type RuleCategory = "learning" | "neutral" | "distraction";

/** Mirrors `classify::Rule` in src-tauri/src/classify.rs. */
export type Rule = {
  id: number;
  kind: RuleKind;
  pattern: string;
  category: RuleCategory;
  allowed_in_focus: boolean;
  is_system: boolean;
  /** Guessed by the app, not checked by you yet. */
  auto: boolean;
};

export type Unclassified = { kind: RuleKind; pattern: string; ms: number };

export const rules = {
  list: () => invoke<Rule[]>("list_rules"),
  save: (r: { id: number | null; kind: RuleKind; pattern: string; category: RuleCategory; allowedInFocus: boolean }) =>
    invoke("save_rule", r),
  remove: (id: number) => invoke("delete_rule", { id }),
  classify: (kind: RuleKind, pattern: string, category: RuleCategory) =>
    invoke("classify_target", { kind, pattern, category }),
  unclassified: (sessionId: number | null) => invoke<Unclassified[]>("list_unclassified", { sessionId }),
  /** "Looks right": the app's guesses become ordinary rules. */
  confirmAuto: () => invoke("confirm_auto_rules"),
};
