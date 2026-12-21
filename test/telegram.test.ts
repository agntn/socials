import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { readTelegramExport, SocialsError } from "../src/index.ts";
import { closeTestClients, connectTestClient } from "./mcp-client.ts";

const date = "2024-01-01T04:00:00";
const plain = { id: 17, date, date_unixtime: "1704067200", text: "hello", reply_to_message_id: 99 };
const bold = { type: "bold", text: "world" };
const mixed = {
  ...plain,
  id: 23,
  edited: "2024-01-01T04:00:30",
  edited_unixtime: "1704067230",
  text: ["hello ", bold],
  text_entities: [{ type: "plain", text: "hello " }, bold],
  reply_to_message_id: 17,
  reply_to_peer_id: "channel88",
};
const chat = {
  id: 42,
  type: "personal_chat",
  messages: [plain, mixed, { ...plain, id: 24, text: "private" }],
};
const other = { id: 88, type: "private_channel", messages: [{ ...plain, text: "private" }] };
let directory: string;
let file: string;
const args = { chatId: "42", messageIds: ["23", "17"] };

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "socials-telegram-"));
  file = join(directory, "result.json");
  writeFileSync(file, JSON.stringify({ chats: { list: [other, chat] } }));
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(async () => {
  await closeTestClients();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true });
});

it("uses Unix times and keeps reply locators without fetching either target", async () => {
  const messages = await readTelegramExport({ file, ...args });
  const source = {
    file,
    chatId: "42",
    chatType: "personal_chat",
    date,
    createdAt: "2024-01-01T00:00:00.000Z",
  };
  expect(messages).toStrictEqual([
    {
      ...source,
      id: "23",
      text: "hello world",
      textEntities: mixed.text_entities,
      edited: mixed.edited,
      editedAt: "2024-01-01T00:00:30.000Z",
      replyToId: "17",
      replyToPeerId: "channel88",
    },
    { ...source, id: "17", text: "hello", replyToId: "99" },
  ]);
  expect(fetch).not.toHaveBeenCalled();
});

it("requires a selection even for a single-chat export", async () => {
  writeFileSync(file, JSON.stringify(chat));
  await expect(readTelegramExport({ file, ...args })).resolves.toMatchObject([
    { id: "23" },
    { id: "17" },
  ]);
  await expect(readTelegramExport({ file, ...args, chatId: "88" })).rejects.toThrow(
    /Chat not found/u,
  );
  await expect(readTelegramExport({ file, ...args, messageIds: [] })).rejects.toThrow(
    /at least one/u,
  );
  await expect(readTelegramExport({ file, ...args, messageIds: ["17", "99"] })).rejects.toThrow(
    /99 not found/u,
  );
});

it("requires the chat type when bare peer IDs overlap", async () => {
  writeFileSync(
    file,
    JSON.stringify({ chats: { list: [chat] }, left_chats: { list: [{ ...other, id: 42 }] } }),
  );
  const selection = { file, chatId: "42", messageIds: ["17"] };
  await expect(readTelegramExport(selection)).rejects.toThrow(/Ambiguous/u);
  await expect(readTelegramExport({ ...selection, chatType: other.type })).resolves.toMatchObject([
    { chatType: other.type, text: "private" },
  ]);
});

it("rejects oversized exports before attempting to parse them", async () => {
  truncateSync(file, 32 * 1024 * 1024 + 1);
  await expect(readTelegramExport({ file, ...args })).rejects.toThrow(/at most 32 MiB/u);
});

it("keeps JSON parser excerpts out of errors", async () => {
  writeFileSync(file, '{"private": secret}');
  await expect(readTelegramExport({ file, ...args })).rejects.toStrictEqual(
    new SocialsError("Invalid JSON in the Telegram Desktop export"),
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("lets the MCP host choose the file, never the caller", async () => {
  const client = await connectTestClient();
  const call = { name: "socials_telegram_messages", arguments: { chatId: "42", messageIds: "23" } };
  vi.stubEnv("SOCIALS_TELEGRAM_EXPORT", undefined);
  expect((await client.callTool(call)).isError).toBe(true);
  vi.stubEnv("SOCIALS_TELEGRAM_EXPORT", file);
  const response = await client.callTool(call);
  expect(response.isError).not.toBe(true);
  expect(JSON.stringify(response.content)).toContain("hello world");
  expect(JSON.stringify(response)).not.toContain("private");
  expect(JSON.stringify(response)).not.toContain(directory);
  expect(JSON.stringify(response.content)).toContain("SOCIALS_TELEGRAM_EXPORT");
  const placeholder = await client.callTool({
    ...call,
    arguments: { ...call.arguments, chatType: "" },
  });
  expect(placeholder.content).toEqual(response.content);
  writeFileSync(file, '{"private": secret}');
  const error = await client.callTool(call);
  expect(error.isError).toBe(true);
  expect(JSON.stringify(error)).not.toMatch(/private|secret/u);
  expect(fetch).not.toHaveBeenCalled();
});

it("selects a comma-separated list through the CLI", () => {
  const result = spawnSync(process.execPath, ["src/cli.ts", "telegram", "42", "17,23", "--json"], {
    encoding: "utf8",
    env: { ...process.env, SOCIALS_TELEGRAM_EXPORT: file },
  });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    result: [
      { id: "17", text: "hello" },
      { id: "23", text: "hello world" },
    ],
  });
  expect(result.stdout).not.toContain("private");
  expect(result.stdout).not.toContain(directory);
});
