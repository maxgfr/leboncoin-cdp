import { describe, expect, test } from "vitest";
import { JSDOM } from "jsdom";
import { adPage, assertAdId, confirmDialog, escapeHtml, messagePage, myAdsPage } from "./helpers/ad-pages";

const PAYLOAD = `"><img src=x onerror="alert(1)"><script>alert(2)</script>'`;
const doc = (html: string) => new JSDOM(html).window.document;

describe("ad-pages fixtures escape every caller-supplied value", () => {
  test("escapeHtml covers text and quoted-attribute contexts", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  test("markup in labels, banner, title and message stays text", () => {
    const pages = [
      adPage({ controls: [PAYLOAD], menu: [PAYLOAD], menuOpen: true, banner: PAYLOAD }),
      confirmDialog(PAYLOAD, PAYLOAD),
      messagePage(PAYLOAD, [PAYLOAD]),
      myAdsPage("123", [PAYLOAD]),
    ];
    for (const html of pages) {
      const d = doc(html);
      expect(d.querySelector("script, img")).toBeNull();
      expect(d.body.textContent).toContain(PAYLOAD);
    }
  });

  test("plain French labels still render verbatim", () => {
    const d = doc(adPage({ controls: ["Plus d'actions", "Marquer comme vendu"], banner: "Annonce « en ligne » & visible" }));
    expect([...d.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Plus d'actions", "Marquer comme vendu"]);
    expect(d.querySelector('[role="status"]')?.textContent).toBe("Annonce « en ligne » & visible");
  });

  test("adId must be digits only", () => {
    expect(assertAdId("2984561234")).toBe("2984561234");
    expect(doc(myAdsPage("123", [])).querySelector('a[href="/ad/informatique/123"]')).not.toBeNull();
    for (const bad of ["", "12a", '1"><script>', "../1", "javascript:alert(1)"]) {
      expect(() => myAdsPage(bad, [])).toThrow(/invalid adId/);
    }
  });
});
