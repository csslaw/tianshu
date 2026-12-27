import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import JSZip from "jszip";
import { preview } from "./preview.mjs";

const base = "/pocket/artifacts";
const list = base + "?threadId=thread%3Aa";
const root = "/example/fixtures/project";
const scopes = ["filesystem:read", "orchestration:read"];
const mockCookie = "t3=fake";
async function pack(entries) {
  const zip = new JSZip();
  for (const [p, data] of Object.entries(entries)) zip.file(p, data);
  return zip.generateAsync({ type: "nodebuffer" });
}
function harness(t, files, fileRoot = root) {
  const thread = { id: "thread:a", projectId: "project", title: "<script>invalid</script>" };
  const shell = {
    projects: [{ id: "project", workspaceRoot: root, title: "测试" }],
    threads: [
      thread,
      { ...thread, id: "thread:b", title: "另一个" },
      { ...thread, id: "thread:z", projectId: "other" },
    ],
  };
  const requests = [];
  const projection = {
    thread,
    messages: [
      {
        role: "assistant",
        text: Object.keys(files)
          .map((x) => "[文件](" + x + ")")
          .join("\n"),
      },
    ],
    turnItems: [],
  };
  const session = { authenticated: true, permissions: scopes };
  let version = 10n;
  const stat = (p) => {
    const bytes = files[p.slice(fileRoot.length + 1)];
    if (!p.startsWith(fileRoot + "/") || !bytes) throw Error();
    return {
      isFile: () => true,
      uid: BigInt(process.getuid()),
      nlink: p.endsWith("hard.md") ? 2n : 1n,
      dev: 5n,
      ino: 6n,
      size: BigInt(bytes.length),
      mtimeNs: version,
      ctimeNs: version,
    };
  };
  t.mock.method(NodeFSP.default, "realpath", async (p) =>
    p.endsWith("link.md") ? "/outside/link.md" : p,
  );
  t.mock.method(NodeFSP.default, "lstat", async (p) => stat(p));
  t.mock.method(NodeFSP.default, "open", async (p) => ({
    stat: async () => stat(p),
    read: async (buf, offset, len, pos) => ({
      bytesRead: files[p.slice(fileRoot.length + 1)].copy(buf, offset, pos, pos + len),
    }),
    close: async () => {},
  }));
  t.mock.method(globalThis, "fetch", async (uri, opt) => {
    const path = uri.pathname;
    requests.push(path);
    NodeAssert.equal(uri.origin, "http://127.0.0.1:1234");
    NodeAssert.ok(opt.headers.cookie);
    if (path === "/api/auth/session") return Response.json(session);
    if (path === "/api/orchestration/shell") return Response.json(shell);
    if (path === "/api/orchestration/threads/thread%3Aa") return Response.json({ projection });
    if (path === "/api/orchestration/threads/thread%3Ab")
      return Response.json({
        projection: {
          ...projection,
          thread: shell.threads[1],
          messages: [{ role: "assistant", text: "[报告](b.md)" }],
        },
      });
    throw Error("不应访问其他接口");
  });
  async function run(route = list, cookie = mockCookie, method = "GET") {
    const response = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(text) {
        this.body = text.toString();
      },
    };
    await preview({ method }, response, {
      url: new URL(route, "https://pocket.test"),
      origin: "http://127.0.0.1:1234",
      cookie,
    });
    return response;
  }
  async function find(name) {
    const page = await run();
    NodeAssert.equal(page.status, 200);
    const links = [...page.body.matchAll(/<a class="file" href="([^"]+)">.*?<b>([^<]+)<\/b>/g)];
    const route = links.find((x) => x[2] === name)?.[1].replaceAll("&amp;", "&");
    NodeAssert.ok(route, name);
    return route;
  }
  async function data(name) {
    const route = await find(name);
    return await run(route.replace("/view/", "/data/"));
  }
  return {
    run,
    find,
    data,
    projection,
    requests,
    session,
    shell,
    change: () => {
      version++;
    },
  };
}

