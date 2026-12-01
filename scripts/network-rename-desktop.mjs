// Exercise the installed sidebar controls with a fresh profile and a disposable vault.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { launchDesktop, quit } from "./windows-isolated-app.mjs";
import { expect } from "@playwright/test";

const [executable, evidence] = process.argv.slice(2);
assert(
  process.platform === "win32" && executable,
  "Pass the packaged Windows synapse.exe",
);
const root = await fs.mkdtemp(path.join(os.tmpdir(), "synapse-rename-"));
const profile = path.join(root, "User");
const roaming = path.join(profile, "AppData", "Roaming");
const local = path.join(profile, "AppData", "Local");
const config = path.join(roaming, "com.synapse.study");
const vault = path.join(root, "Field notes");
const metadata = path.join(vault, ".synapse", "organization.json");
const output = evidence ? path.resolve(evidence) : path.join(root, "evidence");
const trace = [];
await fs.mkdir(config, { recursive: true });
await fs.mkdir(path.join(local, "Temp"), { recursive: true });
await fs.mkdir(output, { recursive: true });
await fs.cp("fixtures/demo-vault", vault, { recursive: true });
await fs.writeFile(path.join(config, "last-vault.json"), JSON.stringify(vault));

const launch = () => launchDesktop(executable, profile, vault);
let session = await launch();
try {
  const page = session.page;
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = () =>
    page.getByRole("dialog", { name: "Rename network", exact: true });
  const field = () => dialog().getByLabel("Name", { exact: true });
  const opener = (name) => button("Actions for " + name);
  const heading = (name) =>
    page.getByRole("heading", { name, exact: true, level: 1 });
  const readOrg = async () => JSON.parse(await fs.readFile(metadata, "utf8"));
  const snapshot = async () =>
    page.evaluate(async () =>
      window.__TAURI_INTERNALS__.invoke("refresh_vault", {
        vaultRoot: document.querySelector(".vault-heading strong").title,
      }),
    );
  const initial = await readOrg();
  const network = initial.neurons[0];
  assert.equal(network.name, "My Network");
  async function rename(name, keyboard = false) {
    if (keyboard) {
      await button(name).focus();
      await page.keyboard.press("Tab");
      await expect(opener(name)).toBeFocused();
      await page.keyboard.press("Enter");
      const item = page.getByRole("menuitem", {
        name: "Rename network",
        exact: true,
      });
      await expect(item).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Enter");
    } else {
      await opener(name).click();
      await page
        .getByRole("menuitem", { name: "Rename network", exact: true })
        .click();
    }
    await expect(field()).toBeFocused();
    await expect(field()).toHaveValue(name);
  }
  async function submit(name, id, method, expectedError) {
    const reply = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/organize" &&
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.action?.kind === "rename",
    );
    if (method === "Enter") await field().press("Enter");
    else
      await dialog().getByRole("button", { name: "Save", exact: true }).click();
    const response = await reply;
    const body = await response.json();
    if (expectedError) {
      assert.equal(body.code, expectedError);
      await expect(field()).toHaveValue(name);
      await expect(dialog().getByRole("alert")).toBeVisible();
      await expect(field()).toBeFocused();
    } else {
      assert.equal(response.headers()["tauri-response"], "ok");
      assert.equal(
        body.organization.neurons.find((n) => n.id === id).name,
        name,
      );
      await expect(dialog()).toHaveCount(0);
      await expect(button(name)).toBeVisible();
      await expect(heading(name)).toBeVisible();
      await expect(opener(name)).toBeFocused();
      assert.equal(
        (await readOrg()).neurons.find((n) => n.id === id).name,
        name,
      );
    }
    trace.push({
      name,
      id,
      method,
      result: expectedError ?? "saved",
      backend: expectedError
        ? body.message
        : body.organization.neurons.find((n) => n.id === id).name,
    });
  }
  await button("New network").click();
  const create = page.getByRole("dialog", { name: "New network" });
  await create.getByLabel("Name", { exact: true }).fill("Studio");
  await create.getByRole("button", { name: "Save", exact: true }).click();
  await expect(heading("Studio")).toBeVisible();
  const custom = (await readOrg()).neurons.find((n) => n.name === "Studio");
  await button(network.name).click();
  await expect(heading(network.name)).toBeVisible();
  await page.locator(".review-entry").click();
  await page.getByRole("button", { name: /Reveal answer/ }).click();
  await page.getByRole("button", { name: /Good 3/ }).click();
  await expect
    .poll(async () => Object.keys((await snapshot()).history.cards).length)
    .toBeGreaterThan(0);
  await page.getByLabel("Close review", { exact: true }).click();
  const before = await snapshot();
  await rename(network.name, true);
  await field().fill("Canceled name");
  await field().press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(opener(network.name)).toBeFocused();
  await rename(network.name);
  await field().fill("  ");
  await field().press("Enter");
  await expect(dialog().getByRole("alert")).toHaveText("Enter a name.");
  await field().fill("sTuDiO");
  await submit("sTuDiO", network.id, "Save", "name");
  await field().fill("Natural sciences");
  await page.screenshot({ path: path.join(output, "rename-dialog.png") });
  await submit("Natural sciences", network.id, "Save");
  await rename("Natural sciences", true);
  await field().fill("Natural Sciences");
  await submit("Natural Sciences", network.id, "Enter");
  await page.screenshot({ path: path.join(output, "rename-saved.png") });
  await button("Studio").click();
  await expect(heading("Studio")).toBeVisible();
  await rename("Studio");
  await field().fill("Field studies");
  execFileSync("attrib", ["+R", metadata], { windowsHide: true });
  try {
    await submit("Field studies", custom.id, "Save", "io");
    await expect(dialog().getByRole("alert")).toContainText("save again");
    assert.equal(
      (await readOrg()).neurons.find((n) => n.id === custom.id).name,
      "Studio",
    );
    await page.screenshot({
      path: path.join(output, "rename-write-error.png"),
    });
  } finally {
    execFileSync("attrib", ["-R", metadata], { windowsHide: true });
  }
  await submit("Field studies", custom.id, "Enter");
  const after = await snapshot();
  for (const key of ["notes", "links", "edges", "cards", "history"])
    assert.deepEqual(after[key], before[key], key);
  assert.deepEqual(after.organization.subjects, before.organization.subjects);
  assert.deepEqual(
    after.organization.legacy_notes,
    before.organization.legacy_notes,
  );
  assert.deepEqual(
    after.organization.neurons.map(({ id, path }) => ({ id, path })),
    before.organization.neurons.map(({ id, path }) => ({ id, path })),
  );
  await quit(session);
  session = await launch();
  await expect(
    session.page.getByRole("heading", { name: "Field studies", exact: true }),
  ).toBeVisible();
  await expect(
    session.page.getByRole("button", { name: "Natural Sciences", exact: true }),
  ).toBeVisible();
  // External metadata and Markdown can arrive in the same watcher batch.
  const updated = await readOrg();
  updated.neurons.find((n) => n.id === custom.id).name =
    "Field studies revised";
  await Promise.all([
    fs.writeFile(metadata, JSON.stringify(updated, null, 2)),
    fs.writeFile(
      path.join(vault, "Field observation.md"),
      "# Field observation\n",
    ),
  ]);
  await expect(
    session.page.getByRole("heading", {
      name: "Field studies revised",
      exact: true,
    }),
  ).toBeVisible();
  await session.page
    .getByLabel("Search notes", { exact: true })
    .fill("Field observation");
  await expect(
    session.page
      .locator(".sidebar")
      .getByRole("button", { name: /Field observation/ })
      .first(),
  ).toBeVisible();
  await fs.writeFile(
    path.join(output, "rename-verification.json"),
    JSON.stringify(
      {
        result: "pass",
        trace,
        persisted: true,
        reviewHistory: true,
        externalEdits: true,
      },
      null,
      2,
    ),
  );
  console.log(
    "Passed installed sidebar rename, retry, focus, stable IDs and restart",
  );
} finally {
  await quit(session);
}
