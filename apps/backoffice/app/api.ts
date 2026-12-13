// Server-side only: the admin key never reaches the browser. PLACEHOLDER for Keycloak OIDC (see ADR 004/001).
const API = process.env.API_URL ?? "http://localhost:3000/api/v1";
const KEY = process.env.ADMIN_API_KEY ?? "dev-admin-key";

export async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { headers: { "x-api-key": KEY }, cache: "no-store" });
  if (!res.ok) throw new Error(`API ${path} failed: ${res.status}`);
  return (await res.json()) as T;
}
export const money = (v: string) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 0 }); // display only
