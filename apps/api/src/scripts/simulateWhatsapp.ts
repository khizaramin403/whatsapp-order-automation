import crypto from "crypto";
import { env } from "../config/env";
import { signWhatsappPayload } from "../whatsapp/signature";
import { maskPhone } from "../utils/mask";

async function main(): Promise<void> {
  const messageText =
    process.argv.slice(2).join(" ").trim() || "Hello! I would like to order Chicken Dum Biryani.";

  const phoneNumberId = process.env.SIMULATE_PHONE_NUMBER_ID || "109876543210987";
  const fromPhone = process.env.SIMULATE_FROM_PHONE || "923001234001";
  const customerName = process.env.SIMULATE_CUSTOMER_NAME || "Hamza Tariq";
  const targetUrl =
    process.env.SIMULATE_API_URL || `http://localhost:${env.PORT}/api/v1/webhooks/whatsapp`;

  const waMessageId = `wamid.sim.${Date.now()}.${crypto.randomUUID().slice(0, 8)}`;

  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "987654321098765",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "923000000000",
                phone_number_id: phoneNumberId,
              },
              contacts: [
                {
                  profile: { name: customerName },
                  wa_id: fromPhone,
                },
              ],
              messages: [
                {
                  from: fromPhone,
                  id: waMessageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "text",
                  text: {
                    body: messageText,
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(payload);
  const signature = signWhatsappPayload(rawBody, env.WA_APP_SECRET);

  console.log("Sending simulated WhatsApp webhook POST...");
  console.log(`  URL: ${targetUrl}`);
  console.log(`  phone_number_id: ${phoneNumberId}`);
  console.log(`  from: ${maskPhone(fromPhone)}`);
  console.log(`  wa_message_id: ${waMessageId}`);
  console.log(`  text: "${messageText}"`);

  const response = await fetch(targetUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": signature,
    },
    body: rawBody,
  });

  const responseText = await response.text();
  console.log(`Response: HTTP ${response.status} ${responseText}`);

  if (!response.ok) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Failed to send simulated WhatsApp webhook:", err);
  process.exit(1);
});
