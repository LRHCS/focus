//! First guess for apps and sites no rule covers yet, so a new user doesn't
//! start with everything unclassified. When the tracker sees an unknown target
//! that matches one of the patterns below, it saves a rule marked "auto"; the
//! app then asks you to check those (Rules page, session report).
//!
//! The patterns work exactly like rules (see classify.rs): `obsidian.exe`,
//! `coursera.org` (with subdomains), `*game*` (anywhere in the name). The most
//! specific match wins, so `docs.google.com` (learning) beats `*google*`.

use crate::classify::{self, Category, Rule, RuleKind};
use std::sync::OnceLock;

use Category::{Distraction as D, Learning as L, Neutral as N};

const APPS: &[(&str, Category)] = &[
    // Writing, reading, notes, maths, coding
    ("winword.exe", L), ("excel.exe", L), ("powerpnt.exe", L), ("onenote.exe", L), ("onenoteim.exe", L),
    ("acrobat.exe", L), ("acrord32.exe", L), ("sumatrapdf.exe", L), ("foxitpdfreader.exe", L), ("pdfxedit.exe", L),
    ("obsidian.exe", L), ("logseq.exe", L), ("joplin.exe", L), ("typora.exe", L), ("xournalpp.exe", L),
    ("zotero.exe", L), ("mendeley*.exe", L), ("citavi.exe", L),
    ("matlab.exe", L), ("rstudio.exe", L), ("mathematica.exe", L), ("wolframnb.exe", L), ("geogebra*.exe", L),
    ("maple*.exe", L), ("octave*.exe", L), ("spss*.exe", L), ("stata*.exe", L),
    ("texstudio.exe", L), ("texmaker.exe", L), ("texworks.exe", L), ("lyx.exe", L),
    ("eclipse.exe", L), ("netbeans64.exe", L), ("studio64.exe", L), ("rider64.exe", L), ("goland64.exe", L),
    ("phpstorm64.exe", L), ("rustrover64.exe", L), ("sublime_text.exe", L), ("notepad++.exe", L),
    ("nvim.exe", L), ("gvim.exe", L), ("emacs.exe", L), ("zed.exe", L), ("windsurf.exe", L),
    ("wsl.exe", L), ("ubuntu*.exe", L), ("postman.exe", L), ("dbeaver.exe", L), ("docker desktop.exe", L),
    ("quartus*.exe", L), ("vivado*.exe", L), ("ltspice*.exe", L), ("kicad*.exe", L), ("autocad*.exe", L),
    ("solidworks*.exe", L), ("fusion360.exe", L), ("inventor.exe", L), ("ansys*.exe", L), ("comsol*.exe", L),
    // Everyday tools: fine during focus, not learning
    ("teams.exe", N), ("ms-teams.exe", N), ("zoom.exe", N), ("outlook.exe", N), ("olk.exe", N),
    ("thunderbird.exe", N), ("slack.exe", N), ("signal.exe", N), ("notepad.exe", N), ("calculatorapp.exe", N),
    ("snippingtool.exe", N), ("mspaint.exe", N), ("photos.exe", N), ("vlc.exe", N), ("onedrive.exe", N),
    ("dropbox.exe", N), ("1password.exe", N), ("keepass*.exe", N), ("bitwarden.exe", N), ("everything.exe", N),
    ("taskmgr.exe", N), ("systemsettings.exe", N), ("msedge.exe", N), ("firefox.exe", N), ("brave.exe", N),
    ("opera*.exe", N), ("arc.exe", N), ("figma.exe", N), ("deepl.exe", N), ("powertoys*.exe", N),
    // Games, launchers, streaming
    ("*game*", D), ("epicgameslauncher.exe", D), ("battle.net*.exe", D), ("riotclient*.exe", D),
    ("leagueclient*.exe", D), ("league of legends.exe", D), ("valorant*.exe", D), ("eadesktop.exe", D),
    ("origin.exe", D), ("ubisoftconnect.exe", D), ("upc.exe", D), ("galaxyclient.exe", D),
    ("minecraft*.exe", D), ("robloxplayer*.exe", D), ("fortnite*.exe", D), ("steamwebhelper.exe", D),
    ("xboxpcapp.exe", D), ("xboxapp.exe", D), ("netflix.exe", D), ("primevideo.exe", D), ("disney*.exe", D),
    ("tiktok.exe", D), ("instagram.exe", D), ("twitch.exe", D), ("osu!.exe", D),
];