NodeTest.test(
  "filter paths, credentials, links and user input, include assistant changes",
  async (t) => {
    const files = Object.fromEntries(
      [
        "out/good.md",
        "hard.md",
        "link.md",
        "secret.txt",
        ".env.md",
        "a/凭证.md",
        "user.md",
        "change.txt",
        "b.md",
        "../outside.md",
        "%2E%2E/escape.md",
        "bad.exe",
      ].map((f) => [f, Buffer.from("正文")]),
    );
    const h = harness(t, files);
    h.projection.messages = [
      {
        role: "assistant",
        text: h.projection.messages[0].text
          .replace("user.md", "")
          .replace("change.txt", "")
          .replace("b.md", ""),
      },
      { role: "user", text: "[输入](user.md)" },
    ];
    h.projection.turnItems = [
      {
        type: "file_change",
        status: "completed",
        threadId: "thread:a",
        changes: [{ path: root + "/change.txt" }],
      },
      { type: "file_change", status: "failed", threadId: "thread:a", fileName: "user.md" },
    ];
    const page = await h.run();
    NodeAssert.equal(page.status, 200);
    NodeAssert.match(page.body, /good.md/);
    NodeAssert.match(page.body, /change.txt/);
    NodeAssert.doesNotMatch(
      page.body,
      /hard\.md|link\.md|user\.md|secret\.txt|\.env\.md|凭证\.md|b\.md|outside\.md|escape\.md|bad\.exe|<script>|\/example\//,
    );
    const second = await h.run(list + "&scope=project");
    NodeAssert.match(second.body, /b\.md/);
    NodeAssert.ok(!h.requests.some((x) => x.includes("thread%3Az")));
    NodeAssert.equal((await h.run(list + "&scope=other")).status, 400);
    NodeAssert.equal((await h.run(base + "/data/../../unrelated")).status, 404);
    NodeAssert.equal((await h.run(list, mockCookie, "POST")).status, 405);
  },
);

NodeTest.test(
  "recheck session, project, cookie, thread and file version on every request",
  async (t) => {
    const h = harness(t, { "a.txt": Buffer.from("hello") });
    const item = (await h.find("a.txt")).replace("/view/", "/data/");
    NodeAssert.deepEqual(JSON.parse((await h.run(item)).body), { text: "hello" });
    NodeAssert.equal((await h.run(item, "other=client")).status, 409);
    NodeAssert.equal((await h.run(item.replace("thread%3Aa", "thread%3Ab"))).status, 409);
    NodeAssert.equal((await h.run(item, "")).status, 401);
    h.change();
    NodeAssert.equal((await h.run(item)).status, 409);
    h.session.permissions = ["orchestration:read"];
    NodeAssert.equal((await h.run(item)).status, 403);
    h.session.permissions = scopes;
    h.shell.projects[0].archivedAt = "today";
    NodeAssert.equal((await h.run(item)).status, 404);
  },
);

NodeTest.test("only the registered checkout may expose worktree artifacts", async (t) => {
  const checkout = root + "/.worktrees/sample";
  const h = harness(
    t,
    { "output.md": Buffer.from("draft"), ".env.md": Buffer.from("hidden") },
    checkout,
  );
  h.projection.thread.worktreePath = checkout;
  h.projection.messages = [
    {
      role: "assistant",
      text: "[output](output.md) [hidden](.env.md) [other](../other/output.md)",
    },
  ];
  const list = await h.run();
  NodeAssert.equal(list.status, 200);
  NodeAssert.doesNotMatch(list.body, /\.env\.md|other\/output/);
  NodeAssert.equal(JSON.parse((await h.data("output.md")).body).text, "draft");
  h.shell.projects[0].workspaceRoot = checkout;
  h.projection.thread.worktreePath = null;
  NodeAssert.equal((await h.run()).status, 200);
  h.shell.projects[0].workspaceRoot = root;
  for (const bad of [
    ".worktrees",
    ".worktrees/.git",
    ".worktrees/secret",
    ".worktrees/sample/.env",
    ".private/topic",
    "nested/.worktrees/topic",
    ".worktrees/link.md",
  ]) {
    h.projection.thread.worktreePath = root + "/" + bad;
    NodeAssert.equal((await h.run()).status, 403, bad);
  }
});

