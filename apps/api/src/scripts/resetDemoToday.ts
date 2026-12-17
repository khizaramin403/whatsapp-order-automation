import { closePrisma, closeRedis } from "../config";
import { DEMO_HOTEL_SLUG, resetTodayDemoOrders } from "./demoHotel";

function parseTargetSlug(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(`Usage: pnpm --filter @app/api demo:reset-today [--slug ${DEMO_HOTEL_SLUG}]`);
      process.exit(0);
    }
    if (arg.startsWith("--slug=")) {
      return arg.slice("--slug=".length);
    }
    if (arg === "--slug" && argv[i + 1]) {
      return argv[i + 1];
    }
    if (!arg.startsWith("--")) {
      return arg;
    }
  }
  return DEMO_HOTEL_SLUG;
}

async function main(): Promise<void> {
  const targetSlug = parseTargetSlug(process.argv.slice(2));
  const result = await resetTodayDemoOrders({ targetSlug });

  console.log(
    `Reset today's orders for '${result.restaurantName}' (${result.slug}): deleted ${result.deletedOrdersCount} order(s) from today, preserved ${result.remainingOrdersCount} historical order(s), reset ${result.resetConversationsCount} conversation(s).`
  );
}

main()
  .catch((err) => {
    console.error("Failed to reset today's demo orders:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePrisma();
    await closeRedis();
  });
