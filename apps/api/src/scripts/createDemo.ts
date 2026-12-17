import { closePrisma, closeRedis } from "../config";
import { createOrResetDemoHotel } from "./demoHotel";

function parseNameArg(argv: string[]): string | undefined {
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log('Usage: pnpm --filter @app/api demo:create ["Demo Restaurant"]');
      process.exit(0);
    }
    if (arg.startsWith("--name=")) {
      return arg.slice("--name=".length);
    }
    if (arg === "--name" && argv[i + 1]) {
      return argv[i + 1];
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
    }
  }
  return positionals.join(" ").trim() || undefined;
}

async function main(): Promise<void> {
  const nameArg = parseNameArg(process.argv.slice(2));
  const result = await createOrResetDemoHotel(nameArg);

  console.log("\n" + "=".repeat(80));
  console.log(`  Demo Hotel Ready: ${result.name} (slug: ${result.slug})`);
  console.log(`  Restaurant ID:    ${result.restaurantId}`);
  console.log(
    `  Seeded:           ${result.categoriesCount} categories, ${result.itemsCount} items, ${result.customersCount} fake customers, ${result.ordersCount} orders (14d)`
  );
  console.log("=".repeat(80));
  console.log("  Role     Name             Email                            Password (shown ONCE)");
  console.log("  " + "-".repeat(76));
  for (const cred of result.credentials) {
    console.log(
      `  ${cred.role.padEnd(8)} ${cred.name.padEnd(16)} ${cred.email.padEnd(32)} ${cred.password}`
    );
  }
  console.log("=".repeat(80));
  console.log(
    `  To connect WhatsApp to this demo hotel:\n  WA_RESTAURANT_ID=${result.restaurantId} WA_PHONE_NUMBER_ID=... WA_BUSINESS_ACCOUNT_ID=... WA_ACCESS_TOKEN=... pnpm --filter @app/api whatsapp:connect`
  );
  console.log("=".repeat(80) + "\n");
}

main()
  .catch((err) => {
    console.error("Failed to create/reset demo hotel:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePrisma();
    await closeRedis();
  });
