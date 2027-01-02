import net from "node:net";

/**
 * Connects to a Unix socket, lets the caller write raw frame(s), and resolves whether
 * the server closed the connection (true) or the wait timed out (false).
 */
export function waitForConnectionClose(
  socketPath: string,
  writeFrames: (socket: net.Socket) => void,
  options: { readonly timeoutMs?: number; readonly resume?: boolean } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 250;
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    const finish = (didClose: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(didClose);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    if (options.resume !== false) socket.resume();
    socket.once("connect", () => writeFrames(socket));
    socket.once("close", () => finish(true));
    socket.once("error", () => finish(true));
  });
}
