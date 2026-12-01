import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { expect } from "@playwright/test";
import { launchDesktop, quit, startDesktop } from "./windows-isolated-app.mjs";

const [exe, root, mode, version] = process.argv.slice(2);
assert(process.platform === "win32" && exe && root && version);
assert(["welcome", "seed", "restored"].includes(mode));
const profile = path.join(root, "User");
const config = path.join(profile, "AppData", "Roaming", "com.synapse.study");
const vault = path.join(root, "Release sample");
const note = path.join(vault, "Continuity.md");
const body = "# Continuity\r\n\r\nAn unchanged upgrade fixture.\r\n";
await fs.mkdir(config, { recursive: true });

if (mode === "seed") {
  await fs.mkdir(vault);
  await fs.writeFile(note, body);
  await fs.writeFile(
    path.join(config, "last-vault.json"),
    JSON.stringify(vault),
  );
}
const app =
  mode === "welcome"
    ? await startDesktop(exe, profile)
    : await launchDesktop(exe, profile, vault);
const page = app.page;
async function checkMark(container, grid, width) {
  const mark = page.locator(container + " .brand-mark");
  await expect(mark).toBeVisible();
  await expect(mark.locator("use")).toHaveAttribute(
    "href",
    new RegExp("#switchback-" + grid + "$"),
  );
  await expect
    .poll(() => mark.evaluate((el) => el.getBBox().width))
    .toBeGreaterThan(7);
  assert.equal(
    await mark.evaluate((el) => el.getBoundingClientRect().width),
    width,
  );
}
try {
  const installedVersion = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("plugin:app|version"),
  );
  assert.equal(installedVersion, version);
  if (mode === "welcome") {
    await expect(
      page.getByRole("button", { name: "Open notes folder", exact: true }),
    ).toBeVisible();
    await checkMark(".welcome", 33, 48);
  } else if (mode === "seed") {
    await page
      .getByRole("button", { name: "Preferences", exact: true })
      .click();
    await page
      .getByLabel("Animations", { exact: true })
      .selectOption("reduced");
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem("synapse.preferences.v1"))?.motion,
        ),
      )
      .toBe("reduced");
  } else {
    assert.equal(await fs.readFile(note, "utf8"), body);
    await checkMark(".sidebar", 24, 24);
    await page
      .getByRole("button", { name: "Collapse sidebar", exact: true })
      .click();
    await checkMark(".sidebar", 24, 24);
    await page
      .getByRole("button", { name: "Expand sidebar", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Preferences", exact: true })
      .click();
    await expect(page.getByLabel("Animations", { exact: true })).toHaveValue(
      "reduced",
    );
  }
  console.log(`Installed Synapse ${version}: ${mode} passed.`);
} finally {
  await quit(app);
}
