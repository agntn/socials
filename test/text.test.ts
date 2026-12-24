import { describe, expect, it } from "vite-plus/test";
import { clampLimit, htmlToText } from "../src/core/text.ts";
import { parseForumDate } from "../src/providers/bitcointalk.ts";
import { embedToken } from "../src/providers/syndication.ts";

describe("htmlToText", () => {
  it("turns breaks, list items and block ends into lines", () => {
    expect(htmlToText("one<br />two<ul><li>a</li><li>b</li></ul><div>three</div>four")).toBe(
      "one\ntwo\n- a\n- b\nthree\nfour",
    );
  });

  it("puts list items on consecutive lines, however the source spaces them", () => {
    expect(htmlToText("<ul>\n<li>a</li>\n<li>b</li>\n</ul>")).toBe("- a\n- b");
    expect(htmlToText("<ul>\n<li>\n<p>a</p>\n</li>\n<li><p>b</p></li>\n</ul>")).toBe("- a\n- b");
    expect(htmlToText("<ol>\n<li>a\n\n<ul>\n<li>nested</li>\n</ul></li>\n<li>b</li>\n</ol>")).toBe(
      "1. a\n  - nested\n2. b",
    );
  });

  it("keeps substeps under their parent and resumes each list at its own level", () => {
    expect(
      htmlToText("<ul><li>a<ul><li>b<ol><li>c</li></ol></li><li>d</li></ul></li><li>e</li></ul>"),
    ).toBe("- a\n  - b\n    1. c\n  - d\n- e");
  });

  it("lines up a nested item's next line with its text", () => {
    expect(htmlToText("<ul><li>a<ul><li>b<br>c</li></ul></li></ul>")).toBe("- a\n  - b\n    c");
    expect(htmlToText("<ul><li>a<ul><li><p>b</p><p>c</p></li></ul></li></ul>")).toBe(
      "- a\n  - b\n\n    c",
    );
  });

  it("follows the width of each number and resumes the parent indent", () => {
    expect(
      htmlToText(
        "<ul><li>a<ol start=9><li>b<br> c</li><li>d<br>\t<em>e</em><ul><li>f</li></ul>g</li></ol>h<br>i</li></ul>",
      ),
    ).toBe("- a\n  9. b\n     c\n  10. d\n      e\n    - f\n      g\nh\ni");
  });

  it("keeps the code's own indent on top of the item's", () => {
    expect(htmlToText("<ul><li>a<ul><li>b<br><pre>  x\n    y</pre> z</li></ul></li></ul>")).toBe(
      "- a\n  - b\n      x\n        y\n    z",
    );
  });

  it("numbers an ordered list as the page did", () => {
    expect(htmlToText("<ol><li>a</li><li>b</li></ol><p>See 2.</p><ol><li>c</li></ol>")).toBe(
      "1. a\n2. b\n\nSee 2.\n\n1. c",
    );
    expect(htmlToText('<ol class="start lines" start="9"><li>a</li><li>b</li></ol>')).toBe(
      "9. a\n10. b",
    );
    expect(htmlToText("<ol start=0><li>a<ol start='4'><li>b</li></ol></li><li>c</li></ol>")).toBe(
      "0. a\n  4. b\n1. c",
    );
    expect(htmlToText("<ul><li>a<ol><li>b</li></ol></li><li>c</li></ul>")).toBe("- a\n  1. b\n- c");
    expect(htmlToText('<ol start="99999999999"><li>a</li></ol>')).toBe("1. a");
    expect(htmlToText('<ol><li>a</li><li value="4">b</li><li>c</li></ol>')).toBe(
      "1. a\n4. b\n5. c",
    );
  });

  it("numbers a list only by its own attributes", () => {
    expect(htmlToText('<ol title="use start=9 here" START="3"><li>a</li></ol>')).toBe("3. a");
    expect(htmlToText('<ol data-start="9"><li data-value="4">a</li></ol>')).toBe("1. a");
    expect(htmlToText('<ol start="&#53;"><li>a</li></ol>')).toBe("5. a");
    expect(htmlToText('<ul start="3"><li value="4">a</li></ul>')).toBe("- a");
    expect(htmlToText("<ol reversed><li>a</li><li>b</li></ol>")).toBe("- a\n- b");
  });

  it("keeps the blank lines around a list and inside an item", () => {
    expect(
      htmlToText("<p>one</p>\n<ul>\n<li>a</li>\n</ul>\n<p>two</p>\n<ul>\n<li>b</li></ul>"),
    ).toBe("one\n\n- a\n\ntwo\n\n- b");
    expect(htmlToText("<ul>\n<li><p>a</p>\n<p>more</p></li>\n<li>b</li>\n</ul>")).toBe(
      "- a\n\nmore\n- b",
    );
    expect(htmlToText("<ul><li></li></ul>after")).toBe("-\nafter");
  });

  it("leaves code in a list item as written", () => {
    expect(htmlToText("<ul>\n<li><pre>  if x:\n\n    y</pre></li>\n<li>b</li>\n</ul>")).toBe(
      "-   if x:\n\n    y\n- b",
    );
  });

  it("starts a paragraph at a `<p>` nobody closes", () => {
    expect(htmlToText("one. <p>two<p>three")).toBe("one.\n\ntwo\n\nthree");
    expect(htmlToText("<p>one</p> <p>two</p>")).toBe("one\n\ntwo");
  });

  it("keeps a link's address when the label doesn't show it", () => {
    expect(htmlToText('<a href="https://a.example/x">here</a>')).toBe("here (https://a.example/x)");
    expect(htmlToText('<a class="ul" href="https://a.example/x">https://a.example/x</a>')).toBe(
      "https://a.example/x",
    );
  });

  it("resolves references after the tags are gone, so escaped markup stays text", () => {
    expect(htmlToText("&lt;script&gt;alert(1)&lt;/script&gt; &amp; There&#039;s")).toBe(
      "<script>alert(1)</script> & There's",
    );
  });

  it("drops scripts, styles and comments with their contents", () => {
    expect(htmlToText("a<script>x()</script><!-- note -->b<style>p{}</style>c")).toBe("abc");
  });

  it("keeps the first letter after a script or style even when lowercasing expands İ", () => {
    expect(htmlToText("İ<script>hidden</ScRiPt>Hello")).toBe("İHello");
    expect(htmlToText("<style>/* İ */</STYLE >Hello")).toBe("Hello");
  });

  it("skips code up to the matching end tag, not a longer name", () => {
    expect(htmlToText('a<script>"</scripture>"</script>b')).toBe("ab");
    expect(htmlToText("a<style>/* </stylesheet> */</style>b")).toBe("ab");
    expect(htmlToText("a<script-box>b</script-box>c")).toBe("abc");
    expect(htmlToText("a<script>hidden</script-extra>still hidden")).toBe("a");
  });

  it("reads past a > inside a quoted attribute", () => {
    expect(htmlToText('<a title="a > b" href="https://e.x">label</a>')).toBe("label (https://e.x)");
    expect(htmlToText("<img title='a > b' alt=\"cat\">")).toBe("cat");
    expect(htmlToText('a<script>x</script x=">">tail')).toBe("atail");
    expect(htmlToText('a<script data="></script>">x</script>tail')).toBe("atail");
    expect(htmlToText('a<b x"y>b</b>c<i title=>d</i>')).toBe("abcd");
    expect(htmlToText('a<b title="never closed>b')).toBe("a");
  });

  it("stays linear on a long run of unclosed tags", () => {
    const started = performance.now();
    htmlToText('<a href="'.repeat(50_000));
    htmlToText(`<script>${"</script ".repeat(50_000)}`);
    htmlToText(`<a${" ".repeat(50_000)}${"b ".repeat(50_000)}`);
    htmlToText("<ol><li>".repeat(50_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("parseForumDate", () => {
  it("reads the forum's long form as UTC", () => {
    expect(parseForumDate("January 19, 2020, 07:08:13 PM")).toBe("2020-01-19T19:08:13.000Z");
    expect(parseForumDate("December 12, 2010, 12:22:33 AM")).toBe("2010-12-12T00:22:33.000Z");
    expect(parseForumDate("December 12, 2010, 12:22:33 PM")).toBe("2010-12-12T12:22:33.000Z");
  });

  it("dates a post from today by the current UTC day", () => {
    const now = new Date("2026-11-09T21:00:00Z");
    expect(parseForumDate("<b>Today</b> at 08:09:43 PM", now)).toBe("2026-11-09T20:09:43.000Z");
  });

  it("answers nothing for text without a timestamp", () => {
    expect(parseForumDate("Smarch 1, 2020, 07:08:13 PM")).toBeUndefined();
    expect(parseForumDate("")).toBeUndefined();
  });
});

describe("clampLimit", () => {
  it("keeps a limit inside the source's bounds", () => {
    const bounds = { fallback: 25, max: 100 };
    expect(clampLimit(undefined, bounds)).toBe(25);
    expect(clampLimit(0, bounds)).toBe(1);
    expect(clampLimit(7.9, bounds)).toBe(7);
    expect(clampLimit(1e9, bounds)).toBe(100);
    expect(clampLimit(Number.NaN, bounds)).toBe(25);
  });
});

describe("embedToken", () => {
  /** The value the embed widget computes for this id; the CDN answered it with the post on 2026-11-09. */
  it("matches the widget's token", () => {
    expect(embedToken("1585341984679469056")).toBe("3uchycv2wqc");
  });
});
