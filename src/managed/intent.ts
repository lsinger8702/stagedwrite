import type { IntentSnapshot } from "./types.js";
export const snapshot = (d: IntentSnapshot): IntentSnapshot => structuredClone({ graph: d.graph, fieldIntents: d.fieldIntents });
