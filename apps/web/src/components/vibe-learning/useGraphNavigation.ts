import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";
import { observeResize } from "~/lib/observeResize";
import type { Point } from "./knowledgeGraphLayout";
import { fit, zoomAt, type Camera, type GraphPoint } from "./knowledgeGraphView";

interface Pointer extends Point {
  readonly id: string | null;
  readonly start: Point;
}

function nodeTarget(target: EventTarget) {
  return target instanceof Element
    ? (target.closest("[data-graph-node]")?.getAttribute("data-graph-node") ?? null)
    : null;
}

export function useGraphNavigation(onPick: (id: string | null) => void, local: boolean) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hover, setHover] = useState<string | null>(null);
  const [camera, setCamera] = useState(fit);
  const saved = useRef<{ camera: Camera; moved: ReadonlyMap<string, Point> } | null>(null);
  const [moved, setMoved] = useState<ReadonlyMap<string, Point>>(new Map());
  const pointers = useRef(new Map<number, Pointer>());
  const dragging = useRef(false);

  function zoom(ratio: number, anchor: Point = { x: 0, y: 0 }) {
    setHover(null);
    setCamera((c) => zoomAt(c, ratio, anchor));
  }
  const wheel = useEffectEvent((event: WheelEvent) => {
    const svg = ref.current;
    if (!svg) return;
    event.preventDefault();
    const { left, top, width, height } = svg.getBoundingClientRect();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    zoom(Math.exp(-Math.max(-1, Math.min(1, delta * (event.ctrlKey ? 0.01 : 0.002)))), {
      x: event.clientX - left - width / 2,
      y: event.clientY - top - height / 2,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync drawable bounds and install a non-passive wheel listener for cursor zoom
  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    let lastWidth = 0,
      lastHeight = 0;
    const stop = observeResize(svg, () => {
      const { width, height } = svg.getBoundingClientRect();
      if (!width || !height) return;
      if (lastWidth && lastHeight) {
        const sx = width / lastWidth,
          sy = height / lastHeight;
        const resize = (c: Camera) => ({ ...c, x: c.x * sx, y: c.y * sy });
        setCamera(resize);
        if (saved.current) saved.current.camera = resize(saved.current.camera);
      }
      lastWidth = width;
      lastHeight = height;
      setSize({ width, height });
    });
    const listener = (event: WheelEvent) => wheel(event);
    svg.addEventListener("wheel", listener, { passive: false });
    return () => {
      stop();
      svg.removeEventListener("wheel", listener);
    };
  }, []);
  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    const svg = event.currentTarget;
    if (!pointers.current.size) dragging.current = false;
    const start = { x: event.clientX, y: event.clientY };
    const id =
      nodeTarget(event.target) ??
      (event.target instanceof Element ? event.target.getAttribute("data-graph-label") : null);
    pointers.current.set(event.pointerId, { ...start, id, start });
    svg.setPointerCapture(event.pointerId);
    if (pointers.current.size > 1) dragging.current = true;
  }
  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const pointer = pointers.current.get(event.pointerId);
    if (!pointer) {
      if (
        !pointers.current.size &&
        !(event.target instanceof Element && event.target.hasAttribute("data-graph-label"))
      )
        setHover(nodeTarget(event.target));
      return;
    }
    const { clientX: x, clientY: y } = event;
    if (!dragging.current && Math.hypot(x - pointer.start.x, y - pointer.start.y) < 4) return;
    dragging.current = true;
    const dx = x - pointer.x,
      dy = y - pointer.y;
    pointers.current.set(event.pointerId, { ...pointer, x, y });
    const other = Array.from(pointers.current.values()).find((p) => p.start !== pointer.start);
    if (other) {
      setHover(null);
      const rect = event.currentTarget.getBoundingClientRect();
      const center = {
        x: (other.x + pointer.x - size.width) / 2 - rect.left,
        y: (other.y + pointer.y - size.height) / 2 - rect.top,
      };
      const ratio =
        Math.hypot(x - other.x, y - other.y) /
        Math.max(1, Math.hypot(pointer.x - other.x, pointer.y - other.y));
      setCamera((c) => {
        const next = zoomAt(c, ratio, center);
        return { x: next.x + dx / 2, y: next.y + dy / 2, zoom: next.zoom };
      });
    } else if (pointer.id) {
      const id = pointer.id;
      setHover(id);
      setMoved((prev) => {
        const p = prev.get(id) ?? { x: 0, y: 0 };
        return new Map(prev).set(id, { x: p.x + dx / camera.zoom, y: p.y + dy / camera.zoom });
      });
    } else {
      setHover(null);
      setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
    }
  }
  function reset() {
    setHover(null);
    setCamera(fit);
    setMoved(new Map());
  }
  function save() {
    saved.current = { camera, moved };
    reset();
  }
  function restore() {
    setHover(null);
    setCamera(saved.current?.camera ?? fit);
    setMoved(saved.current?.moved ?? new Map());
    saved.current = null;
  }
  function release(event: PointerEvent<SVGSVGElement>) {
    const p = pointers.current.get(event.pointerId);
    if (!p) return;
    pointers.current.delete(event.pointerId);
    if (!dragging.current && event.type === "pointerup") {
      if (local) {
        if (p.id) reset();
        else restore();
      }
      onPick(p.id);
    }
    for (const [key, remaining] of pointers.current)
      pointers.current.set(key, { ...remaining, id: null });
    setHover(null);
  }
  function frame(points: readonly Point[]) {
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const left = Math.min(...xs),
      right = Math.max(...xs),
      top = Math.min(...ys),
      bottom = Math.max(...ys);
    const zoom = Math.max(
      0.35,
      Math.min(
        2,
        (size.width - 64) / Math.max(right - left, 1),
        (size.height - 64) / Math.max(bottom - top, 1),
      ),
    );
    setCamera({ x: (-(left + right) * zoom) / 2, y: (-(top + bottom) * zoom) / 2, zoom });
    setHover(null);
  }
  function project(point: GraphPoint) {
    const shift = moved.get(point.id);
    return { ...point, x: point.x + (shift?.x ?? 0), y: point.y + (shift?.y ?? 0) };
  }
  return {
    size,
    camera,
    hover,
    zoom,
    reset,
    save,
    restore,
    frame,
    project,
    bind: {
      ref,
      onPointerDown,
      onPointerMove,
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
      onPointerLeave: () => setHover(null),
      onKeyDown: (e: React.KeyboardEvent<SVGSVGElement>) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        switch (e.key) {
          case "+":
          case "=":
            zoom(1.25);
            break;
          case "-":
            zoom(0.8);
            break;
          case "0":
            reset();
            break;
          case "ArrowUp":
          case "ArrowDown":
          case "ArrowLeft":
          case "ArrowRight": {
            const dx = e.key === "ArrowLeft" ? 45 : e.key === "ArrowRight" ? -45 : 0;
            const dy = e.key === "ArrowUp" ? 45 : e.key === "ArrowDown" ? -45 : 0;
            setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
            break;
          }
          case "Escape":
            if (local) restore();
            setHover(null);
            onPick(null);
            break;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      },
    },
  };
}

export function projectToScreen(p: GraphPoint, c: Camera): GraphPoint {
  return { ...p, x: p.x * c.zoom + c.x, y: p.y * c.zoom + c.y, r: p.r * Math.pow(c.zoom, 0.36) };
}
