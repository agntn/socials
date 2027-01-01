import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { describe, expect, it } from "vite-plus/test";

const root = fileURLToPath(new URL("..", import.meta.url));
const switches = new Set([
  "CI",
  "FORCE_COLOR",
  "NO_COLOR",
  "NODE_DISABLE_COLORS",
  "SOCIALS_DIST",
  "TEST",
]);
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !switches.has(key))),
  TERM: "xterm-256color",
} as Record<string, string>;

type Era = "legacy" | Readonly<{ pin: string }>;

async function connect(mode: Era, extra: Readonly<Record<string, string>>) {
  const client = new Client(
    { name: "socials-cli-test", version: "1.0.0" },
    { versionNegotiation: { mode } },
  );
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/cli.mjs", "mcp"],
      cwd: root,
      env: { ...env, ...extra },
    }),
  );
  return client;
}

const envelope = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "raw", version: "0" },
  "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
};

/**
 * Antigravity's opening: a 2026 discover, a notification without the envelope, a 2026 request.
 * @param extra - Env on top of the clean one.
 * @returns {Promise<unknown>} The result of that request.
 */
async function answerPastBareNotification(extra: Readonly<Record<string, string>>) {
  const child = spawn(process.execPath, ["dist/cli.mjs", "mcp"], {
    cwd: root,
    env: { ...env, ...extra },
    stdio: ["pipe", "pipe", "ignore"],
  });
  for (const message of [
    { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: envelope } },
    { jsonrpc: "2.0", method: "notifications/roots/list_changed", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: envelope } },
  ]) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const message = JSON.parse(line) as { id?: number; result?: unknown };
      if (message.id === 2) return message.result;
    }
    throw new Error("The server hung up before answering tools/list");
  } finally {
    child.kill();
  }
}

const builds = [
  { from: "source", extra: {} },
  { from: "bundle", extra: { SOCIALS_DIST: "1" } },
] as const;
const toolNames = [
  "socials_post_get",
  "socials_thread_get",
  "socials_account_get",
  "socials_account_posts",
  "socials_post_search",
  "socials_providers",
  "socials_telegram_messages",
];

