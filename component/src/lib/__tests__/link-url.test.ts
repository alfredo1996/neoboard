import { describe, it, expect } from "vitest";
import { isLinkUrl } from "../link-url";

describe("isLinkUrl", () => {
  it.each([
    "http://a.com",
    "https://a.com/x?y=1",
    "HTTPS://A.COM",
    "mailto:a@b.com",
    "MailTo:a@b.com",
    "tel:+39123",
    "TEL:+39123",
  ])("accepts %s", (v) => expect(isLinkUrl(v)).toBe(true));

  it.each([
    "javascript:alert(1)",
    "JaVaScript:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,<b>x</b>",
    "vbscript:x",
    "/relative",
    "see https://x.com",
    "https://x.com and more",
    " https://x.com",
    "https:",
    "https://",
    "https://example.com:demo",
    "ftp://x",
    "file:///etc/passwd",
    "blob:https://x/1",
    "",
    42,
    null,
    undefined,
    { a: 1 },
  ])("refuses %j", (v) => expect(isLinkUrl(v)).toBe(false));
});
