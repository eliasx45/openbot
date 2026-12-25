import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentSummary } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { strToU8, zipSync } from "fflate";
import type { CentralAuthManager } from "../src/main/central-auth-manager";
import { type HermesImportAgents, HermesImportService } from "../src/main/hermes-import-service";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";

interface CaseReport {
  name: string;
  status: "pass" | "fail";
  reason?: string;
}

const run = Effect.runPromise;
const root = await mkdtemp(join(tmpdir(), "openbot-imported-skill-"));
const reportPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".openbot-build",
  "imported-skill-revision-e2e.json",
);
const report: { status: "running" | "pass" | "fail"; cases: CaseReport[]; warnings: string[] } = {
  status: "running",
  cases: [],
  warnings: [],
};

const skillMarkdown = (name: string, body: string) => `---\nname: ${name}\ndescription: Test ${name}.\n---\n${body}\n`;
const renamedCopy = (name: string, body: string) =>
  skillMarkdown(name, body).replace(`name: ${name}`, `name: ${name} 2`);
const NOTES = skillMarkdown("notes", "Write short notes.");
const REPORT_DETAILED = skillMarkdown("report", "1. Collect the numbers.\n2. Check them.\n3. Write three bullets.");
const REPORT_STUB = skillMarkdown("report", "Write a report.");
const REPORT_STUB_EDITED = skillMarkdown("report", "Write a report in three bullets.");

