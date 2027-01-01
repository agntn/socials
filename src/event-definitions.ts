import type { EventDefinition } from "@agntn/tools/events";
import { watchDefinitions } from "./events.ts";

/** @returns {readonly EventDefinition[]} Watches with a cursor history private to this host. */
export function createSocialsEvents(): readonly EventDefinition[] {
  return watchDefinitions();
}
