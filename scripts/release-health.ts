import { createHmac } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redactText } from "@openbot/logging";
import { Schema } from "effect";
import { connectClickHouse, credentials, type QueryResult, runQuery } from "./openpanel-sql";
import { OUTSIDE_CAUSES } from "./release-regression-report";
import { readScriptArguments } from "./script-arguments";
import { readStagingPercentage, readUpdateManifest } from "./update-rollout";

const USAGE = `Usage:
  bun scripts/release-health.ts <version | latest> [options]
Says if a staged desktop release can go to all installs: GO, HOLD or WAIT.
Exit codes: 0 GO, 1 HOLD, 3 WAIT, 2 the check failed.
Options:
  --quiet            print one line with no data (for public CI logs)
  --discord          post GO, HOLD or a failed check to RELEASE_REGRESSION_WEBHOOK_URL
  --state <file>     with --discord: post the same decision or a repeated failure only once
  --max-age <hours>  stop with code 0 when <version> is older than this (for the scheduled run)`;

const REPOSITORY = "openbot-hub/openbot";
const VERSION = /^v?(\d+\.\d+\.\d+)$/u;
const DISCORD_WEBHOOK = /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/u;
const NETWORK_TIMEOUT_MS = 30_000;
const HOUR_MS = 3_600_000;

const SLOT_HOURS = 2;
const SLOTS = 3;
const FOLLOW_HOURS = 4;
const SETTLE_MINUTES = 10;
const BASELINE_RELEASES = 5;
const MIN_COMPUTERS = 1000;
const MIN_TURN_COMPUTERS = 300;
const MIN_BAD = 5;
const TOTAL_LIMIT = { ratio: 1.5, z: 2.33 };
const PART_LIMIT = { ratio: 2, z: 3.09 };
const BROKEN_UPDATE = { share: 0.5, installs: 20 };
const RESTART_MINUTES = 15;
const KNOWN_DAYS = 7;
const WINDOW_GONE_GENERATION = 33;

const DESKTOP = ["darwin", "win32", "linux"] as const;
const GROUPS = ["desktop", ...DESKTOP, "server"] as const;
type Group = (typeof GROUPS)[number];

interface Signal {
  readonly label: string;
  readonly bad: string;
  readonly of: string;
  readonly servers: boolean;
  readonly minRise: number;
  readonly shareWithoutBaseline?: number;
}

const SIGNALS: readonly Signal[] = [
  {
    label: "update installs with no new start",
    bad: "lost",
    of: "installs",
    servers: false,
    minRise: 0.1,
  },
  {
    label: "first starts that did not finish",
    bad: "unfinished",
    of: "computers",
    servers: false,
    minRise: 0.02,
  },
  {
    label: "computers with a failed turn",
    bad: "failed",
    of: "turn_computers",
    servers: true,
    minRise: 0.003,
  },
  {
    label: "computers with a crash",
    bad: "crashed",
    of: "computers",
    servers: true,
    minRise: 0.003,
  },
  {
    label: "computers with a window crash",
    bad: "window_gone",
    of: "window_computers",
    servers: false,
    minRise: 0.003,
    shareWithoutBaseline: 0.01,
  },
];

interface Release {
  readonly version: string;
  readonly publishedAt: string;
}

interface Row {
  readonly group: Group;
  readonly signal: string;
  readonly before: number | null;
  readonly now: number | null;
  readonly n: number;
  readonly z: number | null;
  readonly hold: boolean;
}

interface BugReport {
  readonly number: number;
  readonly title: string;
  readonly regression: boolean;
}

interface Report {
  readonly generatedAt: string;
  readonly release: Release;
  readonly baseline: readonly string[];
  readonly percentage: number;
  readonly groupHours: number;
  readonly rows: readonly Row[];
  readonly bugReports: readonly BugReport[];
  readonly verdict: "GO" | "HOLD" | "WAIT";
  readonly reasons: readonly string[];
  readonly nextAt: string | null;
}

const EXIT_CODES = { GO: 0, HOLD: 1, WAIT: 3 } as const satisfies Record<Report["verdict"], number>;

const decodeReleases = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        tag_name: Schema.String,
        published_at: Schema.NullOr(Schema.String),
        draft: Schema.Boolean,
        prerelease: Schema.Boolean,
      }),
    ),
  ),
);

const decodeIssues = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          number: Schema.Number,
          title: Schema.String,
          body: Schema.NullOr(Schema.String),
          labels: Schema.Array(Schema.Struct({ name: Schema.String })),
        }),
      ),
    }),
  ),
);

