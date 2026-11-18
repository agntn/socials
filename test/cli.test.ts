import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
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
        '"pg" isn\'t a profile URL on a known platform. Pass a full URL, or the id with `platform` (x, reddit, bitcointalk, stackernews, hackernews).\n',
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

      expect(tools).toHaveLength(6);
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
          const subscription = await client.listen({ toolsListChanged: true });
          expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(toolNames);
          await subscription.close();
        } finally {
          await client.close();
        }
      });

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
    },
  );
});
