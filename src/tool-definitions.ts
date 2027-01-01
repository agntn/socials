import type { ToolDefinition, Type } from "@agntn/tools";
import { socialsTools as definitions } from "./tools.ts";

type SocialsToolName = (typeof definitions)[number]["name"];

// Keep literal names without tying consumers to this copy of TypeBox's `required` tuples.
export const socialsTools: readonly ToolDefinition<Type.TObject, unknown, SocialsToolName>[] =
  definitions;