function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

async function readGitHub(url: string, what: string): Promise<string> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const api = url.startsWith("https://api.github.com/");
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": "openbot-release-health",
        ...(api ? { Accept: "application/vnd.github+json" } : {}),
        ...(api && token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Cannot reach GitHub to read ${what}.`);
  }
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for ${what}.`);
  return response.text();
}

async function publishedReleases(): Promise<Release[]> {
  const text = await readGitHub(`https://api.github.com/repos/${REPOSITORY}/releases?per_page=50`, "the releases");
  return decodeReleases(text)
    .flatMap((item) => {
      if (item.draft || item.prerelease) return [];
      const version = /^v(\d+\.\d+\.\d+)$/u.exec(item.tag_name)?.[1];
      const publishedAt = item.published_at ?? "";
      if (!version || Number.isNaN(Date.parse(publishedAt))) return [];
      return [{ version, publishedAt: new Date(publishedAt).toISOString() }];
    })
    .sort((a, b) => compareVersions(b.version, a.version));
}

function pickBaseline(releases: readonly Release[], release: Release): Release[] {
  return releases
    .filter((candidate, index) => {
      if (compareVersions(candidate.version, release.version) >= 0) return false;
      const follower = releases[index - 1];
      if (!follower) return true;
      const aloneHours = (Date.parse(follower.publishedAt) - Date.parse(candidate.publishedAt)) / HOUR_MS;
      return aloneHours >= SLOT_HOURS + FOLLOW_HOURS;
    })
    .slice(0, BASELINE_RELEASES);
}

async function rolloutPercentage(version: string): Promise<number> {
  const url = `https://github.com/${REPOSITORY}/releases/download/v${version}/latest.yml`;
  return readStagingPercentage(readUpdateManifest(await readGitHub(url, "the update manifest")));
}

async function bugReports(release: Release): Promise<BugReport[]> {
  const search = `repo:${REPOSITORY} is:issue label:from-app in:body "${release.version}" created:>=${release.publishedAt.slice(0, 10)}`;
  const text = await readGitHub(
    `https://api.github.com/search/issues?per_page=100&q=${encodeURIComponent(search)}`,
    "the bug reports",
  );
  const versionSection = new RegExp(
    `### OpenBot version\\s+v?${release.version.replaceAll(".", "\\.")}(?![\\d.])`,
    "u",
  );
  return decodeIssues(text)
    .items.filter((issue) => versionSection.test(issue.body ?? ""))
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      regression: issue.labels.some((label) => label.name === "regression"),
    }))
    .sort((a, b) => Number(b.regression) - Number(a.regression) || b.number - a.number);
}

const environment = "properties['environment'] = 'production'";

function at(milliseconds: number): string {
  return `toDateTime('${new Date(milliseconds).toISOString().slice(0, 19).replace("T", " ")}', 'UTC')`;
}

function slot(column: string, publishedAt: number): string {
  return `intDiv(dateDiff('second', ${at(publishedAt)}, ${column}), ${SLOT_HOURS * 3600})`;
}

