import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUploadMetadata,
  parseBrowserCookies,
  parseNetscapeCookies,
  parseUploadArgs,
  uploadActionSelector,
} from "../services/youtube-uploader/cli.mjs";

test("uses private visibility and a persistent local profile by default", () => {
  const options = parseUploadArgs(["--file", "clip.mp4"]);
  assert.equal(options.visibility, "private");
  assert.equal(options.profile, ".clippilot-youtube-profile");
  assert.equal(options.channel, "chrome");
});

test("preserves SameSite attributes from a Playwright JSON cookie export", () => {
  const cookies = parseBrowserCookies(JSON.stringify([
    {
      name: "SID",
      value: "secret",
      domain: ".youtube.com",
      path: "/",
      expires: 1_893_456_000,
      httpOnly: true,
      secure: true,
      sameSite: "None",
    },
  ]));
  assert.equal(cookies.length, 1);
  assert.equal(cookies[0].sameSite, "None");
  assert.equal(cookies[0].expires, 1_893_456_000);
});

test("builds YouTube metadata from the selected AI clip moment", () => {
  const options = parseUploadArgs([
    "--file",
    "clip-01.mp4",
    "--plan",
    "clip-plan.json",
    "--moment",
    "0",
  ]);
  const metadata = buildUploadMetadata(options, {
    moments: [
      {
        title: "The small shift that changed everything",
        hook: "A practical turning point",
        socialCaption: "One small workflow change made the whole system easier.",
        hashtags: ["Shorts", "#Productivity", "#Workflow"],
      },
    ],
  });
  assert.equal(metadata.title, "The small shift that changed everything");
  assert.match(metadata.description, /One small workflow change/);
  assert.match(metadata.description, /#Shorts #Productivity #Workflow/);
  assert.deepEqual(metadata.hashtags, [
    "#Shorts",
    "#Productivity",
    "#Workflow",
  ]);
});

test("rejects unknown YouTube visibility values", () => {
  assert.throws(
    () =>
      parseUploadArgs([
        "--file",
        "clip.mp4",
        "--visibility",
        "followers",
      ]),
    /private, unlisted, or public/,
  );
});

test("accepts only YouTube Studio's publish completion action", () => {
  assert.match(uploadActionSelector, /#done-button/);
  assert.match(uploadActionSelector, /#publish-button/);
  assert.doesNotMatch(uploadActionSelector, /#save-button/);
  assert.match(uploadActionSelector, /:not\(\[hidden\]\)/);
});

test("parses Netscape cookies for a headless VPS browser session", () => {
  const cookies = parseNetscapeCookies([
    "# Netscape HTTP Cookie File",
    ".youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tsecret",
    "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1893456000\tHSID\thidden",
    ".youtube.com\tTRUE\t/\tTRUE\t9223372036854775807\tPREF\tforever",
  ].join("\n"));
  assert.equal(cookies.length, 3);
  assert.equal(cookies[0].domain, ".youtube.com");
  assert.equal(cookies[0].secure, true);
  assert.equal(cookies[1].httpOnly, true);
  assert.equal("expires" in cookies[2], false);
});
