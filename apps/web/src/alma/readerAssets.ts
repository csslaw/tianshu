import source from "../../../../integrations/alma/source.json";

// An unbuilt checkout and a stale local build both use the complete Tianshu timeline.
const version = Object.values(
  import.meta.glob<string>("./compiled/version.txt", {
    import: "default",
    query: "?raw",
    eager: true,
  }),
)[0];
const bundle = Object.values(
  import.meta.glob<string>("./compiled/reader.bin", {
    import: "default",
    query: "?url&no-inline",
    eager: true,
  }),
)[0];
const notices = Object.values(
  import.meta.glob<string>("./compiled/licenses.txt", {
    import: "default",
    query: "?url&no-inline",
    eager: true,
  }),
)[0];
const runtime = Object.values(
  import.meta.glob<string>("./compiled/runtime.txt", { import: "default", query: "?raw" }),
)[0];

export const readerAssets =
  version === source.commit && bundle && runtime && notices ? { bundle, runtime, notices } : null;