function computersSql({ version, publishedAt }: Release): string {
  const from = Date.parse(publishedAt);
  const joinedBefore = from + SLOTS * SLOT_HOURS * HOUR_MS;
  const sameHost = "(later.host = '' OR later.host = joined.host)";
  const beforeEnd = `${sameHost} AND later.created_at < joined.started_at + INTERVAL ${FOLLOW_HOURS} HOUR`;
  const followed = `later.created_at >= joined.started_at AND ${beforeEnd}`;
  const updated = `name = 'system_startup' AND properties['app_version'] = '${version}'
        AND properties['start_kind'] = 'updated'`;
  const crashed = `name = 'system_unclean_exit' AND properties['app_version'] = '${version}'
        AND properties['previous_app_version'] = '${version}' AND properties['phase'] = 'running'
        AND properties['os_restarted'] != 'true' AND properties['ended_asleep'] != 'true'`;
  const crashedAtStart = `${crashed} AND properties['uptime_class'] = 'lt1m'`;
  const causes = OUTSIDE_CAUSES.map((cause) => `'${cause}'`).join(", ");
  return `SELECT '${version}' AS version, grp, slot, count() AS computers,
  countIf(ready = 0 AND grp != 'server') AS unfinished, countIf(turns > 0) AS turn_computers,
  countIf(failures > 0) AS failed, countIf(crashes > 0) AS crashed, countIf(windows > 0) AS window_gone,
  countIf(generation >= ${WINDOW_GONE_GENERATION}) AS window_computers
FROM (
  WITH joined AS (
    SELECT profile_id, properties['host_kind'] AS host,
      minIf(created_at, (${updated}) OR (${crashedAtStart})) AS started_at,
      if(host = 'server', 'server', argMax(properties['platform'], created_at)) AS grp,
      countIf(${updated} AND properties['workspace_ready_ms'] != '') > 0 AS ready,
      maxIf(toUInt32OrZero(properties['event_schema_version']), properties['app_version'] = '${version}') AS generation
    FROM events
    WHERE name IN ('system_startup', 'system_unclean_exit') AND ${environment}
      AND created_at >= ${at(from - KNOWN_DAYS * 24 * HOUR_MS)} AND created_at < ${at(joinedBefore)}
    GROUP BY profile_id, host
    HAVING started_at >= ${at(from)} AND (countIf(${updated}) > 0
      OR countIf(name = 'system_startup' AND properties['app_version'] != '${version}') > 0)
  ),
  later AS (
    SELECT profile_id, created_at, properties['host_kind'] AS host,
      name = 'system_turn_completed' AS turn,
      name = 'system_turn_completed' AND properties['status'] = 'failed'
        AND properties['cause_code'] NOT IN (${causes}) AS failure,
      ${crashed} AS crash,
      name = 'system_window_gone' AS window
    FROM events
    WHERE name IN ('system_turn_completed', 'system_unclean_exit', 'system_window_gone') AND ${environment}
      AND properties['app_version'] = '${version}'
      AND created_at >= ${at(from)} AND created_at < ${at(joinedBefore + FOLLOW_HOURS * HOUR_MS)}
  )
  SELECT joined.profile_id AS profile_id, any(joined.grp) AS grp, any(joined.ready) AS ready,
    any(joined.generation) AS generation, ${slot("any(joined.started_at)", from)} AS slot,
    countIf(later.turn AND ${followed}) AS turns, countIf(later.failure AND ${followed}) AS failures,
    countIf(later.crash AND ${followed}) AS crashes, countIf(later.window AND ${beforeEnd}) AS windows
  FROM joined LEFT JOIN later ON joined.profile_id = later.profile_id
  GROUP BY joined.profile_id, joined.host
)
GROUP BY grp, slot`;
}

function installsSql({ version, publishedAt }: Release): string {
  const from = Date.parse(publishedAt);
  const installedBefore = from + SLOTS * SLOT_HOURS * HOUR_MS;
  return `SELECT '${version}' AS version, grp, slot, count() AS installs, countIf(arrived = 0) AS lost
FROM (
  SELECT installs.profile_id, any(installs.grp) AS grp, ${slot("any(installs.installed_at)", from)} AS slot,
    max(starts.started_at >= installs.installed_at
      AND starts.started_at < installs.installed_at + INTERVAL ${FOLLOW_HOURS} HOUR
      AND starts.version != installs.from_version) AS arrived
  FROM (
    SELECT profile_id, any(properties['platform']) AS grp, min(created_at) AS installed_at,
      argMin(properties['app_version'], created_at) AS from_version
    FROM events
    WHERE name = 'update_action' AND ${environment} AND properties['action'] = 'install'
      AND properties['result'] = 'succeeded' AND properties['app_version'] != '${version}'
      AND created_at >= ${at(from)} AND created_at < ${at(installedBefore)}
      AND created_at < now() - INTERVAL ${RESTART_MINUTES} MINUTE
    GROUP BY profile_id
  ) AS installs
  LEFT JOIN (
    SELECT profile_id, properties['app_version'] AS version, created_at AS started_at
    FROM events
    WHERE name = 'system_startup' AND ${environment}
      AND created_at >= ${at(from)} AND created_at < ${at(installedBefore + FOLLOW_HOURS * HOUR_MS)}
  ) AS starts ON installs.profile_id = starts.profile_id
  GROUP BY installs.profile_id
)
GROUP BY grp, slot`;
}

type ResultRow = QueryResult["data"][number];

