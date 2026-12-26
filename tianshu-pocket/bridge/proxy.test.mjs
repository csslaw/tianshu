import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeTest from "node:test";
import * as NodeModule from "node:module";
import * as NodeHttp from "node:http";
import { approved, forward } from "./proxy.mjs";

// Synthetic, non-working tokens. The loopback fixture accepts only exact entries in
// its manifest. No application, real user, workspace file or signing key is used.
const routes = new Map();
const received = [];
const browserHeaders = [];
const cookie = "fake-session=fixture";
let desktop, gateway, host;
function grant(name, changes = {}) {
  const data = {
    version: 1,
    kind: "workspace-file-exact",
    relativePath: "案例/" + name,
    expiresAt: Number.MAX_SAFE_INTEGER,
    ...changes,
  };
  return (
    "/api/assets/" +
    Buffer.from(JSON.stringify(data)).toString("base64url") +
    "." +
    "A".repeat(43) +
    "/" +
    encodeURIComponent(name)
  );
}
function fixture(name, mime, body, changes = {}, headers = {}, status = 200) {
  const url = grant(name, changes);
  routes.set(url, { mime, body, headers, status });
  return url;
}
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
}
function get(path, headers = {}, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = NodeHttp.request(
      { host: "127.0.0.1", port: gateway.address().port, path, method, headers, agent: false },
      (r) => {
        const chunks = [];
        r.on("data", (b) => chunks.push(b));
        r.on("end", () =>
          resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks) }),
        );
        r.on("error", reject);
      },
    );
    req.on("error", reject);
    req.setTimeout(5500, () => req.destroy(Error("fixture timeout")));
    req.end();
  });
}
NodeTest.before(async () => {
  desktop = NodeHttp.createServer((req, res) => {
    received.push({ path: req.url, headers: req.headers });
    const item = routes.get(req.url);
    if (!item || req.headers.cookie !== cookie) {
      res.writeHead(404);
      res.end("private path");
      return;
    }
    let { body, status, headers } = item;
    if (req.headers.range && status === 200 && item.mime === "application/pdf") {
      const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
      if (match) {
        const start = Number(match[1]),
          end = Number(match[2]);
        headers = { ...headers, "Content-Range": "bytes " + start + "-" + end + "/" + body.length };
        body = body.subarray(start, end + 1);
        status = 206;
      }
    }
    res.writeHead(status, {
      "Content-Type": item.mime,
      "Content-Length": Buffer.byteLength(body),
      "Content-Security-Policy": "default-src * 'unsafe-eval' 'unsafe-inline'",
      ...(item.public ? {} : { "Set-Cookie": "private=desktop" }),
      ...headers,
    });
    res.end(body);
  });
  await listen(desktop);
  gateway = NodeHttp.createServer((req, res) => {
    if (req.url === "/check" && process.env.POCKET_BROWSER_FIXTURES === "1") {
      const page = fixture(
        "iframe.html",
        "text/html; charset=utf-8",
        hostile,
        htmlClaim("iframe.html"),
      );
      res.setHeader("Content-Type", "text/html");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self' blob: data:; frame-ancestors 'none'",
      );
      res.end(
        '<!doctype html><iframe sandbox="allow-scripts allow-forms" src="' + page + '"></iframe>',
      );
      return;
    }
    if (
      process.env.POCKET_BROWSER_FIXTURES === "1" &&
      req.headers["sec-fetch-dest"] === "iframe" &&
      req.headers["user-agent"]
    ) {
      browserHeaders.push(req.headers);
      if (
        !["same-origin", "none"].includes(req.headers["sec-fetch-site"]) ||
        (req.headers.origin && req.headers.origin !== "http://" + host)
      ) {
        res.writeHead(403);
        res.end();
        return;
      }
      req.headers = { ...req.headers };
      delete req.headers["sec-fetch-site"];
      if (req.headers.origin) req.headers.origin = "https://" + host;
    }
    forward(req, res, desktop.address().port, cookie);
  });
  await listen(gateway);
  host = "127.0.0.1:" + gateway.address().port;
});
NodeTest.after(async () => {
  for (const server of [gateway, desktop])
    if (server) await new Promise((resolve) => server.close(resolve));
});

