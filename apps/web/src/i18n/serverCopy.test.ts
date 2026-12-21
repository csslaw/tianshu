import { afterEach, describe, expect, it } from "vite-plus/test";

import { syncCustomLocale } from "./customLocale";
import { serverCopy } from "./serverCopy";

afterEach(() => syncCustomLocale("en"));

const FILE = "/data/collab-rooms.json";

const cases: ReadonlyArray<readonly [string, string]> = [
  ["这个协作室已不存在。", "This room no longer exists."],
  ["天枢还在启动，请稍后再试。", "Tianshu is still starting up. Try again in a moment."],
  ["两个成员不能共用同一个会话。", "Two members cannot share the same session."],
  ["该会话已属于某个协作室。", "That session already belongs to a collaboration room."],
  ["消息不能为空。", "Message cannot be empty."],
  ["该回合已不在成员的会话里。", "The turn is no longer in the member's session."],
  ["成员没有给出回复。", "The member finished without a reply."],
  ["已停止", "Stopped"],
  ["已取消", "Canceled"],
  ["已回滚", "Rolled back"],
  ["运行失败", "The run failed"],
  [
    "无法为 Planner 接入已有会话：当前不支持接入已有会话。",
    "Could not attach session for Planner: attaching an existing session is unavailable.",
  ],
  ["无法为 Planner 开启会话：boom", "Could not open a session for Planner: boom"],
  ["一条接力链最多进行 12 轮。", "A chain runs at most 12 turns."],
  ["Writer 正在发言，暂时不能移除。", "Cannot remove Writer while that member is still speaking."],
  ["一个协作室至少需要 2 位成员。", "A room needs at least 2 members."],
  ["一个协作室最多容纳 6 位成员。", "A room holds at most 6 members."],
  ["成员名字不能含空格或 @：「A B」。", `A member's name cannot hold spaces or @: "A B".`],
  ["成员名字最长 24 个字：「long」。", `A member's name is at most 24 characters: "long".`],
  ["有两位成员重名：「A」。", `Two members are called "A".`],
  [
    `协作室记录读不出来。为避免覆盖，原文件原样保留，所有协作室操作暂停。修好或移走这个文件后重启天枢即可恢复：${FILE}`,
    `The collaboration room records could not be read. To avoid overwriting them, the original file was left as it is and all room actions are paused. Repair or move the file, then restart Tianshu: ${FILE}`,
  ],
  [
    "原会话加载失败，已带着摘要换到新会话。原因：boom",
    "The original session failed to load, so the conversation moved to a new session with a summary. Reason: boom",
  ],
];

describe("serverCopy for room messages", () => {
  it.each(cases)("shows %s in English", (chinese, english) => {
    syncCustomLocale("en");
    expect(serverCopy(chinese)).toBe(english);
  });

  it.each(cases)("leaves %s as written in a Chinese UI", (chinese) => {
    syncCustomLocale("zh-CN");
    expect(serverCopy(chinese)).toBe(chinese);
  });
});
