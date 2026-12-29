// @effect-diagnostics nodeBuiltinImport:off -- standalone compatibility check against an installed hc.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { ChatAttachmentId, type HerdrControlInput, type HerdrTarget } from "@t3tools/contracts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../src/attachmentStore.ts";
import { controlCore, observeCore } from "../src/herdr/core.ts";
import { NativeArchive } from "../src/herdr/archive.ts";
import { NativeChatIndex } from "../src/herdr/nativeChat.ts";
import type { NativeLaunch } from "../src/herdr/native.ts";

const { values } = NodeUtil.parseArgs({ options: { binary: { type: "string" } } });
const binary = values.binary ? NodePath.resolve(values.binary) : "hc";
const clock = Effect.runSync(Clock.Clock);
const platform = Effect.runSync(Effect.service(HostProcess.Platform));
const executable = Effect.runSync(Effect.service(HostProcess.ExecutablePath));
const host = Effect.runSync(Effect.service(HostProcess.Environment));
const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "hc-")));
const session = NodePath.basename(root);
const socket =
  platform === "win32" ? `\\\\.\\pipe\\tianshu-${session}` : NodePath.join(root, "hc.sock");
// Leave all user settings, real Core endpoints and credentials out of the subprocess environment.
const env = {
  PATH: host.PATH,
  SystemRoot: host.SystemRoot,
  HOME: root,
  USERPROFILE: root,
  XDG_RUNTIME_DIR: root,
  XDG_CONFIG_HOME: root,
  XDG_STATE_HOME: root,
  HC_SESSION: session,
  HC_SOCKET: socket,
};
function hc(...args: string[]) {
  NodeChildProcess.execFileSync(binary, args, {
    cwd: root,
    env,
    timeout: 30_000,
    stdio: ["ignore", "ignore", "inherit"],
  });
}
async function checkRecovery(coreId: string) {
  const program = NodePath.join(root, "offline-agent");
  const fixture = String.raw`#!/usr/bin/env node
    const fs=require("node:fs"),path=require("node:path");
    const cwd=process.cwd(),args=process.argv.slice(2);
    const claude=args.includes("--permission-mode");
    const resume=args.indexOf(claude?"--resume":"resume");
    if(resume>=0&&fs.existsSync("simulate-exit")){console.log("fixture account unavailable");process.exit(17);}
    const id=resume>=0?args[resume+1]:require("node:crypto").randomUUID();
    const stamp=new Date().toISOString();
    const folder=claude?path.join("projects",cwd.replace(/[^A-Za-z0-9]/g,"-")):"sessions/2026/01/02";
    const log=path.join(folder,claude?id+".jsonl":"rollout-2026-01-02T00-00-00-"+id+".jsonl");
    fs.mkdirSync(folder,{recursive:true});
    fs.mkdirSync("sessions",{recursive:true});
    if(resume>=0&&!fs.existsSync(log))throw Error("Expected an existing native record");
    const fd=fs.openSync(log,resume>=0?"a":"ax",0o600);
    const write=row=>fs.writeSync(fd,JSON.stringify({timestamp:new Date().toISOString(),cwd,...row})+"\n");
    if(claude)fs.writeFileSync("sessions/"+process.pid+".json",JSON.stringify({sessionId:id,cwd}));
    else if(resume<0)write({type:"session_meta",payload:{id,cwd,originator:"codex-tui",source:"cli",timestamp:stamp}});
    const status=v=>process.stdout.write("\x1b]7501;state="+v+"\x1b\\");
    require("node:readline").createInterface({input:process.stdin,terminal:false}).on("line",text=>{
      status("working");
      const answer=(resume>=0?"continued":"first")+"-"+(claude?"review":"main");
      if(text.startsWith("hold-9 ")){
        const local=text.split(" @")[1]?.split(" ")[0];
        if(!/^\.\/\.tianshu-attachments\/[a-z0-9-]+\.md$/.test(local)||!text.includes("count-46")||!text.endsWith("</attachments>")||fs.readFileSync(local,"utf8")!=="count-46")throw Error("Invalid attachment");
      }
      if(claude){
        write({type:"user",message:{content:text}});
        write({type:"assistant",message:{stop_reason:"end_turn",content:[{type:"text",text:answer}]}});
      }else for(const [role,data] of [["user",text],["assistant",answer]])
        write({type:"response_item",payload:{type:"message",role,content:[{type:role==="user"?"input_text":"output_text",text:data}]}});
      console.log(answer);
      status("done");
    });
    status("idle");
  `;
  NodeFS.writeFileSync(program, fixture, { mode: 0o700 });
  const base: NativeLaunch = {
    cwd: root,
    owner: session,
    chatProjectId: "recover",
    agents: [
      {
        agent: "codex",
        argv: [
          program,
          "--no-daemon",
          "--sandbox",
          "workspace-write",
          "--ask-for-approval",
          "on-request",
        ],
        model: null,
        sessionHome: root,
      },
      {
        agent: "claude",
        argv: [program, "--permission-mode", "default"],
        model: null,
        sessionHome: root,
      },
    ],
  };
  const attachmentsDir = NodePath.join(root, "uploads");
  NodeFS.mkdirSync(attachmentsDir);
  const item = {
    id: ChatAttachmentId.make(createPendingAttachmentId("md")),
    type: "file" as const,
    name: "stock.md",
    mimeType: "text/markdown",
    sizeBytes: 8,
  };
  const path = resolveAttachmentPath({ attachmentsDir, attachment: item })!;
  NodeFS.writeFileSync(path, "count-46", { flag: "wx" });
  const fresh = () => ({
    ...base,
    archive: new NativeArchive(NodePath.join(root, "history"), base, attachmentsDir),
  });
  let config = fresh();
  let history = new NativeChatIndex();
  const action = (input: HerdrControlInput["action"]) =>
    controlCore(socket, { coreId, action: input }, AbortSignal.timeout(15_000), config, () =>
      clock.currentTimeMillisUnsafe(),
    );
  const view = (target: HerdrTarget) =>
    observeCore(
      socket,
      { chat: true, includeFinished: true, target, conversation: { screen: false } },
      AbortSignal.timeout(8000),
      config,
      history,
    );
  const wait = (to: HerdrTarget) => hc("wait", to.address, "--timeout", "6");
  const parent = await action({
    kind: "start",
    agent: platform === "darwin" ? "codex" : "claude",
    parent: null,
  });
  wait(parent);
  await action({ kind: "send", from: null, target: parent, text: "hold-9", attachments: [item] });
  NodeFS.unlinkSync(path);
  wait(parent);
  const child = await action({ kind: "start", agent: "claude", parent });
  wait(child);
  await action({ kind: "send", target: child, from: parent, text: "count-46" });
  wait(child);
  for (const target of [parent, child]) {
    if ((await view(target)).conversation?.messages?.length !== 2)
      throw new Error("No verified conversation before shutdown.");
  }
  hc("server", "stop");
  hc("server", "start");
  config = fresh();
  history = new NativeChatIndex();
  const restored = await view(child);
  const original = (await view(parent)).conversation?.messages?.[0];
  const attachment = original?.attachments?.[0];
  if (
    restored.terminals.length !== 2 ||
    restored.terminals.some((t) => t.status !== "finished" || !t.native?.archived) ||
    restored.terminals.find((t) => t.address === child.address)?.native?.resumeCount !== 2 ||
    (await view(parent)).terminals.find((t) => t.address === parent.address)?.native
      ?.resumeCount !== 2 ||
    restored.conversation?.messages?.[0]?.from !== parent.address ||
    original?.text !== "hold-9" ||
    !attachment ||
    attachment.name !== item.name ||
    attachment.id === item.id ||
    NodeFS.readFileSync(resolveAttachmentPath({ attachmentsDir, attachment })!, "utf8") !==
      "count-46"
  )
    throw new Error("Restart lost native history, relatives or the suspended state.");
  const resumed = await action({ kind: "resume", target: child });
  const duplicate = await action({ kind: "resume", target: child }).then(
    () => true,
    () => false,
  );
  if (duplicate) throw new Error("An obsolete address reopened a second copy of the family.");
  const family = (await view(resumed)).terminals;
  const resumedParent = family.find((t) => !t.native?.parent);
  if (
    family.length !== 2 ||
    !resumedParent ||
    resumedParent.address === parent.address ||
    resumed.address === child.address ||
    family.find((t) => t.address === resumed.address)?.native?.parent !== resumedParent.address
  )
    throw new Error("Native sessions did not move together.");
  const recipient = { coreId, address: resumedParent.address, createdAt: resumedParent.createdAt };
  wait(resumed);
  wait(recipient);
  if ((await view(resumed)).conversation?.messages?.length !== 2)
    throw new Error("A restored chat lost or replayed its first turn.");
  await action({ kind: "delegate", from: recipient, target: resumed, text: "once-more" });
  wait(recipient);
  const result = (await view(recipient)).conversation?.messages;
  const follower = (await view(resumed)).conversation?.messages;
  if (result?.length !== 4 || follower?.length !== 4)
    throw new Error(
      `Expected four messages per resumed log, got ${result?.length ?? "no parent"} and ${follower?.length ?? "no child"}.`,
    );
  if (result[0]?.attachments?.[0]?.id !== attachment.id)
    throw new Error("Original attachment changed after resume.");
  if (
    result[2]?.text !== "continued-review" ||
    result[2]?.from !== resumed.address ||
    follower[0]?.from !== recipient.address ||
    follower[2]?.from !== recipient.address
  )
    throw new Error(
      "Native resumption lost the association between the original and current senders.",
    );
  await action({ kind: "end", target: resumed });
  await action({ kind: "end", target: recipient });
  if (
    (await view(recipient)).terminals.find((t) => t.address === recipient.address)?.native
      ?.resumeCount !== 1
  )
    throw new Error("An ended helper would be started without selection.");
  NodeFS.writeFileSync(NodePath.join(root, "simulate-exit"), "test");
  const failed = await action({ kind: "resume", target: recipient });
  wait(failed);
  const failure = await view(failed);
  if (
    failure.nativeExit?.code !== 17 ||
    failure.output ||
    failure.conversation?.messages?.length !== 4
  )
    throw new Error(
      "Launch failure must preserve old messages and report the exit without exposing the terminal.",
    );
  const details = await observeCore(
    socket,
    { chat: true, includeFinished: true, target: failed, conversation: { screen: true } },
    AbortSignal.timeout(8000),
    config,
    history,
  );
  if (!details.output?.text.includes("fixture account unavailable"))
    throw new Error("Archived screen unavailable after a launch failure.");
}

