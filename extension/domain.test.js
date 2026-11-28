import { describe, expect, it } from "vitest";
import { domainOf } from "./domain.js";

describe("domainOf", () => {
  it.each([
    ["https://moodle-app2.let.ethz.ch/course/view.php?id=123", "moodle-app2.let.ethz.ch"],
    ["https://www.youtube.com/watch?v=abc", "youtube.com"],
    ["http://localhost:5173/", "localhost"],
    ["https://WWW.Reddit.com/r/ethz", "reddit.com"],
    ["file:///C:/Users/me/Downloads/Analysis%20II.PDF", "local-pdf"],
    ["file:///C:/notes/todo.txt", "local-file"],
    ["chrome://newtab/", "chrome"],
    ["chrome-extension://abc/options.html", "chrome"],
    ["about:blank", "chrome"],
    ["", null],
    [undefined, null],
    ["not a url", null],
    ["data:text/plain,hello", null],
  ])("%s → %s", (url, expected) => expect(domainOf(url)).toBe(expected));
});
