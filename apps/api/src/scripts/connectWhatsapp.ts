import { z } from "zod";
import { closePrisma } from "../config";
import { whatsappRepository } from "../repositories/whatsapp.repository";
import { maskToken } from "../utils/mask";
import { encryptWhatsappToken } from "../whatsapp/tokenCrypto";

const DEMO_RESTAURANT_ID = "00000000-0000-4000-8000-000000000001";

const connectEnvSchema = z.object({
  WA_PHONE_NUMBER_ID: z.string().trim().min(1, "WA_PHONE_NUMBER_ID is required"),
  WA_BUSINESS_ACCOUNT_ID: z.string().trim().min(1, "WA_BUSINESS_ACCOUNT_ID is required"),
  WA_ACCESS_TOKEN: z.string().trim().min(1, "WA_ACCESS_TOKEN is required"),
  WA_RESTAURANT_ID: z.string().uuid().default(DEMO_RESTAURANT_ID),
});

async function main(): Promise<void> {
  const parsed = connectEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error("❌ Invalid WhatsApp connection environment variables:");
    for (const [key, issues] of Object.entries(parsed.error.flatten().fieldErrors)) {
      console.error(` - ${key}: ${(issues as string[]).join(", ")}`);
    }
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
