import { z } from "zod";
import { closePrisma } from "../config";
import { whatsappRepository } from "../repositories/whatsapp.repository";
import { maskToken } from "../utils/mask";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";

const connectEnvSchema = z.object({
  WA_RESTAURANT_ID: z.string().uuid("WA_RESTAURANT_ID must be a valid restaurant UUID"),
  WA_PHONE_NUMBER_ID: z.string().trim().min(1, "WA_PHONE_NUMBER_ID is required"),
  WA_BUSINESS_ACCOUNT_ID: z.string().trim().min(1, "WA_BUSINESS_ACCOUNT_ID is required"),
  WA_ACCESS_TOKEN: z.string().trim().min(1, "WA_ACCESS_TOKEN is required"),
});

function parseOptionalCliFlags(argv: string[]): Partial<Record<string, string>> {
  const overrides: Partial<Record<string, string>> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const [key, inline] = arg.slice(2).split("=", 2);
    const val = inline !== undefined ? inline : argv[++i];
    if (!val) continue;
    if (key === "restaurant-id") overrides.WA_RESTAURANT_ID = val;
    else if (key === "phone-number-id") overrides.WA_PHONE_NUMBER_ID = val;
    else if (key === "waba-id") overrides.WA_BUSINESS_ACCOUNT_ID = val;
    else if (key === "token") overrides.WA_ACCESS_TOKEN = val;
  }
  return overrides;
}

async function main(): Promise<void> {
  const cliOverrides = parseOptionalCliFlags(process.argv.slice(2));
  const parsed = connectEnvSchema.safeParse({
    WA_RESTAURANT_ID: cliOverrides.WA_RESTAURANT_ID ?? process.env.WA_RESTAURANT_ID,
    WA_PHONE_NUMBER_ID: cliOverrides.WA_PHONE_NUMBER_ID ?? process.env.WA_PHONE_NUMBER_ID,
    WA_BUSINESS_ACCOUNT_ID:
      cliOverrides.WA_BUSINESS_ACCOUNT_ID ?? process.env.WA_BUSINESS_ACCOUNT_ID,
    WA_ACCESS_TOKEN: cliOverrides.WA_ACCESS_TOKEN ?? process.env.WA_ACCESS_TOKEN,
  });

  if (!parsed.success) {
    console.error("❌ Invalid WhatsApp connection arguments / environment variables:");
    for (const [key, issues] of Object.entries(parsed.error.flatten().fieldErrors)) {
      console.error(` - ${key}: ${(issues as string[]).join(", ")}`);
    }
    console.error(
      "   Provide WA_RESTAURANT_ID, WA_PHONE_NUMBER_ID, WA_BUSINESS_ACCOUNT_ID, WA_ACCESS_TOKEN via env or --restaurant-id / --phone-number-id / --waba-id / --token flags."
    );
    process.exit(1);
  }

  const { WA_PHONE_NUMBER_ID, WA_BUSINESS_ACCOUNT_ID, WA_ACCESS_TOKEN, WA_RESTAURANT_ID } =
    parsed.data;

  const accessTokenEnc = encryptWhatsappToken(WA_ACCESS_TOKEN);

  const record = await whatsappRepository.upsertWhatsappConnection({
    restaurantId: WA_RESTAURANT_ID,
    phoneNumberId: WA_PHONE_NUMBER_ID,
    wabaId: WA_BUSINESS_ACCOUNT_ID,
    accessTokenEnc,
  });

  console.log("✅ WhatsApp credentials saved (token encrypted with AES-256-GCM):");
  console.log(`   restaurant_id:   ${record.restaurant_id}`);
  console.log(`   phone_number_id: ${record.phone_number_id}`);
  console.log(`   waba_id:         ${record.waba_id}`);
  console.log(`   access_token:    ${maskToken(WA_ACCESS_TOKEN)}`);
}

main()
  .catch((err) => {
    console.error("❌ Failed to connect WhatsApp number:", (err as Error).message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePrisma();
  });
