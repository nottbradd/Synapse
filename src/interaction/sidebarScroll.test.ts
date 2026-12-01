import { afterEach, expect, it, vi } from "vitest";
import { consumeSidebarReveal, revealSubjectRow } from "./sidebarScroll";

class Surface {
  scrollTop = 0;
  constructor(
    readonly top: number,
    readonly bottom: number,
  ) {}
  getBoundingClientRect() {
    return { top: this.top, bottom: this.bottom };
  }
}
const element = (surface: Surface) => surface as unknown as HTMLElement;
afterEach(() => vi.unstubAllGlobals());

it("recognizes only the scroll to the restored subject and consumes it once", () => {
  vi.stubGlobal("HTMLElement", Surface);
  const list = element(new Surface(100, 350));
  revealSubjectRow(list, element(new Surface(400, 436)));
  expect(list.scrollTop).toBe(86);
  expect(consumeSidebarReveal(list)).toBe(true);
  expect(consumeSidebarReveal(list)).toBe(false);
  revealSubjectRow(list, element(new Surface(50, 85)));
  list.scrollTop += 8;
  expect(consumeSidebarReveal(list)).toBe(false);
  revealSubjectRow(list, element(new Surface(180, 210)));
  expect(consumeSidebarReveal(list)).toBe(false);
});
