import { consumeSidebarReveal } from "../interaction/sidebarScroll";
import { invoke, isTauri } from "@tauri-apps/api/core";
import {
  FIRST_LINK_MS,
  OPENING_FADE_MS,
  openFirstLink,
  type FirstLinkScene,
} from "./firstLink";
import { firstLinkScene } from "./presentation";
import { observeLayout } from "./observe";
const CLAIM_BUDGET_MS = 250;
export interface StartupState {
  ready: boolean;
  reduced: boolean;
  enabled: boolean;
  blocked: boolean;
}
interface Claim {
  id: string;
  foreground: boolean;
  granted: boolean;
  visible?: boolean;
}
const nativeClaim = () =>
  isTauri()
    ? invoke<Claim>("claim_startup")
    : Promise.resolve({
        id: "browser-session",
        foreground: true,
        visible: true,
        granted: true,
      });
const seen = new Set<string>(),
  storageKey = "synapse.startup.launch";
function remember(id: string) {
  let prior = seen.has(id);
  try {
    prior ||= sessionStorage.getItem(storageKey) === id;
    sessionStorage.setItem(storageKey, id);
  } catch {
    /* Native claim remains authoritative. */
  }
  seen.add(id);
  return prior;
}
export class StartupController {
  private root: HTMLElement | null = null;
  private state: StartupState = {
    ready: false,
    reduced: false,
    enabled: true,
    blocked: false,
  };
  private done = false;
  private claiming = false;
  private granted = false;
  private consumed = false;
  private nativeFocused: boolean | undefined = isTauri() ? false : undefined;
  private visibilityRevision = 0;
  private visible = !document.hidden;
  private suspended = false;
  private readyAt: number | null = null;
  private started: number | null = null;
  private raf = 0;
  private timer = 0;
  private cleanups: (() => void)[] = [];
  private stopLayout?: () => void;
  private opening?: ReturnType<typeof openFirstLink>;
  private scene?: FirstLinkScene;
  private duration = OPENING_FADE_MS;
  constructor(private claim = nativeClaim) {}
  get settled() {
    return this.done;
  }
  shown() {
    // WebView2 can retain DOM focus while its native window is hidden. A show
    // notification wakes the bounded gate; only the native claim grants motion.
    ++this.visibilityRevision;
    this.visible = true;
    this.resume();
    this.arm();
    this.requestClaim();
    this.wake();
  }
  foreground(value: boolean) {
    ++this.visibilityRevision;
    this.nativeFocused = value;
    if (value) {
      this.visible = true;
      if (this.done) {
        if (!this.consumed) this.requestClaim();
        return;
      }
      if (this.suspended) this.resume();
      this.arm();
      this.requestClaim();
      this.wake();
    } else if (this.started !== null) this.finish("background");
  }
  attach(root: HTMLElement, beforePaint = true) {
    if (this.done) return () => {};
    this.root = root;
    if (!beforePaint || root.dataset.swarmPresented === "true") {
      this.finish("already-visible");
      return () => {};
    }
    const on = (target: EventTarget, event: string, fn: EventListener) => {
      target.addEventListener(event, fn, { capture: true, passive: true });
      this.cleanups.push(() => target.removeEventListener(event, fn, true));
    };
    for (const name of [
      "pointerdown",
      "keydown",
      "touchstart",
      "wheel",
      "beforeinput",
      "compositionstart",
    ])
      on(window, name, () => this.finish("interaction", undefined, name));
    on(window, "scroll", (event) => {
      if (!consumeSidebarReveal(event.target))
        this.finish("interaction", undefined, "scroll");
    });
    on(document, "focusin", (e) => {
      if (e.target !== document.body && e.target !== root) this.finish("focus");
    });
    on(window, "focus", () => {
      // A native window event can be absent on WebView2. DOM focus only wakes
      // preparation; the Rust claim still decides whether we may animate.
      this.shown();
    });
    on(window, "blur", () => {
      if (this.started !== null) this.finish("background");
    });
    on(document, "visibilitychange", () => {
      ++this.visibilityRevision;
      if (document.hidden) {
        if (this.started !== null) this.finish("background");
        else this.suspend();
      } else {
        this.visible = true;
        this.resume();
        this.requestClaim();
        this.wake();
      }
    });
    on(window, "synapse-decoration-suppressed", () =>
      this.finish("native-dialog"),
    );
    this.requestClaim();
    this.arm();
    return () => {
      if (this.started !== null) {
        this.finish("unmount");
        return;
      }
      this.root = null;
      this.release();
      queueMicrotask(() => {
        if (!this.root) this.finish("unmount", root);
      });
    };
  }
  update(state: StartupState) {
    this.state = state;
    if (this.done) return;
    if (state.reduced || !state.enabled || state.blocked) {
      this.finish("preference-or-modal");
      return;
    }
    if (this.started !== null && !state.ready) {
      this.finish("restoration");
      return;
    }
    this.arm();
  }
  private arm() {
    if (this.done || !this.root || !this.state.ready || this.started !== null)
      return;
    if (this.readyAt === null) {
      this.readyAt = performance.now();
      performance.mark("synapse.startup:ready");
      this.root.dataset.swarmGate = "preparing";
    }
    if (document.hidden || !this.visible) {
      this.suspend();
      this.requestClaim();
      return;
    }
    if (this.suspended) return;
    clearTimeout(this.timer);
    const remaining = CLAIM_BUDGET_MS - (performance.now() - this.readyAt);
    if (remaining <= 0) {
      this.finish("readiness-budget");
      return;
    }
    this.timer = window.setTimeout(
      () => this.finish("readiness-budget"),
      remaining,
    );
    this.requestClaim();
    this.wake();
  }
  private suspend() {
    if (this.done || this.started !== null) return;
    this.suspended = true;
    this.visible = false;
    clearTimeout(this.timer);
    this.timer = 0;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.root && this.readyAt !== null)
      this.root.dataset.swarmGate = "hidden";
  }
  private resume() {
    if (this.done || !this.suspended) return;
    this.suspended = false;
    this.visible = true;
    if (this.root && this.readyAt !== null) {
      this.readyAt = performance.now();
      this.root.dataset.swarmGate = "preparing";
      this.arm();
    }
  }
  private requestClaim() {
    if (this.claiming || this.consumed) return;
    this.claiming = true;
    const revision = this.visibilityRevision;
    void this.claim()
      .then((c) => {
        this.claiming = false;
        if (!c.foreground && revision !== this.visibilityRevision) {
          // A hidden-window reply may arrive after the real focus transition.
          // Recheck instead of putting a now-visible workspace back on hold.
          this.requestClaim();
          return;
        }
        if (c.foreground) {
          this.consumed = true;
          const prior = remember(c.id);
          if (this.done) return;
          if (!c.granted || prior) {
            this.finish("already-presented");
            return;
          }
          this.granted = true;
          this.nativeFocused = true;
          this.visible = true;
          this.resume();
          this.wake();
        } else if (!this.done && (c.visible === false || document.hidden))
          this.suspend();
      })
      .catch(() => {
        this.claiming = false;
        this.finish("claim-error");
      });
  }
  private wake() {
    if (
      !this.done &&
      this.root &&
      this.state.ready &&
      !this.suspended &&
      !document.hidden &&
      this.granted &&
      (this.started === null || !!this.scene) &&
      !this.raf
    )
      this.raf = requestAnimationFrame(this.frame);
  }
  private precedence() {
    const active = document.activeElement;
    return (
      this.state.blocked ||
      !!this.root?.querySelector('[aria-modal="true"],dialog[open]') ||
      (active instanceof HTMLElement &&
        active.matches("input,textarea,[contenteditable='true'],.cm-content"))
    );
  }
  private frame = (now: number) => {
    this.raf = 0;
    if (this.done || !this.root) return;
    try {
      if (document.hidden || this.nativeFocused === false) {
        this.finish("background");
        return;
      }
      if (this.precedence()) {
        this.finish("modal-or-editor");
        return;
      }
      if (this.started === null) {
        this.opening = openFirstLink(this.root);
        if (!this.opening || this.readyAt === null) {
          this.finish("workspace");
          return;
        }
        // A single read of the existing camera and layout. A missing graph or
        // an unfinished worker simply gets the short fade on this same frame.
        this.scene = firstLinkScene(this.root, this.opening.origin);
        this.duration = this.scene ? FIRST_LINK_MS : OPENING_FADE_MS;
        this.started = performance.now();
        const mode = this.scene ? "graph" : "fade";
        this.root.dataset.firstLink = mode;
        delete this.root.dataset.swarmGate;
        clearTimeout(this.timer);
        performance.mark("synapse.startup:start", {
          detail: {
            mode,
            duration: this.duration,
            arms: this.scene?.arms.length ?? 0,
            preparation: this.started - this.readyAt,
          },
        });
        this.stopLayout = observeLayout(
          this.root,
          [],
          (reason) => this.finish(reason),
          false,
        );
        if (!this.scene) {
          this.opening.fade(() => this.finish("complete"));
          // The transparent final keyframe already exposes live controls if a
          // very large first draw delays delivery of the animation event.
          this.timer = window.setTimeout(() => this.finish("deadline"), 1200);
          return;
        }
        this.timer = window.setTimeout(
          () => this.finish("deadline"),
          this.duration + 120,
        );
      }
      if (!this.scene) return;
      if (!this.scene.valid()) {
        this.finish("graph-invalidated");
        return;
      }
      const elapsed = Math.max(0, now - this.started);
      if (elapsed >= this.duration) {
        this.finish("complete");
        return;
      }
      this.opening!.draw(elapsed, this.scene);
      this.wake();
    } catch {
      this.finish("error");
    }
  };
  private release() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.timer);
    this.timer = 0;
    this.stopLayout?.();
    this.stopLayout = undefined;
    this.cleanups.splice(0).forEach((fn) => {
      try {
        fn();
      } catch {
        /* Continue releasing. */
      }
    });
  }
  finish(reason: string, detachedRoot?: HTMLElement, input?: string) {
    if (this.done) return;
    this.done = true;
    this.release();
    const root = this.root ?? detachedRoot;
    if (root) {
      delete root.dataset.firstLink;
      delete root.dataset.swarmGate;
      root.dataset.swarmPresented = "true";
    }
    this.opening?.remove();
    this.opening = undefined;
    this.scene = undefined;
    this.root = null;
    performance.mark(
      `synapse.startup:finish:${reason}`,
      input ? { detail: { input } } : undefined,
    );
    if (this.started !== null)
      performance.measure(
        "synapse.startup",
        "synapse.startup:start",
        `synapse.startup:finish:${reason}`,
      );
    this.requestClaim();
  }
}
const key = Symbol.for("synapse.startup.controller"),
  shared = globalThis as unknown as Record<symbol, StartupController>;
export const startup = (shared[key] ??= new StartupController());
