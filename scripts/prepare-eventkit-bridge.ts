// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): builds the EventKit bridge (native/macos/eventkit-bridge)
// into .openbot-build/eventkit-bridge/, which electron-builder copies into the app's Resources on macOS.
// It skips the build when the app is newer than its source. On other systems it does nothing.
//
//   bun scripts/prepare-eventkit-bridge.ts

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const source = join(root, "native/macos/eventkit-bridge/main.swift");
const app = join(root, ".openbot-build/eventkit-bridge/OpenBot Calendar Bridge.app");
const binary = join(app, "Contents/MacOS/OpenBotEventKitBridge");

// The usage strings are also in the main app's Info.plist (electron-builder.yml): macOS asks on behalf of
// OpenBot, the app that starts this helper.
const INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>run.openbot.eventkit-bridge</string>
  <key>CFBundleName</key><string>OpenBot Calendar Bridge</string>
  <key>CFBundleExecutable</key><string>OpenBotEventKitBridge</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSCalendarsFullAccessUsageDescription</key><string>OpenBot shows your calendar events in its planner and, if you turn it on, adds your OpenBot events to your calendar.</string>
  <key>NSCalendarsUsageDescription</key><string>OpenBot shows your calendar events in its planner.</string>
  <key>NSRemindersFullAccessUsageDescription</key><string>OpenBot shows your open reminders as planner tasks and completes them when you check them off.</string>
  <key>NSRemindersUsageDescription</key><string>OpenBot shows your open reminders as planner tasks.</string>
</dict>
</plist>
`;

if (process.platform !== "darwin") process.exit(0);
if (existsSync(binary) && statSync(binary).mtimeMs > statSync(source).mtimeMs) process.exit(0);
rmSync(app, { recursive: true, force: true });
mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
writeFileSync(join(app, "Contents/Info.plist"), INFO_PLIST);
const built = spawnSync(
  "swiftc",
  [
    "-O",
    "-swift-version",
    "5",
    "-target",
    `${process.arch === "x64" ? "x86_64" : "arm64"}-apple-macos13.0`,
    "-o",
    binary,
    source,
  ],
  { stdio: "inherit" },
);
if (built.status !== 0) {
  rmSync(app, { recursive: true, force: true });
  process.exit(built.status ?? 1);
}
