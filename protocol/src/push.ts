import { z } from "zod";

/** Restrict server-side delivery to browser push services, never arbitrary owner-supplied URLs. */
export const PushEndpoint = z.url().max(2048).refine(value => {
  const host = /^https:\/\/([a-z0-9.-]+)(?::443)?\/[^#]*$/i.exec(value)?.[1]?.toLowerCase();
  return host !== undefined && (host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" || host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com"));
}, "Use an HTTPS browser push-service endpoint.");
const encoded = (length: number) => z.string().regex(/^[A-Za-z0-9_-]+$/).length(Math.ceil(length * 4 / 3));
export const PushPreferences = z.object({ completed: z.boolean(), failed: z.boolean(), login: z.boolean(), usage: z.boolean() });
export type PushPreferences = z.infer<typeof PushPreferences>;
export const PushSubscription = z.object({
  endpoint: PushEndpoint, expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: encoded(65).refine(s => /^B[A-P]/.test(s)), auth: encoded(16) }),
});
export type PushSubscription = z.infer<typeof PushSubscription>;
export const PushRegistration = z.object({ subscription: PushSubscription, preferences: PushPreferences });
export const PushLookup = z.object({ endpoint: PushEndpoint });
export const PushNotification = z.object({ id: z.string().max(300), title: z.string().max(100), body: z.string().max(500), url: z.string().max(1000).refine(s => s.startsWith("/") && !s.startsWith("//")) });
export type PushNotification = z.infer<typeof PushNotification>;
