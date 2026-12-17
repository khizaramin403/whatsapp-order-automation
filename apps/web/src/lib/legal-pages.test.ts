import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getLegalRuntimeConfig } from "./legal";

function collectLeafPaths(obj: unknown, prefix = ""): string[] {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return prefix ? [prefix] : [];
  }
  const entries = Object.entries(obj as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  const keys: string[] = [];
  for (const [k, v] of entries) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      keys.push(...collectLeafPaths(v, next));
    } else {
      keys.push(next);
    }
  }
  return keys;
}

function getValueAtPath(obj: Record<string, unknown>, dotPath: string): unknown {
  return dotPath.split(".").reduce<unknown>((acc, seg) => {
    if (acc && typeof acc === "object") {
      return (acc as Record<string, unknown>)[seg];
    }
    return undefined;
  }, obj);
}

function extractPlaceholders(value: string): string[] {
  const matches = value.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return [...new Set(matches)].sort();
}

describe("Step 7.3: public legal pages & translations", () => {
  const messagesDir = path.resolve(import.meta.dirname, "../../messages");
  const en = JSON.parse(fs.readFileSync(path.join(messagesDir, "en.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const ar = JSON.parse(fs.readFileSync(path.join(messagesDir, "ar.json"), "utf8")) as Record<
    string,
    unknown
  >;
  const ur = JSON.parse(fs.readFileSync(path.join(messagesDir, "ur-Latn.json"), "utf8")) as Record<
    string,
    unknown
  >;

  it("has identical legal translation keys and placeholders across en, ar, and ur-Latn", () => {
    const enKeys = collectLeafPaths(en.legal);
    const arKeys = collectLeafPaths(ar.legal);
    const urKeys = collectLeafPaths(ur.legal);

    assert.ok(enKeys.length > 20);
    assert.deepEqual(arKeys, enKeys);
    assert.deepEqual(urKeys, enKeys);

    for (const keyPath of enKeys) {
      const enVal = getValueAtPath(en.legal as Record<string, unknown>, keyPath);
      const arVal = getValueAtPath(ar.legal as Record<string, unknown>, keyPath);
      const urVal = getValueAtPath(ur.legal as Record<string, unknown>, keyPath);

      assert.equal(typeof enVal, "string", `en.legal.${keyPath} must be a string`);
      assert.equal(typeof arVal, "string", `ar.legal.${keyPath} must be a string`);
      assert.equal(typeof urVal, "string", `ur-Latn.legal.${keyPath} must be a string`);
      assert.ok((enVal as string).trim().length > 0, `en.legal.${keyPath} is empty`);
      assert.ok((arVal as string).trim().length > 0, `ar.legal.${keyPath} is empty`);
      assert.ok((urVal as string).trim().length > 0, `ur-Latn.legal.${keyPath} is empty`);

      assert.deepEqual(
        extractPlaceholders(arVal as string),
        extractPlaceholders(enVal as string),
        `Placeholder mismatch in ar.legal.${keyPath}`
      );
      assert.deepEqual(
        extractPlaceholders(urVal as string),
        extractPlaceholders(enVal as string),
        `Placeholder mismatch in ur-Latn.legal.${keyPath}`
      );
    }
  });

  it("defaults to noindex unless ALLOW_SEARCH_INDEXING=true and reads SUPPORT_EMAIL", () => {
    const prevAllow = process.env.ALLOW_SEARCH_INDEXING;
    const prevEmail = process.env.SUPPORT_EMAIL;
    const prevProofDays = process.env.PAYMENT_PROOF_RETENTION_DAYS;

    try {
      delete process.env.ALLOW_SEARCH_INDEXING;
      delete process.env.SUPPORT_EMAIL;
      delete process.env.PAYMENT_PROOF_RETENTION_DAYS;

      const defaults = getLegalRuntimeConfig();
      assert.equal(defaults.allowIndexing, false);
      assert.equal(defaults.supportEmail, "support@example.com");
      assert.equal(defaults.paymentProofRetentionDays, 180);

      process.env.ALLOW_SEARCH_INDEXING = "true";
      process.env.SUPPORT_EMAIL = "privacy@hotel.test";
      process.env.PAYMENT_PROOF_RETENTION_DAYS = "120";

      const configured = getLegalRuntimeConfig();
      assert.equal(configured.allowIndexing, true);
      assert.equal(configured.supportEmail, "privacy@hotel.test");
      assert.equal(configured.paymentProofRetentionDays, 120);
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_SEARCH_INDEXING;
      else process.env.ALLOW_SEARCH_INDEXING = prevAllow;
      if (prevEmail === undefined) delete process.env.SUPPORT_EMAIL;
      else process.env.SUPPORT_EMAIL = prevEmail;
      if (prevProofDays === undefined) delete process.env.PAYMENT_PROOF_RETENTION_DAYS;
      else process.env.PAYMENT_PROOF_RETENTION_DAYS = prevProofDays;
    }
  });

  it("exposes /privacy, /terms, and /data-deletion outside (app) with lawyer review comments and login footer links", () => {
    const appDir = path.resolve(import.meta.dirname, "../app");
    for (const route of ["privacy", "terms", "data-deletion"]) {
      const pageFile = path.join(appDir, route, "page.tsx");
      assert.ok(fs.existsSync(pageFile), `Missing public page: ${pageFile}`);
      const content = fs.readFileSync(pageFile, "utf8");
      assert.ok(
        content.toLowerCase().includes("reviewed by a") && content.toLowerCase().includes("lawyer"),
        `Missing lawyer review comment at top of ${route}/page.tsx`
      );
      assert.ok(content.includes("generateMetadata"), `Missing generateMetadata in ${route}/page.tsx`);
    }

    const loginSrc = fs.readFileSync(path.join(appDir, "login/page.tsx"), "utf8");
    assert.ok(loginSrc.includes('href="/privacy"'));
    assert.ok(loginSrc.includes('href="/terms"'));
    assert.ok(loginSrc.includes('href="/data-deletion"'));
  });
});
