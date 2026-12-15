import os from "os";
import path from "path";
import { spawn } from "child_process";
import {
  LOAD_APP_DATABASE_URL,
  LOAD_MIGRATE_DATABASE_URL,
  LOAD_WORKER_DATABASE_URL,
  assertSafeLoadDatabaseUrl,
  sampleWindowsProcess,
} from "./helpers";
import { runWebhookLoadTest } from "./webhook-load";
import { runDashboardLoadTest } from "./dashboard-load";

const LOAD_API_PORT = 4010;
const BASE_URL = `http://127.0.0.1:${LOAD_API_PORT}`;

async function waitForReady(url: string, timeoutMs: number = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/ready`);
      if (res.status === 200) return;
    } catch {
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Timed out waiting for load-test API /ready");
}

async function waitForWorkerReady(
  stream: NodeJS.ReadableStream | null,
  timeoutMs: number = 30_000
): Promise<number | null> {
  if (!stream) throw new Error("Missing child stdout");
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for marker LOAD_WORKER_READY"));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("LOAD_WORKER_READY")) {
        clearTimeout(timer);
        stream.off("data", onData);
        const match = buffer.match(/LOAD_WORKER_PID:(\d+)/);
        resolve(match ? Number(match[1]) : null);
      }
    };
    stream.on("data", onData);
  });
}

async function stopChild(child: ReturnType<typeof spawn>, name: string): Promise<void> {
  if (child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 8000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGINT");
    // Windows fallback if SIGINT isn't handled by cmd wrapper
    if (process.platform === "win32") {
      setTimeout(() => {
        if (child.exitCode === null) {
          child.kill();
        }
      }, 1500);
    }
  });
  process.stderr.write(`Stopped ${name}.\n`);
}

async function main(): Promise<void> {
  assertSafeLoadDatabaseUrl(LOAD_APP_DATABASE_URL);
  assertSafeLoadDatabaseUrl(LOAD_WORKER_DATABASE_URL);

  const repoRoot = path.resolve(__dirname, "..");
  const apiEntry = path.resolve(repoRoot, "apps/api/dist/index.js");
  const tsxCli = path.resolve(repoRoot, "apps/api/node_modules/tsx/dist/cli.mjs");
  const workerScript = path.resolve(__dirname, "load-worker.ts");

  const sharedEnv = {
    ...process.env,
    NODE_ENV: "development",
    PORT: String(LOAD_API_PORT),
    DATABASE_MIGRATE_URL: LOAD_MIGRATE_DATABASE_URL,
    SENTRY_DSN: "",
  };

  process.stderr.write("Starting load-test API and worker against whatsapp_orders_load...\n");

  const apiProc = spawn(process.execPath, [apiEntry], {
    cwd: path.resolve(repoRoot, "apps/api"),
    env: {
      ...sharedEnv,
      DATABASE_URL: LOAD_APP_DATABASE_URL,
      DB_CONNECTION_LIMIT: "10",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const workerProc = spawn(process.execPath, [tsxCli, workerScript], {
    cwd: repoRoot,
    env: {
      ...sharedEnv,
      DATABASE_URL: LOAD_WORKER_DATABASE_URL,
      DB_CONNECTION_LIMIT: "5",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Drain child stdout & forward critical stderr so OS pipe buffers never stall
  apiProc.stdout?.resume();
  apiProc.stderr?.on("data", (d: Buffer) => {
    const line = d.toString("utf8").trim();
    if (line) process.stderr.write(`[load-api stderr] ${line}\n`);
  });
  workerProc.stderr?.on("data", (d: Buffer) => {
    const line = d.toString("utf8").trim();
    if (line) process.stderr.write(`[load-worker stderr] ${line}\n`);
  });

  let apiPeakRssMb = 0;
  let apiStartCpu = 0;
  let apiEndCpu = 0;
  let workerPeakRssMb = 0;
  let workerStartCpu = 0;
  let workerEndCpu = 0;

  let sampler: NodeJS.Timeout | undefined;

  try {
    const [, parsedWorkerPid] = await Promise.all([
      waitForReady(BASE_URL),
      waitForWorkerReady(workerProc.stdout),
    ]);
    workerProc.stdout?.resume();
    const actualWorkerPid = parsedWorkerPid ?? workerProc.pid;

    if (apiProc.pid) {
      const s = await sampleWindowsProcess(apiProc.pid);
      if (s) {
        apiPeakRssMb = s.rssMb;
        apiStartCpu = s.cpuSeconds;
        apiEndCpu = s.cpuSeconds;
      }
    }
    if (actualWorkerPid) {
      const s = await sampleWindowsProcess(actualWorkerPid);
      if (s) {
        workerPeakRssMb = s.rssMb;
        workerStartCpu = s.cpuSeconds;
        workerEndCpu = s.cpuSeconds;
      }
    }

    const totalStartMs = Date.now();
    sampler = setInterval(() => {
      void (async () => {
        if (apiProc.pid) {
          const s = await sampleWindowsProcess(apiProc.pid);
          if (s) {
            apiPeakRssMb = Math.max(apiPeakRssMb, s.rssMb);
            apiEndCpu = s.cpuSeconds;
          }
        }
        if (actualWorkerPid) {
          const s = await sampleWindowsProcess(actualWorkerPid);
          if (s) {
            workerPeakRssMb = Math.max(workerPeakRssMb, s.rssMb);
            workerEndCpu = s.cpuSeconds;
          }
        }
      })();
    }, 5000);

    process.stderr.write("Running Test 1/2: Webhook load (200 msgs/min for 2 minutes)...\n");
    const webhook = await runWebhookLoadTest({
      baseUrl: BASE_URL,
      durationSec: 120,
      messagesPerMinute: 200,
      migrateUrl: LOAD_MIGRATE_DATABASE_URL,
    });

    process.stderr.write("Running Test 2/2: Dashboard load (100 concurrent users for 2 minutes)...\n");
    const dashboard = await runDashboardLoadTest({
      baseUrl: BASE_URL,
      durationSec: 120,
      connections: 100,
      overallRate: 150,
      migrateUrl: LOAD_MIGRATE_DATABASE_URL,
    });

    const totalWallSec = Math.max(1, (Date.now() - totalStartMs) / 1000);
    const healthAfter = await fetch(`${BASE_URL}/health`);

    const report = {
      machine: {
        platform: `${os.type()} ${os.release()} (${os.arch()})`,
        cpuModel: os.cpus()[0]?.model || "unknown",
        cpuCores: os.cpus().length,
        totalRamGb: Number((os.totalmem() / (1024 * 1024 * 1024)).toFixed(1)),
        nodeVersion: process.version,
      },
      processes: {
        apiPeakRssMb,
        apiCpuSeconds: Number((apiEndCpu - apiStartCpu).toFixed(2)),
        apiAvgCpuPct: Number((((apiEndCpu - apiStartCpu) / totalWallSec) * 100).toFixed(2)),
        workerPeakRssMb,
        workerCpuSeconds: Number((workerEndCpu - workerStartCpu).toFixed(2)),
        workerAvgCpuPct: Number((((workerEndCpu - workerStartCpu) / totalWallSec) * 100).toFixed(2)),
      },
      healthAfterStatus: healthAfter.status,
      webhook,
      dashboard,
    };

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    if (sampler) clearInterval(sampler);
    await Promise.all([stopChild(apiProc, "API"), stopChild(workerProc, "Worker")]);
  }
}

main().catch((err) => {
  process.stderr.write(`Load test suite failed: ${(err as Error).stack || (err as Error).message}\n`);
  process.exit(1);
});
