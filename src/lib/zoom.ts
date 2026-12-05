/** One zoom vocabulary for every view: ⌘+ / ⌘− / ⌘0 and trackpad pinch. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
export const stepZoom = (z: number, dir: 1 | -1, min = 0.5, max = 3) =>
  dir > 0
    ? Math.min(max, ZOOM_STEPS.find((s) => s > z + 0.001) ?? max)
    : Math.max(min, [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? min);

/** dir: step in/out, 0 = reset; factor: continuous multiplier (pinch). */
export interface ZoomRequest { dir?: 1 | -1 | 0; factor?: number }
export const ZOOM_EVENT = "lumora:zoom";
export const requestZoom = (r: ZoomRequest) => window.dispatchEvent(new CustomEvent<ZoomRequest>(ZOOM_EVENT, { detail: r }));
/** Subscribe to zoom requests; returns an unsubscribe function. */
export function onZoom(fn: (r: ZoomRequest) => void) {
  const h = (e: Event) => fn((e as CustomEvent<ZoomRequest>).detail);
  window.addEventListener(ZOOM_EVENT, h);
  return () => window.removeEventListener(ZOOM_EVENT, h);
}
