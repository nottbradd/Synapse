// Browser fixtures mount the production Graph/GraphScene and both controllers.
// Native process claims, Alt-Tab and installed recordings are checked separately.
import { chromium } from "@playwright/test";
import { build, preview } from "vite";
import path from "node:path";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
// Exercise the exact same static opening that the packaged WebView paints.
const shell = await readFile("index.html", "utf8");
const opening = shell.slice(
  shell.indexOf('<div class="first-link-opening"'),
  shell.indexOf('<script type="module" src="/src/main.tsx"'),
);
const out = `.local/first-link-${version}`;
await mkdir(out, { recursive: true });
const outDir = path.resolve(out, "fixture");
await build({
  logLevel: "error",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir,
    lib: {
      entry: path.resolve("scripts/startup-fixture.tsx"),
      formats: ["es"],
      fileName: () => "fixture.js",
      cssFileName: "fixture",
    },
  },
});
const server = await preview({
  logLevel: "error",
  build: { outDir },
  preview: { host: "127.0.0.1", port: 0 },
});
const origin = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: "msedge", headless: true });
const results = [];
const startupCases = [
  "full",
  "saved-frame",
  "welcome",
  "collapsed",
  "small",
  "large",
  "scale150",
  "scale200",
  "drawer",
  "empty",
  "dense",
  "reduced",
  "system-reduced",
  "system-full",
  "disabled",
  "slow-restore",
  "pending-layout",
  "slow-fonts",
  "late-claim",
  "pointer",
  "keyboard",
  "touch",
  "wheel",
  "scroll",
  "composition",
  "focus",
  "resize",
  "dpr",
  "late-fonts",
  "layout",
  "modal",
  "unmount",
  "strict",
  "background",
  "hidden-start",
  "hidden-dom-focus",
  "hidden-stale-claim",
  "hidden-native-show",
  "hidden-map-ready",
  "hidden-show-unfocused",
  "once",
  "storage-failure",
  "error",
  "css-fallback",
];
const returnCases = [
  "return",
  "return-bounce",
  "return-native-focus-flutter",
  "return-chatter",
  "return-cooldown",
  "return-dialog",
  "return-dialog-error",
  "return-editor",
  "return-pointer",
  "return-keyboard",
  "return-composition",
  "return-reduced",
  "return-disabled",
  "return-modal",
  "return-empty",
  "return-resize",
  "return-initial",
];
const cases = process.argv[2]
  ? [process.argv[2]]
  : [...startupCases, ...returnCases];
