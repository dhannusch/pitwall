import { z } from "zod";

const isoDate = z.iso.datetime().transform((s) => new Date(s));

/** The pages a device sign-in may send the owner to. A daemon cannot point the owner's phone anywhere else. */
export const VerificationUrl = z.enum(["https://auth.openai.com/codex/device"]);
export type VerificationUrl = z.infer<typeof VerificationUrl>;

/** A one-time device code, such as J1Q7-EWUDN. It is short by design, so no token can pass for one. */
export const UserCode = z.string().regex(/^[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$/);
export type UserCode = z.infer<typeof UserCode>;

/** Why a sign-in ended without a login. A fixed list, so no tool output reaches the dashboard as a reason. */
export const LoginFailure = z.enum(["canceled", "expired", "unreadable", "tool-error", "unsupported", "interrupted", "update-required", "invalid-code"]);
export type LoginFailure = z.infer<typeof LoginFailure>;

const step = { id: z.uuid(), at: isoDate };

/** Only the official subscription approval pages may be opened by the owner. */
export const ClaudeApprovalUrl = z.string().max(8192)
  .regex(/^https:\/\/(?:claude\.ai\/oauth\/authorize|claude\.com\/cai\/oauth\/authorize)(?:\?[^#\s]*)?$/)
  .refine(value => value.trim() === value, "Expected the official Claude approval page");
export const LoginPublicKey = z.string().regex(/^[A-Za-z0-9_-]{87}$/);
/** Ciphertext only. The completion code is never a wire or storage field. */
export const LoginEnvelope = z.object({
  request: z.uuid(), publicKey: LoginPublicKey,
  iv: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
  ciphertext: z.string().regex(/^[A-Za-z0-9_-]+$/).min(24).max(4096),
}).strict();
export type LoginEnvelope = z.infer<typeof LoginEnvelope>;
export const ClaudeCompletion = z.object({ daemon: z.string().min(1).max(100), flow: z.uuid(), envelope: LoginEnvelope }).strict();

/** One device sign-in, as the daemon runs it. Only `waiting` carries the URL and code. */
export const LoginFlow = z.discriminatedUnion("state", [
  z.object({ state: z.literal("starting"), ...step }),
  z.object({ state: z.literal("waiting"), ...step, url: VerificationUrl, code: UserCode, expiresAt: isoDate }),
  z.object({ state: z.literal("browser"), ...step, url: ClaudeApprovalUrl, publicKey: LoginPublicKey, expiresAt: isoDate, invalidCode: z.boolean().optional() }),
  z.object({ state: z.literal("completing"), ...step, expiresAt: isoDate }),
  z.object({ state: z.literal("succeeded"), ...step }),
  z.object({ state: z.literal("failed"), ...step, reason: LoginFailure }),
]);
export type LoginFlow = z.infer<typeof LoginFlow>;
