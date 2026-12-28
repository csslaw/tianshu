// The opaque iframe gets a private port, the module and a text snapshot. No network, app
// storage, file URLs, provider keys or Tianshu RPC are exposed to the upstream client.
export function readerFrame(runtime: string) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- A script-only document with no UI strings.
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none'">
<style>html,body,#mygo{margin:0;height:100%;overflow:hidden;overscroll-behavior:contain}</style>
<div id="mygo"></div>
<script>${runtime.replaceAll(/<\/script/gi, "<\\/script")}</script>
<script>
// MyGo reads its locale from storage even in read-only web builds.
Object.defineProperty(window, "localStorage", {
  value: Object.freeze({ getItem: () => null, setItem() {}, removeItem() {} })
});
// MyGo supplies new Function("") as a no-op catch handler. Allow only that
// empty callback and keep script evaluation disabled by the frame policy.
Object.defineProperty(window, "Function", {
  value: function(...args) {
    if (args.length === 1 && args[0] === "") return () => {};
    throw new TypeError("Dynamic scripts are disabled");
  }
});
window.addEventListener("message", async function start(event) {
  if (event.source !== parent || event.data !== "alma:init" || !event.ports.length) return;
  window.removeEventListener("message", start);
  const port = event.ports[0];
  const fail = () => port.postMessage("failed");
  window.addEventListener("error",fail);
  window.addEventListener("unhandledrejection",fail);
  window.addEventListener("keydown",e=>{if(e.key==="Escape")port.postMessage("close")});
  const { binary, reading, dark } = await new Promise(resolve => {
    port.onmessage = event => resolve(event.data);
  });
  const applyTheme = dark => {
    document.documentElement.dataset.mygoTheme = dark ? "dark" : "light";
  };
  applyTheme(dark);
  port.onmessage = event => applyTheme(event.data);
  window.tianshuInitial = reading;
  window.tianshuPainted = (count, dark) => requestAnimationFrame(()=>port.postMessage({ count, dark }));
  try {
    const go = new Go();
    const packed = new Response(binary).body.pipeThrough(new DecompressionStream("gzip"));
    const result = await WebAssembly.instantiateStreaming(new Response(packed,{headers:{"Content-Type":"application/wasm"}}),go.importObject);
    await go.run(result.instance);
    fail();
  } catch { fail(); }
});
</script>`;
}
