import { z } from "zod";

// The page policy blocks eval. Zod probes for it when a schema is created and reports a violation on each load.
// Schemas that reach the browser must import z from here, so that this runs first.
z.config({ jitless: true });

export { z };