NodeTest.test(
  "only immutable public content-hashed client resources use the private WebView cache",
  async () => {
    const path = "/assets/index-A1b2_c3D.js";
    const file = {
      status: 200,
      mime: "text/javascript",
      public: true,
      body: "export const value=1",
      headers: { "Cache-Control": "public, max-age=31536000, immutable", Vary: "Accept-Encoding" },
    };
    routes.set(path, file);
    const result = await get(path);
    NodeAssert.equal(result.headers["cache-control"], "private, max-age=31536000, immutable");
    NodeAssert.equal(result.headers.vary, "Accept-Encoding");
    NodeAssert.equal(result.body.toString(), file.body);
    NodeAssert.match((await get(path, {}, "HEAD")).headers["cache-control"], /no-store/);
    for (const [name, overrides] of [
      ["/assets/client.js", {}],
      ["/assets/brand-a1b2c3d4.js?token=x", {}],
      ["/api/auth/session", {}],
      ["/api/orchestration/shell", {}],
      ["/.well-known/t3/environment", {}],
      ["/assets/image-a1b2c3d4.pdf", {}],
      [path, { status: 404 }],
      [path, { mime: "text/html" }],
      [path, { public: false }],
      [path, { headers: { "Cache-Control": "public, max-age=0" } }],
      [path, { headers: { "Cache-Control": "public, immutable, no-store" } }],
    ]) {
      routes.set(name, { ...file, ...overrides });
      NodeAssert.match((await get(name)).headers["cache-control"], /no-store/, name);
    }
  },
);
NodeTest.test(
  "phone app shell skips the desktop launch animation without changing app code or signed previews",
  async () => {
    const path = "/rooms/fixture";
    const body =
      '<html lang="en"><head><title>Tianshu (Beta)</title><script src="/assets/main-12345678.js"></script></head>' +
      '<body><div id="boot-shell"><div id="boot-shell-card" aria-label="T3 Code splash screen">\n' +
      '<img id="boot-shell-logo" src="/apple-touch-icon.png" /></div></div><script src="/boot-intro.js"></script></body></html>';
    routes.set(path, { body, mime: "text/html; charset=utf-8", status: 200, headers: {} });
    const response = await get(path, { "accept-encoding": "br, gzip" });
    const html = response.body.toString();
    NodeAssert.doesNotMatch(html, /src="\/boot-intro\.js"|id="boot-shell-(?:logo|card)"/);
    NodeAssert.match(html, /src="\/assets\/main-12345678\.js"/);
    NodeAssert.match(html, /<title>天枢随行<\/title>/);
    NodeAssert.match(html, /<html lang="zh-CN">/);
    NodeAssert.equal(received.at(-1).headers["accept-encoding"], "identity");
    NodeAssert.match(response.headers["cache-control"], /no-store/);
    NodeAssert.equal(response.headers["set-cookie"], undefined);
  },
);
const pdf = Buffer.from("%PDF-1.7\nvirtual-content\n%%EOF");
const office = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const zip = Buffer.from("504b0304140000000800", "hex");
const attachmentId = "thread-1-00000000-0000-4000-8000-000000000001";
function attachment(name, mimeType, download = false) {
  const ext = name.split(".").at(-1).toLowerCase();
  return {
    kind: "attachment",
    fileName: name,
    attachmentId: attachmentId + "-" + ext,
    mimeType,
    download,
  };
}
function makeOffice(ext, macro = false) {
  const part = { docx: "word/document.xml", pptx: "ppt/presentation.xml", xlsx: "xl/workbook.xml" }[
    ext
  ];
  return NodeChildProcess.execFileSync("/usr/bin/python3", [
    "-I",
    "-S",
    "-B",
    "-c",
    `
import io,sys,zipfile
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w',zipfile.ZIP_DEFLATED) as z:
 z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/'+sys.argv[1]+'" ContentType="'+sys.argv[2]+'.main+xml"/></Types>')
 z.writestr(sys.argv[1],'<fixture/>')
 if sys.argv[3]=='1':z.writestr('vbaProject.bin','blocked')
sys.stdout.buffer.write(buf.getvalue())`,
    part,
    office[ext],
    macro ? "1" : "0",
  ]);
}
const htmlClaim = (entryFileName) => ({
  kind: "workspace-file",
  entryFileName,
  baseRelativePath: "案例",
});
const hostile =
  '<!doctype html><html><head><base href="/api/"><meta http-equiv="refresh" content="0;url=/secret"><style>@import "/secret"</style></head>' +
  '<body onload="fetch(1)"><h1>文件标题</h1><script>parent.postMessage("oops","*")</script>' +
  '<a href="/other">只保留文字</a><object data="/secret"></object><iframe src="/secret"></iframe>' +
  '<form action="/other"><button>确认</button></form><img src="/other" onerror="alert(1)">' +
  '<svg><a href="/other"><script>fetch(2)</script></a></svg><p style="background:url(/secret)">正文</p>' +
  '<table><tr><td colspan="2" onclick="alert(1)">表格</td></tr></table><pre>&lt;script&gt;</pre></body></html>';

