import crypto from "crypto";

/**
 * Validates the request using constant-time comparison against EVAL_API_KEY.
 * Returns false if EVAL_API_KEY is not configured or header does not match.
 */
export function isEvalAuthorized(req: Request): boolean {
  const expectedKey = process.env.EVAL_API_KEY;
  if (!expectedKey || expectedKey.trim() === "") {
    return false;
  }

  const apiKey =
    req.headers.get("x-api-key") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (!apiKey) {
    return false;
  }

  const expectedBuffer = Buffer.from(expectedKey);
  const actualBuffer = Buffer.from(apiKey);

  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}
