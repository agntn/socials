import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createMcpServer } from "../src/mcp.ts";

const openConnections: Array<{ close(): Promise<void> }> = [];

/**
 * Connects a client to a fresh socials MCP server in memory.
 *
 * @returns {Promise<Client>} The connected client, closed by {@link closeTestClients}.
 */
export async function connectTestClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "socials-test", version: "1.0.0" });
  openConnections.push(client, server);
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

/** Closes every client and server {@link connectTestClient} opened so far. */
export async function closeTestClients(): Promise<void> {
  await Promise.all(openConnections.splice(0).map((connection) => connection.close()));
}
