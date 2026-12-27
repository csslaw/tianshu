import type { KnowledgeGraph, localLayout, Point } from "./knowledgeGraphLayout";

export interface GraphSize {
  readonly width: number;
  readonly height: number;
}
export interface Camera extends Point {
  readonly zoom: number;
}
export const fit: Camera = { x: 0, y: 0, zoom: 1 };

export function zoomAt(camera: Camera, ratio: number, anchor: Point): Camera {
  const zoom = Math.max(0.35, Math.min(10, camera.zoom * ratio));
  return {
    zoom,
    x: anchor.x + ((camera.x - anchor.x) * zoom) / camera.zoom,
    y: anchor.y + ((camera.y - anchor.y) * zoom) / camera.zoom,
  };
}

export interface GraphPoint extends Point {
  readonly id: string;
  readonly r: number;
  readonly degree: number;
}

function spread(
  points: GraphPoint[],
  width: number,
  height: number,
  pinned = 0,
  reserved: readonly Rect[] = [],
) {
  // Resolve collisions in screen pixels once, before zoom and pan.
  const padding = Math.min(19, Math.sqrt((width * height * 3) / points.length) * 0.38);
  const cell = 56;
  for (let k = 0; k < 17; k++) {
    const gap = padding * Math.min(1, (17 - k) / 6);
    let overlap = false;
    const bins = new Map<number, number[]>();
    for (let i = 0; i < points.length; i++) {
      // On tight screens give dots precedence over optional labels in the last two passes.
      if (i >= pinned && k < 15) {
        for (const box of reserved) {
          const p = points[i]!;
          const dx = p.x - box.x,
            dy = p.y - box.y;
          const px = box.halfWidth + p.r + 3 - Math.abs(dx);
          const py = box.halfHeight + p.r + 3 - Math.abs(dy);
          if (px <= 0 || py <= 0) continue;
          const x = p.x + Math.sign(dx || 1) * px;
          const y = p.y + Math.sign(dy || 1) * py;
          if ((px < py || Math.abs(y) > height) && Math.abs(x) < width) points[i] = { ...p, x };
          else points[i] = { ...p, y: Math.max(-height, Math.min(height, y)) };
          overlap = true;
        }
      }
      const a = points[i]!;
      const x = Math.floor(a.x / cell);
      const y = Math.floor(a.y / cell);
      const key = x + y * 65536;
      for (let row = -1; row <= 1; row++)
        for (let col = -1; col <= 1; col++) {
          const indices = bins.get(key + row * 65536 + col);
          if (!indices || i < pinned) continue;
          for (const j of indices) {
            const left = points[i]!,
              right = points[j]!;
            const dx = left.x - right.x || 0.01,
              dy = left.y - right.y || 0.01;
            const min = left.r + right.r + gap;
            if (dx * dx + dy * dy >= min * min) continue;
            const distance = Math.hypot(dx, dy);
            const shift = (min - distance) / (2 * distance);
            if (min - distance > 0.1) overlap = true;
            const move = (p: GraphPoint, t: number) => ({
              ...p,
              x: Math.max(-width, Math.min(width, p.x + t * dx)),
              y: Math.max(-height, Math.min(height, p.y + t * dy)),
            });
            points[i] = move(left, j < pinned ? shift * 2 : shift);
            if (j >= pinned) points[j] = move(right, -shift);
          }
        }
      const group = bins.get(key);
      if (group) group.push(i);
      else bins.set(key, [i]);
    }
    if (!overlap) break;
  }
}

