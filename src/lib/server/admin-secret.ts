import { createHash, timingSafeEqual } from "node:crypto";

export function adminSecret() {
  const secret = process.env.SWIPEBOXD_ADMIN_SECRET;
  return secret && secret.length >= 32 ? secret : undefined;
}

export function hasAdminCredentials(authorization: string | null) {
  const secret = adminSecret();
  const credentials = authorization?.match(/^Basic ([\w+/=]+)$/i)?.[1];
  if (!secret || !credentials) return false;

  return timingSafeEqual(
    createHash("sha256").update(Buffer.from(credentials, "base64")).digest(),
    createHash("sha256").update(`admin:${secret}`).digest(),
  );
}
