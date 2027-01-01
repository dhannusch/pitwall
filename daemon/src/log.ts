import { maskSecrets } from "./link/mask.ts";

export type Log = (record: string) => void;

/**
 * The daemon's log. Masking happens here, on the whole record, so call sites pass plain text.
 * A value is matched within one record, so log multiline text in one call, never line by line.
 */
export function createLog(write: Log = console.log): Log {
  return (record) => write(`${new Date().toISOString()} ${maskSecrets(record)}`);
}

/** Sends the text Node would print to stderr itself, which is the same file, through `log`. */
export function logProcessErrors(log: Log): void {
  process.on("uncaughtException", (error: unknown) => {
    log(`uncaught exception: ${error instanceof Error ? error.stack : String(error)}`);
    process.exit(1);
  });
  // Node prints warnings from its own listener, so replace it. The CLI already hides ExperimentalWarning.
  process.removeAllListeners("warning");
  process.on("warning", (warning) => {
    if (warning.name !== "ExperimentalWarning") log(`warning: ${warning.stack ?? warning.message}`);
  });
}
