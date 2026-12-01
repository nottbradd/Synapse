import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";

export async function startDesktop(
  executable,
  profile,
  { args = [], onSpawn, deviceScaleFactor } = {},
) {
  const roaming = path.join(profile, "AppData", "Roaming"),
    local = path.join(profile, "AppData", "Local"),
    config = path.join(roaming, "com.synapse.study");
  await fs.mkdir(path.join(local, "Temp"), { recursive: true });
  const portProbe = net.createServer();
  portProbe.listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const address = "http://127.0.0.1:" + portProbe.address().port;
  await new Promise((resolve) => portProbe.close(resolve));
  const launchedAt = performance.timeOrigin + performance.now();
  const app = spawn(path.resolve(executable), args, {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      ...(process.env.GITHUB_ACTIONS === "true"
        ? {}
        : {
            USERPROFILE: profile,
            LOCALAPPDATA: local,
            TEMP: path.join(local, "Temp"),
            TMP: path.join(local, "Temp"),
          }),
      APPDATA: roaming,
      WEBVIEW2_USER_DATA_FOLDER: path.join(local, "WebView2"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" +
        new URL(address).port +
        (deviceScaleFactor
          ? ` --force-device-scale-factor=${deviceScaleFactor}`
          : ""),
    },
  });
  let launchMessage = "";
  app.stderr.setEncoding("utf8");
  app.stderr.on("data", (chunk) => {
    launchMessage = (launchMessage + chunk).slice(-3000);
  });
  const stopped = once(app, "exit");
  onSpawn?.(app.pid);
  let browser;
  try {
    await Promise.race([
      expect
        .poll(
          async () =>
            await fetch(address + "/json/version")
              .then((r) => r.ok)
              .catch(() => false),
          {
            timeout: 45000,
            message: "Waiting for the packaged WebView2 runtime",
          },
        )
        .toBe(true),
      stopped.then(([code]) => {
        throw new Error("Synapse exited during startup with code " + code);
      }),
    ]);
    browser = await chromium.connectOverCDP(address, { noDefaults: true });
    const context = browser.contexts()[0];
    // WebView2 briefly exposes a provisional page and can abort its first
    // navigation while starting. Select the live, initialized app target.
    let page;
    await expect
      .poll(
        async () => {
          page = context
            .pages()
            .find(
              (p) =>
                !p.isClosed() &&
                new URL(p.url()).hostname === "tauri.localhost",
            );
          return (
            !!page &&
            page
              .evaluate(
                () => typeof window.__TAURI_INTERNALS__?.invoke === "function",
              )
              .catch(() => false)
          );
        },
        { timeout: 30000 },
      )
      .toBe(true);
    const actual = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("plugin:path|resolve_directory", {
        directory: 13,
      }),
    );
    assert.equal(
      await fs.realpath(actual),
      await fs.realpath(config),
      "Isolated user folder",
    );
    return { page, browser, app, stopped, launchedAt };
  } catch (e) {
    if (process.env.GITHUB_ACTIONS === "true" && app.exitCode === null) {
      const endpoint = await fetch(address + "/json/version", {
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => String(r.status))
        .catch((error) => String(error.cause?.code ?? error.message));
      const dataFolder = path.join(local, "WebView2");
      const dataFiles = await fs.readdir(dataFolder).catch(() => []);
      console.error(
        "WebView2 probe:",
        address,
        endpoint,
        "user data entries:",
        dataFiles.join(", "),
      );
      try {
        execFileSync(
          "pwsh",
          [
            "-NoProfile",
            "-File",
            fileURLToPath(
              new URL("./windows-runner-desktop.ps1", import.meta.url),
            ),
            "-ObserveProcess",
            String(app.pid),
          ],
          { stdio: "inherit", timeout: 20000 },
        );
      } catch {
        /* Preserve the original launch failure. */
      }
    }
    if (app.exitCode === null) app.kill();
    await browser?.close();
    if (launchMessage.trim()) console.error(launchMessage.trim());
    throw e;
  }
}
export async function launchDesktop(executable, profile, vault, options) {
  const app = await startDesktop(executable, profile, options);
  try {
    await expect(app.page.locator(".vault-heading strong")).toHaveText(
      path.basename(vault),
      { timeout: 120000 },
    );
    return app;
  } catch (error) {
    await quit(app);
    throw error;
  }
}
export async function quit({ page, browser, app, stopped }) {
  await page
    .evaluate(() => {
      void window.__TAURI_INTERNALS__.invoke("close_synapse_window", {
        quit: true,
      });
    })
    .catch(() => {});
  if (
    !(await Promise.race([stopped.then(() => true), delay(6000, false)])) &&
    app.exitCode === null
  )
    app.kill();
  await stopped;
  await browser.close();
}
