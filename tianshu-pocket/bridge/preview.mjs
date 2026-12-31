// The local Artifact Wall stays private. Use only authorized thread snapshots, never client file paths.
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";

import * as NodeURL from "node:url";
import { authHeaders } from "./session.mjs";

const base = "/pocket/artifacts";
const appLib = NodeURL.fileURLToPath(new URL("../node_modules/", import.meta.url));
const signingKey = NodeCrypto.randomBytes(32);
const MB = 1024 * 1024;
const knownTypes = new Set(
  "md markdown txt html htm csv tsv png jpg jpeg gif webp pdf docx xlsx pptx".split(" "),
);
const jsAssets = new Map([
  ["pdf.mjs", "pdfjs-dist/legacy/build/pdf.min.mjs"],
  ["worker.mjs", "pdfjs-dist/legacy/build/pdf.worker.min.mjs"],
  ["clean.js", "dompurify/dist/purify.min.js"],
]);
const esc = (t) =>
  String(t ?? "").replace(
    /[&<>"']/g,
    (x) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[x],
  );
const validId = (x) => typeof x === "string" && /^[a-zA-Z0-9:_~-][a-zA-Z0-9:_~.-]{0,255}$/.test(x);
const deny = (status = 403) => Object.assign(new Error("无权查看这份文件"), { status });
const clean = (s) => typeof s === "string" && !/[\x00-\x1f\x7f\\]/.test(s);
const restricted =
  /(^|\/)(\.|~|node_modules(?:\/|$)|credentials?(?:\/|\b)|sessions?\/|(?:secrets?|passwords?|tokens?|cookies?|private[-_ ]?key|access[-_ ]?key|id_rsa|keychain|api[-_ ]?key|密钥|口令|密码|凭证|令牌))/i;
const credential =
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[a-z0-9_-]{24,}|gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{30,}|xox[baprs]-[a-z0-9-]{20,})|(?:authorization\s*:\s*bearer\s+|(?:api[-_ ]?key|auth[-_ ]?token|access[-_ ]?token|client[-_ ]?secret|password)\s*["']?\s*[:=]\s*["']?)[\w.+/_=-]{10,}/i;
const fileExt = (f) => NodePath.extname(f).slice(1).toLowerCase();

async function api(origin, cookie, route) {
  const resp = await fetch(new URL(route, origin), {
    headers: {
      ...authHeaders(cookie),
      accept: "application/json",
      "x-t3-orchestration-protocol": "2",
    },
    signal: AbortSignal.timeout(12000),
    redirect: "error",
    cache: "no-store",
  });
  if (!resp.ok || !resp.headers.get("content-type")?.includes("application/json")) {
    await resp.body?.cancel();
    throw deny([401, 403, 404, 429].includes(resp.status) ? resp.status : 502);
  }
  let total = 0;
  const chunks = [];
  for await (const chunk of resp.body) {
    total += chunk.length;
    if (total > 32 * MB) throw deny(413);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

async function checkSession(origin, cookie) {
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/.test(origin) || !cookie)
    throw deny(401);
  const session = await api(origin, cookie, "/api/auth/session");
  if (session.authenticated !== true) throw deny(401);
  const grants = session.permissions ?? session.scopes;
  if (
    !Array.isArray(grants) ||
    !grants.includes("orchestration:read") ||
    !grants.includes("filesystem:read")
  )
    throw deny();
}

function normalize(root, raw) {
  if (!clean(raw) || raw.length > 3000) return;
  try {
    raw = decodeURIComponent(raw.trim());
  } catch {
    return;
  }
  if (!clean(raw) || /^[A-Za-z]+:|^\/\/|(^|\/)\.\.(\/|$)/.test(raw)) return;
  const rel = NodePath.relative(root, NodePath.resolve(root, raw));
  if (
    !rel ||
    rel.startsWith("..") ||
    NodePath.isAbsolute(rel) ||
    restricted.test(rel) ||
    !knownTypes.has(fileExt(rel))
  )
    return;
  if (
    /(?:密钥|凭证|密码|口令|令牌|\.env\b|secret|password|credentials|account[-_ ]?keys?|tokens?\.|apikey|keychain)/i.test(
      rel,
    )
  )
    return;
  return rel;
}

function candidates(projection, root) {
  const paths = new Map();
  const add = (raw, kind) => {
    if (paths.size >= 40) return;
    const rel = normalize(root, raw);
    if (rel && !paths.has(rel)) paths.set(rel, kind);
  };
  for (const msg of [...(projection.messages ?? [])].slice(-100).reverse()) {
    if (
      msg.role !== "assistant" ||
      msg.streaming ||
      msg.workflowScript ||
      typeof msg.text !== "string" ||
      (msg.threadId && msg.threadId !== projection.thread.id)
    )
      continue;
    const str = msg.text.slice(-160000);
    for (const m of str.matchAll(
      /\]\(<?([^\r\n<>]{1,3000}?)>?\)(?=[\s。，、；：)！）.,]|$)|\x60([^\n\x60]{1,3000})\x60/g,
    )) {
      add(m[1] ?? m[2], "回复引用");
    }
  }
  for (const change of [...(projection.turnItems ?? [])].slice(-1000).reverse()) {
    if (
      change.type !== "file_change" ||
      change.status !== "completed" ||
      change.threadId !== projection.thread.id
    )
      continue;
    add(change.fileName, "文件变更");
    for (const detail of change.changes ?? []) add(detail.path, "文件变更");
  }
  return paths;
}

async function checkedFile(root, relative, cookie, threadId) {
  const full = NodePath.join(root, relative);
  const canonical = await NodeFSP.default.realpath(full);
  if (canonical.normalize("NFC") !== full.normalize("NFC")) throw deny();
  const st = await NodeFSP.default.lstat(full, { bigint: true });
  if (!st.isFile() || st.nlink !== 1n || st.uid !== BigInt(process.getuid())) throw deny();
  const version = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("-");
  const id = NodeCrypto.createHmac("sha256", signingKey)
    .update(JSON.stringify([cookie, threadId, full, version]))
    .digest("hex");
  return {
    full,
    st,
    id,
    filename: NodePath.basename(full),
    type: fileExt(full),
    size: Number(st.size),
  };
}

// Only a project or thread registered by the backend can name a .worktrees checkout.
// Paths from messages and changes still pass the full relative-path filter.
function validWorkspace(workspace) {
  if (
    !clean(workspace) ||
    !NodePath.isAbsolute(workspace) ||
    workspace !== NodePath.resolve(workspace)
  )
    return false;
  const parent = NodePath.dirname(workspace);
  const checkout = NodePath.basename(parent) === ".worktrees";
  const project = checkout ? NodePath.dirname(parent) : workspace;
  return (
    project !== NodeOS.homedir() &&
    project.split("/").length >= 4 &&
    !restricted.test(project) &&
    (!checkout || !restricted.test(NodePath.basename(workspace)))
  );
}

async function inspect(origin, cookie, project, row) {
  const workspace = project.workspaceRoot;
  if (!validWorkspace(workspace)) throw deny();
  const { projection } = await api(
    origin,
    cookie,
    "/api/orchestration/threads/" + encodeURIComponent(row.id),
  );
  if (
    projection?.thread?.projectId !== project.id ||
    projection.thread.id !== row.id ||
    projection.thread.deletedAt != null ||
    projection.thread.archivedAt != null
  )
    throw deny();
  // Relative paths belong to this conversation's worktree. Never remap a different checkout.
  const root = projection.thread.worktreePath ?? workspace;
  if (!clean(root) || NodePath.resolve(root) !== root) throw deny();
  if (root !== workspace) {
    if (!root.startsWith(workspace + "/")) throw deny();
    const relative = NodePath.relative(workspace, root);
    const checkout = NodePath.dirname(relative) === ".worktrees";
    if (restricted.test(checkout ? NodePath.basename(relative) : relative)) throw deny();
  }
  if ((await NodeFSP.default.realpath(root)).normalize("NFC") !== root.normalize("NFC"))
    throw deny();
  const files = [];
  for (const [rel, source] of candidates(projection, root)) {
    try {
      files.push({
        ...(await checkedFile(root, rel, cookie, row.id)),
        source,
        thread: row.id,
        title: row.title,
      });
    } catch {}
  }
  return files;
}

async function readChecked(info) {
  const max =
    (["md", "markdown", "txt", "html", "htm", "csv", "tsv"].includes(info.type) ? 3 : 28) * MB;
  if (info.size > max) throw deny(413);
  const fd = await NodeFSP.default.open(
    info.full,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const verify = async () => {
      const s = await fd.stat({ bigint: true });
      if (
        !s.isFile() ||
        ["dev", "ino", "size", "mtimeNs", "ctimeNs", "nlink"].some((key) => s[key] !== info.st[key])
      )
        throw deny(409);
      if (
        (await NodeFSP.default.realpath(info.full)).normalize("NFC") !== info.full.normalize("NFC")
      )
        throw deny(409);
    };
    await verify();
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw deny(409);
      offset += bytesRead;
    }
    await verify();
    return bytes;
  } finally {
    await fd.close();
  }
}

