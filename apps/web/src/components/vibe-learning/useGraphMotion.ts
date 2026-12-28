import { useEffect, useState } from "react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import type { KnowledgeGraph, Point } from "./knowledgeGraphLayout";
import type { GraphPoint } from "./knowledgeGraphView";

interface Spring extends Point {
  readonly vx: number;
  readonly vy: number;
  readonly pull: number;
}

interface Drag {
  readonly id: string;
  readonly held: boolean;
  readonly moving: boolean;
  readonly offsets: ReadonlyMap<string, Spring>;
}

const rest = { x: 0, y: 0, vx: 0, vy: 0, pull: 0 };

function begin(graph: KnowledgeGraph, id: string) {
  const offsets = new Map<string, Spring>([[id, rest]]);
  graph.forEachNeighbor(id, (other) => {
    offsets.set(other, { ...rest, pull: 0.32 / Math.sqrt(graph.degree(other)) });
  });
  return offsets;
}

function advance(drag: Drag, elapsed: number): Drag | null {
  const offsets = new Map(drag.offsets);
  // Substep long frames to keep the spring stable after a missed paint.
  const steps = Math.max(1, Math.ceil(elapsed * 120));
  const dt = elapsed / steps;
  let moving = false;
  for (let n = 0; n < steps; n++) {
    const handle = offsets.get(drag.id)!;
    const tension = 1 / (1 + Math.hypot(handle.x, handle.y) / 210);
    moving = false;
    for (const [id, p] of offsets) {
      if (drag.held && id === drag.id) continue;
      const dx = handle.x * tension * p.pull - p.x;
      const dy = handle.y * tension * p.pull - p.y;
      const vx = p.vx + (310 * dx - 21 * p.vx) * dt;
      const vy = p.vy + (310 * dy - 21 * p.vy) * dt;
      offsets.set(id, { x: p.x + vx * dt, y: p.y + vy * dt, vx, vy, pull: p.pull });
      if (dx * dx + dy * dy > 0.0025 || vx * vx + vy * vy > 0.25) moving = true;
    }
  }
  return moving || drag.held ? { ...drag, offsets, moving } : null;
}

export function useGraphMotion(graph: KnowledgeGraph, ready: boolean) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [intro, setIntro] = useState(() => (reduced ? 1 : 0));
  const entering = ready && intro < 1 && !reduced;
  const running = entering || (!reduced && !!drag?.moving);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only subscribe to the display clock while a force is settling.
  useEffect(() => {
    if (!running) return;
    let last = performance.now();
    function step(now: number) {
      const dt = Math.max(0, Math.min(0.25, (now - last) / 1000));
      last = now;
      if (entering) setIntro((t) => Math.min(1, t + dt / 0.72));
      else setDrag((s) => (s?.moving ? advance(s, dt) : s));
      frame = requestAnimationFrame(step);
    }
    let frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [running, entering]);

  function move(id: string, dx: number, dy: number) {
    setIntro(1);
    setDrag((s) => {
      const offsets = s?.id === id ? new Map(s.offsets) : begin(graph, id);
      const p = offsets.get(id)!;
      offsets.set(id, { ...rest, x: p.x + dx, y: p.y + dy });
      return { id, offsets, held: true, moving: !reduced };
    });
  }

  function release() {
    setDrag((s) => (s?.held && !reduced ? { ...s, held: false, moving: true } : null));
  }

  function reset() {
    setDrag(null);
    setIntro(1);
  }

  function project(p: GraphPoint) {
    if (entering) {
      const t = intro * (9 + (p.degree % 5) * 0.7);
      const scale = 1 - 0.13 * Math.exp(-t * 0.7) * (Math.cos(t) + 0.7 * Math.sin(t));
      return { ...p, x: p.x * scale, y: p.y * scale };
    }
    const d = !reduced || (drag?.held && p.id === drag.id) ? drag?.offsets.get(p.id) : undefined;
    return d ? { ...p, x: p.x + d.x, y: p.y + d.y } : p;
  }

  return { move, release, reset, project, running, displaced: running || !!drag?.held };
}
