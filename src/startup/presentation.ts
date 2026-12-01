import type { Curve, Point } from "../interaction/connections";
import type { FirstLinkScene } from "./firstLink";
import type { Rect } from "../graphLabels";
export interface PresentationNode extends Point {
  id: string;
  radius: number;
  color: string;
  sprite: HTMLCanvasElement;
  extent: number;
  label?: { text: string; x: number; y: number; color: string; alpha: number };
}
export interface PresentationEdge {
  id: string;
  source: string;
  target: string;
  path: Curve;
  color: string;
  width: number;
}
// Read-only pixels and geometry from the existing scene, never another layout.
export interface GraphPresentation {
  element: HTMLElement;
  clip: Rect;
  nodes: PresentationNode[];
  edges: PresentationEdge[];
  // Only the startup completion beat requests the bounded visible outlines.
  outlines: () => NodeOutline[];
  valid: () => boolean;
}
export interface NodeOutline extends Point {
  radius: number;
  color: string;
  shape: "diamond" | "junction" | "port";
}
interface Source {
  read: () => GraphPresentation | undefined;
  opening: (origin: Point) => FirstLinkScene | undefined;
}
const sources = new Map<HTMLElement, Source>();
export function registerPresentation(
  element: HTMLElement,
  read: Source["read"],
  opening: Source["opening"],
) {
  const source = { read, opening };
  sources.set(element, source);
  return () => {
    if (sources.get(element) === source) sources.delete(element);
  };
}
export function graphPresentation(root: HTMLElement) {
  for (const [element, source] of sources)
    if (root.contains(element)) return source.read();
}
export function firstLinkScene(root: HTMLElement, origin: Point) {
  for (const [element, source] of sources)
    if (root.contains(element)) return source.opening(origin);
}