async function markdown(text) {
  const load = (name) =>
    import(NodeURL.pathToFileURL(NodePath.join(appLib, name, "index.js")).href);
  const [{ unified }, { default: parse }, { default: gfm }, { default: rehype }, { toHtml }] =
    await Promise.all(
      ["unified", "remark-parse", "remark-gfm", "remark-rehype", "hast-util-to-html"].map(load),
    );
  const processor = unified().use(parse).use(gfm).use(rehype);
  return toHtml(await processor.run(processor.parse(text)));
}

// Expand only explicitly requested Office package entries in memory. Never run macros or follow external links.
const Office = String.raw`
import io, sys, re, zipfile, resource, json, posixpath, csv, base64, xml.etree.ElementTree as E
resource.setrlimit(resource.RLIMIT_CPU,(5,5))
kind=sys.argv[1]
raw = sys.stdin.buffer.read()
def dump(data):
 print(json.dumps(data,ensure_ascii=False))
if kind in ("csv","tsv"):
 text=raw.decode("utf-8-sig")
 rows=[]
 for row in csv.reader(io.StringIO(text),delimiter=("\t" if kind=="tsv" else ",")):
  if len(rows)>=1000:break
  rows.append(row[:64])
 dump({"tables":[{"name":"表格","rows":rows}],"note":"最多预览前 1000 行、64 列"})
 sys.exit(0)
z=zipfile.ZipFile(io.BytesIO(raw))
assert len(z.infolist()) <= 4096
assert sum(i.file_size for i in z.infolist()) < 100*1024*1024
assert not any(i.flag_bits&1 for i in z.infolist())
def load(name):
 info = z.getinfo(name)
 assert 0 <= info.file_size <= 12*1024*1024
 data=z.read(name)
 assert not re.search(rb"<!\s*(ENTITY|DOCTYPE)",data,re.I) and b"\x00" not in data
 return E.fromstring(data.decode("utf-8-sig"))
def tag(n):return n.tag.split("}")[-1]
def texts(n):return "".join(t.text or "" for t in n.iter() if tag(t)=="t")
def ref(n,name):
 return next((value for attr,value in n.attrib.items() if attr.endswith("}"+name)),"")
def rels(name):
 folder,doc=posixpath.split(name)
 relfile=folder+"/_rels/"+doc+".rels"
 if relfile not in z.namelist():return {}
 return {r.get("Id"):posixpath.normpath(posixpath.join(folder,r.get("Target",""))).lstrip("/") for r in load(relfile) if r.get("TargetMode")!="External"}
used=0
def pic(n,links):
 global used
 key = links.get(ref(n,"embed"),"")
 if not key or not re.match(r"^(word|ppt)/media/[^/]+\.(png|jpe?g)$",key,re.I) or key not in z.namelist():return None
 size=z.getinfo(key).file_size
 if used+size>3600000:return None
 used+=size
 body=z.read(key)
 mime="image/png" if body.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg" if body.startswith(b"\xff\xd8\xff") else ""
 if mime:return "data:"+mime+";base64,"+base64.b64encode(body).decode()
def blocks(node,links):
 out=[]
 for par in node.iter():
  if tag(par)=="p":
   value=texts(par)
   if value:out.append({"text":value})
  if tag(par)=="blip":
   src=pic(par,links)
   if src:out.append({"image":src})
  if len(out)>3000:raise ValueError("limit")
 return out
if kind=="docx":
 name="word/document.xml"
 root=load(name).find("{*}body")
 links=rels(name)
 output=[]
 for el in root:
  if tag(el)=="tbl":
   output.append({"grid":[[texts(cell) for cell in row.findall("{*}tc")][:40] for row in el.findall("{*}tr")][:500]})
  else:output+=blocks(el,links)
  if len(output)>3000:raise ValueError("limit")
 dump({"pages":[output],"note":"内容预览 · 仅正文、表格与部分图片，分页和修订请核对原件"})
elif kind=="pptx":
 name="ppt/presentation.xml"
 links=rels(name)
 slides=[links[ref(el,"id")] for el in load(name).iter() if tag(el)=="sldId"]
 assert slides and len(slides)<501
 dump({"pages":[blocks(load(s),rels(s)) for s in slides],"note":"内容预览 · 按演示顺序展示文字与部分图片，不含动画和原版布局"})
elif kind=="xlsx":
 shared=[]
 if "xl/sharedStrings.xml" in z.namelist():shared=[texts(s) for s in load("xl/sharedStrings.xml")]
 book="xl/workbook.xml"
 links=rels(book)
 tables=[]
 total=0
 for sheet in load(book).iter():
  if tag(sheet)!="sheet" or sheet.get("state","visible")!="visible":continue
  name=links[ref(sheet,"id")]
  root=load(name)
  rows=[]
  for row in root.iter():
   if tag(row)!="row" or row.get("hidden") in ("1","true"):continue
   cells=[row.get("r","")]
   for c in row.findall("{*}c"):
    letters=re.match("^[A-Z]+",c.get("r",""))
    col=0
    for letter in letters[0] if letters else "":col=26*col+ord(letter)-64
    if not col:col=len(cells)
    if col>64:continue
    value=c.findtext("{*}v")
    typ=c.get("t","")
    if typ=="inlineStr":value=texts(c)
    elif typ=="s" and value is not None:value=shared[int(value)]
    elif c.find("{*}f") is not None and not value:value="未缓存结果"
    elif typ=="b":value="TRUE" if value=="1" else "FALSE"
    while len(cells)<=col:cells.append("")
    cells[col]=value or ""
   total+=len(cells)
   if total>150000:raise ValueError("size")
   rows.append(cells)
   if len(rows)>=1000:break
  def column(n):
   return (column((n-1)//26)+chr(65+(n-1)%26)) if n else ""
  rows.insert(0,[""]+[column(i) for i in range(1,max((len(r) for r in rows),default=1))])
  tables.append({"name":sheet.get("name","工作表"),"rows":rows})
  if len(tables)>=32:break
 dump({"tables":tables,"note":"只读原始值 · 公式使用保存时的缓存，日期可能显示序号。限每表前 1000 行、64 列，最多 32 表"})
`;
let parsing = 0;
function documentContent(type, bytes) {
  if (parsing >= 2) throw deny(429);
  parsing++;
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      "/usr/bin/python3",
      ["-I", "-S", "-B", "-c", Office, type],
      {
        encoding: "utf8",
        maxBuffer: 8 * MB,
        timeout: 9000,
        env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      },
      (err, output) => {
        parsing--;
        try {
          if (err) throw err;
          resolve(JSON.parse(output));
        } catch {
          reject(deny(422));
        }
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}

async function content(file) {
  const bytes = await readChecked(file);
  const t = file.type;
  if (["docx", "xlsx", "pptx", "csv", "tsv"].includes(t)) {
    const output = await documentContent(t, bytes);
    if (credential.test(JSON.stringify(output))) throw deny();
    return output;
  }
  if (["md", "markdown", "html", "htm", "txt"].includes(t)) {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw deny(422);
    }
    if (text.includes("\0")) throw deny(422);
    if (credential.test(text)) throw deny();
    if (t === "txt") return { text };
    if (t === "md" || t === "markdown")
      return { markup: await markdown(text), text, note: "标记文档 · 外部图片与链接已隔离" };
    return { markup: text, text, note: "静态网页 · 不执行脚本或请求外部资源" };
  }
  let mime;
  if (t === "pdf" && bytes.subarray(0, 5).toString() === "%PDF-") mime = "application/pdf";
  if (t === "png" && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
    mime = "image/png";
  if (t === "gif" && /^GIF8[79]a/.test(bytes.subarray(0, 6).toString())) mime = "image/gif";
  if ((t === "jpg" || t === "jpeg") && bytes.subarray(0, 3).toString("hex") === "ffd8ff")
    mime = "image/jpeg";
  if (
    t === "webp" &&
    bytes.subarray(0, 4).toString() === "RIFF" &&
    bytes.subarray(8, 12).toString() === "WEBP"
  )
    mime = "image/webp";
  if (!mime) throw deny(422);
  return { mime, body: bytes.toString("base64") };
}

const style = `
:root{color-scheme:light;--ink:#202b39;--muted:#617180;--paper:#fff;--line:#dce4e7;--accent:#196856;--tint:#e4f3ee}
*{box-sizing:border-box}body{margin:0;background:#f4f6f7;color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif}
main{margin:auto;max-width:850px;padding:0 16px max(24px,env(safe-area-inset-bottom))}
a,button{text-decoration:none;color:var(--accent);font:inherit;cursor:pointer;border:0;background:transparent}
header,nav{display:flex;align-items:center;justify-content:space-between;gap:12px}header{padding:13px 0}
header a,button{min-height:42px;display:inline-flex;align-items:center;font-weight:550}
h1{font-size:24px;line-height:1.35;margin:10px 0;letter-spacing:-.4px;overflow-wrap:anywhere}
p{margin:6px 0 12px}small,.note{font-size:13px;color:var(--muted)}.note{padding:8px 0 12px}
nav{justify-content:flex-start;overflow:auto;gap:5px}nav>*{white-space:nowrap;display:block;padding:7px 14px;border-radius:18px}
.current{color:var(--paper);background:var(--accent)}
.cards{border-radius:18px;background:var(--paper);border:1px solid var(--line);overflow:hidden}
.file{display:flex;align-items:center;gap:12px;padding:15px 12px;color:var(--ink)}.file+.file{border-top:1px solid var(--line)}
.file:active,button:active{background:var(--tint)}
.file b{display:block;overflow-wrap:anywhere;font-weight:550}.file small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.icon{width:49px;height:52px;background:var(--tint);color:var(--accent);font-size:11px;font-weight:750;letter-spacing:.5px;border-radius:8px;display:grid;place-content:center;flex-shrink:0}
.file .meta{min-width:0;flex:1}.file:after{content:"›";font-size:23px;font-weight:300;color:var(--muted)}
.empty{padding:32px 20px;text-align:center}article{padding:18px;border-radius:12px;background:var(--paper);overflow-wrap:anywhere}
img{max-width:100%;height:auto}canvas{display:block;width:100%;max-width:100%;height:auto}
iframe{display:block;width:100%;height:72vh;height:72dvh;border:0;background:white;border-radius:10px}
.scroll{overflow:auto;background:var(--paper);max-height:70vh}table{border-spacing:0;min-width:100%;font-size:14px}
td{border:solid var(--line);border-width:0 1px 1px 0;min-width:46px;max-width:320px;white-space:pre;text-overflow:ellipsis;padding:7px 11px;overflow:hidden}
td:first-child,tr:first-child td{position:sticky;top:0;background:var(--tint);z-index:2}
td:first-child{left:0;top:auto;z-index:1}tr:first-child td:first-child{top:0;left:0;z-index:3}
pre{white-space:pre-wrap;overflow-wrap:anywhere;padding:16px;background:var(--paper)}
#tools{display:flex;align-items:center;gap:10px;overflow:auto;margin:8px 0}#tools>*{flex-shrink:0}
button{padding:4px 12px;border-radius:16px;background:var(--paper)}button:disabled{opacity:.45}
article button{display:flex;margin-top:12px;min-height:46px;background:var(--tint)}
#tools select{max-width:100%;min-height:42px;border:1px solid var(--line);font:inherit;background:var(--paper);color:var(--ink);border-radius:14px;padding:6px 12px}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--ink:#e2ebef;--muted:#aab7c4;--paper:#1e262d;--line:#343e48;--accent:#8adec4;--tint:#233b36}body{background:#11181e}}
`;
function viewerScript() {
  const el = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const tools = document.getElementById("tools"),
    main = document.getElementById("viewer"),
    note = document.getElementById("notice");
  const button = (text, click) => {
    const item = el("button", text);
    item.onclick = click;
    tools.append(item);
    return item;
  };
  const fail = (status) => {
    tools.replaceChildren();
    note.textContent = "";
    const reason = {
      401: "授权已失效，请重新连接天枢。",
      403: "当前会话或目录不允许预览。",
      404: "未找到此对话或文件。",
      409: "文件已有变化，请从最新的列表中选择。",
      413: "文件超出手机预览大小限制，建议在电脑查看。",
      422: "文件格式异常、受密码保护或超出预览限制，请在电脑查看。",
      429: "其他文档正在准备，请稍后重试。",
    };
    const retry = status === 429 || status >= 500;
    const message =
      reason[status] ??
      (retry ? "暂时无法读取文件，请检查连接后重试。" : "当前文件无法预览，请在电脑上查看原件。");
    const card = el("article", message);
    if (retry || status === 409) {
      const action = el("button", retry ? "重新加载" : "刷新成果列表");
      action.onclick = () => {
        action.disabled = true;
        if (!retry) return document.getElementById("back").click();
        main.textContent = "正在读取…";
        return run().catch(() => fail());
      };
      card.append(action);
    }
    main.replaceChildren(card);
  };
  function image(src) {
    const img = el("img");
    img.src = src;
    img.alt = "图片";
    return img;
  }
  function grid(rows) {
    const frame = el("div");
    frame.className = "scroll";
    const table = el("table");
    frame.append(table);
    const detail = el("div");
    detail.className = "note";
    for (const row of rows) {
      const tr = el("tr");
      table.append(tr);
      for (const value of row) {
        const td = el("td", value);
        td.onclick = () => {
          detail.textContent = value;
        };
        tr.append(td);
      }
    }
    const box = el("div");
    box.append(frame, detail);
    return box;
  }
  function pageTools(count, render) {
    let index = 0;
    const change = async (next) => {
      index = Math.max(0, Math.min(next, count - 1));
      prev.disabled = after.disabled = true;
      label.textContent = index + 1 + " / " + count;
      try {
        await render(index);
      } catch {
        fail();
        return;
      }
      prev.disabled = index === 0;
      after.disabled = index >= count - 1;
    };
    const prev = button("上页", () => change(index - 1)),
      label = el("span");
    tools.append(label);
    const after = button("下页", () => change(index + 1));
    return change(0);
  }
  async function run() {
    const route = location.pathname.replace("/view/", "/data/") + location.search;
    let data;
    try {
      const res = await fetch(route, {
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (!res.ok) return fail(res.status);
      data = await res.json();
    } catch {
      return fail(502);
    }
    note.textContent = data.note || "";
    if (data.tables) {
      if (!data.tables.length) throw Error();
      const sel = el("select");
      sel.setAttribute("aria-label", "工作表");
      for (const t of data.tables) sel.append(el("option", t.name));
      sel.onchange = () => main.replaceChildren(grid(data.tables[sel.selectedIndex].rows));
      tools.append(sel);
      sel.onchange();
      return;
    }
    if (data.pages) {
      return pageTools(data.pages.length, (i) => {
        const box = el("article");
        for (const item of data.pages[i]) {
          if (item.text) box.append(el("p", item.text));
          if (item.image) box.append(image(item.image));
          if (item.grid) box.append(grid(item.grid));
        }
        if (!box.childNodes.length) box.append(el("p", "当前页无法提取文字或图片，请在电脑核对。"));
        main.replaceChildren(box);
      });
    }
    if (data.mime === "application/pdf") {
      const pdf = await import("/pocket/artifacts/pdf.mjs");
      pdf.GlobalWorkerOptions.workerSrc = "/pocket/artifacts/worker.mjs";
      const loader = pdf.getDocument({
        data: Uint8Array.from(atob(data.body), (c) => c.charCodeAt(0)),
        isEvalSupported: false,
        disableFontFace: true,
        useSystemFonts: true,
        enableXfa: false,
        maxImageSize: 16000000,
        useWasm: false,
      });
      loader.onPassword = () => {
        loader.destroy();
        fail();
      };
      const file = await loader.promise;
      let prev;
      return pageTools(file.numPages, async (i) => {
        if (prev) prev.cleanup();
        const page = await file.getPage(i + 1);
        prev = page;
        const v = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(3, 1550 / v.width, 1950 / v.height) });
        const canvas = el("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        main.replaceChildren(canvas);
      });
    }
    if (data.mime?.startsWith("image/"))
      return main.replaceChildren(image("data:" + data.mime + ";base64," + data.body));
    if (data.markup != null) {
      const frame = el("iframe");
      frame.setAttribute("sandbox", "");
      frame.referrerPolicy = "no-referrer";
      frame.title = "只读预览";
      const html = DOMPurify.sanitize(data.markup, {
        WHOLE_DOCUMENT: true,
        USE_PROFILES: { html: true },
        FORBID_TAGS: [
          "base",
          "link",
          "meta",
          "form",
          "input",
          "button",
          "object",
          "embed",
          "frame",
          "iframe",
          "audio",
          "video",
          "source",
          "track",
          "area",
          "noscript",
        ],
        FORBID_ATTR: [
          "href",
          "target",
          "srcset",
          "action",
          "ping",
          "autofocus",
          "formaction",
          "background",
          "poster",
          "srcdoc",
        ],
        ALLOW_DATA_ATTR: false,
      });
      frame.srcdoc =
        '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; form-action \'none\'; base-uri \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px/1.8 system-ui;color:#17242c;margin:18px;overflow-wrap:anywhere}h1,h2,h3{line-height:1.4}img{max-width:100%}table{display:block;overflow:auto;border-collapse:collapse}td,th{padding:5px 10px;border:1px solid #d4dfdb}pre{overflow:auto;background:#eff4f3;padding:8px}blockquote{margin:0;padding-left:1em;border-left:3px solid #9cbeb9}</style>' +
        html;
      let source = false;
      const toggle = button("查看原文", () => {
        source = !source;
        toggle.textContent = source ? "返回预览" : "查看原文";
        main.replaceChildren(source ? el("pre", data.text) : frame);
      });
      main.replaceChildren(frame);
      return;
    }
    main.replaceChildren(el("pre", data.text));
  }
  run().catch(() => fail());
}

function listing(files, thread, project, scope, skipped) {
  const route = base + "?threadId=" + encodeURIComponent(thread.id) + "&amp;scope=";
  const tab = (s, t) =>
    "<a " +
    (s === scope ? 'class="current" aria-current="page" ' : "") +
    'href="' +
    route +
    s +
    '">' +
    t +
    "</a>";
  const rows = files
    .map((f) => {
      const amount =
        f.size >= MB ? (f.size / MB).toFixed(1) + " 兆字节" : Math.ceil(f.size / 1024) + " 千字节";
      const path =
        base +
        "/view/" +
        f.id +
        "?threadId=" +
        encodeURIComponent(f.thread) +
        "&amp;scope=" +
        scope +
        (f.thread !== thread.id ? "&amp;fromThread=" + encodeURIComponent(thread.id) : "");
      return (
        '<a class="file" href="' +
        path +
        '"><span class="icon">' +
        ({
          md: "文档",
          markdown: "文档",
          txt: "文本",
          html: "网页",
          htm: "网页",
          csv: "表格",
          tsv: "表格",
          pdf: "文档",
          docx: "文档",
          xlsx: "表格",
          pptx: "幻灯",
        }[f.type] || "图片") +
        '</span><span class="meta"><b>' +
        esc(f.filename) +
        "</b><small>" +
        amount +
        " · " +
        esc(f.source) +
        (scope === "project" ? " · " + esc(f.title) : "") +
        "</small></span></a>"
      );
    })
    .join("");
  return (
    "<h1>" +
    esc(scope === "project" ? project.title : thread.title) +
    "</h1><nav>" +
    tab("thread", "当前对话") +
    tab("project", "项目近期") +
    "</nav>" +
    '<div class="note">' +
    (scope === "project" ? "当前对话及项目最近 5 条其他对话。" : "") +
    "仅列出助手近期引用或修改的项目内文件。" +
    (skipped ? "有 " + skipped + " 条对话暂时无法读取。" : "") +
    "</div>" +
    '<div class="cards">' +
    (rows ||
      '<div class="empty">暂无可预览的成果<p class="note">请让助手在回复中附上项目内成果的文件链接。</p></div>') +
    "</div>" +
    '<p class="note">支持网页、标记文档、便携式文档、图片、文本、文字文档、电子表格和演示文稿。办公文档提供内容预览，版式请在电脑核对。</p>'
  );
}

function pageActions() {
  const back = document.getElementById("back");
  // Never leave a stale preview behind the refreshed list in WebView history.
  if (back.pathname === "/pocket/artifacts") {
    back.onclick = (event) => {
      event.preventDefault();
      location.replace(back.href);
    };
  }
  const action = document.getElementById("retry");
  if (action) {
    action.onclick = () => {
      action.disabled = true;
      if (action.hasAttribute("data-list")) back.click();
      else location.reload();
    };
  }
}

function documentPage(nonce, title, back, label, inner, interactive = false) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>' +
    esc(title) +
    " · 天枢随行</title><style>" +
    style +
    '</style></head><body><main><header><a id="back" href="' +
    back +
    '">‹ ' +
    label +
    '</a><a href="/pocket/">天枢随行</a></header>' +
    inner +
    (interactive
      ? '<script nonce="' + nonce + '">(' + pageActions.toString() + ")()</script>"
      : "") +
    "</main></body></html>"
  );
}