function run(...args: readonly string[]) {
  const { status, stderr, stdout } = spawnSync(process.execPath, ["src/cli.ts", ...args], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  return { code: status, stderr, stdout };
}

describe("socials CLI", () => {
  it("takes --relay once per relay", () => {
    const args = ["post", "https://x.com/jack/status/20", "--relay", "wss://a.example"];
    const twice = run(...args, "--relay", "wss://b.example");
    expect(twice.code).toBe(1);
    expect(twice.stderr).toContain("relays only work on nostr, not x");
    expect(run("posts", "--help").stdout).toContain("--relays=");
  });

  it("prints the usage and its errors without colors into a pipe", () => {
    const help = run("--help");
    const usage = run("thread", "--help");
    const unknown = run("nope");

    expect(help.stdout).toContain("USAGE socials <command> [OPTIONS]");
    expect(help.stdout).toMatch(/^ {2}post {7}Read one post$/mu);
    expect(help.stdout).toMatch(/^ {2}mcp {8}Run the socials MCP server over stdio$/mu);
    expect(usage.stdout).toContain("--[no-]newest-first");
    expect(unknown).toMatchObject({
      code: 1,
      stderr: 'Unknown command "nope"\nRun socials --help for the commands\n',
    });
    for (const output of [help, usage, unknown]) {
      expect(output.stdout + output.stderr).not.toContain("\u001B");
    }
  });

  it("offers account dates everywhere and search dates on two platforms", () => {
    const posts = run("posts", "--help").stdout.split("\n");
    const search = run("search", "--help").stdout.split("\n");

    for (const flag of ["--since", "--until"]) {
      expect(posts.find((line) => line.includes(flag))).toContain("Any platform");
      expect(search.find((line) => line.includes(flag))).toMatch(/Reddit.*Bitcointalk/u);
    }
  });

  it("lists providers as text and as JSON, offline", () => {
    const listed = run("providers", "--platform", "hackernews");
    const json = run("providers", "--platform", "x", "--json");

    expect(listed).toMatchObject({ code: 0, stderr: "" });
    expect(listed.stdout.split("\n").map((line) => line.split(" · ")[0])).toEqual([
      "hackernews",
      "hnalgolia",
      "",
    ]);
    expect(
      (JSON.parse(json.stdout) as { result: Array<{ name: string }> }).result.map(
        ({ name }) => name,
      ),
    ).toEqual(["fxtwitter", "vxtwitter", "syndication"]);
  });

  it("fails in one line on input the library refuses on purpose", () => {
    expect(run("account", "pg")).toMatchObject({
      code: 1,
      stdout: "",
      stderr:
        '"pg" isn\'t a profile URL on a known platform. Pass a full URL, or the id with `platform` (x, reddit, bitcointalk, stackernews, hackernews, telegram, discourse, stackexchange, nostr).\n',
    });
  });

  it("refuses an option the command doesn't take, and a dashed word where an id goes", () => {
    expect(run("post", "--platfrom", "x", "20").stderr).toMatch(
      /^Invalid arguments: unknown option "--platfrom"/u,
    );
    expect(run("post", "--platform", "x", "-5").stderr).toMatch(
      /^Invalid arguments: unknown option "-5"/u,
    );
    expect(run("search", "--platform", "mastodon", "x")).toMatchObject({ code: 1, stdout: "" });
  });

  it.each([
    ["the source", ["src/cli.ts"]],
    ["the build", ["dist/cli.mjs"]],
  ])("serves the tools over stdio from %s", async (_, bin) => {
    if (!existsSync(new URL(`../${bin[0]}`, import.meta.url))) return;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...bin, "mcp"],
      cwd: root,
      env,
    });
    const client = new Client({ name: "socials-cli-test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const answer = await client.callTool({
        name: "socials_providers",
        arguments: { platform: "stackernews" },
      });

      expect(tools).toHaveLength(toolNames.length);
      expect((answer.content as Array<{ text: string }>)[0]?.text).toMatch(
        /^stackernews · stackernews · /u,
      );
    } finally {
      await client.close();
    }
  });

  describe.skipIf(!existsSync(new URL("../dist/cli.mjs", import.meta.url)))(
    "socials mcp from the built bin",
    () => {
      it.each(builds)("lets a client pinned to 2026 listen, from the $from", async ({ extra }) => {
        const client = await connect({ pin: "2026-07-28" }, extra);
        try {
          expect(client.getNegotiatedProtocolVersion()).toBe("2026-07-28");
          expect(client.getServerCapabilities()?.extensions).toHaveProperty([
            "io.modelcontextprotocol/events",
          ]);
          const subscription = await client.listen({ toolsListChanged: true });
          expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(toolNames);
          await subscription.close();
        } finally {
          await client.close();
        }
      });

      it.each(builds)(
        "keeps a 2026 client on 2026 past a bare notification, from the $from",
        async ({ extra }) => {
          expect(await answerPastBareNotification(extra)).toMatchObject({
            resultType: "complete",
          });
        },
      );

      it.each(builds)(
        "still opens a 2025 client with initialize, from the $from",
        async ({ extra }) => {
          const client = await connect("legacy", extra);
          try {
            expect(client.getNegotiatedProtocolVersion()).toMatch(/^2025-/u);
            expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(toolNames);
          } finally {
            await client.close();
          }
        },
      );

      it("refuses a pull that lands while src/ is still loading", async () => {
        const checkout = mkdtempSync(join(tmpdir(), "socials-cli-"));
        for (const entry of ["dist", "src", "package.json"]) {
          cpSync(join(root, entry), join(checkout, entry), { recursive: true });
        }
        symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"), "dir");
        /** Loads before `src/mcp.ts` builds its check, and writes into `src/` like a pull. */
        const version = join(checkout, "src/version.ts");
        writeFileSync(
          version,
          `import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./pulled.ts", import.meta.url), "export {};\\n");\n${readFileSync(version, "utf8")}`,
        );
        const client = new Client({ name: "socials-cli-test", version: "1.0.0" });
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: ["dist/cli.mjs", "mcp"],
            cwd: checkout,
            env,
          }),
        );
        try {
          expect(
            await client.callTool({
              name: "socials_providers",
              arguments: { platform: "stackernews" },
            }),
          ).toMatchObject({
            isError: true,
            content: [
              {
                type: "text",
                text: "src/ changed under this server, restart it to load the new code",
              },
            ],
          });
        } finally {
          await client.close();
          rmSync(checkout, { recursive: true, force: true });
        }
      });
    },
  );
});
