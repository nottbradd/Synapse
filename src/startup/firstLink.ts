import type { Curve, Point } from "../interaction/connections";

export const FIRST_LINK_MS = 840;
export const OPENING_FADE_MS = 160;

export interface LinkPoint extends Point {
  id: string;
  radius: number;
  color: string;
}
export interface FirstLinkScene {
  point: LinkPoint;
  arms: { point: LinkPoint; path: Curve }[];
  valid: () => boolean;
}

// Use only on-screen endpoints supplied by the current renderer. Prefer a
// two-armed junction close to the mark, then a single real link if necessary.
export function selectFirstLink(
  origin: Point,
  points: Map<string, LinkPoint>,
  edges: readonly (readonly [string, string])[],
  path: (a: LinkPoint, b: LinkPoint) => Curve,
  valid: () => boolean,
): FirstLinkScene | undefined {
  const neighbors = new Map<LinkPoint, Set<LinkPoint>>();
  for (const [source, target] of edges) {
    const a = points.get(source),
      b = points.get(target);
    if (!a || !b || a === b || Math.hypot(a.x - b.x, a.y - b.y) < 8) continue;
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    if (!neighbors.has(b)) neighbors.set(b, new Set());
    neighbors.get(a)!.add(b);
    neighbors.get(b)!.add(a);
  }
  const distance = (p: Point) => Math.hypot(p.x - origin.x, p.y - origin.y);
  const ordered = [...neighbors].sort(
    ([a, ap], [b, bp]) =>
      Number(bp.size > 1) - Number(ap.size > 1) ||
      distance(a) - distance(b) ||
      a.id.localeCompare(b.id),
  );
  if (!ordered.length) return;
  const [point, peers] = ordered[0];
  const list = [...peers];
  const direction = (p: Point, side: number) => {
    const dx = p.x - point.x,
      dy = p.y - point.y;
    return (side * 0.82 * dx - 0.57 * dy) / Math.hypot(dx, dy);
  };
  // Match left and right sockets by direction, so their lines never swap
  // sides just because the vault stored its WikiLinks in another order.
  const left = list.reduce((a, b) =>
    direction(b, -1) > direction(a, -1) ? b : a,
  );
  const right = list
    .filter((p) => p !== left)
    .sort((a, b) => direction(b, 1) - direction(a, 1))[0];
  const arms = (right ? [left, right] : [left]).map((p) => ({
    point: p,
    path: path(point, p),
  }));
  return { point, arms, valid };
}

const ease = (elapsed: number, start: number, end: number) => {
  const t = Math.min(1, Math.max(0, (elapsed - start) / (end - start)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const sockets = [
  { x: -24, y: -17 },
  { x: 25, y: -17 },
];

export function openFirstLink(root: HTMLElement) {
  const opening = document.querySelector<HTMLElement>(".first-link-opening");
  const svg = opening?.querySelector<SVGSVGElement>(".first-link-mark");
  if (!opening || !svg) return;
  const { x, y, width: unit } = svg.getBoundingClientRect();
  if (!unit) return;
  const hub = svg.querySelector<SVGGElement>(".first-link-point")!;
  const paths = svg.querySelectorAll<SVGPathElement>("g:first-child > path");
  const ends = svg.querySelectorAll<SVGRectElement>("g:nth-child(2) > rect");
  let fade: Animation | undefined;
  return {
    origin: { x, y },
    fade(done: () => void) {
      const animation = opening.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: OPENING_FADE_MS,
        easing: "ease-out",
        fill: "forwards",
      });
      fade = animation;
      animation.onfinish = () => {
        performance.mark("synapse.startup:fade-finished", {
          detail: {
            elapsed: Number(animation.currentTime),
            start: Number(animation.startTime),
          },
        });
        done();
      };
    },
    draw(time: number, scene: FirstLinkScene) {
      const travel = ease(time, 15, 660);
      const local = (p: Point, initial: Point) => ({
        x: mix(initial.x, (p.x - x) / unit, travel),
        y: mix(initial.y, (p.y - y) / unit, travel),
      });
      const center = local(scene.point, { x: 0, y: 0 });
      const size = mix(
        1,
        Math.min(2, Math.max(0.45, scene.point.radius / (7 * unit))),
        travel,
      );
      hub.setAttribute(
        "transform",
        `translate(${center.x} ${center.y}) scale(${size})`,
      );
      const tint = `${Math.round(ease(time, 360, 675) * 100)}%`;
      hub.style.color = `color-mix(in srgb, var(--accent), ${scene.point.color} ${tint})`;
      for (let i = 0; i < sockets.length; i++) {
        const socket = sockets[i],
          arm = scene.arms[i];
        // A spare socket folds into the point when it has only one neighbor.
        const end = local(arm?.point ?? scene.point, socket);
        const b = local(arm?.path.b ?? scene.point, {
          x: socket.x / 3,
          y: socket.y / 3,
        });
        const c = local(arm?.path.c ?? scene.point, {
          x: (socket.x * 2) / 3,
          y: (socket.y * 2) / 3,
        });
        paths[i].setAttribute(
          "d",
          `M${center.x} ${center.y} C${b.x} ${b.y} ${c.x} ${c.y} ${end.x} ${end.y}`,
        );
        ends[i].setAttribute(
          "transform",
          `translate(${end.x - socket.x} ${end.y - socket.y})`,
        );
        if (arm)
          ends[i].style.fill =
            `color-mix(in srgb, var(--accent), ${arm.point.color} ${tint})`;
        if (!arm) {
          const alpha = String(1 - ease(time, 0, 175));
          paths[i].style.opacity = ends[i].style.opacity = alpha;
        }
      }
      opening.style.setProperty(
        "--word-alpha",
        String(1 - ease(time, 20, 280)),
      );
      opening.style.setProperty(
        "--mark-alpha",
        String(1 - ease(time, 490, 805)),
      );
      root.style.setProperty("--first-link-map", String(ease(time, 185, 770)));
      root.style.setProperty(
        "--first-link-chrome",
        String(ease(time, 255, FIRST_LINK_MS)),
      );
    },
    remove() {
      if (fade) {
        fade.onfinish = null;
        fade.cancel();
      }
      root.style.removeProperty("--first-link-chrome");
      root.style.removeProperty("--first-link-map");
      opening.removeAttribute("style");
    },
  };
}
