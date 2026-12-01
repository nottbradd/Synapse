import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { launchDesktop, quit } from "./windows-isolated-app.mjs";
// Pass an existing 4,096-note Network Lab fixture. Only its Markdown is copied.
const [exe, largeFixture, output, stage = "timings"] = process.argv.slice(2);
assert(
  process.platform === "win32" && exe && largeFixture && output,
  "Pass the packaged synapse.exe, Network Lab fixture, and evidence directory",
);
assert(/^[A-Za-z0-9_-]+$/.test(stage), "Invalid timing run name");
await fs.mkdir(output, { recursive: true });
const results = {
  stage,
  clock:
    "Pointer down to usable scoped frame. A separate file-change listener verified the new Markdown bytes after publication.",
  vaults: [],
};
const epoch = () => performance.timeOrigin + performance.now();
for (const size of [12, 4096]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "synapse-benchmark-"));
  const profile = path.join(root, "User"),
    config = path.join(profile, "AppData", "Roaming", "com.synapse.study");
  await fs.mkdir(config, { recursive: true });
  const vault = path.join(root, "Bench " + size),
    net = randomUUID(),
    ids = [randomUUID(), randomUUID()];
  const org = {
    schema_version: 1,
    neurons: [{ id: net, name: "Studio", path: "Studio" }],
    subjects: ids.map((id, i) => ({
      id,
      neuron_id: net,
      name: ["North", "South"][i],
      color: "#64748b",
      preset: "general",
      root: null,
      legacy: true,
      card_keys: {},
      external_links: {},
    })),
    fallback_subject: ids[0],
    location: { neuron_id: net, subject_id: ids[0] },
    legacy_notes: {},
  };
  const files = [];
  if (size === 4096) {
    const source = largeFixture;
    for (const rel of (await fs.readdir(source, { recursive: true }))
      .filter(
        (x) => x.toLowerCase().endsWith(".md") && !x.startsWith(".synapse"),
      )
      .sort()) {
      const to = path.join(vault, rel);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(path.join(source, rel), to);
      files.push(rel.replaceAll("\\", "/"));
    }
  } else {
    await fs.mkdir(vault, { recursive: true });
    for (let i = 0; i < size; i++) {
      const rel = "Entry " + String(i).padStart(3, "0") + ".md";
      files.push(rel);
      await fs.writeFile(
        path.join(vault, rel),
        "# Entry " + String(i).padStart(3, "0") + "\n\nStudy :: A sample\n",
      );
    }
  }
  assert.equal(files.length, size);
  files.forEach((f, i) => (org.legacy_notes[f] = ids[i % 2]));
  await fs.mkdir(path.join(vault, ".synapse"), { recursive: true });
  await fs.writeFile(
    path.join(vault, ".synapse", "organization.json"),
    JSON.stringify(org, null, 2),
  );
  await fs.writeFile(
    path.join(config, "last-vault.json"),
    JSON.stringify(vault),
  );
  const w = await launchDesktop(exe, profile, vault),
    { page } = w;
  try {
    await expect(page.locator(".vault-heading strong")).toHaveText(
      "Bench " + size,
      { timeout: 120000 },
    );
    const row = (n) =>
      page
        .locator(".sidebar .row-name")
        .filter({ hasText: new RegExp("^" + n + "$") });
    const res = { notes: size, perSubject: size / 2, switches: [], saves: [] };
    await page.evaluate(() => {
      window.benchFrame = (target) =>
        new Promise((resolve) => {
          let t;
          const down = () => {
            t = performance.now();
            requestAnimationFrame(paint);
          };
          function paint() {
            const h = document.querySelector(".graph-heading h1");
            if (
              h?.title === target &&
              document.querySelector(
                ".graph-surface canvas, .all-notes-canvas",
              ) &&
              !document.querySelector(".map-status") &&
              document.querySelector(
                ".graph-controls summary, .map-picker button",
              )
            ) {
              requestAnimationFrame(() => resolve(performance.now() - t));
            } else requestAnimationFrame(paint);
          }
          document.addEventListener("pointerdown", down, {
            once: true,
            capture: true,
          });
        });
    });
    for (const name of ["South", "North", "South", "North", "South", "North"]) {
      await page.evaluate((n) => {
        window.scopeMeasured = window.benchFrame(n);
      }, name);
      await row(name).click();
      await expect(page.locator(".graph-heading h1")).toHaveAttribute(
        "title",
        name,
        { timeout: 90000 },
      );
      res.switches.push(await page.evaluate(() => window.scopeMeasured));
      await sleep(180);
    }
    console.log(size, "switches", res.switches);
    const browser = page.locator(".network-browser");
    const dense = await page.locator(".all-notes-canvas").isVisible();
    if (dense) await page.getByRole("button", { name: "Jump to note" }).click();
    else await browser.locator("summary").click();
    const first = dense
      ? page.getByRole("option").first()
      : browser.getByRole("button").first();
    const label = dense
      ? await first
          .locator("span")
          .first()
          .evaluate((el) => el.firstChild.textContent)
      : await first.innerText();
    await first.click();
    await expect(page.locator(".note-title h2")).toHaveAttribute(
      "title",
      label,
    );
    const id = await page
      .locator(".editor-header span[title]")
      .first()
      .getAttribute("title");
    assert(id && files.includes(id));
    console.log(size, "editing", id);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const ed = page.getByLabel("Markdown editor", { exact: true }),
      save = page.getByRole("button", { name: "Save", exact: true });
    await sleep(750);
    for (let i = 0; i < 3; i++) {
      const marker = "QA" + randomUUID().replaceAll("-", "");
      await ed.press("Control+End");
      await ed.press("Enter");
      await page.keyboard.insertText(marker);
      await expect(ed).toContainText(marker);
      await expect(save).toBeEnabled();
      await save.evaluate((el) => {
        window.benchSave = {};
        el.addEventListener(
          "pointerdown",
          () => {
            const z = window.benchSave;
            z.start = performance.timeOrigin + performance.now();
            const poll = () => {
              const status =
                document.querySelector(".editor-footer")?.innerText ||
                document.querySelector(".editor-shell footer")?.innerText ||
                "";
              if (el.disabled && status.includes("All changes saved"))
                z.ack = performance.timeOrigin + performance.now();
              else requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          },
          { capture: true, once: true },
        );
      });
      const noteFile = path.join(vault, id);
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 60000);
      const events = fs.watch(path.dirname(noteFile), { signal: stop.signal });
      const disk = (async () => {
        try {
          for await (const event of events) {
            if (
              event.filename &&
              event.filename.toLowerCase() !==
                path.basename(noteFile).toLowerCase()
            )
              continue;
            const content = await fs.readFile(noteFile, "utf8").catch(() => "");
            if (content.includes(marker)) return epoch();
          }
        } catch (e) {
          if (e.name !== "AbortError") throw e;
        }
        throw Error(
          "Disk observation timed out for " +
            id +
            "; " +
            (await page.locator(".notification").allTextContents()),
        );
      })();
      let onDisk;
      try {
        [onDisk] = await Promise.all([disk, save.click({ timeout: 30000 })]);
      } finally {
        clearTimeout(timer);
        stop.abort();
      }
      await page.waitForFunction(() => window.benchSave.ack, undefined, {
        timeout: 95000,
      });
      const t = await page.evaluate(() => window.benchSave);
      res.saves.push({
        diskMs: Math.max(0, onDisk - t.start),
        ackMs: t.ack - t.start,
      });
      await sleep(300);
    }
    // Validate the fixture after the timed actions so a verification scan cannot affect the timings.
    const count = await page.evaluate(async () => {
      const s = await window.__TAURI_INTERNALS__.invoke("refresh_vault", {
        vaultRoot: document.querySelector(".vault-heading strong").title,
      });
      return { notes: s.notes.length, edges: s.edges.length };
    });
    assert.equal(count.notes, size);
    res.links = count.edges;
    results.vaults.push(res);
    await fs.writeFile(
      path.join(output, stage + ".json"),
      JSON.stringify(results, null, 2),
    );
    console.log(size, res.switches, res.saves);
  } finally {
    await quit(w);
  }
}
