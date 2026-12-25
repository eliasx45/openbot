import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({
  name: "fingerprint",
  title: "fingerprint",
  cases: { minimum: 34 },
  quickJs: true,
  fingerprint: true,
});
