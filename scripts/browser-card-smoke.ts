import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({ name: "card", title: "card", cases: { minimum: 20 }, smoke: true, scratch: "card-smoke" });
