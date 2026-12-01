// Foreground return uses the original timings and easing.
export const SWARM = {
  returnEnd: 280,
  returnDeadline: 400,
  away: 500,
  stable: 50,
  cooldown: 1500,
} as const;
export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  width: number;
  height: number;
}
export const clamp = (n: number) => Math.max(0, Math.min(1, n));
export const smooth = (n: number) => {
  const t = clamp(n);
  return t * t * (3 - 2 * t);
};