NodeTest.test(
  "document previews, revisions and PDF byte ranges preserve the signed path",
  async () => {
    const name = "案卷 #1 + Q&A (05) '甲'.PDF";
    const url = fixture(name, "application/pdf", pdf, {
      kind: "media-file-exact",
      filePath: "/dummy/" + name,
    });
    NodeAssert.equal(approved(url, "GET"), true);
    const result = await get(url + "?file-revision=1%3A2%3A3%3A4%3A5", {
      "sec-fetch-dest": "empty",
      origin: "https://" + host,
      cookie: "not=forwarded",
      "accept-encoding": "gzip",
    });
    NodeAssert.equal(result.status, 200);
    NodeAssert.deepEqual(result.body, pdf);
    NodeAssert.equal(received.at(-1).path, url);
    NodeAssert.equal(received.at(-1).headers.cookie, cookie);
    NodeAssert.equal(received.at(-1).headers["accept-encoding"], "identity");
    NodeAssert.equal(result.headers["set-cookie"], undefined);
    NodeAssert.equal(result.headers["x-content-type-options"], "nosniff");
    NodeAssert.match(result.headers["cache-control"], /no-store/);
    NodeAssert.equal((await get(url, {}, "HEAD")).body.length, 0);
    for (const [start, end] of [
      [0, 7],
      [8, 15],
      [1, 3],
      [0, 1],
    ]) {
      const r = await get(url, { range: "bytes=" + start + "-" + end });
      NodeAssert.equal(r.status, 206);
      NodeAssert.deepEqual(r.body, pdf.subarray(start, end + 1));
      NodeAssert.equal(r.headers["content-range"], "bytes " + start + "-" + end + "/" + pdf.length);
    }
    for (const [key, mime] of Object.entries(office)) {
      const archive = makeOffice(key);
      const name = "演示." + key;
      for (const receivedType of [mime, "application/octet-stream"]) {
        for (const claims of [
          { kind: "media-file-exact", filePath: "/fixture/" + name },
          attachment(name, mime),
        ]) {
          const route = fixture(name, receivedType, archive, claims);
          const res = await get(route + "?workspace-revision=change-1", {
            "sec-fetch-site": "same-origin",
            "sec-fetch-dest": "empty",
          });
          NodeAssert.equal(res.status, 200);
          NodeAssert.deepEqual(res.body, archive);
          NodeAssert.equal(res.headers["content-type"], mime);
        }
      }
    }
    const img = fixture("icon", "image/png", Buffer.from("89504e470d0a1a0a", "hex"), {
      kind: "project-favicon",
    });
    NodeAssert.equal((await get(img, { "sec-fetch-dest": "image" })).status, 200);
  },
);
NodeTest.test("HTML grant is restricted to its entry and rebuilt as a static sandbox", async () => {
  for (const name of ["报告.htm", "文件.html"]) {
    const url = fixture(name, "text/html; charset=utf-8", hostile, htmlClaim(name));
    const result = await get(url + "?file-revision=123-456%3A10", { "sec-fetch-dest": "iframe" });
    NodeAssert.equal(result.status, 200);
    const policy = result.headers["content-security-policy"];
    for (const part of [
      "default-src 'none'",
      "sandbox",
      "script-src 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
      "base-uri 'none'",
    ])
      NodeAssert.ok(policy.split("; ").includes(part));
    const text = result.body.toString();
    NodeAssert.match(text, /<h1>文件标题<\/h1>/);
    NodeAssert.match(text, /colspan="2">表格/);
    NodeAssert.match(text, /&lt;script&gt;/);
    NodeAssert.doesNotMatch(
      text,
      /<(?:script|iframe|form|svg|link|base|object|img|a\s)|onload|onclick|http-equiv|secret|fetch\(|href=|src=|postMessage/i,
    );
    NodeAssert.equal(Number(result.headers["content-length"]), result.body.length);
    NodeAssert.equal(result.headers["referrer-policy"], "no-referrer");
    const before = received.length;
    for (const next of ["other.html", "sibling.pdf", "file.png", "sub/test.html"]) {
      NodeAssert.equal((await get(url.slice(0, url.lastIndexOf("/") + 1) + next)).status, 403);
    }
    NodeAssert.equal(received.length, before);
  }
  const file = fixture("附件.html", "text/html", hostile, attachment("附件.html", "text/html"));
  NodeAssert.equal((await get(file)).status, 200);
});
NodeTest.test(
  "unapproved grants, paths, request sources and destinations fail before the desktop",
  async () => {
    const url = grant("x.pdf");
    const base = url.slice(0, url.lastIndexOf("/") + 1);
    const count = received.length;
    for (const input of [
      grant("x.doc"),
      grant("x.js"),
      grant("x.zip"),
      grant("x.exe"),
      grant("x.svg"),
      grant("x.xlsm"),
      grant("x.pdf", { download: true }),
      grant("x.pdf", { expiresAt: 0 }),
      grant("x.pdf", { kind: "github-media" }),
      grant("x.pdf", { relativePath: "mismatch.pdf" }),
      grant("x.html", { kind: "workspace-file" }),
      grant("x.html", { ...attachment("x.html", "text/html"), renderIntent: "mcp-app" }),
      base + "..",
      base + "a%2Fb.pdf",
      base + "a%5Cb.pdf",
      base + "a%252Fb.pdf",
      base + "%78.pdf",
      base + "%QQ.pdf",
      url + "?url=http://127.0.0.1/",
      url + "?file-revision=A&redirect=1",
      url.replace(".AAA", ".AA"),
      "/api/assets/not.signed/a.html",
    ])
      NodeAssert.equal((await get(input)).status, 403);
    for (const headers of [
      { origin: "null" },
      { origin: "https://else.invalid" },
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-dest": "document" },
      { "sec-fetch-dest": "script" },
      { range: "bytes=1-5,8-10" },
    ]) {
      NodeAssert.equal((await get(url, headers)).status, 403);
    }
    NodeAssert.equal((await get(url, {}, "POST")).status, 403);
    NodeAssert.equal(received.length, count);
  },
);
NodeTest.test(
  "only approved upstream MIME and status are accepted, no redirect, download or body leakage",
  async () => {
    for (const [name, mime, body, headers = {}, status = 200] of [
      ["x.pdf", "text/html", hostile],
      ["x.docx", "application/octet-stream", zip],
      ["x.docx", office.xlsx, zip],
      ["x.docx", office.docx, Buffer.from("bad file")],
      ["x.pdf", "application/pdf", Buffer.from("not a PDF")],
      ["x.png", "image/svg+xml", hostile],
      ["x.html", "text/html; charset=utf-7", hostile],
      ["x.pdf", "application/pdf", pdf, { "Content-Disposition": "attachment" }],
      ["x.pdf", "application/pdf", pdf, { "Content-Encoding": "gzip" }],
      ["x.pdf", "application/pdf", pdf, { Location: "/secret" }, 302],
      ["x.pdf", "application/pdf", pdf, {}, 304],
      ["x.pdf", "application/pdf", pdf, { "Content-Range": "bytes 0-1/40" }, 206],
    ]) {
      const url = fixture(name, mime, body, {}, headers, status);
      const res = await get(url);
      NodeAssert.equal(res.status, 403, name + " " + mime + " " + status);
      NodeAssert.equal(res.headers.location, undefined);
      NodeAssert.equal(res.body.length, 0);
    }
    NodeAssert.equal(
      received.some((r) => r.path === "/secret"),
      false,
    );
    const unknown = await get(grant("not-in-fixture.pdf"));
    NodeAssert.equal(unknown.status, 404);
    NodeAssert.equal(unknown.body.length, 0);
  },
);
NodeTest.test(
  "signed markdown, CSV and plain text attachment previews only return inert UTF-8",
  async () => {
    for (const [ext, mime] of [
      ["md", "text/markdown"],
      ["markdown", "text/x-markdown"],
      ["csv", "text/csv"],
      ["txt", "text/plain"],
    ]) {
      const name = "试验 文档." + ext;
      const payload = Buffer.from("标题,第二列\n中文,<script>not code</script>");
      const disposition = { "Content-Disposition": 'attachment; filename="fixture.' + ext + '"' };
      const url = fixture(name, mime, payload, attachment(name, mime, true), disposition);
      let r = await get(url, { range: "bytes=0-1048576", "sec-fetch-dest": "empty" });
      NodeAssert.equal(r.status, 206);
      NodeAssert.equal(r.headers["content-type"], "text/plain; charset=utf-8");
      NodeAssert.equal(r.headers["content-disposition"], undefined);
      NodeAssert.equal(r.headers["x-content-type-options"], "nosniff");
      NodeAssert.equal(
        r.headers["content-range"],
        "bytes 0-" + (payload.length - 1) + "/" + payload.length,
      );
      NodeAssert.deepEqual(r.body, payload);
      NodeAssert.equal((await get(url, { "sec-fetch-dest": "iframe" })).status, 403);
      r = await get(url, { range: "bytes=1-2" });
      NodeAssert.equal(r.status, 206);
      NodeAssert.deepEqual(r.body, payload.subarray(1, 3));
      NodeAssert.equal((await get(url, { range: "bytes=999-1000" })).status, 416);
      const exact = fixture(
        name,
        "application/octet-stream",
        payload,
        { kind: "media-file-exact", filePath: "/folder/" + name, download: true },
        disposition,
      );
      r = await get(exact);
      NodeAssert.equal(r.status, 200);
      NodeAssert.deepEqual(r.body, payload);
      NodeAssert.equal(r.headers["content-type"], "text/plain; charset=utf-8");
      const generic = fixture(
        name,
        "application/octet-stream",
        payload,
        attachment(name, "application/octet-stream", true),
        disposition,
      );
      NodeAssert.equal((await get(generic)).status, 200);
    }
    const image = fixture(
      attachmentId + ".png",
      "image/png",
      Buffer.from("89504e470d0a1a0a", "hex"),
      { kind: "attachment", attachmentId },
    );
    NodeAssert.equal((await get(image)).status, 200);
    const pdfUrl = fixture(
      "对话.pdf",
      "application/pdf",
      pdf,
      attachment("对话.pdf", "application/pdf"),
    );
    NodeAssert.deepEqual((await get(pdfUrl)).body, pdf);
  },
);
NodeTest.test(
  "text and Office paths reject binaries, forged extensions and incompatible internal formats",
  async () => {
    for (const body of [
      Buffer.from([0xff, 0xf1, 0x00]),
      Buffer.from([0xc0, 0x80]),
      Buffer.from("abc\0def"),
    ]) {
      const url = fixture(
        "test.md",
        "application/octet-stream",
        body,
        attachment("test.md", "text/markdown", true),
      );
      NodeAssert.equal((await get(url, { range: "bytes=0-1" })).status, 422);
    }
    const wrong = attachment("report.txt", "text/plain", true);
    NodeAssert.equal(
      approved(grant("report.txt", { ...wrong, attachmentId: attachmentId + "-js" }), "GET"),
      false,
    );
    NodeAssert.equal(
      approved(grant("report.txt", { ...wrong, mimeType: "text/javascript" }), "GET"),
      false,
    );
    NodeAssert.equal(
      approved(grant("report.txt", { ...wrong, fileName: "other.txt" }), "GET"),
      false,
    );
    NodeAssert.equal(
      approved(grant("report.md", { kind: "workspace-file", entryFileName: "report.md" }), "GET"),
      false,
    );
    NodeAssert.equal(
      (
        await get(
          fixture("file.md", "text/html", hostile, attachment("file.md", "text/plain", true)),
        )
      ).status,
      403,
    );
    NodeAssert.equal(
      (await get(fixture("file.docx", "application/octet-stream", makeOffice("pptx")))).status,
      403,
    );
    NodeAssert.equal(
      (await get(fixture("file.docx", office.docx, makeOffice("docx", true)))).status,
      403,
    );
    NodeAssert.equal((await get(fixture("file.pdf", "application/octet-stream", pdf))).status, 403);
  },
);
// Opt-in, with the web project's installed Playwright. Only the synthetic local
// gateway is reachable; no real pairing or desktop instance is involved.
NodeTest.test(
  "Chromium sandboxed iframe uses same-origin navigation and never loads child resources",
  { skip: process.env.POCKET_BROWSER_FIXTURES !== "1" },
  async () => {
    const { chromium } = NodeModule.createRequire(
      new URL("../../apps/web/package.json", import.meta.url),
    )("playwright");
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      const page = await browser.newPage({ isMobile: true, viewport: { width: 380, height: 745 } });
      const seen = [];
      const local = "http://" + host;
      await page.route("**/*", (route) => {
        const u = new URL(route.request().url());
        seen.push(u.pathname);
        if (
          u.origin !== local ||
          !(u.pathname === "/check" || u.pathname.startsWith("/api/assets/"))
        )
          return route.abort();
        return route.continue();
      });
      await page.goto(local + "/check");
      NodeAssert.equal(browserHeaders.length, 1);
      NodeAssert.equal(browserHeaders[0]["sec-fetch-site"], "same-origin");
      NodeAssert.equal(
        await page.frameLocator("iframe").locator("h1").textContent({ timeout: 3000 }),
        "文件标题",
      );
      NodeAssert.equal(
        await page.evaluate(() => document.querySelector("iframe").contentDocument === null),
        true,
      );
      NodeAssert.equal(seen.filter((p) => p === "/secret" || p === "/other").length, 0);
      NodeAssert.equal(seen.length, 2);
    } finally {
      await browser.close();
    }
  },
);
