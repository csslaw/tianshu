// One history per pairing. Never retain the source snapshot, message text or titles.
const DAY = 24 * 60 * 60 * 1000;
const LIMIT = 80;
const active = new Set(["running", "queued", "approval", "input"]);
const terminal = new Set(["completed", "failed", "stopped"]);
const groups = new Set(["room", "wf", "swarm"]);
const text = (value) => (typeof value === "string" ? value : "");

// Tianshu v2 assigns an ordinal starting at 1 for each thread.
function ordinal(run) {
  const n = Number(/^run:thread:.+:ordinal:(\d+)$/.exec(run)?.[1]);
  return Number.isSafeInteger(n) ? n : 0;
}

function changed(before, next, member, since, now) {
  const { phase, run, updated } = next;
  const fresh = updated > since && updated <= now;
  const different = before && run && run !== before.run;
  if (!before && !fresh) return false;
  if (before?.phase === phase && !different) return false;
  if (phase === "approval" || phase === "input") return true;
  if (phase !== "failed" && (phase !== "completed" || member)) return false;
  if (run && run === before?.settled) return false;
  if (active.has(before?.phase)) return true;
  // A short turn may start and finish between observations. For a newly visible
  // conversation require evidence of a fresh first run, not a restored history.
  if (!before?.run) return fresh && ordinal(run) === 1;
  if (!different) return false;
  const previousOrdinal = ordinal(before.run),
    nextOrdinal = ordinal(run);
  return previousOrdinal && nextOrdinal ? nextOrdinal > previousOrdinal : updated > before.updated;
}

export function createHistory() {
  let previous, environment, since;
  let events = [];

  function trim(now) {
    events = events.filter((event) => event.at > now - DAY && event.at <= now).slice(0, LIMIT);
  }

  function record(data) {
    if (!Array.isArray(data?.threads)) return;
    const now = Date.now();
    const current = text(data.environmentId);
    const baseline = !previous || current !== environment;
    if (baseline) events = [];
    const next = new Map(),
      observed = [];
    for (const row of data.threads) {
      const id = text(row?.id),
        phase = text(row?.phase);
      if (!id || next.has(id) || !(phase === "idle" || active.has(phase) || terminal.has(phase)))
        continue;
      const before = baseline ? undefined : previous.get(id);
      const run = text(row.runId);
      const updated = Date.parse(text(row.updatedAt)) || 0;
      // A delayed old snapshot must not make a settled turn appear new again.
      // A running parent can temporarily carry a child's newer timestamp.
      if (
        before &&
        !active.has(before.phase) &&
        ((updated > 0 && updated < before.updated) ||
          (terminal.has(phase) && ordinal(run) > 0 && ordinal(run) < ordinal(before.settled)))
      ) {
        next.set(id, before);
        continue;
      }
      const settled = terminal.has(phase) && run ? run : before?.settled;
      const sample = { phase, run, updated, settled };
      next.set(id, sample);
      if (baseline || observed.length >= LIMIT) continue;
      const groupKind = groups.has(row.groupKind)
        ? row.groupKind
        : /^thread:(room|wf|swarm):/.exec(id)?.[1];
      const room = groupKind === "room" && text(row.roomId) && id === "room:" + row.roomId;
      const member = !room && !!(groupKind || text(row.groupKind) || text(row.parentId));
      if (changed(before, sample, member, since, now)) {
        observed.push({
          threadId: id,
          phase,
          at: now,
          ...(groupKind ? { groupKind } : {}),
          ...(room ? { roomId: row.roomId } : {}),
        });
      }
    }
    previous = next;
    since = now;
    environment = current;
    // The status feed is already ordered by most recently updated thread.
    events = observed.concat(events);
    trim(now);
  }

  function recent() {
    trim(Date.now());
    return events.map((event) => ({ ...event }));
  }

  return { record, recent };
}
