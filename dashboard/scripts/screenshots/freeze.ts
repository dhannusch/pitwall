// Runs before the dashboard module is evaluated, so every Date it makes uses the frozen time.
import { SCREENSHOT_NOW, freezeDate } from "./clock.ts";

freezeDate(SCREENSHOT_NOW);
