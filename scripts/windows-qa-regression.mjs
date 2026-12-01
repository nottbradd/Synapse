// Exercise the packaged WebView and filesystem in a new, disposable app profile.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { launchDesktop, quit } from "./windows-isolated-app.mjs";
const [exe, evidence, mode = "fixed"] = process.argv.slice(2);
assert(process.platform === "win32" && exe && evidence);
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "Synapse-regression-"));
const vault = path.join(temp, "Writing"),
  empty = path.join(temp, "Empty"),
  profile = path.join(temp, "User");
const config = path.join(profile, "AppData/Roaming/com.synapse.study");
await Promise.all(
  [vault, empty, config, evidence].map((p) => fs.mkdir(p, { recursive: true })),
);
await fs.writeFile(path.join(config, "last-vault.json"), JSON.stringify(vault));
const files = {
  "LF.md": "# LF\n\nFirst line\n",
  "CRLF.md": "# CRLF\r\n\r\nFirst line\r\n",
  "Mixed.md": "# Mixed\r\n\nFirst line\r\n",
  "Cards.md":
    "# Cards\n\nFirst question :: First answer\n\nSecond question :: Second answer\n\nThird question :: Third answer\n\nFourth question :: Fourth answer\n",
};
for (const [name, body] of Object.entries(files))
  await fs.writeFile(path.join(vault, name), body);
const results = { temp, mode, checks: [] };
const saveReport = () =>
  fs.writeFile(
    path.join(evidence, "windows-" + mode + ".json"),
    JSON.stringify(results, null, 2),
  );
let app = await launchDesktop(exe, profile, vault);
let p = app.page;
const b = (name) => p.getByRole("button", { name, exact: true }),
  ed = p.getByLabel("Markdown editor", { exact: true });
