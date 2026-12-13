import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { boot, type Booted } from "./test-helpers.js";
import { resetOidcCache } from "./auth.js";

let b: Booted;
let privateKey: CryptoKey;
const ISS = "https://kc.example/realms/mercanta";
const token = (roles: string[], over: { iss?: string; exp?: string } = {}) =>
  new SignJWT({ realm_access: { roles } }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setSubject("u1").setIssuer(over.iss ?? ISS).setExpirationTime(over.exp ?? "5m").sign(privateKey);

beforeAll(async () => {
  const kp = await generateKeyPair("RS256");
  privateKey = kp.privateKey;
  process.env.OIDC_JWKS_JSON = JSON.stringify({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] });
  process.env.OIDC_ISSUER = ISS;
  resetOidcCache();
  b = await boot();
});
afterAll(async () => { delete process.env.OIDC_JWKS_JSON; delete process.env.OIDC_ISSUER; resetOidcCache(); await b.close(); });

describe("back-office OIDC guard", () => {
  const get = (h: Record<string, string>) => request(b.app.getHttpServer()).get("/api/v1/admin/cashiers").set(h);
  it("accepts a valid token with a back-office role", async () => { await get({ authorization: `Bearer ${await token(["Manager"])}` }).expect(200); });
  it("refuses a valid token without a back-office role (403)", async () => { await get({ authorization: `Bearer ${await token(["cashier"])}` }).expect(403); });
  it("refuses wrong issuer, expired and garbage tokens (401)", async () => {
    await get({ authorization: `Bearer ${await token(["owner"], { iss: "https://evil" })}` }).expect(401);
    await get({ authorization: `Bearer ${await token(["owner"], { exp: "-1m" })}` }).expect(401);
    await get({ authorization: "Bearer nonsense" }).expect(401);
  });
  it("disables the static dev key once OIDC is configured", async () => { await get({ "x-api-key": "dev-admin-key" }).expect(401); });
});
