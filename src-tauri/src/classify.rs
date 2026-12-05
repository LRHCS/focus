//! Rules → category. Decides whether an app or site is Learning, Neutral or a
//! Distraction, and whether it's allowed during focus (used for blocking in M6).
//!
//! Matching (case-insensitive):
//! - App rules match the process name: `code.exe`, or with wildcards `*.exe`.
//! - Domain rules: `ethz.ch` matches `ethz.ch` **and all its subdomains**
//!   (`moodle-app2.let.ethz.ch`). `*` matches anything: `*.ethz.ch`, `docs.*`.
//!   `*.x` also matches `x` itself.
//! - If several rules match, the most specific wins:
//!   exact match > longer pattern > shorter pattern; on a tie the newest rule.
//! - No match → Neutral, allowed during focus (only Distractions are blocked;
//!   the tracker first tries a guess from guess.rs, see lib.rs).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    App,
    Domain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Learning,
    Neutral,
    Distraction,
}

impl Category {
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Learning => "learning",
            Category::Neutral => "neutral",
            Category::Distraction => "distraction",
        }
    }
}

impl RuleKind {
    pub fn as_str(self) -> &'static str {
        match self {
            RuleKind::App => "app",
            RuleKind::Domain => "domain",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rule {
    pub id: i64,
    pub kind: RuleKind,
    pub pattern: String,
    pub category: Category,
    pub allowed_in_focus: bool,
    /// Windows shell processes etc. Hidden in the UI unless you ask for them.
    pub is_system: bool,
    /// Guessed by the app (guess.rs), not checked by you yet.
    pub auto: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Verdict {
    pub category: Category,
    pub allowed_in_focus: bool,
    /// The rule that decided, or None if nothing matched (= unclassified).
    pub rule_id: Option<i64>,
}

/// Classify an app, or a site if `domain` is given (Chrome with the extension).
pub fn classify(rules: &[Rule], app: &str, domain: Option<&str>) -> Verdict {
    let (kind, value) = match domain {
        Some(d) => (RuleKind::Domain, d),
        None => (RuleKind::App, app),
    };
    let value = value.to_lowercase();
    rules
        .iter()
        .filter(|r| r.kind == kind)
        // `filter_map` keeps only matching rules, paired with their score.
        .filter_map(|r| match_score(kind, &r.pattern.to_lowercase(), &value).map(|s| (s, r)))
        // Highest score wins; ties go to the newest rule (highest id).
        .max_by_key(|(score, r)| (*score, r.id))
        .map(|(_, r)| Verdict { category: r.category, allowed_in_focus: r.allowed_in_focus, rule_id: Some(r.id) })
        .unwrap_or(Verdict { category: Category::Neutral, allowed_in_focus: true, rule_id: None })
}

/// How specifically `pattern` matches `value` (both lowercase); `None` = no match.
/// Exact matches score above every partial match; otherwise more literal
/// (non-`*`) characters = more specific.
fn match_score(kind: RuleKind, pattern: &str, value: &str) -> Option<usize> {
    const EXACT: usize = 100_000;
    let literal_len = pattern.chars().filter(|&c| c != '*').count();
    if pattern == value {
        return Some(EXACT + literal_len);
    }
    if pattern.contains('*') {
        let bare_suffix = pattern.strip_prefix("*.").is_some_and(|rest| rest == value);
        return (glob(pattern, value) || bare_suffix).then_some(literal_len);
    }
    // A plain domain covers its subdomains, like `*.domain` would.
    let is_subdomain = kind == RuleKind::Domain && value.ends_with(&format!(".{pattern}"));
    is_subdomain.then_some(literal_len + 1)
}

/// Wildcard match where `*` matches any run of characters (including none).
fn glob(pattern: &str, value: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    // Only one part = no `*` in the pattern.
    if parts.len() == 1 {
        return pattern == value;
    }
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    if !value.starts_with(first) || !value[first.len()..].ends_with(last) {
        return false;
    }
    // The middle parts must appear in order between the first and the last part.
    let mut rest = &value[first.len()..value.len() - last.len()];
    for part in &parts[1..parts.len() - 1] {
        match rest.find(part) {
            Some(i) => rest = &rest[i + part.len()..],
            None => return false,
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use Category::*;
    use RuleKind::*;

    fn rule(id: i64, kind: RuleKind, pattern: &str, category: Category, allowed: bool) -> Rule {
        Rule { id, kind, pattern: pattern.into(), category, allowed_in_focus: allowed, is_system: false, auto: false }
    }

    fn site(rules: &[Rule], domain: &str) -> (Category, Option<i64>) {
        let v = classify(rules, "chrome.exe", Some(domain));
        (v.category, v.rule_id)
    }

    #[test]
    fn unknown_is_neutral_and_allowed() {
        let v = classify(&[], "steam.exe", None);
        assert_eq!(v, Verdict { category: Neutral, allowed_in_focus: true, rule_id: None });
    }

    #[test]
    fn app_rules_are_case_insensitive() {
        let rules = [rule(1, App, "code.exe", Learning, true)];
        assert_eq!(classify(&rules, "Code.exe", None).category, Learning);
        assert_eq!(classify(&rules, "CODE.EXE", None).rule_id, Some(1));
    }

    #[test]
    fn app_rules_do_not_match_domains_and_vice_versa() {
        let rules = [rule(1, App, "youtube.com", Distraction, false), rule(2, Domain, "code.exe", Learning, true)];
        assert_eq!(classify(&rules, "chrome.exe", Some("youtube.com")).rule_id, None);
        assert_eq!(classify(&rules, "code.exe", None).rule_id, None);
    }

    #[test]
    fn plain_domain_matches_itself_and_subdomains_but_not_lookalikes() {
        let rules = [rule(1, Domain, "ethz.ch", Learning, true)];
        assert_eq!(site(&rules, "ethz.ch").1, Some(1));
        assert_eq!(site(&rules, "moodle-app2.let.ethz.ch").1, Some(1));
        assert_eq!(site(&rules, "notethz.ch").1, None, "must be a real subdomain");
        assert_eq!(site(&rules, "ethz.ch.evil.com").1, None);
    }

    #[test]
    fn wildcards() {
        let rules = [rule(1, Domain, "*.ethz.ch", Learning, true), rule(2, Domain, "docs.*", Learning, true)];
        assert_eq!(site(&rules, "video.ethz.ch").1, Some(1));
        assert_eq!(site(&rules, "ethz.ch").1, Some(1), "*.x also matches x");
        assert_eq!(site(&rules, "docs.rs").1, Some(2));
        assert_eq!(site(&rules, "readthedocs.io").1, None);
        assert!(glob("a*b*c", "a__b__c"));
        assert!(!glob("a*b*c", "a__c__b"));
        assert!(glob("*", ""));
    }

    #[test]
    fn most_specific_rule_wins() {
        let rules = [
            rule(1, Domain, "*.ethz.ch", Learning, true),
            rule(2, Domain, "*.video.ethz.ch", Distraction, false),
            rule(3, Domain, "live.video.ethz.ch", Neutral, false),
        ];
        assert_eq!(site(&rules, "moodle.ethz.ch"), (Learning, Some(1)));
        assert_eq!(site(&rules, "lecture.video.ethz.ch"), (Distraction, Some(2)), "longer wildcard wins");
        assert_eq!(site(&rules, "live.video.ethz.ch"), (Neutral, Some(3)), "exact beats any wildcard");
    }

    #[test]
    fn plain_domain_is_less_specific_than_a_longer_wildcard() {
        let rules = [rule(1, Domain, "ethz.ch", Learning, true), rule(2, Domain, "*.video.ethz.ch", Distraction, false)];
        assert_eq!(site(&rules, "x.video.ethz.ch").1, Some(2));
    }

    #[test]
    fn tie_goes_to_the_newest_rule() {
        let rules = [rule(1, Domain, "*.com", Neutral, false), rule(7, Domain, "*.com", Distraction, false)];
        assert_eq!(site(&rules, "reddit.com"), (Distraction, Some(7)));
    }

    #[test]
    fn allowed_flag_comes_from_the_winning_rule() {
        let rules = [rule(1, Domain, "youtube.com", Distraction, false), rule(2, App, "notion.exe", Learning, true)];
        assert!(!classify(&rules, "chrome.exe", Some("youtube.com")).allowed_in_focus);
        assert!(classify(&rules, "Notion.exe", None).allowed_in_focus);
    }

    #[test]
    fn pseudo_domains_from_the_extension() {
        let rules = [rule(1, Domain, "local-pdf", Learning, true), rule(2, Domain, "chrome", Neutral, true)];
        assert_eq!(site(&rules, "local-pdf"), (Learning, Some(1)));
        assert_eq!(site(&rules, "chrome"), (Neutral, Some(2)));
        assert_eq!(site(&rules, "local-file"), (Neutral, None));
    }
}
