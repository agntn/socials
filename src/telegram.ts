import { SocialsError } from "./core/errors.ts";

export interface TelegramSelection {
  readonly file: string;
  readonly chatId: string;
  readonly chatType?: string;
  readonly messageIds: readonly string[];
}

export interface TelegramMessage {
  readonly file: string;
  readonly chatId: string;
  readonly chatType?: string;
  readonly id: string;
  readonly date: string;
  readonly createdAt: string;
  readonly edited?: string;
  readonly editedAt?: string;
  readonly text: string;
  readonly textEntities?: readonly unknown[];
  readonly replyToId?: string;
  readonly replyToPeerId?: string;
}

type Row = Readonly<Record<string, unknown>>;

function record(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(): never {
  throw new SocialsError(
    "Expected a Telegram Desktop JSON export with message dates and Unix times",
  );
}

function identifier(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return Number.isSafeInteger(value) ? String(value) : undefined;
}

function utc(value: unknown): string {
  const seconds = identifier(value);
  if (!seconds || !/^\d+$/u.test(seconds)) return invalid();
  const date = new Date(Number(seconds) * 1000);
  if (Number.isNaN(date.getTime())) return invalid();
  return date.toISOString();
}

function fragment(part: unknown): string {
  if (typeof part === "string") return part;
  if (record(part) && typeof part["text"] === "string") return part["text"];
  return invalid();
}

function message(
  row: Row,
  source: Pick<TelegramMessage, "file" | "chatId" | "chatType" | "id">,
): TelegramMessage {
  const { date, edited, text, text_entities: entities } = row;
  if (typeof date !== "string") return invalid();
  const replyToId = identifier(row["reply_to_message_id"]);
  const replyToPeerId = identifier(row["reply_to_peer_id"]);
  return {
    ...source,
    date,
    createdAt: utc(row["date_unixtime"]),
    ...(typeof edited === "string" && { edited }),
    ...(row["edited_unixtime"] !== undefined && { editedAt: utc(row["edited_unixtime"]) }),
    text: Array.isArray(text) ? text.map(fragment).join("") : fragment(text),
    ...(Array.isArray(entities) && { textEntities: entities }),
    ...(replyToId && { replyToId }),
    ...(replyToPeerId && { replyToPeerId }),
  };
}

function chats(data: unknown): readonly unknown[] {
  if (!record(data)) return invalid();
  if (Array.isArray(data["messages"])) return [data];
  const lists: unknown[][] = [];
  for (const key of ["chats", "left_chats"]) {
    const group = data[key];
    if (group === undefined) continue;
    if (!record(group) || !Array.isArray(group["list"])) return invalid();
    lists.push(group["list"]);
  }
  return lists.flat();
}

async function readChat({ file, chatId, chatType }: TelegramSelection): Promise<Row> {
  /** The docs import the registry in a browser, where Node streams don't exist. */
  const { createReadStream } = await import("node:fs");
  const { buffer } = await import("node:stream/consumers");
  const limit = 32 * 1024 * 1024;
  /** The inclusive end leaves one byte to detect overflow. */
  const json = await buffer(createReadStream(file, { end: limit })).catch(() => {
    throw new SocialsError("Cannot read the Telegram Desktop JSON file");
  });
  if (json.length > limit) throw new SocialsError("Choose a Telegram export of at most 32 MiB");
  let data: unknown;
  try {
    data = JSON.parse(json.toString("utf8"));
  } catch {
    throw new SocialsError("Invalid JSON in the Telegram Desktop export");
  }
  const matches = chats(data).filter(
    (chat): chat is Row =>
      record(chat) &&
      identifier(chat["id"]) === chatId &&
      (chatType === undefined || chat["type"] === chatType),
  );
  const [chat] = matches;
  if (!chat) throw new SocialsError("Chat not found in the Telegram export");
  if (matches.length > 1)
    throw new SocialsError("Ambiguous chat ID. Specify the chat type from the export");
  return chat;
}

function selectMessages(
  chat: Row,
  { file, chatId, messageIds }: TelegramSelection,
): TelegramMessage[] {
  const rows: unknown = chat["messages"];
  if (!Array.isArray(rows)) return invalid();
  const wanted = new Set<string>(messageIds);
  const found = new Map<string, TelegramMessage>();
  const type = chat["type"];
  for (const row of rows) {
    if (!record(row)) continue;
    const id = identifier(row["id"]);
    if (!id || !wanted.has(id)) continue;
    if (found.has(id)) throw new SocialsError("Duplicate message ID in the selected chat");
    found.set(
      id,
      message(row, { file, chatId, id, ...(typeof type === "string" && { chatType: type }) }),
    );
  }
  return Array.from(wanted, (id) => {
    const selected = found.get(id);
    if (!selected) throw new SocialsError(`Message ${id} not found in the selected chat`);
    return selected;
  });
}

/**
 * A message number only makes sense inside its chat.
 * @param selection - Export file, chat and message IDs.
 * @returns {Promise<TelegramMessage[]>} Selected messages in request order.
 */
export async function readTelegramExport(selection: TelegramSelection): Promise<TelegramMessage[]> {
  const { file, chatId, messageIds } = selection;
  if (typeof file !== "string" || !file)
    throw new SocialsError("Choose a Telegram Desktop JSON file");
  if (
    typeof chatId !== "string" ||
    !/^\d+$/u.test(chatId) ||
    !Array.isArray(messageIds) ||
    !messageIds.length ||
    messageIds.some((id: unknown) => typeof id !== "string" || !/^\d+$/u.test(id))
  ) {
    throw new SocialsError("Choose one numeric chat ID and at least one numeric message ID");
  }
  return selectMessages(await readChat(selection), selection);
}
