// Turns a tab URL into the "domain" the Focus app tracks and classifies.
// Only the host is ever sent to the app, never the path or query string
// (those can contain search terms, tokens, …).

/**
 * @param {string | undefined} url
 * @returns {string | null}
 *   "moodle-app2.let.ethz.ch" for web pages ("www." removed),
 *   "local-pdf" for PDFs opened from disk, "local-file" for other local files,
 *   "chrome" for chrome:// pages (new tab, settings, …), null if unknown.
 */
export function domainOf(url) {
  if (!url) return null;
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  switch (u.protocol) {
    case "http:":
    case "https:":
      return u.hostname.toLowerCase().replace(/^www\./, "") || null;
    case "file:":
      return u.pathname.toLowerCase().endsWith(".pdf") ? "local-pdf" : "local-file";
    case "chrome:":
    case "chrome-extension:":
    case "about:":
      return "chrome";
    default:
      return null;
  }
}
