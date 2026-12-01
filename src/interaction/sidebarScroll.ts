// A reveal can emit its scroll event on the following frame, during First link.
// Track the resulting offset so real scrolling still dismisses the opening.
const revealed = new WeakMap<HTMLElement, number>();

export function revealSubjectRow(list: HTMLElement, row: HTMLElement) {
  const bounds = list.getBoundingClientRect(),
    item = row.getBoundingClientRect();
  const offset =
    item.top < bounds.top
      ? item.top - bounds.top
      : Math.max(0, item.bottom - bounds.bottom);
  if (!offset) return;
  const previous = list.scrollTop;
  list.scrollTop += offset;
  if (list.scrollTop !== previous) revealed.set(list, list.scrollTop);
}

export function consumeSidebarReveal(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !revealed.has(target)) return false;
  const position = revealed.get(target);
  revealed.delete(target);
  return target.scrollTop === position;
}
