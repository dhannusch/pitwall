import { z } from "zod";
const Secret = z.string().regex(/^[A-Za-z0-9_-]{32,100}$/);
const Code = z.string().max(32)
  .transform(value => value.toUpperCase().replace(/[-\s]/g, ''))
  .pipe(z.string().regex(/^[A-Z2-9]{8}$/))
  .transform(value => value.slice(0, 4) + '-' + value.slice(4));
export const AccessStart = z.object({
  request: Secret,
  standalone: z.boolean(),
  renew: z.boolean().default(false),
});
export const AccessClaim = z.object({ claim: Secret });
export const AccessReview = z.object({ code: Code });
export const AccessApprove = z.object({
  code: Code,
  deny: z.boolean().default(false),
});
export const AccessRecover = z.object({
  key: z.string().min(24).max(256),
  request: z.uuid(),
});
export const AccessLink = z.object({ request: z.uuid() });
export const AccessRevoke = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
});
