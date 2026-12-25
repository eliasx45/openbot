import { runBrowserFixture } from "./browser-fixture";

await runBrowserFixture({ name: "idle-close", title: "idle close", cases: { minimum: 17 }, quickJs: true });
