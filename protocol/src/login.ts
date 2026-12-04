import { z } from "zod";

const isoDate = z.iso.datetime().transform((s) => new Date(s));

/** The pages a device sign-in may send the owner to. A daemon cannot point the owner's phone anywhere else. */
export const VerificationUrl = z.enum(["https://auth.openai.com/codex/device"]);
export type VerificationUrl = z.infer<typeof VerificationUrl>;

/** A one-time device code, such as J1Q7-EWUDN. It is short by design, so no token can pass for one. */
export const UserCode = z.string().regex(/^[A-Z0-9]{4,6}-[A-Z0-9]{4,6}$/);
export type UserCode = z.infer<typeof UserCode>;

/** Why a sign-in ended without a login. A fixed list, so no tool output reaches the dashboard as a reason. */
export const LoginFailure = z.enum(["canceled", "expired", "unreadable", "tool-error", "unsupported", "interrupted"]);
export type LoginFailure = z.infer<typeof LoginFailure>;

const step = { id: z.uuid(), at: isoDate };

/** One device sign-in, as the daemon runs it. Only `waiting` carries the URL and code. */
export const LoginFlow = z.discriminatedUnion("state", [
  z.object({ state: z.literal("starting"), ...step }),
  z.object({ state: z.literal("waiting"), ...step, url: VerificationUrl, code: UserCode, expiresAt: isoDate }),
  z.object({ state: z.literal("succeeded"), ...step }),
  z.object({ state: z.literal("failed"), ...step, reason: LoginFailure }),
]);
export type LoginFlow = z.infer<typeof LoginFlow>;