NodeTest.test(
  "reject content containing apparent credentials, external worktrees and incorrect projections",
  async (t) => {
    const h = harness(t, { "info.txt": Buffer.from("authorization: Bearer example-test-content") });
    NodeAssert.equal((await h.data("info.txt")).status, 403);
    h.projection.thread = { ...h.projection.thread, worktreePath: "/outside/unrelated/example" };
    NodeAssert.equal((await h.run()).status, 403);
    h.projection.thread = { ...h.projection.thread, worktreePath: null, projectId: "another" };
    NodeAssert.equal((await h.run()).status, 403);
  },
);

NodeTest.test("non-executable response, sandbox viewer and local libraries", async (t) => {
  const h = harness(t, {
    "bad.html": Buffer.from("<script>alert(1)</script>"),
    "bad.pdf": Buffer.from("<script>alert(1)</script>"),
    "guide.md": Buffer.from("# 标题\n\n**正文**"),
  });
  const page = await h.run(await h.find("bad.html"));
  NodeAssert.equal(page.status, 200);
  NodeAssert.match(page.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
  NodeAssert.match(page.body, /DOMPurify\.sanitize/);
  NodeAssert.match(page.body, /setAttribute\(["']sandbox["'],\s*["']{2}\)/);
  NodeAssert.doesNotMatch(page.body, /allow-same-origin|alert\(1\)/);
  NodeAssert.doesNotThrow(
    () => new Function(page.body.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]),
  );
  const raw = await h.data("bad.html");
  NodeAssert.match(raw.headers["Content-Type"], /application\/json/);
  NodeAssert.equal(raw.headers["X-Content-Type-Options"], "nosniff");
  NodeAssert.equal((await h.data("bad.pdf")).status, 422);
  for (const name of ["pdf.mjs", "worker.mjs", "clean.js"]) {
    const script = await h.run(base + "/" + name);
    NodeAssert.equal(script.status, 200);
    NodeAssert.match(script.headers["Content-Type"], /text\/javascript/);
  }
  const md = await h.data("guide.md");
  NodeAssert.equal(md.status, 200);
  NodeAssert.match(JSON.parse(md.body).markup, /<strong>正文<\/strong>/);
});

NodeTest.test(
  "read synthetic DOCX, XLSX, PPTX and CSV without opening Office or external links",
  async (t) => {
    const h = harness(t, {
      "x.docx": await pack({
        "word/document.xml":
          "<document><body><p><t>段落</t></p><tbl><tr><tc><t>行</t></tc></tr></tbl></body></document>",
      }),
      "x.xlsx": await pack({
        "xl/workbook.xml":
          '<workbook xmlns:r="rel"><sheets><sheet name="明细" r:id="one"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="one" Target="worksheets/1.xml"/></Relationships>',
        "xl/worksheets/1.xml": '<sheet><row r="2"><c r="B2"><f>1+1</f><v>2</v></c></row></sheet>',
      }),
      "x.pptx": await pack({
        "ppt/presentation.xml": '<p xmlns:r="rel"><sldId r:id="a"/></p>',
        "ppt/_rels/presentation.xml.rels":
          '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/></Relationships>',
        "ppt/slides/slide1.xml": "<slide><p><t>封面</t></p></slide>",
      }),
      "x.csv": Buffer.from("甲,乙\n1,2"),
      "bad.docx": await pack({ "word/document.xml": "<!DOCTYPE foo><document/>" }),
    });
    for (const [name, term] of [
      ["x.docx", "段落"],
      ["x.xlsx", "明细"],
      ["x.pptx", "封面"],
      ["x.csv", "甲"],
    ]) {
      const response = await h.data(name);
      NodeAssert.equal(response.status, 200, name);
      NodeAssert.ok(response.body.includes(term));
    }
    NodeAssert.equal((await h.data("bad.docx")).status, 422);
  },
);