export function graphScene(
  graph: KnowledgeGraph,
  size: GraphSize,
  settings: {
    readonly local: ReturnType<typeof localLayout> | null;
    readonly allLinks?: boolean;
    readonly measure: (text: string) => number;
    readonly orphans: boolean;
    readonly nodeSize: number;
  },
) {
  const { local, orphans, nodeSize, measure } = settings;
  const root = local?.points[0]?.id;
  if (!size.width || !size.height) return { points: [], links: [] };
  const visibleCount = local?.points.length ?? graph.order;
  const small = visibleCount <= 15;
  const width = Math.max(
    1,
    size.width * 0.5 -
      (small ? Math.min(size.width * 0.17, 108) : Math.min(size.width * 0.085, 41)),
  );
  const height = Math.max(
    1,
    size.height * 0.5 -
      (small ? Math.min(50, size.height * 0.16) : Math.min(30, size.height * 0.08)),
  );
  const points: GraphPoint[] = [];
  const sparse = visibleCount < 30;
  const base = sparse ? 5.1 : 2.5;
  const density = Math.min(
    1,
    sparse ? Math.max(0.6, Math.min(size.width, size.height) / 600) : 1,
    Math.max(0.3, Math.sqrt((size.width * size.height) / visibleCount) / 32),
  );
  function place(id: string, u: number, v: number) {
    const degree = graph.degree(id);
    const weight = (degree + graph.getNodeAttribute(id, "incoming")) / 2;
    const r = (base + Math.min(7, Math.sqrt(weight) * 1.38)) * nodeSize * density;
    points.push({ id, x: width * u, y: height * v, r, degree });
  }
  if (local) {
    for (const p of local.points) place(p.id, p.x, p.y);
  } else {
    const linked = graph.filterNodes((id) => graph.degree(id) > 0);
    const loose =
      orphans || !linked.length ? graph.filterNodes((id) => graph.degree(id) === 0) : [];
    const extent = loose.length
      ? Math.max(0.52, Math.min(0.91, Math.sqrt(linked.length / graph.order) * 0.96))
      : 1;
    if (linked.length) {
      const axis = (key: "x" | "y") => {
        const values = linked.map((id) => graph.getNodeAttribute(id, key));
        const low = Math.min(...values),
          high = Math.max(...values);
        return (value: number) => (2 * value - high - low) / Math.max(high - low, 0.001);
      };
      const x = axis("x"),
        y = axis("y");
      for (const id of linked) {
        const node = graph.getNodeAttributes(id);
        const density = linked.length < 12 ? 0.82 : 1;
        place(id, x(node.x) * extent * density, y(node.y) * extent * density);
      }
    }
    loose.forEach((id, i) => {
      const angle = i * 2.399963 + 0.57;
      const radius = linked.length
        ? extent + (1 - extent) * Math.sqrt((i + 1) / loose.length)
        : loose.length === 1
          ? 0
          : Math.sqrt((i + 0.25) / loose.length);
      place(id, Math.cos(angle) * radius, Math.sin(angle) * radius);
    });
  }
  spread(points, width, height, root ? 1 : 0);
  points.sort(
    (a, b) => Number(b.id === root) - Number(a.id === root) || b.r - a.r || b.degree - a.degree,
  );
  if (points.length > 25) {
    // Reserve names for hubs once at fit zoom. Pan and hover must never shift the nodes.
    const anchors = points.slice(
      0,
      Math.min(16, Math.ceil((size.width * size.height) / 48000) + 3),
    );
    const reserved = graphLabels(
      anchors,
      size,
      null,
      new Set(),
      1,
      1,
      (id) => graph.getNodeAttribute(id, "node").title,
      measure,
    );
    spread(points, width, height, anchors.length, reserved);
  }
  const links = local
    ? settings.allLinks
      ? local.links
      : local.paths
    : graph.mapEdges((_, link) => link);
  return { points, links };
}

interface Rect extends Point {
  readonly halfWidth: number;
  readonly halfHeight: number;
}
interface Label extends Rect {
  readonly id: string;
  readonly text: string;
}
const intersects = (a: Rect, b: Rect) =>
  Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth &&
  Math.abs(a.y - b.y) < a.halfHeight + b.halfHeight;

export function graphLabels(
  points: readonly GraphPoint[],
  size: GraphSize,
  focus: string | null,
  near: ReadonlySet<string>,
  density: number,
  zoom: number,
  title: (id: string) => string,
  measure: (text: string) => number,
) {
  const labels: Label[] = [];
  const visible = points.filter(
    (p) => Math.abs(p.x) < size.width / 2 && Math.abs(p.y) < size.height / 2,
  );
  const obstacles = visible
    .filter((p) => !focus || p.id === focus || near.has(p.id))
    .map((p) => ({ x: p.x, y: p.y, halfWidth: p.r + 2, halfHeight: p.r + 2 }));
  const budget = Math.round(
    (points.length < 25
      ? points.length
      : ((size.width * size.height) / 20600) * Math.pow(zoom, 1.18)) * density,
  );
  const ordered = focus
    ? visible
        .filter((p) => p.id === focus || near.has(p.id))
        .sort((a, b) => Number(b.id === focus) - Number(a.id === focus))
    : visible;
  for (const p of ordered) {
    const primary = p.id === focus;
    if (!primary && (density === 0 || (!focus && labels.length >= budget))) break;
    const text = title(p.id);
    const maxWidth = Math.min(
      Math.max(12, size.width - 24),
      primary ? 310 : focus || zoom > 1.5 ? 190 : 148,
    );
    const widths = primary || (!focus && labels.length < 12) ? [maxWidth, 96, 66] : [maxWidth];
    for (const width of widths) {
      let short = text;
      if (measure(text) > width) {
        const chars = Array.from(text);
        let n = Math.min(chars.length, Math.ceil(width / 3));
        while (n > 0 && measure(chars.slice(0, n).join("") + "…") > width) n--;
        short = chars.slice(0, n).join("") + "…";
      }
      const halfWidth = measure(short) / 2 + 3;
      const halfHeight = 9;
      const dx = p.r + halfWidth + 4,
        dy = p.r + halfHeight + 4;
      const positions = [
        [0, dy],
        [0, -dy],
        [dx, 0],
        [-dx, 0],
        [dx * 0.86, dy],
        [-dx * 0.86, dy],
        [dx * 0.86, -dy],
        [-dx * 0.86, -dy],
      ] as const;
      for (const [x, y] of positions) {
        const label = { id: p.id, text: short, x: p.x + x, y: p.y + y, halfWidth, halfHeight };
        if (
          Math.abs(label.x) + halfWidth > size.width / 2 - 2 ||
          Math.abs(label.y) + halfHeight > size.height / 2 - 2
        )
          continue;
        if (labels.some((l) => intersects(label, l)) || obstacles.some((o) => intersects(label, o)))
          continue;
        labels.push(label);
        break;
      }
      if (labels.at(-1)?.id === p.id) break;
    }
  }
  return labels;
}
