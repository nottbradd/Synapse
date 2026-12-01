// Run against the executable extracted from the shipping installer on Windows.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { launchDesktop, quit } from "./windows-isolated-app.mjs";
const [exe, out] = process.argv.slice(2);
assert(
  process.platform === "win32" && exe && out,
  "Pass synapse.exe and an evidence directory",
);
const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "synapse-hierarchy-"));
const profile = path.join(sandbox, "User"),
  config = path.join(profile, "AppData", "Roaming", "com.synapse.study"),
  vault = path.join(sandbox, "Field notebook");
const meta = path.join(vault, ".synapse", "organization.json"),
  study = path.join(vault, ".synapse", "study.json");
await Promise.all(
  [config, vault, out].map((d) => fs.mkdir(d, { recursive: true })),
);
await fs.writeFile(path.join(config, "last-vault.json"), JSON.stringify(vault));
const read = async (p) => JSON.parse(await fs.readFile(p, "utf8"));
const sha = (b) => createHash("sha256").update(b).digest("hex");
const trace = [];
const pass = (s) => {
  trace.push(s);
  console.log("PASS", s);
};
let app, page;
async function open() {
  app = await launchDesktop(exe, profile, vault);
  page = app.page;
}
const btn = (name, loc = page) =>
  loc.getByRole("button", { name, exact: true });
const heading = (name) =>
  expect(page.locator(".graph-heading h1")).toHaveAttribute("title", name);
const modal = (name) => page.getByRole("dialog", { name, exact: true });
const row = (s) =>
  page.locator(".row-name").filter({ hasText: new RegExp("^" + s + "$") });
async function browse(name) {
  const browse = page.locator(".network-browser");
  await browse.locator("summary").click();
  await btn(name, browse).click();
}
async function add(kind, name, parent) {
  await btn("New " + kind, page.locator(".graph-heading")).click();
  const d = modal("New " + kind);
  if (kind === "network") await expect(d).toContainText("Field notebook");
  else if (kind === "subject")
    await expect(
      d.getByLabel("Destination network").locator("option:checked"),
    ).toHaveText(parent);
  else {
    await expect(
      d.getByLabel("Note subject").locator("option:checked"),
    ).toHaveText(parent);
    await expect(d).toContainText("Fieldwork");
  }
  await d
    .getByLabel(kind === "note" ? "Note name" : "Name", { exact: true })
    .fill(name);
  if (kind === "note" && name === "Lens")
    await page.screenshot({ path: path.join(out, "new-note-destination.png") });
  await btn(kind === "note" ? "Create note" : "Save", d).click();
  await expect(d).toHaveCount(0);
  if (kind === "note")
    await expect(page.locator(".note-title h2")).toHaveAttribute("title", name);
  else await heading(name);
}
const editor = () => page.getByLabel("Markdown editor", { exact: true });
async function append(s) {
  if (!(await editor().isVisible())) await btn("Edit").click();
  await editor().press("Control+End");
  await editor().press("Enter");
  await page.keyboard.insertText(s);
  await expect(editor()).toContainText(s.split("\n").at(-1));
}
const file = () =>
  page.locator(".editor-header span[title]").first().getAttribute("title");
