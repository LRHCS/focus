---
name: release-review
description: Security review of everything since the last release: auth, tokens, secrets, input validation, injection, network endpoints, updater integrity, dependencies. Run before a release and on changes to auth, tokens, secrets, endpoints, SQL or third-party APIs.
---
1. Scope: last tag from `git describe --tags --abbrev=0`; review `git diff <tag>...HEAD` plus uncommitted changes.
2. Check:
   - Auth and tokens: Supabase session, extension token (Credential Manager), Notion secret. Never logged, synced or put in URLs.
   - Secrets: none in code or commits; only the publishable Supabase key in the frontend.
   - Input validation: every Tauri command and local-server route checks types, ranges and sizes; data pulled from Supabase is untrusted.
   - Injection: SQL with parameters only; no shell commands built from strings; CSV cells starting with = + - @ escaped.
   - Network endpoints: local server on 127.0.0.1 and token-checked; CSP in tauri.conf.json; any new outbound host named.
   - Updater/downloads: installer runs only if its SHA-256 matches SHA256SUMS.txt, checked after download and before running; HTTPS only.
   - Supabase: row-level security (user_id = auth.uid()) on every table in schema.sql.
   - Dependencies: `npm audit --omit=dev`; each new crate/package in the diff (needed? maintained?); `cargo audit` if installed.
3. Report findings by severity (Critical / High / Medium / Low) with file:line, what an attacker could do, the fix, and whether it's confirmed or suspected.
4. Fix confirmed findings, one commit each (message says why), starting with a failing test where it's logic. Leave suspected ones to the user.