const agents: AgentSummary[] = [];
function agentSummary(id: string, name: string): AgentSummary {
  return {
    id,
    name,
    title: "",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-5",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath: join(root, "agents", id),
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function check(name: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
    report.cases.push({ name, status: "pass" });
  } catch (error) {
    report.cases.push({
      name,
      status: "fail",
      reason: error instanceof assert.AssertionError ? error.message : "An operation failed.",
    });
  }
}

const library = new LocalSkillLibrary(join(root, "local-skills"), () => agents);
const unusedAuth: Pick<CentralAuthManager, "requestAuthorized" | "downloadAuthorized" | "resolveApiUrl"> = {
  requestAuthorized: () => Effect.die("The test uses no catalog."),
  downloadAuthorized: () => Effect.die("The test uses no catalog."),
  resolveApiUrl: () => "https://example.invalid",
};
const skills = new SkillMarketplaceService(
  unusedAuth,
  () => agents,
  () => Effect.void,
  library,
);
const hermesAgents: HermesImportAgents = {
  listAgents: () => agents,
  agentLimit: () => 100,
  createAgentProfile: (input) =>
    Effect.promise(async () => {
      const created = agentSummary(`agent-${agents.length + 1}`, input.name);
      await mkdir(created.workspacePath, { recursive: true });
      agents.push(created);
      return created;
    }),
  updateAgent: (input) =>
    Effect.sync(() => {
      const agent = agents.find((item) => item.id === input.agentId);
      assert.ok(agent);
      return agent;
    }),
  deleteAgent: () => Effect.die("A successful import deletes no agent."),
  createRoutine: () => undefined,
  listRoutines: () => [],
  createMemory: () => undefined,
  listMemories: () => [],
  memoryLimit: () => 64,
  initializeMemorySelection: () => undefined,
  listMcpServers: () => [],
  saveMcpServer: () => Effect.die("The profiles have no MCP servers."),
};
const hermes = new HermesImportService(
  hermesAgents,
  {
    library: () => library,
    installedRevision: (agentId, skillId) => skills.installedRevision(agentId, skillId),
    installLocal: (input) => skills.installLocal(input),
    replaceLocal: (input) => skills.replaceLocal(input),
  },
  join(root, "hermes-links.json"),
  () => "UTC",
);

const hermesRoot = join(root, "hermes");
const profiles = { alpha: REPORT_DETAILED, beta: REPORT_STUB } as const;

async function importProfiles(): Promise<string[]> {
  const preview = await run(hermes.stage(hermesRoot));
  assert.ok(preview, "The Hermes folder has profiles.");
  const result = await run(
    hermes.apply({
      token: preview.token,
      profiles: preview.profiles.map((profile) => ({ key: profile.key, allow: [] })),
    }),
  );
  assert.deepEqual(result.skipped, [], "Each profile is imported.");
  report.warnings.push(...result.warnings);
  return result.warnings;
}

const skillBySlug = async (slug: string) => (await run(library.list())).find((skill) => skill.slug === slug);
const importFolder = (agent: AgentSummary, folder: string) =>
  library.importSkill(agent.id, folder, {
    installedRevision: (skillId) => skills.installedRevision(agent.id, skillId).pipe(Effect.orElseSucceed(() => null)),
  });
const installedSlugs = async (name: string) =>
  (await run(skills.listInstalled(agentNamed(name).id))).map((skill) => skill.slug).sort();
const agentNamed = (name: string) => {
  const agent = agents.find((item) => item.name.toLowerCase() === name);
  assert.ok(agent, `The agent ${name} exists.`);
  return agent;
};

try {
  for (const [name, reportSkill] of Object.entries(profiles)) {
    await write(join(hermesRoot, "profiles", name, "SOUL.md"), `You are ${name}.`);
    await write(join(hermesRoot, "profiles", name, "skills", "notes", "SKILL.md"), NOTES);
    await write(join(hermesRoot, "profiles", name, "skills", "report", "SKILL.md"), reportSkill);
  }
  const firstWarnings = await importProfiles();

  await check("identical copies share one revision", async () => {
    const notes = await skillBySlug("notes");
    assert.ok(notes, "The notes skill is in the library.");
    assert.deepEqual(await run(library.revisions(notes.id)), [1]);
  });

  await check("a different copy keeps its own text under a new name", async () => {
    const original = await skillBySlug("report");
    const renamed = await skillBySlug("report-2");
    assert.ok(original && renamed, "Both report skills are in the library.");
    assert.deepEqual(await run(library.revisions(original.id)), [1]);
    assert.match(original.instructions, /Check them/u, "The detailed copy stays the report skill.");
    assert.match(renamed.instructions, /^Write a report\.$/u, "The stub is saved as report 2.");
    assert.ok(
      firstWarnings.some((warning) => warning.includes('"report"') && warning.includes('"report 2"')),
      "The import summary names the rename.",
    );
  });

  await check("no imported agent shows an update", async () => {
    for (const agent of agents) {
      const installed = await run(skills.listInstalled(agent.id));
      assert.deepEqual(
        installed.filter((skill) => skill.state === "update-available").map((skill) => skill.slug),
        [],
        `${agent.name} has no update.`,
      );
    }
  });

  const unchangedWarnings = await importProfiles();

  await check("an unchanged re-import shows no rename notice", async () => {
    assert.deepEqual(unchangedWarnings, []);
  });

  await write(join(hermesRoot, "profiles", "beta", "skills", "report", "SKILL.md"), REPORT_STUB_EDITED);
  await importProfiles();

  await check("a linked re-import updates the agent's own copy in place", async () => {
    const original = await skillBySlug("report");
    const renamed = await skillBySlug("report-2");
    assert.ok(original && renamed);
    assert.deepEqual(await run(library.revisions(original.id)), [1], "The detailed copy gets no revision.");
    assert.deepEqual((await run(library.revisions(renamed.id))).sort(), [1, 2]);
    assert.equal(await skillBySlug("report-3"), undefined, "The re-import makes no third copy.");
    assert.equal(await run(skills.installedRevision(agentNamed("beta").id, renamed.id)), 2);
    const notes = await skillBySlug("notes");
    assert.ok(notes);
    assert.deepEqual(await run(library.revisions(notes.id)), [1], "Unchanged copies get no revision.");
  });

  await write(
    join(hermesRoot, "profiles", "alpha", "skills", "notes", "SKILL.md"),
    skillMarkdown("notes", "Write notes."),
  );
  await importProfiles();

  await check("a linked re-import does not revise a skill that another agent shares", async () => {
    const notes = await skillBySlug("notes");
    const alphaNotes = await skillBySlug("notes-2");
    assert.ok(notes && alphaNotes, "The edited shared skill is saved as notes 2.");
    assert.deepEqual(await run(library.revisions(notes.id)), [1], "The shared skill gets no revision.");
    assert.equal(await run(skills.installedRevision(agentNamed("alpha").id, alphaNotes.id)), 1);
    const betaSkills = await run(skills.listInstalled(agentNamed("beta").id));
    assert.deepEqual(
      betaSkills.filter((skill) => skill.state === "update-available").map((skill) => skill.slug),
      [],
      "Beta is not offered Alpha's edit.",
    );
    assert.deepEqual(await installedSlugs("alpha"), ["notes-2", "report"], "The copy that Alpha had is replaced.");
  });

  const notesPath = join(hermesRoot, "profiles", "alpha", "skills", "notes", "SKILL.md");
  const writeNotes = (body: string) => write(notesPath, skillMarkdown("notes", body));

  await check("a linked skill that goes back to its earlier text shows no update", async () => {
    await writeNotes("Write long notes.");
    await importProfiles();
    await writeNotes("Write notes.");
    await importProfiles();
    const alpha = agentNamed("alpha");
    const alphaNotes = await skillBySlug("notes-2");
    assert.ok(alphaNotes);
    assert.equal(alphaNotes.instructions, "Write notes.");
    assert.equal(await run(skills.installedRevision(alpha.id, alphaNotes.id)), alphaNotes.version);
    const states = (await run(skills.listInstalled(alpha.id))).map((skill) => skill.state);
    assert.ok(!states.includes("update-available"), "Alpha is not offered the text that was taken back.");
  });

  await check("a linked re-import does not revise the agent's own skill with the numbered name", async () => {
    const beta = agentNamed("beta");
    await write(join(beta.workspacePath, "own-source", "SKILL.md"), skillMarkdown("report 3", "My own report."));
    const own = await run(library.create(beta.id, "own-source"));
    await run(skills.installLocal({ agentId: beta.id, skillId: own.id, revision: own.version }));
    const second = await skillBySlug("report-2");
    assert.ok(second);
    const alpha = agentNamed("alpha");
    await run(skills.installLocal({ agentId: alpha.id, skillId: second.id, revision: second.version }));
    await write(
      join(hermesRoot, "profiles", "beta", "skills", "report", "SKILL.md"),
      skillMarkdown("report", "Write a report in four bullets."),
    );
    await importProfiles();
    assert.deepEqual(await run(library.revisions(own.id)), [1], "Beta's own skill gets no revision.");
    assert.equal((await skillBySlug("report-4"))?.instructions, "Write a report in four bullets.");
  });

  const writeBriefs = async (body: string) => {
    for (const name of Object.keys(profiles))
      await write(join(hermesRoot, "profiles", name, "skills", "brief", "SKILL.md"), skillMarkdown("brief", body));
  };
  const briefsOf = async (name: string) => {
    const agentId = agentNamed(name).id;
    const briefs = (await run(skills.listInstalled(agentId))).filter((skill) => skill.slug.startsWith("brief"));
    return Promise.all(
      briefs.map(async ({ skillId, installedVersion, state, enabled }) => ({
        text: (await run(library.get(skillId, installedVersion))).instructions,
        state,
        enabled,
      })),
    );
  };

  await check("the same edits in two linked profiles leave one newest copy on each agent", async () => {
    await writeBriefs("Brief 1.");
    await importProfiles();
    for (const text of ["Brief 2.", "Brief 3.", "Brief 3.", "Brief 4."]) {
      await writeBriefs(text);
      await importProfiles();
      for (const name of Object.keys(profiles))
        assert.deepEqual(await briefsOf(name), [{ text, state: "installed", enabled: true }], `${name}: ${text}`);
    }
    const saved = (await run(library.list())).filter((skill) => skill.slug.startsWith("brief"));
    assert.deepEqual(saved.map((skill) => skill.slug).sort(), ["brief", "brief-2"], "No unused copies add up.");
  });

  await check("a link from an earlier version also replaces the shared copy, and keeps it off", async () => {
    const alpha = agentNamed("alpha");
    const brief = await skillBySlug("brief");
    const second = await skillBySlug("brief-2");
    assert.ok(brief && second);
    await run(skills.uninstall({ agentId: alpha.id, skillId: second.id }));
    await run(skills.installLocal({ agentId: alpha.id, skillId: brief.id, revision: brief.version }));
    await run(skills.setEnabled({ agentId: alpha.id, skillId: brief.id, enabled: false }));
    const linksPath = join(root, "hermes-links.json");
    const { version, links } = JSON.parse(await readFile(linksPath, "utf8"));
    await writeFile(linksPath, JSON.stringify({ version, links }));
    await writeBriefs("Brief 5.");
    await importProfiles();
    assert.deepEqual(await briefsOf("alpha"), [{ text: "Brief 5.", state: "installed", enabled: false }]);
    assert.deepEqual(await briefsOf("beta"), [{ text: "Brief 5.", state: "installed", enabled: true }]);
  });

  await check("a copy that the user changed on the agent is kept", async () => {
    const shared = (await run(skills.listInstalled(agentNamed("beta").id))).find((skill) => skill.slug === "brief");
    assert.ok(shared);
    const alpha = agentNamed("alpha");
    const [own] = (await run(skills.listInstalled(alpha.id))).filter((skill) => skill.slug.startsWith("brief"));
    assert.ok(own);
    await run(
      skills.installLocal({ agentId: agentNamed("beta").id, skillId: own.skillId, revision: own.installedVersion }),
    );
    await run(skills.setEnabled({ agentId: alpha.id, skillId: own.skillId, enabled: true }));
    const copy = join(alpha.workspacePath, ".agents", "skills", own.slug, "SKILL.md");
    const changed = `${await readFile(copy, "utf8")}My own line.\n`;
    await writeFile(copy, changed);
    await writeBriefs("Brief 6.");
    const warnings = await importProfiles();
    assert.equal(await readFile(copy, "utf8"), changed);
    assert.equal((await briefsOf("alpha")).length, 1);
    assert.equal(await skillBySlug("brief-4"), undefined, "The refused copy does not stay in the library.");
    const [refused, ...others] = warnings.filter(
      (warning) => warning.startsWith("Alpha:") && warning.includes("brief"),
    );
    assert.ok(refused, "The summary says that the skill is skipped.");
    assert.deepEqual(others, [], "The summary names no copy that was not saved.");
  });

  await check("a new Hermes skill does not take the agent's own skill with the same name", async () => {
    const alpha = agentNamed("alpha");
    await write(join(alpha.workspacePath, "agenda-source", "SKILL.md"), skillMarkdown("agenda", "My own agenda."));
    const own = await run(library.create(alpha.id, "agenda-source"));
    await run(skills.installLocal({ agentId: alpha.id, skillId: own.id, revision: own.version }));
    await write(
      join(hermesRoot, "profiles", "alpha", "skills", "agenda", "SKILL.md"),
      skillMarkdown("agenda", "The Hermes agenda."),
    );
    await importProfiles();
    assert.deepEqual(await run(library.revisions(own.id)), [1]);
    assert.equal(await run(skills.installedRevision(alpha.id, own.id)), 1, "Alpha keeps its own agenda.");
    assert.equal((await skillBySlug("agenda-2"))?.instructions, "The Hermes agenda.");
  });

  await check("a damaged record keeps the off state, and keeps a changed copy", async () => {
    const [alpha, beta] = [agentNamed("alpha"), agentNamed("beta")];
    const skill = await skillBySlug("agenda-2");
    assert.ok(skill);
    await run(skills.installLocal({ agentId: beta.id, skillId: skill.id, revision: skill.version }));
    const damageRecord = async (skillId: string) => {
      const path = join(alpha.workspacePath, ".openbot", "skills-lock.json");
      const lock = JSON.parse(await readFile(path, "utf8"));
      lock.skills[skillId].version = "damaged";
      await writeFile(path, JSON.stringify(lock));
    };
    const agendas = async () =>
      (await run(skills.listInstalled(alpha.id))).filter((item) => item.slug.startsWith("agenda-"));
    const editHermes = (body: string) =>
      write(join(hermesRoot, "profiles", "alpha", "skills", "agenda", "SKILL.md"), skillMarkdown("agenda", body));

    await run(skills.setEnabled({ agentId: alpha.id, skillId: skill.id, enabled: false }));
    await damageRecord(skill.id);
    await editHermes("The Hermes agenda, edit 1.");
    await importProfiles();
    const [moved, ...rest] = await agendas();
    assert.ok(moved);
    assert.deepEqual([moved.slug, moved.enabled, rest.length], ["agenda-3", false, 0]);

    await run(skills.setEnabled({ agentId: alpha.id, skillId: moved.skillId, enabled: true }));
    await run(skills.installLocal({ agentId: beta.id, skillId: moved.skillId, revision: moved.installedVersion }));
    const copy = join(alpha.workspacePath, ".agents", "skills", "agenda-3", "SKILL.md");
    const changed = `${await readFile(copy, "utf8")}My own line.\n`;
    await writeFile(copy, changed);
    await damageRecord(moved.skillId);
    await editHermes("The Hermes agenda, edit 2.");
    await importProfiles();
    assert.equal(await readFile(copy, "utf8"), changed);
    assert.deepEqual(
      (await agendas()).map((item) => item.slug),
      ["agenda-3"],
      "No second copy is added.",
    );
  });

  await check("two Hermes skills that share one library skill stay apart after an edit", async () => {
    const folder = (name: string) => join(hermesRoot, "profiles", "alpha", "skills", name, "SKILL.md");
    const own = skillMarkdown("plan", "The shared server plan.");
    await write(join(agentNamed("beta").workspacePath, "plan-source", "SKILL.md"), own);
    await run(library.create(agentNamed("beta").id, "plan-source"));
    await write(folder("plan"), skillMarkdown("plan", "The Hermes plan."));
    await importProfiles();
    await write(folder("plan-2"), renamedCopy("plan", "The Hermes plan."));
    await importProfiles();
    await write(folder("plan"), skillMarkdown("plan", "The Hermes plan, edited."));
    await importProfiles();
    const plans = (await run(skills.listInstalled(agentNamed("alpha").id))).filter((item) =>
      item.slug.startsWith("plan"),
    );
    const texts = await Promise.all(
      plans.map(async (item) => (await run(library.get(item.skillId, item.installedVersion))).instructions),
    );
    assert.deepEqual(texts.sort(), ["The Hermes plan, edited.", "The Hermes plan."]);
  });

  await check("an unchanged re-import of two skills with one library skill repeats no rename notice", async () => {
    const folder = (name: string) => join(hermesRoot, "profiles", "alpha", "skills", name, "SKILL.md");
    await write(folder("route"), skillMarkdown("route", "The same route."));
    await write(join(agentNamed("beta").workspacePath, "route-source", "SKILL.md"), skillMarkdown("route", "Another."));
    await run(library.create(agentNamed("beta").id, "route-source"));
    await importProfiles();
    await write(folder("route-2"), renamedCopy("route", "The same route."));
    await importProfiles();
    const warnings = await importProfiles();
    assert.deepEqual(
      warnings.filter((warning) => warning.includes('"route"')),
      [],
    );
  });

  await check("a new Hermes skill does not take the agent's own newer revision back", async () => {
    const alpha = agentNamed("alpha");
    const source = join(alpha.workspacePath, "digest-source", "SKILL.md");
    await write(source, skillMarkdown("digest", "Digest 1."));
    const first = await run(library.create(alpha.id, "digest-source"));
    await write(source, skillMarkdown("digest", "Digest 2."));
    const second = await run(library.revise(alpha.id, first.id, 1, "digest-source"));
    await run(skills.installLocal({ agentId: alpha.id, skillId: first.id, revision: second.version }));
    await write(
      join(hermesRoot, "profiles", "alpha", "skills", "digest", "SKILL.md"),
      skillMarkdown("digest", "Digest 1."),
    );
    await importProfiles();
    assert.equal(await run(skills.installedRevision(alpha.id, first.id)), 2);
    assert.equal((await skillBySlug("digest-2"))?.instructions, "Digest 1.");
  });

  const ledgersOf = async (name: string) => {
    const agentId = agentNamed(name).id;
    const ledgers = (await run(skills.listInstalled(agentId))).filter((skill) => skill.slug.startsWith("ledger"));
    return Promise.all(
      ledgers.map(async ({ skillId, installedVersion, state }) => ({
        text: (await run(library.get(skillId, installedVersion))).instructions,
        state,
      })),
    );
  };

  await check("an import clears the wrong update that an earlier version left", async () => {
    const [alpha, beta] = [agentNamed("alpha"), agentNamed("beta")];
    const texts = { alpha: "Ledger, all steps.", beta: "Ledger stub." };
    for (const agent of [alpha, beta]) {
      const text = skillMarkdown("ledger", agent === alpha ? texts.alpha : texts.beta);
      await write(join(agent.workspacePath, "ledger-source", "SKILL.md"), text);
      await write(join(hermesRoot, "profiles", agent.name.toLowerCase(), "skills", "ledger", "SKILL.md"), text);
    }
    const first = await run(library.create(alpha.id, "ledger-source"));
    await run(skills.installLocal({ agentId: alpha.id, skillId: first.id, revision: 1 }));
    await run(library.revise(beta.id, first.id, 1, "ledger-source"));
    await run(skills.installLocal({ agentId: beta.id, skillId: first.id, revision: 2 }));
    assert.deepEqual(await ledgersOf("alpha"), [{ text: texts.alpha, state: "update-available" }]);
    const linksPath = join(root, "hermes-links.json");
    const { version, links } = JSON.parse(await readFile(linksPath, "utf8"));
    await writeFile(linksPath, JSON.stringify({ version, links }));
    await importProfiles();
    const warnings = await importProfiles();
    assert.deepEqual(await ledgersOf("alpha"), [{ text: texts.alpha, state: "installed" }]);
    assert.deepEqual(await ledgersOf("beta"), [{ text: texts.beta, state: "installed" }]);
    assert.deepEqual(
      warnings.filter((warning) => warning.includes("ledger")),
      [],
    );
  });

  await check("a new profile is not offered the text of another agent", async () => {
    const text = "Ledger, all steps.";
    await write(
      join(hermesRoot, "profiles", "alpha", "skills", "ledger", "SKILL.md"),
      skillMarkdown("ledger", "Ledger, short."),
    );
    await importProfiles();
    await write(join(hermesRoot, "profiles", "gamma", "SOUL.md"), "You are gamma.");
    await write(join(hermesRoot, "profiles", "gamma", "skills", "ledger", "SKILL.md"), skillMarkdown("ledger", text));
    for (let round = 1; round <= 2; round += 1) {
      await importProfiles();
      assert.deepEqual(await ledgersOf("gamma"), [{ text, state: "installed" }], `Import ${round}`);
      assert.deepEqual(await ledgersOf("alpha"), [{ text: "Ledger, short.", state: "installed" }]);
    }
  });

  await check("a skill with an executable script is reused", async () => {
    const owner = agentNamed("alpha");
    const folder = join(owner.workspacePath, "script-source");
    await write(join(folder, "SKILL.md"), skillMarkdown("scripted", "Run it."));
    await write(join(folder, "run.sh"), "#!/bin/sh\necho ok\n");
    await chmod(join(folder, "run.sh"), 0o755);
    const saved = await run(library.create(owner.id, "script-source"));
    await chmod(join(folder, "run.sh"), 0o644);
    const imported = await run(importFolder(owner, "script-source"));
    assert.equal(imported.skill.id, saved.id);
    assert.equal(imported.published, false);
  });

  await check("an unreadable older revision does not stop the import", async () => {
    const renamed = await skillBySlug("report-2");
    assert.ok(renamed);
    await writeFile(join(root, "local-skills", renamed.id, "1", "bundle.zip"), "damaged");
    const owner = agentNamed("beta");
    await write(join(owner.workspacePath, "damaged-source", "report", "SKILL.md"), skillMarkdown("report", "Other."));
    const imported = await run(importFolder(owner, "damaged-source/report"));
    assert.equal(imported.skill.slug, "report-5");
  });

  await check("a renamed skill pack renames its child skills", async () => {
    const owner = agentNamed("alpha");
    const other = agentNamed("beta");
    const pack = (agent: AgentSummary, body: string) =>
      Promise.all([
        write(join(agent.workspacePath, "pack-source", "kit", "SKILL.md"), skillMarkdown("kit", body)),
        write(
          join(agent.workspacePath, "pack-source", "kit", "skills", "kit-one", "SKILL.md"),
          skillMarkdown("kit-one", body),
        ),
      ]);
    await pack(owner, "Use kit.");
    await pack(other, "Use kit differently.");
    const first = await run(importFolder(owner, "pack-source/kit"));
    const second = await run(importFolder(other, "pack-source/kit"));
    assert.equal(first.skill.slug, "kit");
    assert.equal(second.skill.slug, "kit-2");
    assert.equal(second.renamedFrom, "kit");
    assert.deepEqual(second.skill.files, ["SKILL.md", "skills/kit-2-one/SKILL.md"]);
    await run(skills.installLocal({ agentId: other.id, skillId: second.skill.id, revision: second.skill.version }));
    const child = await readFile(join(other.workspacePath, ".agents", "skills", "kit-2-one", "SKILL.md"), "utf8");
    assert.match(child, /name: kit-2-one/u, "The child skill folder and name follow the new pack name.");
    const again = await run(importFolder(other, "pack-source/kit"));
    assert.equal(again.skill.id, second.skill.id, "The same copy reuses the renamed pack.");
    assert.equal(again.published, false);
  });

  await check("a description with an unquoted colon keeps reuse and rename working", async () => {
    const owner = agentNamed("alpha");
    const other = agentNamed("beta");
    const loose = (name: string, body: string) => `---\nname: ${name}\ndescription: Use for: ${name}.\n---\n${body}\n`;
    const savedId = "local-skill-00000000-0000-4000-8000-000000000001";
    const saved = zipSync({
      "SKILL.md": strToU8(loose("loose", "Saved.")),
      "skills/loose-one/SKILL.md": strToU8(loose("loose-one", "Saved.")),
    });
    await mkdir(join(root, "local-skills", savedId, "1"), { recursive: true });
    await writeFile(join(root, "local-skills", savedId, "1", "bundle.zip"), saved);
    const writePack = async (agent: AgentSummary, body: string) => {
      const folder = join(agent.workspacePath, "loose-source", "loose");
      await write(join(folder, "SKILL.md"), loose("loose", body));
      await write(join(folder, "skills", "loose-one", "SKILL.md"), loose("loose-one", body));
    };
    await writePack(owner, "Saved.");
    await writePack(other, "Different.");
    const same = await run(importFolder(owner, "loose-source/loose"));
    assert.equal(same.skill.id, savedId, "The saved copy with the same text is reused.");
    assert.equal(same.published, false);
    const renamed = await run(importFolder(other, "loose-source/loose"));
    assert.equal(renamed.skill.slug, "loose-2");
    assert.deepEqual(renamed.skill.files, ["SKILL.md", "skills/loose-2-one/SKILL.md"]);
  });

  await check("a pack with child skills that are not strict YAML is renamed", async () => {
    const pack = async (agent: AgentSummary, body: string) => {
      const folder = join(agent.workspacePath, "hint-source", "hint");
      const child = (name: string) => join(folder, "skills", name, "SKILL.md");
      await write(join(folder, "SKILL.md"), skillMarkdown("hint", body));
      for (const [name, line] of [
        ["hint-list", "argument-hint: [file] [mode]"],
        ["hint-star", "globs: *.ts"],
      ] as const)
        await write(child(name), `---\nname: ${name}\ndescription: Test.\n${line}\n---\n${body}\n`);
      await mkdir(dirname(child("hint-latin")), { recursive: true });
      await writeFile(child("hint-latin"), Buffer.from("---\nname: hint-latin\n---\ncaf\u00e9\n", "latin1"));
    };
    const [owner, other] = [agentNamed("alpha"), agentNamed("beta")];
    await pack(owner, "One.");
    await pack(other, "Two.");
    await run(importFolder(owner, "hint-source/hint"));
    const { skill } = await run(importFolder(other, "hint-source/hint"));
    assert.equal(skill.slug, "hint-2");
    await run(skills.installLocal({ agentId: other.id, skillId: skill.id, revision: skill.version }));
    const installed = (name: string) => readFile(join(other.workspacePath, ".agents", "skills", name, "SKILL.md"));
    assert.match(
      String(await installed("hint-2-list")),
      /^name: "hint-2-list"\n[\s\S]*\[file\] \[mode\]\n---\nTwo\./mu,
    );
    assert.match(String(await installed("hint-2-star")), /^name: "hint-2-star"\n[\s\S]*\*\.ts\n---\nTwo\./mu);
    assert.ok((await installed("hint-2-latin")).includes(0xe9), "The bytes of the unreadable child stay.");
  });

  report.status = report.cases.every((item) => item.status === "pass") ? "pass" : "fail";
} catch (error) {
  report.status = "fail";
  report.cases.push({
    name: "setup",
    status: "fail",
    reason: error instanceof assert.AssertionError ? error.message : "An operation failed.",
  });
} finally {
  if (report.status !== "pass") process.exitCode = 1;
  await rm(root, { recursive: true, force: true });
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