async function write() {
  await btn("Save").click();
  await expect(page.locator(".editor-panel footer")).toContainText(
    "All changes saved",
  );
}
async function remove(name) {
  await btn("Actions for " + name).click();
  await page
    .getByRole("menuitem", { name: "Delete subject", exact: true })
    .click();
  const d = modal("Delete subject");
  await expect(d).toContainText(name);
  return d;
}
async function openArchives() {
  await btn("Networks", page.locator(".sidebar")).click();
  await heading("Networks");
  await btn("Archived subjects", page.locator(".graph-heading")).click();
  return modal("Archived subjects");
}
try {
  await open();
  await heading("Networks");
  await browse("My Network");
  await heading("My Network");
  await btn("Back to previous network").click();
  await heading("Networks");
  await add("network", "Fieldwork");
  await add("subject", "Optics", "Fieldwork");
  await add("note", "Lens", "Optics");
  const lens = await file();
  await append("Study lens");
  await write();
  await btn("Close note").click();
  await row("Fieldwork").click();
  await heading("Fieldwork");
  await row("Optics").click();
  await heading("Optics");
  // This single-note scene has one slate-coloured subject mark. Click its painted
  // centre with the pointer and verify which Markdown document actually opens.
  await page.waitForTimeout(750);
  const glyph = await page
    .locator(".graph-surface canvas")
    .first()
    .evaluate((el) => {
      const rect = el.getBoundingClientRect(),
        pixels = el
          .getContext("2d")
          .getImageData(0, 0, el.width, el.height).data;
      let x = 0,
        y = 0,
        n = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixels[i + 3] > 210 &&
          Math.abs(pixels[i] - 100) < 4 &&
          Math.abs(pixels[i + 1] - 116) < 4 &&
          Math.abs(pixels[i + 2] - 139) < 4
        ) {
          const p = i / 4;
          x += p % el.width;
          y += Math.floor(p / el.width);
          n++;
        }
      }
      if (!n) return null;
      return {
        x: rect.left + ((x / n + 0.5) * rect.width) / el.width,
        y: rect.top + ((y / n + 0.5) * rect.height) / el.height,
      };
    });
  assert(glyph, "A subject-coloured note point was painted");
  await page.mouse.click(glyph.x, glyph.y);
  await expect(page.locator(".note-title h2")).toHaveAttribute("title", "Lens");
  await btn("Close note").click();
  await row("Fieldwork").click();
  await heading("Fieldwork");
  pass("Clicking the painted note point opens the matching Markdown document");
  await add("subject", "Motion", "Fieldwork");
  let org = await read(meta);
  const motion = org.subjects.find((s) => s.name === "Motion"),
    optics = org.subjects.find((s) => s.name === "Optics"),
    net = org.neurons.find((n) => n.name === "Fieldwork");
  let d = await remove("Motion");
  await expect(d).toContainText("is empty");
  await btn("Delete subject", d).click();
  await expect(row("Motion")).toHaveCount(0);
  await btn("Undo").click();
  await heading("Motion");
  org = await read(meta);
  assert.equal(org.subjects.find((s) => s.name === "Motion").id, motion.id);
  pass(
    "Empty subject deletion, valid parent and immediate Undo with original ID",
  );
  await add("note", "Force", "Motion");
  const force = await file();
  const shared = path.join(vault, "shared.png");
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nxwAAAABJRU5ErkJggg==",
    "base64",
  );
  await fs.writeFile(shared, png);
  const rel = (id) => path.posix.relative(path.posix.dirname(id), "shared.png");
  await append(
    "[[Lens]]\n\nImpulse :: Change in momentum\n\n![diagram](" +
      rel(force) +
      ")",
  );
  await write();
  await btn("Close note").click();
  await row("Motion").click();
  await browse("Force");
  await expect(page.locator(".note-title h2")).toHaveAttribute(
    "title",
    "Force",
  );
  await btn("Close note").click();
  await btn("All Notes", page.locator(".sidebar")).click();
  await expect(page.locator(".map-heading")).toContainText("2 notes · 1 link");
  pass(
    "Fresh vault hierarchy, named networks, creation destinations, subject note point and real whole-vault WikiLink",
  );
  await row("Optics").click();
  await heading("Optics");
  await browse("Lens");
  await append("![diagram](" + rel(lens) + ")");
  await row("Motion").click();
  let guard = page.getByRole("alertdialog");
  await expect(guard).toBeVisible();
  await btn("Cancel", guard).click();
  await expect(editor()).toContainText("![diagram]");
  await row("Motion").click();
  await btn("Save and continue", guard).click();
  await heading("Motion");
  assert(
    (await fs.readFile(path.join(vault, lens), "utf8")).includes(rel(lens)),
  );
  pass(
    "Unsaved guard protects entered text on Cancel and writes before continuing",
  );
  // Consecutive keyboard activations exercise the same button handlers within one frame.
  await page.evaluate(() => {
    for (const s of ["Optics", "Motion", "Optics", "Motion", "Optics"]) {
      const b = [...document.querySelectorAll(".subject-row .row-name")].find(
        (x) => x.title === s,
      );
      b.focus();
      b.click();
    }
  });
  await heading("Optics");
  await expect
    .poll(async () => (await read(meta)).location.subject_id)
    .toBe(optics.id);
  await quit(app);
  app = null;
  await open();
  await heading("Optics");
  pass(
    "Rapid subject switches finish on the last valid choice and survive restart",
  );
  await row("Motion").click();
  await heading("Motion");
  await browse("Force");
  await append("Private draft retained");
  const forcePath = path.join(vault, force),
    before = await fs.readFile(forcePath, "utf8");
  execFileSync("attrib", ["+R", forcePath]);
  try {
    await btn("Save").click();
    await expect(page.locator(".notification")).toBeVisible();
    await expect(editor()).toContainText("Private draft retained");
    assert.equal(await fs.readFile(forcePath, "utf8"), before);
  } finally {
    execFileSync("attrib", ["-R", forcePath]);
  }
  await write();
  assert(
    (await fs.readFile(forcePath, "utf8")).includes("Private draft retained"),
  );
  pass(
    "Failed read-only write preserves disk and draft, retry writes the same text",
  );
  await append("Saved past a temporary reader");
  const lock = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$s=[IO.File]::Open($env:SYNAPSE_TEST_NOTE,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite); if ($null -eq $s) { exit 2 }; try { [Console]::WriteLine('locked'); [Console]::Out.Flush(); $null=[Console]::In.ReadLine() } finally { $s.Dispose() }",
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, SYNAPSE_TEST_NOTE: forcePath },
    },
  );
  const unlocked = once(lock, "exit");
  try {
    const status = await Promise.race([
      once(lock.stdout, "data").then(([b]) => b.toString().trim()),
      unlocked.then(() => "exited"),
    ]);
    assert.equal(status, "locked");
    await btn("Save").click();
    await delay(40);
  } finally {
    lock.stdin.end("release\n");
    await unlocked;
  }
  await expect(page.locator(".editor-panel footer")).toContainText(
    "All changes saved",
  );
  assert(
    (await fs.readFile(forcePath, "utf8")).includes(
      "Saved past a temporary reader",
    ),
  );
  pass(
    "A temporary Windows reader releases the Markdown file and Save completes without a second click",
  );
  await append("Local conflict draft");
  const outside =
    (await fs.readFile(forcePath, "utf8")) + "\nOutside editor change\n";
  await fs.writeFile(forcePath, outside);
  await expect(btn("Keep my edits")).toBeVisible();
  await btn("Save").click();
  await expect(editor()).toContainText("Local conflict draft");
  assert.equal(await fs.readFile(forcePath, "utf8"), outside);
  await btn("Keep my edits").click();
  await write();
  pass("External changes are detected and a stale save cannot overwrite them");
  const snap = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("refresh_vault", {
      vaultRoot: document.querySelector(".vault-heading strong").title,
    }),
  );
  const card = snap.cards.find((c) => c.source === force);
  assert(card);
  const stamp = Math.floor(Date.now() / 1000),
    q = randomUUID(),
    q1 = randomUUID();
  const data = {
    schema_version: 1,
    receipts: {},
    flashcard_batches: [],
    quizzes: [
      {
        id: q,
        subject_id: motion.id,
        created_at: stamp,
        sources: [
          {
            id: force,
            title: "Force",
            revision: sha(await fs.readFile(forcePath)),
            external: false,
            subject_id: motion.id,
          },
        ],
        draft: {
          title: "Momentum review",
          questions: [
            {
              id: q1,
              kind: "multiple_choice",
              prompt: "Select the impulse unit",
              options: ["N·s", "kg"],
              correct_index: 0,
              answer: "N·s",
              explanation: "Impulse is change in momentum.",
              sources: [force],
            },
          ],
        },
      },
    ],
    attempts: [
      {
        id: randomUUID(),
        quiz_id: q,
        completed_at: stamp,
        answers: [
          { question_id: q1, option: 0, response: "", self_assessed: null },
        ],
        correct: 1,
        total: 1,
      },
    ],
    reminders: [
      {
        id: randomUUID(),
        draft: {
          title: "Revisit momentum",
          local_at: "2030-06-01T12:00",
          timezone: "UTC",
          repetition: "none",
          source_id: force,
          subject_id: motion.id,
          fold: null,
          clarification: null,
        },
        enabled: false,
        next_due: null,
        pending_due: null,
        last_delivered: null,
        created_at: stamp,
      },
    ],
  };
  const otherReminder = structuredClone(data.reminders[0]);
  otherReminder.id = randomUUID();
  Object.assign(otherReminder.draft, {
    title: "Check lenses",
    subject_id: optics.id,
    source_id: lens,
  });
  data.reminders.unshift(otherReminder);
  const archivedBytes = await fs.readFile(forcePath);
  const history = {
    schema_version: 2,
    cards: {
      [card.id]: {
        card_id: card.id,
        last_review: stamp,
        due: stamp + 86400,
        interval: 1,
        ease: 2.5,
        reviews: 1,
        lapses: 0,
      },
    },
    legacy_cards: {},
  };
  await fs.writeFile(study, JSON.stringify(data));
  await fs.writeFile(
    path.join(vault, "flashcards.json"),
    JSON.stringify(history),
  );
  await btn("Close note").click();
  await row("Fieldwork").click();
  await heading("Fieldwork");
  await page.screenshot({ path: path.join(out, "network-subjects.png") });
  d = await remove("Motion");
  for (const name of ["1 note", "1 flashcard", "1 quiz", "1 reminder"])
    await d.getByText(name, { exact: true }).click();
  for (const s of [
    force,
    "Impulse",
    "Momentum review",
    "Revisit momentum",
    "1 quiz attempt",
    "1 card schedule",
    "1 attachment",
  ])
    await expect(d).toContainText(s);
  await page.screenshot({ path: path.join(out, "archive-preview.png") });
  await btn("Cancel", d).click();
  assert(await fs.stat(forcePath));
  assert.deepEqual(await read(study), data);
  pass(
    "Populated preview identifies notes, flashcards, quizzes, attempts, schedules, reminders and shared attachment; Cancel preserves them",
  );
  await row("Motion").click();
  await heading("Motion");
  d = await remove("Motion");
  await btn("Archive subject", d).click();
  await expect(row("Motion")).toHaveCount(0);
  await heading("Fieldwork");
  assert(!(await fs.stat(forcePath).catch(() => null)));
  assert.deepEqual(await fs.readFile(shared), png);
  assert.equal((await read(study)).quizzes.length, 0);
  assert.deepEqual((await read(study)).reminders, [otherReminder]);
  assert.deepEqual((await read(path.join(vault, "flashcards.json"))).cards, {});
  await btn("All Notes", page.locator(".sidebar")).click();
  await expect(page.locator(".map-heading")).toContainText("1 note · 0 links");
  await page.getByLabel("Search notes", { exact: true }).fill("Force");
  await expect(page.locator(".sidebar .note-row")).toHaveCount(0);
  await page.getByLabel("Search notes", { exact: true }).fill("");
  pass(
    "Archiving removes only owned items from the map, search and study store; shared attachment remains live",
  );
  await quit(app);
  app = null;
  await open();
  await heading("Fieldwork");
  let manager = await openArchives();
  await expect(btn("Restore Motion", manager)).toBeVisible();
  await fs.writeFile(forcePath, "Different owner's file");
  await btn("Restore Motion", manager).click();
  await expect(manager.getByRole("alert")).toBeVisible();
  assert.equal(await fs.readFile(forcePath, "utf8"), "Different owner's file");
  await fs.unlink(forcePath);
  await btn("Restore Motion", manager).click();
  await expect(manager).toHaveCount(0);
  await heading("Motion");
  const restored = await read(meta);
  assert.equal(restored.neurons.find((n) => n.name === "Fieldwork").id, net.id);
  assert.deepEqual(
    restored.subjects.find((s) => s.name === "Motion"),
    motion,
  );
  assert(
    (await fs.readFile(forcePath, "utf8")).includes("Local conflict draft"),
  );
  assert.deepEqual(await fs.readFile(forcePath), archivedBytes);
  assert.deepEqual((await read(study)).quizzes, data.quizzes);
  assert.deepEqual((await read(study)).attempts, data.attempts);
  assert.deepEqual((await read(study)).reminders, data.reminders);
  assert.deepEqual(
    (await read(path.join(vault, "flashcards.json"))).cards,
    history.cards,
  );
  assert.deepEqual(await fs.readFile(shared), png);
  await btn("All Notes", page.locator(".sidebar")).click();
  await expect(page.locator(".map-heading")).toContainText("2 notes · 1 link");
  pass(
    "Archive persists across restart, refuses an occupied path, and restores original IDs, WikiLink, paths, bytes and study history",
  );
  await row("Optics").click();
  await heading("Optics");
  org = await read(meta);
  org.subjects.find((s) => s.id === optics.id).name = "Optics lab";
  await fs.writeFile(meta, JSON.stringify(org, null, 2));
  await expect(row("Optics lab")).toBeVisible();
  await row("Motion").click();
  await heading("Motion");
  await expect
    .poll(
      async () =>
        (await read(meta)).subjects.find((s) => s.id === optics.id).name,
    )
    .toBe("Optics lab");
  pass("External organization edits reconcile with subject navigation");
  await row("Optics lab").click();
  await heading("Optics lab");
  await browse("Lens");
  await append("[[Research/Refraction]]");
  await write();
  const unresolved = page.locator(".unresolved");
  await unresolved.locator("summary").click();
  await unresolved
    .getByRole("button", { name: /Research\/Refraction/ })
    .click();
  await btn("Create missing note", modal("Resolve WikiLink")).click();
  d = modal("New note");
  await expect(
    d.getByLabel("Note subject").locator("option:checked"),
  ).toHaveText("Optics lab");
  await btn("Create note", d).click();
  await expect(page.locator(".note-title h2")).toHaveAttribute(
    "title",
    "Refraction",
  );
  assert.equal(await file(), "Research/Refraction.md");
  await row("Optics lab").click();
  await heading("Optics lab");
  await page.locator(".network-browser summary").click();
  await expect(
    btn("Refraction", page.locator(".network-browser")),
  ).toBeVisible();
  await page.locator(".network-browser summary").click();
  await btn("All Notes", page.locator(".sidebar")).click();
  await expect(page.locator(".map-heading")).toContainText("3 notes · 2 links");
  pass(
    "Creating a missing WikiLink retains its written path, selected subject and graph connection",
  );
  await row("Optics lab").click();
  await heading("Optics lab");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("main")).toHaveAttribute("data-motion", "reduced");
  const opener = btn("Actions for Optics lab");
  await opener.focus();
  await page.keyboard.press("Enter");
  const deletion = page.getByRole("menuitem", { name: "Delete subject" });
  await deletion.focus();
  await page.keyboard.press("Enter");
  d = modal("Delete subject");
  await expect(d).toContainText("2 notes");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  await opener.press("Shift+Tab");
  await expect(row("Optics lab")).toBeFocused();
  pass(
    "Keyboard deletion preview and Escape restore focus with Reduced motion",
  );
  await row("Fieldwork").click();
  await heading("Fieldwork");
  await add("subject", "Temporary", "Fieldwork");
  await row("Optics lab").click();
  await heading("Optics lab");
  await expect
    .poll(async () => (await read(meta)).location.subject_id)
    .toBe(optics.id);
  const external = await read(meta);
  external.subjects = external.subjects.filter((s) => s.name !== "Temporary");
  await fs.writeFile(meta, JSON.stringify(external, null, 2));
  const clicked = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".subject-row .row-name")],
      seen = [];
    for (const title of ["General", "Motion", "Temporary"]) {
      const b = rows.find((el) => el.title === title);
      if (b) {
        b.click();
        seen.push(title);
      }
    }
    return seen;
  });
  assert.deepEqual(
    clicked,
    ["General", "Motion", "Temporary"],
    "The stale final target was still on screen",
  );
  await heading("Motion");
  await expect(row("Temporary")).toHaveCount(0);
  await expect
    .poll(async () => (await read(meta)).location.subject_id)
    .toBe(motion.id);
  pass(
    "Rapid clicks during external subject removal settle on the most recent surviving subject",
  );
  const beforeFallback = await read(meta);
  const fallback = beforeFallback.subjects.find(
    (s) => s.id === beforeFallback.fallback_subject,
  );
  d = await remove(fallback.name);
  await btn("Delete subject", d).click();
  await expect(row(fallback.name)).toHaveCount(0);
  await heading("Motion");
  const during = await read(meta),
    replacement = during.subjects.find((s) => s.id === during.fallback_subject);
  assert(replacement && replacement.id !== fallback.id);
  assert.equal(during.location.subject_id, motion.id);
  await row(replacement.name).click();
  await heading(replacement.name);
  await btn("New note", page.locator(".graph-heading")).click();
  d = modal("New note");
  await expect(d.getByLabel("Note subject")).toHaveValue(replacement.id);
  await btn("Cancel", d).click();
  await btn("Undo").click();
  await heading(fallback.name);
  const afterFallback = await read(meta);
  assert.equal(afterFallback.fallback_subject, fallback.id);
  assert.deepEqual(
    afterFallback.subjects.find((s) => s.id === fallback.id),
    fallback,
  );
  assert(!afterFallback.subjects.some((s) => s.id === replacement.id));
  pass(
    "Deleting the fallback preserves the active subject, supplies a valid New note destination, and restores its original ID on Undo",
  );
} catch (e) {
  if (page) {
    console.log(
      "Visible state:",
      (
        await page
          .locator("main")
          .innerText()
          .catch(() => "")
      ).slice(-3000),
    );
    await page
      .screenshot({ path: path.join(out, "last-test-screen.png") })
      .catch(() => {});
  }
  throw e;
} finally {
  if (app) await quit(app);
  await fs.writeFile(
    path.join(out, "hierarchy-desktop.json"),
    JSON.stringify({ trace, vault, exe }, null, 2),
  );
}