try {
  hc("server", "start");
  try {
    const marker = "tianshu-herdr-ok";
    hc("run", "--name", "observation", "--", executable, "-e", `console.log("${marker}")`);
    const list = await observeCore(
      socket,
      { includeFinished: true, target: null },
      AbortSignal.timeout(4000),
    );
    const row = list.terminals.find((t) => t.title === "observation");
    if (list.terminals.length !== 1 || !row || row.exitCode !== 0 || list.output !== null)
      throw new Error("Unexpected result from terminal.list in the isolated session.");
    const target = { coreId: list.coreId, address: row.address, createdAt: row.createdAt };
    const read = await observeCore(
      socket,
      { includeFinished: true, target },
      AbortSignal.timeout(4000),
    );
    if (read.output?.text.trim() !== marker)
      throw new Error("Unexpected result from terminal.read in the isolated session.");
    const fixture = NodePath.join(root, "reply.cjs");
    NodeFS.writeFileSync(
      fixture,
      String.raw`
      const fs = require("node:fs");
      const cwd = process.cwd();
      const status = value => process.stdout.write("\x1b]7501;state=" + value + "\x1b\\");
      const lines = require("node:readline").createInterface({input:process.stdin,terminal:false});
      lines.on("line", text => {
        status("working");
        if (text.includes("count-41")) {
          const sessionId = "fixture-1";
          const project = "projects/" + cwd.replace(/[^A-Za-z0-9]/g,"-");
          fs.mkdirSync("sessions");
          fs.mkdirSync(project, {recursive:true});
          fs.writeFileSync("sessions/" + process.pid + ".json", JSON.stringify({sessionId, cwd}));
          const records = [
            {type:"user",message:{content:text}},
            {type:"assistant",message:{stop_reason:"end_turn",content:[{type:"text",text:"verified-42"}]}},
          ];
          fs.writeFileSync(project + "/" + sessionId + ".jsonl",
            records.map(row => JSON.stringify({...row,cwd,timestamp:new Date().toISOString()})).join("\n")+"\n");
        }
        console.log("received:" + text);
        status("done");
      });
      status("idle");
    `,
    );
    const echo = [executable, fixture];
    const config: NativeLaunch = {
      cwd: root,
      owner: session,
      chatProjectId: "fixture",
      agents: [
        { agent: "claude", argv: echo, model: null, sessionHome: root },
        { agent: "codex", argv: echo, model: null },
      ],
    };
    const control = (action: HerdrControlInput["action"]) =>
      controlCore(
        socket,
        { coreId: list.coreId, action },
        AbortSignal.timeout(15_000),
        config,
        () => clock.currentTimeMillisUnsafe(),
      );
    const parent = await control({ kind: "start", agent: "codex", parent: null });
    const child = await control({ kind: "start", agent: "claude", parent });
    for (const { address } of [parent, child]) hc("wait", address, "--timeout", "4");
    const relay = async (from: HerdrTarget, to: HerdrTarget, text: string) => {
      await control({ kind: "send", from, target: to, text });
      const view = await observeCore(
        socket,
        { target: to, includeFinished: false },
        AbortSignal.timeout(4000),
        config,
      );
      if (
        !view.output?.text.includes(text) ||
        view.terminals.find((t) => t.address === child.address)?.native?.parent !== parent.address
      ) {
        throw new Error("The isolated Herdr parent and child did not exchange messages.");
      }
    };
    const returned = await control({
      kind: "delegate",
      from: parent,
      target: child,
      text: "count-41",
    });
    if (returned.address !== parent.address) throw new Error("Reply was not routed to the parent.");
    hc("wait", parent.address, "--timeout", "4");
    const report = await observeCore(
      socket,
      { target: parent, includeFinished: false },
      AbortSignal.timeout(4000),
      config,
    );
    if (!report.output?.text.includes('<hc from="' + child.address + '">verified-42</hc>'))
      throw new Error("Missing the verified result or child attribution.");
    const history = new NativeChatIndex();
    const chat = (revision?: string) =>
      observeCore(
        socket,
        {
          target: child,
          includeFinished: true,
          conversation: { screen: false, ...(revision ? { revision } : {}) },
        },
        AbortSignal.timeout(4000),
        config,
        history,
      );
    const view = await chat();
    const messages = view.conversation?.messages;
    if (
      view.output ||
      !view.conversation ||
      messages?.length !== 2 ||
      messages[0]?.from !== parent.address ||
      messages[0]?.text !== "count-41" ||
      messages[1]?.role !== "assistant" ||
      messages[1]?.text !== "verified-42"
    )
      throw new Error("The ordinary chat did not receive the verified native exchange.");
    const cached = await chat(view.conversation.revision);
    if (
      cached.conversation?.revision !== view.conversation.revision ||
      cached.conversation.messages
    )
      throw new Error("Unchanged conversation history was lost or retransmitted.");
    await relay(parent, child, "review-41");
    await relay(child, parent, "answer-42");
    await control({ kind: "key", target: child, key: "esc" });
    await control({ kind: "end", target: child });
    if ((await chat()).conversation?.messages?.[1]?.text !== "verified-42")
      throw new Error("A stopped chat lost its verified history.");
    await control({ kind: "end", target: parent });
    if (platform !== "win32") {
      await checkRecovery(list.coreId);
      NodeProcess.stdout.write(
        "Native history, attachment recovery, cold restart, family resume, no repeated prompts and another verified handoff passed (local fixtures).\n",
      );
    }
    NodeProcess.stdout.write(
      `Herdr Core ${list.version} passed observation, chat history, parent/child launch, verified reply, two-way delivery, keys and shutdown (local fixtures).\n`,
    );
  } finally {
    hc("server", "stop");
  }
} finally {
  NodeFS.rmSync(root, { recursive: true, force: true });
}
