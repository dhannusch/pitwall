// The perf baseline: a Worker that accepts any daemon WebSocket and acks each frame at once,
// with no Durable Object and no storage. scripts/bench.ts compares the real dashboard against it.
export default {
  fetch(request: Request): Response {
    if (request.headers.get("upgrade") !== "websocket") return new Response("ok");
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    server.accept();
    server.send(JSON.stringify({ type: "ack", upTo: 0 }));
    server.addEventListener("message", ({ data }) => {
      if (data === "ping") return server.send("pong");
      const { seq } = JSON.parse(String(data)) as { seq: number };
      server.send(JSON.stringify({ type: "ack", upTo: seq }));
    });
    return new Response(null, { status: 101, webSocket: client });
  },
} satisfies ExportedHandler;
