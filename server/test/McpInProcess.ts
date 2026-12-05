import {
  createMcpHandler,
  type AuthInfo,
  type CallToolResult,
  type McpServer,
} from "@modelcontextprotocol/server";

/** The options of one in-process tool call. */
interface CallOptions {
  /** Aborts the request, as a client that goes away does. */
  signal?: AbortSignal;
}

/** A client of an in-process MCP handler. */
export interface InProcessClient {
  /**
   * Calls a tool.
   *
   * @param params - the tool name and arguments.
   * @param options - the call options.
   * @returns the tool result.
   * @throws when the server answers with a JSON-RPC error.
   */
  callTool(
    params: { name: string; arguments?: Record<string, unknown> },
    options?: CallOptions
  ): Promise<CallToolResult>;
  /**
   * Lists the registered tools.
   *
   * @returns the tool definitions.
   */
  listTools(): Promise<{
    tools: {
      name: string;
      inputSchema: {
        properties?: Record<string, unknown>;
        required?: string[];
      };
    }[];
  }>;
}

/**
 * Connects a client to an MCP server through the SDK's own request handler,
 * the one `/mcp` uses, without a socket. Every request carries the given
 * auth info as the `/mcp` route attaches it.
 *
 * @param build - builds the server for each request.
 * @param authInfo - the auth info of every request.
 * @returns the client.
 */
export function connectInProcess(
  build: () => McpServer,
  authInfo: AuthInfo
): InProcessClient {
  const handler = createMcpHandler(build, { responseMode: "json" });
  let nextId = 1;

  const rpc = async (
    method: string,
    params: Record<string, unknown> | undefined,
    options?: CallOptions
  ) => {
    const body = { jsonrpc: "2.0" as const, id: nextId++, method, params };
    const response = await handler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        signal: options?.signal,
      }),
      { authInfo, parsedBody: body }
    );
    // 2025-era requests are answered over SSE, with the message in a data line.
    const text = await response.text();
    const data = response.headers.get("content-type")?.includes("event-stream")
      ? (text.split("\n").find((line) => line.startsWith("data: ")) ?? "")
          .slice("data: ".length)
          .trim()
      : text;
    const message = JSON.parse(data) as {
      result?: unknown;
      error?: { message: string };
    };
    if (message.error) {
      throw new Error(message.error.message);
    }
    return message.result;
  };

  return {
    callTool: async (params, options) =>
      (await rpc("tools/call", params, options)) as CallToolResult,
    listTools: async () =>
      (await rpc("tools/list", undefined)) as Awaited<
        ReturnType<InProcessClient["listTools"]>
      >,
  };
}
