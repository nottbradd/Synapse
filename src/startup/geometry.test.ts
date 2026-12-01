import { expect, it } from "vitest";
import { selectFirstLink, type LinkPoint } from "./firstLink";
import { connection } from "../interaction/connections";
import {
  decodePreferences,
  DEFAULT_PREFERENCES,
} from "../interaction/preferences";
function point(id: string, x: number, y: number): LinkPoint {
  return { id, x, y, radius: 5, color: "#615C63" };
}
const hub = point("hub", 100, 105),
  left = point("left", 30, 36),
  right = point("right", 180, 50);
const visible = new Map([hub, left, right].map((p) => [p.id, p]));
const select = (links: [string, string][]) =>
  selectFirstLink(
    hub,
    visible,
    links,
    (a, b) => connection(a, b, a.id, b.id),
    () => true,
  );
it("unfolds only into the visible point's own neighbors, in screen order", () => {
  const scene = select([
    ["right", "hub"],
    ["missing", "hub"],
    ["hub", "left"],
    ["left", "hub"],
  ])!;
  expect(scene.point).toBe(hub);
  expect(scene.arms.map((a) => a.point)).toEqual([left, right]);
  for (const arm of scene.arms) {
    expect(arm.path.a).toBe(hub);
    expect(arm.path.d).toBe(arm.point);
  }
});
it("keeps one genuine arm and fades when there is no usable edge", () => {
  expect(select([["hub", "right"]])?.arms.map((a) => a.point)).toEqual([right]);
  expect(
    select([
      ["hub", "hub"],
      ["missing", "hub"],
    ]),
  ).toBeUndefined();
  expect(select([])).toBeUndefined();
});
it("defaults new profiles to 70% while retaining every saved low/zero/owner volume", () => {
  expect(DEFAULT_PREFERENCES.volume).toBe(0.7);
  for (const volume of [0, 0.01, 0.17, 0.69, 1]) {
    const old = { schema_version: 1, sound: false, volume, motion: "full" };
    expect(decodePreferences(JSON.stringify(old))).toEqual({
      ...old,
      startupAnimation: true,
      returnAnimation: true,
    });
    expect(
      decodePreferences(JSON.stringify({ ...old, startupAnimation: false }))
        .startupAnimation,
    ).toBe(false);
    expect(
      decodePreferences(JSON.stringify({ ...old, returnAnimation: false }))
        .returnAnimation,
    ).toBe(false);
  }
});