try {
  for (const name of cases) {
    const returning = name.startsWith("return");
    const context = await browser.newContext({
      viewport:
        name === "small"
          ? { width: 900, height: 600 }
          : name === "large"
            ? { width: 1920, height: 1080 }
            : { width: 1440, height: 900 },
      deviceScaleFactor:
        name === "scale150" ? 1.5 : name === "scale200" ? 2 : 1,
      reducedMotion: name === "system-full" ? "no-preference" : "reduce",
    });
    const page = await context.newPage(),
      errors = [];
    page.setDefaultTimeout(7000);
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(name, e.message);
    });
    await page.route("**/swarm-check", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body>${opening}</body></html>`,
      }),
    );
    await page.goto(new URL("swarm-check", origin).href);
    await page.evaluate(
      async ({ name, returning }) => {
        const { Controller: StartupController } = await import("/fixture.js");
        const { preferences, resolveReducedMotion } =
          await import("/fixture.js");
        const { mountWorkspace } = await import("/fixture.js");
        const { graphPresentation } = await import("/fixture.js");
        await document.fonts.ready;
        // Normal-motion cases require ready fonts. Explicitly load the faces
        // before the ready workspace is mounted; fonts.ready alone does not
        // request a face that has not yet been used by a rendered element.
        await Promise.all([
          document.fonts.load("400 24px Geist"),
          document.fonts.load("650 18px Manrope"),
        ]);
        const motion =
          name === "reduced" || name === "return-reduced"
            ? "reduced"
            : name.startsWith("system-")
              ? "system"
              : "full";
        preferences.update({ motion });
        const q = (window.qa = {
          claims: 0,
          audio: 0,
          action: 0,
          foreground: !name.startsWith("hidden-"),
          visible: !name.startsWith("hidden-"),
          samples: [],
          name,
        });
        const Audio = window.AudioContext;
        window.AudioContext = class extends Audio {
          constructor(...args) {
            super(...args);
            q.audio++;
          }
        };
        if (name === "slow-fonts")
          Object.defineProperty(document.fonts, "status", {
            configurable: true,
            get: () => (q.fontsReady ? "loaded" : "loading"),
          });
        if (name === "pending-layout") {
          const post = Worker.prototype.postMessage;
          Worker.prototype.postMessage = function (...args) {
            setTimeout(() => post.apply(this, args), 400);
          };
        }
        if (name === "storage-failure")
          Object.defineProperty(window, "sessionStorage", {
            get() {
              throw Error("Storage unavailable");
            },
          });
        if (name === "error") {
          const original = Element.prototype.setAttribute;
          let hits = 0;
          Element.prototype.setAttribute = function (k, v) {
            if (
              this.closest?.(".first-link-mark") &&
              k === "transform" &&
              ++hits === 2
            )
              throw Error("Induced failure");
            return original.call(this, k, v);
          };
        }
        if (name.startsWith("hidden-"))
          Object.defineProperty(document, "hidden", {
            configurable: true,
            get: () => !q.visible,
          });
        q.claim = async () => {
          if (name === "late-claim")
            await new Promise((r) => setTimeout(r, 450));
          const result = {
            id: name,
            foreground: q.foreground,
            visible: q.visible,
            granted: q.foreground && ++q.claims === 1,
          };
          if (name === "hidden-stale-claim" && !q.foreground)
            await new Promise((resolve) => {
              q.releaseHiddenClaim = resolve;
            });
          return result;
        };
        q.controller = new StartupController(q.claim);
        q.state = {
          ready: name !== "slow-restore",
          enabled: !returning && name !== "disabled",
          reduced: resolveReducedMotion(
            motion,
            matchMedia("(prefers-reduced-motion: reduce)").matches,
          ),
          blocked: false,
        };
        q.fixture = mountWorkspace(q.controller, q.state, {
          strict: name === "strict",
          savedFrame: name === "saved-frame",
          collapsed: name === "collapsed",
          welcome: name === "welcome",
          empty: name === "empty" || name === "return-empty",
          drawer: name === "drawer" || name === "return-editor",
          dense: name === "dense",
          allNotes: ["pending-layout", "hidden-map-ready"].includes(name),
        });
        q.graph = () => graphPresentation(document.querySelector("main"));
        if (
          ["full", "saved-frame", "slow-restore", "hidden-map-ready"].includes(
            name,
          )
        ) {
          const observer = new PerformanceObserver((list) => {
            if (list.getEntriesByName("synapse.startup:start").length) {
              q.geometryBefore = JSON.stringify(
                q.fixture.exploration.capture(),
              );
              observer.disconnect();
            }
          });
          observer.observe({ type: "mark", buffered: true });
        }
        const action = (e) => {
          if (e.target.closest?.("#first")) {
            q.action++;
            q.atAction = {
              hidden: document.querySelectorAll('[data-swarm-hidden="true"]')
                .length,
              overlays: document.querySelectorAll(".swarm-overlay").length,
            };
          }
        };
        document.addEventListener("click", action);
        document.addEventListener("keydown", action);
        const sample = () => {
          const el = document.querySelector(".brand,.welcome h1");
          if (el && !returning)
            q.samples.push({
              at: performance.now(),
              opacity: getComputedStyle(el.closest(".sidebar,.welcome"))
                .opacity,
              phase: document.querySelector("main").dataset.swarmGate ?? "live",
              overlay: !!document.querySelector("[data-first-link]"),
            });
          if (!q.controller.settled)
            q.sampleFrame = requestAnimationFrame(sample);
        };
        q.sampleFrame = requestAnimationFrame(sample);
      },
      { name, returning },
    );
    if (name === "slow-restore") {
      await page.waitForTimeout(650);
      assert.equal(await page.locator(".swarm-overlay").count(), 0);
      assert.equal(
        await page.locator("[role=status]").textContent(),
        "Opening notes…",
      );
      await page.evaluate(() => window.qa.fixture.ready());
    }
    if (name.startsWith("hidden-")) {
      await page.waitForTimeout(500);
      assert.equal(await page.locator(".swarm-overlay").count(), 0);
      assert.equal(await page.evaluate(() => window.qa.claims), 0);
      await page.evaluate((name) => {
        const q = window.qa;
        q.visible = true;
        q.foreground = name !== "hidden-show-unfocused";
        if (["hidden-native-show", "hidden-show-unfocused"].includes(name))
          q.controller.shown();
        else if (name !== "hidden-start")
          window.dispatchEvent(new Event("focus"));
        else {
          document.dispatchEvent(new Event("visibilitychange"));
          q.controller.foreground(true);
        }
        q.releaseHiddenClaim?.();
      }, name);
    }
    if (returning) {
      await page.waitForFunction(
        () =>
          window.qa.controller.settled &&
          !!document.querySelector(".graph-controls"),
      );
      await page.waitForTimeout(500);
      await page.evaluate(async (name) => {
        const { ReturnController } = await import("/fixture.js"),
          q = window.qa;
        q.returns = new ReturnController(() => q.controller.settled, true);
        q.returns.attach(document.querySelector("main"));
        q.returns.update({
          ready: true,
          enabled: name !== "return-disabled",
          reduced: name === "return-reduced",
          blocked: name === "return-modal",
        });
        q.returns.foreground(true);
        q.before = JSON.stringify(q.fixture.exploration.capture());
        if (name === "return-editor") {
          const e = document.querySelector("#draft");
          e.focus();
          e.setSelectionRange(4, 17);
          e.scrollTop = 230;
          q.editorBefore = {
            value: e.value,
            start: e.selectionStart,
            end: e.selectionEnd,
            scroll: e.scrollTop,
          };
        }
      }, name);
      if (name === "return-initial") await page.waitForTimeout(500);
      else {
        if (name.startsWith("return-dialog"))
          await page.evaluate(async (name) => {
            const { withNativeDialog } = await import("/fixture.js");
            window.qa.dialog = withNativeDialog(
              () =>
                new Promise((resolve, reject) => {
                  window.qa.resolveDialog = () =>
                    name.endsWith("error")
                      ? reject(Error("Cancelled/error"))
                      : resolve(null);
                }),
            ).catch(() => {});
          }, name);
        await page.evaluate(() => window.qa.returns.foreground(false));
        await page.waitForTimeout(name === "return-bounce" ? 120 : 600);
        if (name.startsWith("return-dialog")) {
          await page.evaluate(() => window.qa.resolveDialog());
          await page.waitForTimeout(180);
        }
        await page.evaluate(() => {
          window.qa.returns.foreground(true);
          window.dispatchEvent(new Event("focus"));
          document.dispatchEvent(new Event("visibilitychange"));
          window.qa.returns.foreground(true);
        });
        if (name === "return-native-focus-flutter") {
          await page.evaluate(() => {
            window.dispatchEvent(new Event("blur"));
            window.qa.returns.foreground(false);
            window.qa.returns.foreground(true);
          });
        }
        const suppressed = [
          "return-bounce",
          "return-dialog",
          "return-dialog-error",
          "return-reduced",
          "return-disabled",
          "return-modal",
        ].includes(name);
        if (!suppressed) {
          await page.waitForSelector(".swarm-return", {
            state: "attached",
            timeout: 2000,
          });
          assert.equal(await page.locator(".swarm-cursor").count(), 0);
          assert.equal(await page.locator("[data-swarm-hidden]").count(), 0);
          if (name === "return")
            await page.screenshot({ path: `${out}/return.png` });
          if (name === "return-pointer")
            await page.locator("#first").click({ force: true });
          if (name === "return-keyboard")
            await page
              .locator("#first")
              .dispatchEvent("keydown", { key: "Enter" });
          if (name === "return-composition")
            await page.evaluate(() =>
              window.dispatchEvent(new Event("compositionstart")),
            );
          if (name === "return-resize")
            await page.setViewportSize({ width: 1360, height: 900 });
          if (name === "return-chatter")
            await page.evaluate(() => {
              window.qa.returns.foreground(true);
              window.dispatchEvent(new Event("focus"));
              document.dispatchEvent(new Event("visibilitychange"));
            });
        }
        await page.waitForTimeout(480);
        assert.equal(await page.locator(".swarm-return").count(), 0);
        const count = await page.evaluate(
          () => performance.getEntriesByName("synapse.return:start").length,
        );
        assert.equal(count, suppressed ? 0 : 1, name);
        if (name === "return-cooldown") {
          await page.evaluate(() => window.qa.returns.foreground(false));
          await page.waitForTimeout(550);
          await page.evaluate(() => window.qa.returns.foreground(true));
          await page.waitForTimeout(450);
          assert.equal(
            await page.evaluate(
              () => performance.getEntriesByName("synapse.return:start").length,
            ),
            1,
          );
        }
        if (name.startsWith("return-dialog")) {
          await page.waitForTimeout(1200);
          await page.evaluate(() => window.qa.returns.foreground(false));
          await page.waitForTimeout(550);
          await page.evaluate(() => window.qa.returns.foreground(true));
          await page.waitForTimeout(500);
          assert.equal(
            await page.evaluate(
              () => performance.getEntriesByName("synapse.return:start").length,
            ),
            1,
            "Suppression must expire",
          );
        }
      }
      const result = await page.evaluate(() => {
        const q = window.qa,
          e = document.querySelector("#draft");
        return {
          name: q.name,
          measures: performance
            .getEntriesByName("synapse.return")
            .map((x) => x.duration),
          marks: performance
            .getEntriesByType("mark")
            .filter((x) => x.name.startsWith("synapse.return"))
            .map((x) => ({ name: x.name, detail: x.detail })),
          audio: q.audio,
          raf: q.returns.raf,
          stable: q.returns.stable,
          timer: q.returns.deadline,
          before: q.before,
          after: JSON.stringify(q.fixture.exploration.capture()),
          action: q.action,
          atAction: q.atAction,
          editorBefore: q.editorBefore,
          editorAfter: e
            ? {
                value: e.value,
                start: e.selectionStart,
                end: e.selectionEnd,
                scroll: e.scrollTop,
                focused: document.activeElement === e,
              }
            : undefined,
        };
      });
      assert.equal(result.audio, 0);
      assert.equal(result.raf + result.stable + result.timer, 0);
      assert.ok(
        result.measures.every((d) => d <= 400),
        JSON.stringify(result),
      );
      if (name !== "return-resize")
        assert.equal(
          result.before,
          result.after,
          "Return changes no graph state",
        );
      if (name === "return-editor") {
        assert.equal(result.editorAfter.focused, true);
        const after = { ...result.editorAfter };
        delete after.focused;
        assert.deepEqual(after, result.editorBefore);
      }
      if (["return-pointer", "return-keyboard"].includes(name)) {
        assert.equal(result.action, 1);
        assert.deepEqual(result.atAction, { hidden: 0, overlays: 0 });
      }
      results.push(result);
    } else {
      const skip = [
        "reduced",
        "system-reduced",
        "disabled",
        "late-claim",
        "hidden-show-unfocused",
      ].includes(name);
      if (!skip) {
        await page.waitForFunction(
          () =>
            performance.getEntriesByName("synapse.startup:start").length > 0 ||
            window.qa.controller.settled,
        );
        assert.ok(
          await page.evaluate(
            () => performance.getEntriesByName("synapse.startup:start").length,
          ),
          JSON.stringify(
            await page.evaluate(() =>
              performance.getEntriesByType("mark").map((m) => m.name),
            ),
          ),
        );
        if (name === "pointer")
          await page.locator("#first").click({ force: true });
        if (name === "keyboard")
          await page
            .locator("#first")
            .dispatchEvent("keydown", { key: "Enter" });
        if (["touch", "wheel", "scroll", "composition"].includes(name))
          await page.evaluate(
            (n) => window.dispatchEvent(new Event(n)),
            {
              touch: "touchstart",
              wheel: "wheel",
              scroll: "scroll",
              composition: "compositionstart",
            }[name],
          );
        if (name === "focus") await page.locator("#first").focus();
        if (name === "background")
          await page.evaluate(() => window.qa.controller.foreground(false));
        if (name === "resize")
          await page.setViewportSize({ width: 1200, height: 800 });
        if (name === "dpr") {
          const session = await context.newCDPSession(page);
          await session.send("Emulation.setDeviceMetricsOverride", {
            width: 1440,
            height: 900,
            deviceScaleFactor: 2,
            mobile: false,
          });
          await page.waitForFunction(() => devicePixelRatio === 2);
          await session.detach();
        }
        if (name === "modal")
          await page.evaluate(() =>
            window.qa.controller.update({ ...window.qa.state, blocked: true }),
          );
        if (name === "layout")
          await page.evaluate(() => {
            document.querySelector("main").style.height = "70vh";
          });
        if (name === "unmount")
          await page.evaluate(() => window.qa.fixture.unmount());
        if (name === "late-fonts")
          await page.evaluate(() =>
            document.fonts.dispatchEvent(new Event("loadingdone")),
          );
        if (name === "css-fallback") {
          await page.evaluate(() => {
            const c = window.qa.controller;
            cancelAnimationFrame(c.raf);
            clearTimeout(c.timer);
          });
          await page.waitForTimeout(1050);
          assert.equal(
            await page
              .locator(".sidebar")
              .evaluate((el) => getComputedStyle(el).opacity),
            "1",
          );
          assert.equal(
            await page
              .locator(".first-link-opening")
              .evaluate((el) => getComputedStyle(el).visibility),
            "hidden",
          );
          await page.evaluate(() => window.qa.controller.finish("recovery"));
        }
      }
      await page.waitForFunction(() => window.qa.controller.settled);
      const result = await page.evaluate(() => {
        const q = window.qa,
          starts = performance.getEntriesByName("synapse.startup:start");
        return {
          name: q.name,
          starts: starts.length,
          details: starts[0]?.detail,
          fadeMs: performance.getEntriesByName(
            "synapse.startup:fade-finished",
          )[0]?.detail.elapsed,
          framed: q.geometryBefore
            ? JSON.parse(q.geometryBefore).frame
            : undefined,
          cameraPreserved:
            q.geometryBefore === undefined
              ? undefined
              : q.geometryBefore ===
                JSON.stringify(q.fixture.exploration.capture()),
          duration:
            performance.getEntriesByName("synapse.startup")[0]?.duration ?? 0,
          reason: performance
            .getEntriesByType("mark")
            .filter((m) => m.name.startsWith("synapse.startup:finish:"))
            .at(-1)?.name,
          audio: q.audio,
          action: q.action,
          atAction: q.atAction,
          cleanup:
            q.controller.raf +
            q.controller.timer +
            document.querySelectorAll("[data-first-link],[data-swarm-gate]")
              .length,
        };
      });
      assert.equal(result.starts, skip ? 0 : 1, JSON.stringify(result));
      assert.equal(result.cleanup + result.audio, 0, JSON.stringify(result));
      if (["pointer", "keyboard"].includes(name)) {
        assert.equal(result.action, 1);
        assert.deepEqual(result.atAction, { hidden: 0, overlays: 0 });
      }
      const interrupted = [
        "pointer",
        "keyboard",
        "touch",
        "wheel",
        "scroll",
        "composition",
        "focus",
        "background",
        "resize",
        "dpr",
        "modal",
        "layout",
        "unmount",
        "css-fallback",
        "error",
      ];
      if (!skip && !interrupted.includes(name)) {
        assert.ok(result.reason.endsWith(":complete"), JSON.stringify(result));
        if (result.details.mode === "fade") {
          assert.equal(
            result.fadeMs,
            160,
            "The composited fade reached its final keyframe",
          );
        } else {
          assert.ok(
            result.duration >= result.details.duration &&
              result.duration < result.details.duration + 125,
            JSON.stringify(result),
          );
        }
        if (["welcome", "empty", "pending-layout"].includes(name))
          assert.equal(result.details.mode, "fade");
        if (
          ["full", "slow-restore", "slow-fonts", "late-fonts"].includes(name)
        ) {
          assert.equal(result.details.mode, "graph");
          assert.equal(result.details.arms, 2);
        }
      } else if (!skip && name !== "css-fallback")
        assert.ok(!result.reason.endsWith(":complete"), JSON.stringify(result));
      if (
        ["full", "saved-frame", "slow-restore", "hidden-map-ready"].includes(
          name,
        )
      ) {
        assert.equal(result.details.mode, "graph");
        assert.equal(
          result.cameraPreserved,
          true,
          "The reveal moved the saved graph",
        );
      }
      if (name === "saved-frame")
        assert.deepEqual(result.framed, {
          x: -56,
          y: 14,
          zoom: 1.35,
          drawer: 0,
        });
      if (name === "once" || name === "storage-failure") {
        await page.evaluate(async () => {
          const { Controller: StartupController } = await import("/fixture.js");
          const c = new StartupController(window.qa.claim);
          c.update(window.qa.state);
          c.attach(document.querySelector("main"));
        });
        assert.equal(
          await page.evaluate(
            () => performance.getEntriesByName("synapse.startup:start").length,
          ),
          1,
        );
      }
      results.push(result);
    }
    assert.deepEqual(errors, [], name);
    console.log(`${name}: passed`);
    await context.close();
    await writeFile(
      `${out}/${process.argv[2] ? `browser-${process.argv[2]}` : "browser-report"}.json`,
      JSON.stringify(
        {
          success: results.length === cases.length,
          native: false,
          cases: results,
        },
        null,
        2,
      ),
    );
  }
} catch (error) {
  console.error(error);
  throw error;
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
