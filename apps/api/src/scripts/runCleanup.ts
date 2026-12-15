import { closePrisma, closeRedis } from "../config";
import { cleanupService } from "../services/cleanup.service";

async function main(): Promise<void> {
  const hasDryRunFlag = process.argv.includes("--dry-run");
  const report = await cleanupService.runCleanup(
    hasDryRunFlag ? { dryRun: true } : {}
  );
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((err) => {
    console.error("cleanup:run failed:", (err as Error).message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePrisma();
    await closeRedis();
  });
