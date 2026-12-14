import * as webpush from "web-push";

function main(): void {
  const keys = webpush.generateVAPIDKeys();

  console.log("\nGenerated Web Push VAPID key pair:\n");
  console.log("1) Put these in apps/api/.env (keep VAPID_PRIVATE_KEY secret):");
  console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
  console.log("VAPID_SUBJECT=mailto:your-email@example.com\n");
  console.log("2) Put this in apps/web/.env.local:");
  console.log(`NEXT_PUBLIC_VAPID_PUBLIC_KEY=${keys.publicKey}\n`);
}

main();
