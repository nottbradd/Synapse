import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startDesktop, quit } from "./windows-isolated-app.mjs";
import { expect } from "@playwright/test";
// Packaged Windows measurement. Supply the disposable 4,096-note Physics/Methods fixture.
const [exe, stage, fixture, output] = process.argv.slice(2);
if (
  process.platform !== "win32" ||
  !exe ||
  !["before", "after"].includes(stage) ||
  !fixture ||
  !output
)
  throw Error(
    "Pass synapse.exe, before or after, fixture folder and evidence directory",
  );
await fs.mkdir(output, { recursive: true });
const root = await fs.mkdtemp(
  path.join(os.tmpdir(), "Synapse-QA112-" + stage + "-"),
);
const out = path.resolve(output, stage + ".json");
const rows = [];
const save = () =>
  fs.writeFile(out, JSON.stringify({ root, stage, rows }, null, 2));
for (let i = 0; i < 3; i++) {
  const profile = path.join(root, "Profile"),
    vault = path.join(root, "Dense " + (i + 1)),
    small = path.join(root, "Empty"),
    config = path.join(profile, "AppData/Roaming/com.synapse.study");
  await fs.mkdir(config, { recursive: true });
  await fs.mkdir(small, { recursive: true });
  for (const s of ["Physics", "Methods"])
    await fs.cp(path.join(fixture, s), path.join(vault, s), {
      recursive: true,
    });
  await fs.writeFile(
    path.join(config, "last-vault.json"),
    JSON.stringify(small),
  );
  let app = await startDesktop(exe, profile);
  try {
    const p = app.page;
    await expect(p.locator(".vault-heading strong")).toHaveText("Empty", {
      timeout: 60000,
    });
    await p.evaluate(() =>
      localStorage.setItem(
        "synapse.preferences.v1",
        JSON.stringify({
          schema_version: 1,
          sound: false,
          volume: 0.7,
          motion: "reduced",
          startupAnimation: true,
          returnAnimation: true,
        }),
      ),
    );
    await p.reload();
    await expect(p.locator(".vault-heading strong")).toHaveText("Empty", {
      timeout: 60000,
    });
    const row = { run: i + 1 };
    rows.push(row);
    await save();
    await p.evaluate(
      ({ vault, name }) => {
        const fn = window.fetch.bind(window),
          q = (window.qa = {});
        window.fetch = async (url, options) => {
          const cmd = decodeURIComponent(
            new URL(url, location.href).pathname.slice(1),
          );
          if (cmd === "plugin:dialog|open") {
            q.begin = performance.now();
            requestAnimationFrame(function monitor() {
              const pending = document.querySelector(".vault-opening");
              if (pending && !q.pending)
                q.pending = performance.now() - q.begin;
              if (
                document.querySelector(".vault-heading strong")?.textContent ===
                name
              ) {
                q.heading = performance.now() - q.begin;
                requestAnimationFrame(
                  () => (q.painted = performance.now() - q.begin),
                );
              } else requestAnimationFrame(monitor);
            });
            return new Response(JSON.stringify(vault), {
              headers: {
                "Tauri-Response": "ok",
                "Content-Type": "application/json",
              },
            });
          }
          if (cmd === "open_vault") {
            q.invoke = performance.now() - q.begin;
            const r = await fn(url, options);
            const json = r.json.bind(r);
            r.json = async () => {
              const s = await json();
              q.response = performance.now() - q.begin;
              q.notes = s.notes.length;
              q.edges = s.edges.length;
              return s;
            };
            return r;
          }
          return fn(url, options);
        };
      },
      { vault, name: path.basename(vault) },
    );
    await p
      .getByRole("button", { name: "Open notes folder", exact: true })
      .click();
    await p.waitForFunction(() => window.qa?.painted, {}, { timeout: 120000 });
    row.fresh = await p.evaluate(() => window.qa);
    await save();
  } finally {
    await quit(app);
  }
  app = await startDesktop(exe, profile);
  try {
    const p = app.page;
    await expect(p.locator(".vault-heading strong")).toHaveText(
      path.basename(vault),
      { timeout: 120000 },
    );
    await p.waitForFunction(
      () =>
        performance.getEntriesByName("synapse.workspace:interactive-frame")
          .length > 0,
      {},
      { timeout: 30000 },
    );
    const row = rows.at(-1);
    row.restore = await p.evaluate(() => ({
      origin: performance.timeOrigin,
      marks: Object.fromEntries(
        performance
          .getEntriesByType("mark")
          .filter((x) => x.name.startsWith("synapse.workspace:"))
          .map((x) => [x.name.split(":")[1], x.startTime]),
      ),
    }));
    row.restore.launch = app.launchedAt;
    await save();
    if (i === 1) {
      row.switches = [];
      const names = await p.locator(".subject-row .row-name").allTextContents();
      const pair = [
        names.find((n) => n.includes("Physics")),
        names.find((n) => n.includes("Method")),
      ];
      console.log("subjects", names);
      for (let j = 0; j < 5; j++) {
        const n = pair[j % 2];
        const button = p
          .locator(".subject-row .row-name")
          .filter({ hasText: n });
        await button.scrollIntoViewIfNeeded();
        await p.evaluate((n) => {
          window.switchResult = null;
          const el = [
            ...document.querySelectorAll(".subject-row .row-name"),
          ].find((e) => e.title === n);
          el.addEventListener(
            "pointerdown",
            () => {
              const start = performance.now();
              let prior = start,
                heading = null,
                maxGap = 0;
              function tick() {
                const now = performance.now();
                maxGap = Math.max(maxGap, now - prior);
                prior = now;
                const h = document.querySelector(".graph-heading h1");
                if (
                  heading === null &&
                  h &&
                  (h.textContent === n || h.title === n)
                )
                  heading = now - start;
                if (heading !== null && now - start > 650) {
                  window.switchResult = { heading, maxGap };
                  return;
                }
                requestAnimationFrame(tick);
              }
              requestAnimationFrame(tick);
            },
            { once: true, capture: true },
          );
        }, n);
        await button.click();
        await p.waitForFunction(
          () => window.switchResult,
          {},
          { timeout: 15000 },
        );
        row.switches.push({
          n,
          ...(await p.evaluate(() => window.switchResult)),
        });
        await save();
      }
      if (stage !== "before") {
        await p
          .locator(".map-status")
          .waitFor({ state: "hidden", timeout: 60000 });
        await expect(p.locator(".all-notes-canvas")).toBeVisible();
        await expect(p.locator(".map-heading")).toContainText("2,048 notes");
        await p.screenshot({
          path: path.join(path.dirname(out), "dense-subject.png"),
        });
        await p.getByRole("button", { name: "Jump to note" }).click();
        await p
          .getByRole("combobox", { name: "Find a note or hub" })
          .fill("Physics topic 2047");
        await p.getByRole("option").first().click();
        await expect(p.locator(".note-title h2")).toHaveAttribute(
          "title",
          "Physics topic 2047",
        );
        await p
          .getByRole("button", {
            name: "Back to previous network",
            exact: true,
          })
          .click();
        await expect(p.locator(".map-heading h1")).toHaveText("Physics");
        await expect(p.locator(".map-status")).toHaveCount(0);
        await p
          .locator(".sidebar")
          .getByRole("button", { name: "New subject", exact: true })
          .click();
        const dialog = p.getByRole("dialog", { name: "New subject" });
        await dialog
          .getByLabel("Name", { exact: true })
          .fill("After both large subjects");
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const selected = p.locator(".sidebar .subject-row.selected");
        await expect(selected).toContainText("After both large subjects");
        const shown = await selected.evaluate((el) => {
          const r = el.getBoundingClientRect(),
            h = el.closest("nav").getBoundingClientRect();
          return r.top >= h.top - 1 && r.bottom <= h.bottom + 1;
        });
        if (!shown) throw Error("Created subject header is clipped");
        row.denseChecks = [
          "2048 scoped points and internal links",
          "Jump to a tail note and Back",
          "New subject reachable; created subject visible in sidebar",
        ];
        await save();
      }
    }
    console.log(stage, i + 1, row.fresh.painted, row.restore.marks);
  } finally {
    await quit(app);
  }
}