const DOMAINS: &[(&str, Category)] = &[
    // Universities and courses
    ("*.edu", L), ("*.ac.uk", L), ("*.ac.at", L), ("*uni-*", L), ("*university*", L), ("*moodle*", L),
    ("epfl.ch", L), ("uzh.ch", L), ("unibe.ch", L), ("unibas.ch", L), ("unige.ch", L), ("unisg.ch", L),
    ("tum.de", L), ("instructure.com", L), ("coursera.org", L), ("edx.org", L), ("khanacademy.org", L),
    ("brilliant.org", L), ("udemy.com", L), ("codecademy.com", L), ("exercism.org", L), ("quizlet.com", L),
    // Reference, papers, docs, coding
    ("docs.*", L), ("learn.microsoft.com", L), ("w3schools.com", L), ("geeksforgeeks.org", L),
    ("cppreference.com", L), ("arxiv.org", L), ("scholar.google.com", L), ("researchgate.net", L),
    ("jstor.org", L), ("springer.com", L), ("sciencedirect.com", L), ("ieee.org", L), ("acm.org", L),
    ("overleaf.com", L), ("wolframalpha.com", L), ("desmos.com", L), ("geogebra.org", L), ("mathworks.com", L),
    ("kaggle.com", L), ("huggingface.co", L), ("gitlab.com", L), ("leo.org", L), ("dict.cc", L),
    ("docs.google.com", L), ("perplexity.ai", L), ("gemini.google.com", L),
    // Everyday tools
    ("*google*", N), ("bing.com", N), ("duckduckgo.com", N), ("ecosia.org", N), ("office.com", N),
    ("outlook.office.com", N), ("teams.microsoft.com", N), ("zoom.us", N), ("drive.google.com", N),
    ("calendar.google.com", N), ("dropbox.com", N), ("onedrive.live.com", N), ("deepl.com", N),
    ("translate.google.com", N), ("linkedin.com", N), ("sbb.ch", N),
    // Social, video, shopping, games, tabloids
    ("facebook.com", D), ("messenger.com", D), ("snapchat.com", D), ("pinterest.com", D), ("tumblr.com", D),
    ("twitter.com", D), ("threads.net", D), ("bsky.app", D), ("primevideo.com", D), ("disneyplus.com", D),
    ("hulu.com", D), ("crunchyroll.com", D), ("max.com", D), ("open.spotify.com", D), ("soundcloud.com", D),
    ("bilibili.com", D), ("b23.tv", D), ("douyin.com", D), ("weibo.com", D), ("xiaohongshu.com", D),
    ("iqiyi.com", D), ("youku.com", D), ("v.qq.com", D), ("huya.com", D), ("douyu.com", D),
    ("kick.com", D), ("steampowered.com", D), ("epicgames.com", D), ("roblox.com", D), ("chess.com", D),
    ("lichess.org", D), ("*.amazon.*", D), ("amazon.*", D), ("*ebay.*", D), ("aliexpress.com", D), ("temu.com", D),
    ("*zalando.*", D), ("galaxus.ch", D), ("digitec.ch", D), ("ricardo.ch", D), ("20min.ch", D),
    ("blick.ch", D), ("watson.ch", D), ("*game*", D), ("*casino*", D), ("*poker*", D),
];

/// The tables above as rules, built once.
fn known() -> &'static [Rule] {
    static KNOWN: OnceLock<Vec<Rule>> = OnceLock::new();
    KNOWN.get_or_init(|| {
        let apps = APPS.iter().map(|&(p, c)| (RuleKind::App, p, c));
        let domains = DOMAINS.iter().map(|&(p, c)| (RuleKind::Domain, p, c));
        apps.chain(domains)
            .enumerate()
            .map(|(i, (kind, pattern, category))| Rule {
                id: i as i64,
                kind,
                pattern: pattern.into(),
                category,
                allowed_in_focus: category != Category::Distraction,
                is_system: false,
                auto: true,
            })
            .collect()
    })
}

