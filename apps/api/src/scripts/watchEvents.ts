import { env } from "../config/env";
import { maskPhone } from "../utils/mask";

interface LoginResponse {
  data?: {
    accessToken?: string;
    user?: {
      name?: string;
      email?: string;
      role?: string;
      restaurant?: { id?: string; name?: string } | null;
    };
  };
  error?: { code?: string; message?: string };
}

interface ParsedSseEvent {
  event: string;
  data: string;
}

function parseSseFrame(rawFrame: string): ParsedSseEvent | { comment: string } | null {
  const lines = rawFrame.split(/\r?\n/);
  let eventName = "message";
  const dataLines: string[] = [];
  const comments: string[] = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(":")) {
      comments.push(line.slice(1).trim());
      continue;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice("event:".length).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trimStart());
    }
  }

  if (dataLines.length === 0) {
    if (comments.length > 0) {
      return { comment: comments.join(" ") };
    }
    return null;
  }

  return {
    event: eventName,
    data: dataLines.join("\n"),
  };
}

function sanitizeEventForDisplay(payload: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...payload };
  if (clone.order && typeof clone.order === "object") {
    const order = { ...(clone.order as Record<string, unknown>) };
    if (order.customer && typeof order.customer === "object") {
      const customer = { ...(order.customer as Record<string, unknown>) };
      if (typeof customer.phone === "string") {
        customer.phone = maskPhone(customer.phone);
      }
      order.customer = customer;
    }
    clone.order = order;
  }
  return clone;
}

async function login(baseUrl: string, email: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });

  const body = (await res.json()) as LoginResponse;
  if (!res.ok || !body.data?.accessToken) {
    const message = body.error?.message || `HTTP ${res.status}`;
    throw new Error(`Login failed for ${email}: ${message}`);
  }

  const user = body.data.user;
  console.log(
    `Logged in as ${user?.email || email} (role=${user?.role || "unknown"}, hotel=${user?.restaurant?.name || "n/a"})`
  );
  return body.data.accessToken;
}

async function main(): Promise<void> {
  const baseUrl = (process.env.WATCH_API_URL || `http://localhost:${env.PORT}`).replace(/\/$/, "");
  const email = process.argv[2] || process.env.WATCH_EMAIL || "owner@demo.local";
  const password = process.env.WATCH_PASSWORD || "Password123!";

  const abortController = new AbortController();
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    console.log("\nStopping event watcher...");
    abortController.abort();
  };

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  while (!stopped) {
    let accessToken: string;
    try {
      accessToken = await login(baseUrl, email, password);
    } catch (err) {
      console.error((err as Error).message);
      process.exitCode = 1;
      return;
    }

    console.log(`Connecting to ${baseUrl}/api/v1/events ...`);
    let shouldReconnect = false;

    try {
      const response = await fetch(`${baseUrl}/api/v1/events`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "text/event-stream",
        },
        signal: abortController.signal,
      });

      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => "");
        throw new Error(`SSE connection failed: HTTP ${response.status} ${text}`);
      }

      console.log("Connected! Waiting for live events (Ctrl+C to exit)...");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const parsed = parseSseFrame(frame);
          if (!parsed) continue;

          if ("comment" in parsed) {
            console.log(`[${new Date().toISOString()}] : ${parsed.comment}`);
            continue;
          }

          if (parsed.event === "auth_expired") {
            console.log(`[${new Date().toISOString()}] auth_expired -> refreshing session...`);
            shouldReconnect = true;
            break;
          }

          try {
            const payload = JSON.parse(parsed.data) as Record<string, unknown>;
            const safePayload = sanitizeEventForDisplay(payload);
            const orderObj = (safePayload.order ?? {}) as Record<string, unknown>;
            console.log(
              `\n[${String(safePayload.timestamp || new Date().toISOString())}] ${parsed.event} ` +
                `order=#${String(orderObj.number ?? "?")} id=${String(safePayload.orderId ?? "?")} ` +
                `status=${String(safePayload.status ?? "?")} payment=${String(safePayload.paymentStatus ?? "?")}`
            );
            console.log(JSON.stringify(safePayload, null, 2));
          } catch {
            console.log(`[${new Date().toISOString()}] ${parsed.event}: ${parsed.data}`);
          }
        }

        if (shouldReconnect) {
          break;
        }
      }
    } catch (err) {
      if (stopped || (err as Error).name === "AbortError") {
        break;
      }
      console.error(`Stream error: ${(err as Error).message}`);
      shouldReconnect = true;
    }

    if (!stopped && shouldReconnect) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } else if (!stopped) {
      console.log("Stream closed by server. Reconnecting in 2s...");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

void main();
