import { z } from "zod";
import { ItemKey, Loadout } from "@pitwall/protocol";

const DaemonRef = z.string().min(1).max(100);

/** A loadout as the page edits it. The dashboard sets the revision when it saves. */
export const LoadoutBody = Loadout.omit({ revision: true });
export type LoadoutBody = z.infer<typeof LoadoutBody>;

/** The page's unsaved state: the revision it started from, the loadout it would save, and the edited items to overwrite. */
export const Draft = z.object({ base: z.int().nonnegative(), loadout: LoadoutBody, restore: z.array(ItemKey).max(32) });
export type Draft = z.infer<typeof Draft>;

export const SaveRequest = Draft.extend({ daemon: DaemonRef });
export const ResolveRequest = z.object({ daemon: DaemonRef, url: z.string().trim().min(1, "Paste a GitHub folder URL.").max(500) });