export async function preview(req, res, { url, origin, cookie }) {
  const nonce = NodeCrypto.randomBytes(16).toString("base64");
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Frame-Options": "DENY",
  };
  const send = (status, body, type = "text/html") => {
    const csp =
      type === "text/javascript"
        ? {}
        : {
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self' 'nonce-" +
              nonce +
              "'; style-src 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'; img-src data:; frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
          };
    res.writeHead(status, { ...headers, ...csp, "Content-Type": type + "; charset=utf-8" });
    res.end(body);
  };
  let isPage = false;
  let back;
  try {
    if (req.method !== "GET") throw deny(405);
    const pathName = url.pathname;
    const item = /^\/pocket\/artifacts\/(view|data)\/([a-f0-9]{64})$/.exec(pathName);
    const asset = pathName.startsWith(base + "/") && jsAssets.get(pathName.slice(base.length + 1));
    if (!asset && !item && pathName !== base && pathName !== base + "/") throw deny(404);
    isPage = !asset && item?.[1] !== "data";
    await checkSession(origin, cookie);
    if (asset)
      return send(
        200,
        await NodeFSP.default.readFile(NodePath.join(appLib, asset)),
        "text/javascript",
      );

    const id = url.searchParams.get("threadId");
    const scope = url.searchParams.get("scope") ?? "thread";
    if (!validId(id) || !["thread", "project"].includes(scope)) throw deny(400);
    const shell = await api(origin, cookie, "/api/orchestration/shell?omitIdleSubagents=1");
    const active = (x) => x && x.deletedAt == null && x.archivedAt == null;
    const thread = shell.threads.find((x) => active(x) && x.id === id);
    const project = thread && shell.projects.find((x) => active(x) && x.id === thread.projectId);
    if (!project) throw deny(404);
    if (item?.[1] === "view") {
      // A project list can contain a file from another thread. Only the return link uses this ID.
      const from = url.searchParams.get("fromThread");
      const sameProject =
        scope === "project" &&
        validId(from) &&
        shell.threads.some((x) => active(x) && x.id === from && x.projectId === project.id);
      back =
        base + "?threadId=" + encodeURIComponent(sameProject ? from : id) + "&amp;scope=" + scope;
    }
    const files = await inspect(origin, cookie, project, thread);
    if (item) {
      const file = files.find((x) => x.id === item[2]);
      if (!file) throw deny(409);
      if (item[1] === "data")
        return send(200, JSON.stringify(await content(file)), "application/json");
      const viewer =
        "<h1>" +
        esc(file.filename) +
        '</h1><div id="notice" class="note"></div><div id="tools"></div><div id="viewer" aria-live="polite">正在读取…</div>' +
        '<script nonce="' +
        nonce +
        '" src="' +
        base +
        '/clean.js"></script><script nonce="' +
        nonce +
        '">(' +
        viewerScript.toString() +
        ")()</script>";
      return send(200, documentPage(nonce, file.filename, back, "成果列表", viewer, true));
    }

    let skipped = 0;
    if (scope === "project") {
      const date = (row) => Date.parse(row.updatedAt) || 0;
      const more = shell.threads
        .filter(
          (x) =>
            active(x) &&
            validId(x.id) &&
            x.id !== id &&
            x.projectId === project.id &&
            x.lineage?.relationshipToParent !== "subagent" &&
            !x.lineage?.sideChat,
        )
        .sort((a, b) => date(b) - date(a))
        .slice(0, 5);
      for (let i = 0; i < more.length; i += 2) {
        for (const result of await Promise.allSettled(
          more.slice(i, i + 2).map((x) => inspect(origin, cookie, project, x)),
        )) {
          if (result.status === "fulfilled") files.push(...result.value);
          else skipped++;
        }
      }
    }
    const unique = Array.from(
      new Map(
        files
          .slice()
          .reverse()
          .map((f) => [f.full, f]),
      ).values(),
    ).reverse();
    return send(
      200,
      documentPage(
        nonce,
        "成果",
        "/pocket/?threadId=" + encodeURIComponent(id),
        "返回对话",
        listing(unique, thread, project, scope, skipped),
      ),
    );
  } catch (error) {
    const status = error?.status ?? 502;
    const msg =
      {
        400: "请从对话选择成果。",
        401: "授权已失效，请重新连接天枢。",
        403: "当前会话或目录不允许预览。",
        404: "未找到此对话或文件。",
        405: "仅支持只读预览。",
        409: "文件已有变化，请从最新的列表中选择。",
        413: "内容过大，建议在电脑上查看。",
        422: "文件无法预览，请在电脑上查看。",
        429: "其他文档正在准备，请稍后重试。",
      }[status] ?? "暂时无法连接电脑，请检查连接后重试。";
    const action =
      status === 409 && back
        ? '<button id="retry" data-list>刷新成果列表</button>'
        : isPage && (status === 429 || status >= 500)
          ? '<button id="retry">重新加载</button>'
          : "";
    return send(
      status,
      documentPage(
        nonce,
        "成果",
        action && back ? back : "/pocket/",
        action && back ? "成果列表" : "返回任务",
        "<article>" + msg + action + "</article>",
        Boolean(action),
      ),
    );
  }
}
