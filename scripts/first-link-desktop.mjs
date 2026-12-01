// Run against an extracted Windows installer payload. The optional fixture is
// copied before Synapse opens it. Output is one JSON record per cold launch.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startDesktop, quit } from "./windows-isolated-app.mjs";

const [exe, fixture] = process.argv.slice(2);
assert(
  process.platform === "win32" && exe,
  "Pass the packaged synapse.exe and optionally a disposable vault",
);
const root = await fs.mkdtemp(path.join(os.tmpdir(), "synapse-opening-"));
const user = path.join(root, "User"),
  config = path.join(user, "AppData/Roaming/com.synapse.study");
await fs.mkdir(config, { recursive: true });
if (fixture) {
  const copy = path.join(root, "Vault");
  await fs.cp(path.resolve(fixture), copy, { recursive: true });
  await fs.writeFile(
    path.join(config, "last-vault.json"),
    JSON.stringify(copy),
  );
}

async function run(motion) {
  const instance = await startDesktop(exe, user);
  try {
    const { page } = instance;
    await page.waitForFunction(
      () => document.querySelector(".app[data-workspace-ready]"),
      undefined,
      { timeout: 120000 },
    );
    await page.waitForFunction(
      () =>
        performance
          .getEntriesByType("mark")
          .some((e) => e.name.startsWith("synapse.startup:finish:")),
      undefined,
      { timeout: 5000 },
    );
    if (motion) {
      const observation = await page.evaluate(() => {
        const start = performance.getEntriesByName("synapse.startup:start")[0];
        const finish = performance
          .getEntriesByType("mark")
          .find((e) => e.name.startsWith("synapse.startup:finish:"));
        return {
          motion: document.querySelector(".app").dataset.motion,
          mode: start?.detail.mode ?? "instant",
          arms: start?.detail.arms ?? 0,
          sidebarScrollTop: document.querySelector(".hierarchy")?.scrollTop ?? 0,
          finish: finish.name,
          input: finish.detail?.input,
          fadeMs: performance.getEntriesByName(
            "synapse.startup:fade-finished",
          )[0]?.detail.elapsed,
          usableEpoch:
            performance.timeOrigin +
            performance.getEntriesByName("synapse.workspace:usable")[0]
              .startTime,
          revealMs:
            performance.getEntriesByName("synapse.startup", "measure")[0]
              ?.duration ?? 0,
          opening: getComputedStyle(
            document.querySelector(".first-link-opening"),
          ).display,
        };
      });
      const { usableEpoch, ...record } = observation;
      console.log(
        JSON.stringify({
          ...record,
          usableMs: Math.round(usableEpoch - instance.launchedAt),
        }),
      );
      assert.equal(record.motion, motion);
      assert.equal(record.opening, "none");
      if (motion === "reduced") {
        assert.equal(record.mode, "instant");
        assert.equal(record.revealMs, 0);
      } else {
        assert.equal(record.finish, "synapse.startup:finish:complete");
        assert.ok(["fade", "graph"].includes(record.mode));
        if (!fixture) assert.equal(record.mode, "fade");
        if (record.mode === "fade") assert.equal(record.fadeMs, 160);
        else assert.ok(record.revealMs >= 840 && record.revealMs < 965);
      }
    }
    if (motion !== "reduced")
      await page.evaluate(
        (next) => {
          localStorage.setItem(
            "synapse.preferences.v1",
            JSON.stringify({
              schema_version: 1,
              sound: true,
              volume: 0.7,
              motion: next,
              startupAnimation: true,
              returnAnimation: true,
            }),
          );
        },
        motion ? "reduced" : "full",
      );
  } finally {
    await quit(instance);
  }
}
await run();
await run("full");
await run("reduced");
