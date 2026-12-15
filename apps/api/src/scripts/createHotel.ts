import { z } from "zod";
import { closePrisma, closeRedis } from "../config";
import { createRestaurantSchema } from "../routes/admin.routes";
import { adminService } from "../services/admin.service";

interface ParsedCliArgs {
  name?: string;
  ownerName?: string;
  ownerEmail?: string;
  timezone?: string;
  currency?: string;
  defaultLanguage?: string;
  slug?: string;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: ParsedCliArgs = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printUsage();
      process.exit(0);
    }

    if (arg.startsWith("--")) {
      const [rawKey, inlineValue] = arg.slice(2).split("=", 2);
      const value = inlineValue !== undefined ? inlineValue : argv[++i];
      if (!value) {
        throw new Error(`Missing value for flag --${rawKey}`);
      }
      if (rawKey === "name" || rawKey === "hotel") flags.name = value;
      else if (rawKey === "owner-name" || rawKey === "ownerName") flags.ownerName = value;
      else if (rawKey === "owner-email" || rawKey === "ownerEmail") flags.ownerEmail = value;
      else if (rawKey === "timezone") flags.timezone = value;
      else if (rawKey === "currency") flags.currency = value;
      else if (rawKey === "language" || rawKey === "default-language") flags.defaultLanguage = value;
      else if (rawKey === "slug") flags.slug = value;
      else throw new Error(`Unknown flag --${rawKey}`);
      continue;
    }

    positionals.push(arg);
  }

  return {
    name: flags.name ?? positionals[0],
    ownerName: flags.ownerName ?? positionals[1],
    ownerEmail: flags.ownerEmail ?? positionals[2],
    timezone: flags.timezone ?? positionals[3],
    currency: flags.currency ?? positionals[4],
    defaultLanguage: flags.defaultLanguage ?? positionals[5],
    slug: flags.slug,
  };
}

function printUsage(): void {
  console.log("Usage:");
  console.log(
    '  pnpm --filter @app/api hotel:create "<Hotel Name>" "<Owner Name>" "<owner@hotel.com>" [timezone] [currency]'
  );
  console.log("  or with flags:");
  console.log(
    '  pnpm --filter @app/api hotel:create --name "Hotel Name" --owner-name "Owner Name" --owner-email "owner@hotel.com" [--timezone Asia/Karachi] [--currency PKR] [--language en] [--slug hotel-slug]'
  );
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  const parsed = createRestaurantSchema.safeParse({
    name: args.name,
    owner_name: args.ownerName,
    owner_email: args.ownerEmail,
    ...(args.timezone ? { timezone: args.timezone } : {}),
    ...(args.currency ? { currency: args.currency } : {}),
    ...(args.defaultLanguage ? { default_language: args.defaultLanguage } : {}),
    ...(args.slug ? { slug: args.slug } : {}),
  });

  if (!parsed.success) {
    console.error("❌ Invalid arguments for hotel:create:");
    for (const [field, messages] of Object.entries(parsed.error.flatten().fieldErrors)) {
      console.error(` - ${field}: ${(messages as string[]).join(", ")}`);
    }
    printUsage();
    process.exit(1);
  }

  const result = await adminService.createRestaurant(parsed.data);

  console.log("✅ New hotel onboarded successfully:");
  console.log(`   Restaurant ID:      ${result.restaurant.id}`);
  console.log(`   Name:               ${result.restaurant.name}`);
  console.log(`   Slug:               ${result.restaurant.slug}`);
  console.log(`   Currency/Timezone:  ${result.restaurant.currency} (${result.restaurant.timezone})`);
  console.log(`   Owner Email:        ${result.owner.email}`);
  console.log(`   Temporary Password: ${result.temporaryPassword}`);
  console.log("   (Save this temporary password now — it is shown ONCE and must be changed on first login.)");
}

main()
  .catch((err) => {
    const message = err instanceof z.ZodError ? err.message : (err as Error).message;
    console.error("❌ Failed to create hotel:", message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePrisma();
    await closeRedis();
  });