function numberIn(row: ResultRow, column: string): number {
  const parsed = Number(row[column] ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

type Count = (versions: readonly string[], group: Group, column: string, slots: number) => number;

function counter(data: readonly ResultRow[]): Count {
  return (versions, group, column, slots) =>
    data
      .filter((row) => versions.includes(String(row.version)) && numberIn(row, "slot") < slots)
      .filter((row) => (group === "desktop" ? DESKTOP.some((name) => name === row.grp) : row.grp === group))
      .reduce((total, row) => total + numberIn(row, column), 0);
}

function riseZ(before: number, beforeN: number, now: number, nowN: number): number {
  const pooled = (before * beforeN + now * nowN) / (beforeN + nowN);
  const error = Math.sqrt(pooled * (1 - pooled) * (1 / beforeN + 1 / nowN));
  return error === 0 ? 0 : (now - before) / error;
}

function judge(count: Count, release: string, baseline: readonly string[], slots: number): Row[] {
  return SIGNALS.flatMap((signal) =>
    GROUPS.filter((group) => group !== "server" || signal.servers).map((group): Row => {
      const beforeN = count(baseline, group, signal.of, slots);
      const before = beforeN > 0 ? count(baseline, group, signal.bad, slots) / beforeN : null;
      const n = count([release], group, signal.of, slots);
      const bad = count([release], group, signal.bad, slots);
      const row = { group, signal: signal.label, before, now: n > 0 ? bad / n : null, n };
      if (row.now === null || bad < MIN_BAD) return { ...row, z: null, hold: false };
      if (before === null) return { ...row, z: null, hold: row.now >= (signal.shareWithoutBaseline ?? 1) };
      const z = riseZ(before, beforeN, row.now, n);
      const limit = group === "desktop" ? TOTAL_LIMIT : PART_LIMIT;
      return {
        ...row,
        z,
        hold: row.now >= before * limit.ratio && row.now - before >= signal.minRise && z >= limit.z,
      };
    }),
  );
}

type Decision = Pick<Report, "verdict" | "reasons" | "nextAt" | "rows" | "groupHours">;

function decide(count: Count, release: Release, baseline: readonly string[], now: number): Decision {
  const readyAt = (slots: number) =>
    Date.parse(release.publishedAt) + (slots * SLOT_HOURS + FOLLOW_HOURS) * HOUR_MS + SETTLE_MINUTES * 60_000;
  const only = [release.version];
  const enough = (slots: number) =>
    count(only, "desktop", "computers", slots) >= MIN_COMPUTERS &&
    count(only, "desktop", "turn_computers", slots) >= MIN_TURN_COMPUTERS;
  const complete = Array.from({ length: SLOTS }, (_, index) => index + 1).filter((slots) => readyAt(slots) <= now);
  const chosen = complete.find(enough);
  const slots = chosen ?? Math.max(1, complete.length);
  const rows = judge(count, release.version, baseline, slots);
  const groupHours = slots * SLOT_HOURS;
  if (chosen !== undefined) {
    const reasons = rows
      .filter((row) => row.hold)
      .map((row) => `${row.signal} (${row.group}): ${share(row.before)} → ${share(row.now)}, n ${row.n}`);
    return { rows, groupHours, nextAt: null, verdict: reasons.length > 0 ? "HOLD" : "GO", reasons };
  }
  const decision = { rows: rows.map((row) => ({ ...row, z: null, hold: false })), groupHours, nextAt: null };
  const installs = count(only, "desktop", "installs", SLOTS);
  const lost = count(only, "desktop", "lost", SLOTS);
  const oldestInstallsAnswered = now >= Date.parse(release.publishedAt) + 2 * HOUR_MS;
  if (oldestInstallsAnswered && installs >= BROKEN_UPDATE.installs && lost / installs > BROKEN_UPDATE.share) {
    const reason = `${lost} of ${installs} update installs had no start of another version`;
    return { ...decision, verdict: "HOLD", reasons: [reason] };
  }
  if (complete.length === SLOTS) {
    const computers = count(only, "desktop", "computers", SLOTS);
    const reason = `only ${computers} desktop computers started the release in ${SLOTS * SLOT_HOURS} h, fewer than ${MIN_COMPUTERS}, or fewer than ${MIN_TURN_COMPUTERS} of them had a turn`;
    return { ...decision, verdict: "HOLD", reasons: [reason] };
  }
  return {
    ...decision,
    verdict: "WAIT",
    reasons: [],
    nextAt: new Date(readyAt(complete.length + 1)).toISOString(),
  };
}

async function readCounts(releases: readonly Release[]): Promise<Count> {
  const { user, password } = await credentials();
  const connection = await connectClickHouse();
  try {
    const data: ResultRow[] = [];
    for (const releaseSql of [computersSql, installsSql]) {
      const sql = releases.map(releaseSql).join("\nUNION ALL\n");
      data.push(...(await runQuery(connection, { user, password, sql, showIdentifiers: false })).data);
    }
    return counter(data);
  } finally {
    await connection.close();
  }
}

async function buildReport(releases: readonly Release[], release: Release, now: number): Promise<Report> {
  const baseline = pickBaseline(releases, release);
  if (baseline.length === 0) throw new Error(`No published GitHub Release comes before ${release.version}.`);
  const [percentage, reports, count] = await Promise.all([
    rolloutPercentage(release.version),
    bugReports(release),
    readCounts([release, ...baseline]),
  ]);
  const versions = baseline.map((item) => item.version);
  return {
    generatedAt: new Date(now).toISOString(),
    release,
    baseline: versions,
    percentage,
    bugReports: reports,
    ...decide(count, release, versions, now),
  };
}

function share(amount: number | null): string {
  return amount === null ? "-" : `${(amount * 100).toFixed(2)}%`;
}

function rolloutCommand(version: string, percentage: number): string {
  return `gh workflow run release-rollout.yml --ref main -f tag=v${version} -f percentage=${percentage}`;
}

function nextStep({ verdict, release, percentage, nextAt }: Report): string {
  if (verdict === "WAIT") return `Not enough data yet. The next decision is at ${nextAt}.`;
  if (verdict === "HOLD") {
    return `Do not raise the rollout. Find the cause. To pause the release:\n${rolloutCommand(release.version, 0)}`;
  }
  if (percentage === 100) return "The release is already at 100%.";
  if (percentage === 0) return "The release is paused. Raise it only when the reason for the pause is gone.";
  return `Release to all installs:\n${rolloutCommand(release.version, 100)}`;
}

function bugReportLines(reports: readonly BugReport[], limit: number): string[] {
  return reports.slice(0, limit).map((report) => {
    const title = redactText(report.title)
      .replaceAll(/[[\]()`*_~|<>]/gu, " ")
      .slice(0, 100);
    return `${report.regression ? "regression " : ""}#${report.number} ${title}`;
  });
}

function table(report: Report): string[] {
  const header = ["", "signal", "group", "before", report.release.version, "z", "n"];
  const rows = report.rows.map((row) => [
    row.hold ? "!" : "",
    row.signal,
    row.group,
    share(row.before),
    share(row.now),
    row.z === null ? "-" : row.z.toFixed(1),
    String(row.n),
  ]);
  const widths = header.map((name, index) => Math.max(name.length, ...rows.map((row) => row[index]?.length ?? 0)));
  return [header, ...rows].map((cells) =>
    cells
      .map((cell, index) => (index >= 3 ? cell.padStart(widths[index] ?? 0) : cell.padEnd(widths[index] ?? 0)))
      .join("  ")
      .trimEnd(),
  );
}

function fullText(report: Report): string {
  const reports = bugReportLines(report.bugReports, 20);
  return [
    `${report.verdict}: ${report.release.version}, now at ${report.percentage}%`,
    ...report.reasons.map((reason) => `- ${reason}`),
    nextStep(report),
    "",
    `Computers that updated in the first ${report.groupHours} h, each followed for ${FOLLOW_HOURS} h, against ${report.baseline.join(", ")}.`,
    ...table(report),
    "",
    `In-app bug reports that name ${report.release.version}: ${report.bugReports.length}`,
    ...reports,
  ].join("\n");
}

async function writeReport(report: Report): Promise<string> {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const path = join(root, ".openbot-build", "release-health", "report.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`);
  return path;
}

async function sendDiscord(title: string, description: string, color: number): Promise<void> {
  const url = process.env.RELEASE_REGRESSION_WEBHOOK_URL ?? "";
  if (!DISCORD_WEBHOOK.test(url)) throw new Error("RELEASE_REGRESSION_WEBHOOK_URL is not a Discord webhook URL.");
  let response: Response;
  try {
    response = await fetch(`${url}?wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        allowed_mentions: { parse: [] },
        embeds: [{ title, description: description.slice(0, 4000), color }],
      }),
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });
  } catch {
    throw new Error("Cannot reach the Discord webhook, or it did not answer in time.");
  }
  if (!response.ok) throw new Error(`The Discord webhook returned HTTP ${response.status}.`);
}

const RED = 0xed4245;
const GREEN = 0x57f287;
const FAILED = "failed";

function discordText(report: Report): string {
  const [step, command] = nextStep(report).split("\n");
  const reports = bugReportLines(report.bugReports, 10);
  return [
    ...report.reasons.map((reason) => `- ${reason}`),
    step,
    ...(command ? [`\`\`\`\n${command}\n\`\`\``] : []),
    reports.length > 0
      ? `Read these in-app bug reports of ${report.release.version} first (${report.bugReports.length}):`
      : `No in-app bug report names ${report.release.version}.`,
    ...reports.map((line) => `- ${line}`),
  ].join("\n");
}

function fingerprint(report: Report): string {
  const reasons = report.reasons.map((reason) => reason.replaceAll(/\d+/gu, ""));
  return createHmac("sha256", process.env.RELEASE_REGRESSION_WEBHOOK_URL ?? "")
    .update([report.release.version, report.verdict, ...reasons].join("\n"))
    .digest("hex");
}

interface PostedState {
  readonly decision: string;
  readonly failed: boolean;
}

async function readState(path: string | undefined): Promise<PostedState> {
  const [decision = "", failed] = path ? (await readFile(path, "utf8").catch(() => "")).split("\n") : [];
  return { decision, failed: failed === FAILED };
}

async function writeState(path: string | undefined, { decision, failed }: PostedState): Promise<void> {
  if (!path) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${decision}\n${failed ? `${FAILED}\n` : ""}`);
}

async function postFailureOnce(detail: string, statePath: string | undefined): Promise<void> {
  const state = await readState(statePath);
  if (state.failed) return;
  await sendDiscord("🔴 Release health check failed", detail, RED);
  await writeState(statePath, { ...state, failed: true });
}

async function postOnce(report: Report, statePath: string | undefined): Promise<boolean> {
  const { decision: last } = await readState(statePath);
  const actionable =
    report.verdict === "HOLD" || (report.verdict === "GO" && report.percentage > 0 && report.percentage < 100);
  const current = actionable ? fingerprint(report) : last;
  const send = actionable && current !== last;
  if (send) {
    const { version } = report.release;
    if (report.verdict === "GO") await sendDiscord(`🟢 GO: ${version} to 100%`, discordText(report), GREEN);
    else await sendDiscord(`🔴 HOLD: ${version}`, discordText(report), RED);
  }
  await writeState(statePath, { decision: current, failed: false });
  return send;
}

async function main(): Promise<void> {
  const parsed = readScriptArguments({
    usage: USAGE,
    maxPositionals: 1,
    options: {
      quiet: { type: "boolean" },
      discord: { type: "boolean" },
      state: { type: "string" },
      "max-age": { type: "string" },
    },
  });
  if (!parsed) return;
  const quiet = parsed.values.quiet === true;
  const discord = parsed.values.discord === true;
  const positional = parsed.positionals[0];
  const wanted = positional === "latest" ? "latest" : VERSION.exec(positional ?? "")?.[1];
  const maxAge = Number(parsed.values["max-age"] ?? Number.POSITIVE_INFINITY);
  if (!wanted || !(maxAge > 0)) {
    process.stderr.write(`Give a version such as 0.67.0, or latest, and a positive --max-age.\n\n${USAGE}\n`);
    process.exitCode = 2;
    return;
  }
  try {
    const now = Date.now();
    const releases = await publishedReleases();
    const release = wanted === "latest" ? releases[0] : releases.find((item) => item.version === wanted);
    if (!release) throw new Error(`No published GitHub Release has the version ${wanted}.`);
    if (now - Date.parse(release.publishedAt) > maxAge * HOUR_MS) {
      process.stdout.write(`The release is older than ${maxAge} h; nothing to check.\n`);
      return;
    }
    const report = await buildReport(releases, release, now);
    const path = await writeReport(report);
    const sent = discord && (await postOnce(report, parsed.values.state));
    process.stdout.write(
      quiet
        ? `Release health: ${report.verdict}${sent ? "; sent to Discord" : ""}.\n`
        : `${fullText(report)}\n\n${path}\n`,
    );
    process.exitCode = EXIT_CODES[report.verdict];
  } catch (error) {
    const detail = redactText(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    process.stderr.write(quiet ? "The release health check failed.\n" : `${detail}\n`);
    if (discord) {
      await postFailureOnce(detail, parsed.values.state).catch(() => {
        process.stderr.write("The failure could not be sent to Discord.\n");
      });
    }
  }
}

if (import.meta.main) await main();
