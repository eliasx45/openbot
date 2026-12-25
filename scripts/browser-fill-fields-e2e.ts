import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({
  name: "fill-fields",
  title: "fill",
  cases: { minimum: 41 },
});