/// A guess for an app (or a site, if `domain` is given): the category and the
/// pattern to save as a rule. A plain known pattern (`coursera.org`) is saved
/// as is, so it covers the whole site; a wildcard match saves just this name.
pub fn guess(app: &str, domain: Option<&str>) -> Option<(RuleKind, String, Category)> {
    let verdict = classify::classify(known(), app, domain);
    let rule = &known()[verdict.rule_id? as usize];
    let pattern = if rule.pattern.contains('*') {
        domain.unwrap_or(app).to_lowercase()
    } else {
        rule.pattern.clone()
    };
    Some((rule.kind, pattern, rule.category))
}

/// Is this app (or site) allowed during focus? Your rules decide; if none covers
/// it, the guess does, so a known distraction is blocked on the very first visit,
/// before the tracker has saved the guess as a rule. Unknown = allowed.
pub fn allowed_in_focus(rules: &[Rule], app: &str, domain: Option<&str>) -> bool {
    let verdict = classify::classify(rules, app, domain);
    if verdict.rule_id.is_some() {
        return verdict.allowed_in_focus;
    }
    guess(app, domain).is_none_or(|(_, _, category)| category != Category::Distraction)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn category(app: &str, domain: Option<&str>) -> Option<Category> {
        guess(app, domain).map(|(_, _, c)| c)
    }

    #[test]
    fn known_apps_and_sites() {
        assert_eq!(category("Obsidian.exe", None), Some(L));
        assert_eq!(category("Teams.exe", None), Some(N));
        assert_eq!(category("EpicGamesLauncher.exe", None), Some(D));
        assert_eq!(category("chrome.exe", Some("www.coursera.org")), Some(L));
        assert_eq!(category("chrome.exe", Some("facebook.com")), Some(D));
        assert_eq!(category("mystery.exe", None), None, "unknown stays unknown");
    }

    #[test]
    fn the_more_specific_pattern_wins() {
        assert_eq!(category("chrome.exe", Some("docs.google.com")), Some(L), "docs.google.com beats *google*");
        assert_eq!(category("chrome.exe", Some("www.google.com")), Some(N));
        assert_eq!(category("chrome.exe", Some("moodle-app2.let.ethz.ch")), Some(L));
        assert_eq!(category("chrome.exe", Some("www.amazon.de")), Some(D));
    }

    #[test]
    fn saved_pattern_covers_the_site_or_just_the_name() {
        assert_eq!(guess("chrome.exe", Some("www.coursera.org")).unwrap().1, "coursera.org");
        assert_eq!(guess("SomeGame.exe", None).unwrap().1, "somegame.exe", "wildcard → only this app");
        assert_eq!(guess("chrome.exe", Some("www.amazon.de")).unwrap().1, "www.amazon.de");
    }

    #[test]
    fn known_distractions_are_blocked_on_the_first_visit() {
        // No rules saved yet: the guess decides.
        assert!(!allowed_in_focus(&[], "chrome.exe", Some("facebook.com")));
        assert!(!allowed_in_focus(&[], "EpicGamesLauncher.exe", None));
        assert!(allowed_in_focus(&[], "chrome.exe", Some("coursera.org")));
        assert!(allowed_in_focus(&[], "chrome.exe", Some("something-unknown.org")), "unknown stays allowed");
        // Your own rule beats the guess.
        let mine = Rule {
            id: 1,
            kind: RuleKind::Domain,
            pattern: "facebook.com".into(),
            category: N,
            allowed_in_focus: true,
            is_system: false,
            auto: false,
        };
        assert!(allowed_in_focus(&[mine], "chrome.exe", Some("facebook.com")));
    }

    #[test]
    fn chinese_video_and_social_sites_are_distractions() {
        for site in ["www.bilibili.com", "live.bilibili.com", "weibo.com", "www.douyin.com", "www.xiaohongshu.com"] {
            assert_eq!(category("chrome.exe", Some(site)), Some(D), "{site}");
        }
    }
}