async function record(name) {
  results.checks.push(name);
  await saveReport();
}
try {
  for (const [name, body] of Object.entries(files).slice(0, 3)) {
    await p
      .locator(".sidebar .note-row")
      .getByText(name.slice(0, -3), { exact: true })
      .click();
    await b("Edit").click();
    await expect(ed).toBeVisible();
    const file = path.join(vault, name);
    const stamp = (await fs.stat(file, { bigint: true })).mtimeNs;
    await ed.press("Control+s");
    await p.waitForTimeout(350);
    assert.equal(await fs.readFile(file, "utf8"), body);
    assert.equal((await fs.stat(file, { bigint: true })).mtimeNs, stamp);
    await ed.press("Control+End");
    await p.keyboard.insertText("genuine local draft");
    await b("Close note").click();
    await expect(b("Discard edits")).toBeVisible();
    await p.keyboard.press("Escape");
    await expect(ed).toContainText("genuine local draft");
    const external = body + "External end\r\n";
    await fs.writeFile(file, external);
    await expect(b("Use disk version")).toBeVisible({ timeout: 12000 });
    await expect(ed).toContainText("genuine local draft");
    const changed = (await fs.stat(file, { bigint: true })).mtimeNs;
    await b("Use disk version").click();
    await expect(ed).toContainText("External end");
    await b("Close note").click();
    if (mode === "before") {
      await expect(b("Discard edits")).toBeVisible();
      await record(
        "LF draft + external CRLF reproduced false guard after accepting disk",
      );
      break;
    }
    await expect(p.locator(".overlay")).toHaveCount(0);
    await expect(b("Close note")).toBeHidden();
    assert.equal(await fs.readFile(file, "utf8"), external);
    assert.equal((await fs.stat(file, { bigint: true })).mtimeNs, changed);
    await record(
      name +
        " open, no-op save, protected draft, conflict, accept disk, clean navigation and exact bytes",
    );
  }
  if (mode !== "before") {
    await p
      .locator(".sidebar .note-row")
      .getByText("LF", { exact: true })
      .click();
    await b("Edit").click();
    await ed.press("Control+End");
    await p.keyboard.insertText("protected retry");
    const conflictedFile = path.join(vault, "LF.md");
    const previous = await fs.readFile(conflictedFile, "utf8");
    const competing = previous + "concurrent writer\r\n";
    await fs.writeFile(conflictedFile, competing);
    await b("Save").click();
    await expect(b("Keep my edits")).toBeVisible();
    await expect(ed).toContainText("protected retry");
    assert.equal(await fs.readFile(conflictedFile, "utf8"), competing);
    await b("Keep my edits").click();
    await b("Save").click();
    // Save also disables while a write is pending. Wait for the disk receipt.
    await expect(p.locator(".editor-status")).toContainText("All changes saved");
    await expect(b("Save")).toBeDisabled();
    assert.equal(
      await fs.readFile(conflictedFile, "utf8"),
      previous + "protected retry",
    );
    await b("Close note").click();
    await record(
      "Stale revision refused the write and retained the draft; explicit retry preserved existing mixed line endings",
    );
    const review = p.locator(".review-entry");
    for (const [i, key] of ["1", "2", "3", "4"].entries()) {
      await review.click();
      const reveal = p.getByRole("button", { name: /Reveal answer/ });
      await expect(reveal).toBeFocused();
      if (i % 2 === 0) await p.keyboard.press("Space");
      else
        await reveal.evaluate((el) =>
          el.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: " ",
              code: "",
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      await expect(p.locator(".answer")).toBeVisible();
      await expect(p.locator(".ratings button").first()).toBeEnabled();
      if (i === 0) {
        // Press Escape on the first DOM update that reports the saved rating.
        await p.locator(".review-meta").evaluate((meta) => {
          const observer = new MutationObserver(() => {
            if (!meta.textContent.includes("1 reviewed")) return;
            observer.disconnect();
            document.activeElement.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "Escape",
                code: "Escape",
                bubbles: true,
                cancelable: true,
              }),
            );
          });
          observer.observe(meta, {
            subtree: true,
            childList: true,
            characterData: true,
          });
        });
      }
      await p.keyboard.press(key);
      if (i > 0) {
        await expect(p.locator(".review-meta")).toContainText("1 reviewed");
        await p.keyboard.press("Escape");
      }
      await expect(
        p.getByRole("dialog", { name: "Flashcard revision" }),
      ).toBeHidden();
      await expect(review).toBeFocused();
    }
    await record(
      "Review initial focus, physical and empty-code Space, all four rating shortcuts, Escape and opener focus",
    );
    await expect(p.locator(".editor-shell")).toBeHidden();
    await p.locator(".sidebar .subject-row .row-name").first().click();
    await p.locator(".scope-create").click();
    await p
      .getByPlaceholder("Motion/Conservation of momentum")
      .fill("Caret check");
    await b("Create note").click();
    await expect(ed).toBeFocused();
    await p.keyboard.insertText("typed without refocusing");
    await b("Save").click();
    await expect(p.locator(".editor-status")).toContainText("All changes saved");
    await expect(b("Save")).toBeDisabled();
    await record(
      "New note opens in edit mode; immediate typing saves through the visible controls",
    );
    await b("Close note").click();
    await p.evaluate(() => {
      const f = window.fetch.bind(window);
      window.fetch = (url, opt) =>
        decodeURIComponent(new URL(url, location.href).pathname).endsWith(
          "plugin:dialog|open",
        )
          ? Promise.resolve(
              new Response(JSON.stringify(window.qaChosenFolder), {
                headers: {
                  "Tauri-Response": "ok",
                  "Content-Type": "application/json",
                },
              }),
            )
          : f(url, opt);
    });
    await fs.writeFile(
      path.join(vault, "Malformed sample.md"),
      "---\nunclosed frontmatter",
    );
    await expect(p.locator(".notification")).toContainText(
      "Malformed sample.md",
      { timeout: 12000 },
    );
    const missing = path.join(temp, "Recoverable missing");
    await p.evaluate((path) => (window.qaChosenFolder = path), missing);
    await b("Open notes folder").click();
    const opening = p.locator(".vault-opening");
    await expect(opening).toContainText("Couldn’t open folder");
    await expect(p.locator(".notification")).toHaveCount(0);
    await b("Return to workspace").click();
    await expect(p.locator(".vault-heading strong")).toHaveText("Writing");
    await b("Open notes folder").click();
    await expect(b("Retry")).toBeVisible();
    await fs.mkdir(missing);
    await b("Retry").click();
    await expect(p.locator(".vault-heading strong")).toHaveText(
      "Recoverable missing",
    );
    await expect(p.locator(".graph-heading h1")).toHaveText("Networks");
    await expect(p.locator(".scope-create")).toHaveText("New network");
    await expect(p.locator(".notification")).toHaveCount(0);
    await record(
      "Failed open returned to the prior workspace, retained the chosen path for retry, and opened an empty folder",
    );
    await p.evaluate((path) => (window.qaChosenFolder = path), vault);
    await b("Open notes folder").click();
    await expect(p.locator(".vault-heading strong")).toHaveText("Writing");
    const zoom = await p.evaluate(() => window.devicePixelRatio);
    // Prefer the window zoom accelerator. When WebView2 handles it outside
    // the page, relaunch this same profile at 200% per-process device scale.
    for (
      let i = 0;
      i < 5 && (await p.evaluate(() => devicePixelRatio)) < zoom * 1.98;
      i++
    ) {
      await p.keyboard.press("Control+=");
      await p.waitForTimeout(110);
    }
    if ((await p.evaluate(() => devicePixelRatio)) < zoom * 1.98) {
      await quit(app);
      app = await launchDesktop(exe, profile, vault, {
        deviceScaleFactor: zoom * 2,
      });
      p = app.page;
      results.enlargement = "WebView2 device scale";
    } else {
      results.enlargement = "WebView2 keyboard zoom";
    }
    await expect
      .poll(() => p.evaluate(() => window.devicePixelRatio), { timeout: 10000 })
      .toBeCloseTo(zoom * 2, 1);
    await p.keyboard.press("Tab");
    assert(await p.evaluate(() => document.activeElement !== document.body));
    const allNotes = b("All Notes");
    await allNotes.focus();
    await p.keyboard.press("Enter");
    await expect(p.locator(".map-heading h1")).toHaveText("All Notes");
    await expect(p.locator(".map-status")).toHaveCount(0);
    const sidebar = b("Collapse sidebar");
    if (await sidebar.isVisible()) {
      await sidebar.focus();
      await p.keyboard.press("Enter");
    }
    const jump = b("Jump to note");
    await jump.focus();
    await p.keyboard.press("Enter");
    await expect(p.getByRole("combobox")).toBeFocused();
    await p.keyboard.press("Escape");
    await expect(jump).toBeFocused();
    const status = await p.evaluate(() => ({
      w: innerWidth,
      h: innerHeight,
      overflow: document.documentElement.scrollWidth > innerWidth,
      dpr: devicePixelRatio,
      graphControlsVisible: [...document.querySelectorAll(".graph-controls button")]
        .filter((button) => button.offsetWidth > 0)
        .every((button) => {
          const r = button.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1;
        }),
    }));
    assert(status.graphControlsVisible);
    assert.equal(status.overflow, false);
    await p.screenshot({
      path: path.join(evidence, "windows-200-percent.png"),
    });
    results.scaling = status;
    await record(
      "200% packaged WebView, All Notes, keyboard Jump to note, Escape focus return and in-bounds controls",
    );
  }
} catch (e) {
  results.error = String(e);
  await p
    .screenshot({
      path: path.join(evidence, "regression-" + mode + "-failure.png"),
    })
    .catch(() => {});
  throw e;
} finally {
  await saveReport();
  await quit(app);
}
