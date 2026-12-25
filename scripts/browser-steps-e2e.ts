import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({
  name: "steps",
  title: "steps",
  cases: { minimum: 25 },
  quickJs: true,
  scratch: "browser-steps",
});
