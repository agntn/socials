import type SocialsCallout from "./components/SocialsCallout.vue";

type Kind = InstanceType<typeof SocialsCallout>["$props"]["kind"];
type Assert<T extends true> = T;

/** A generic Vue shim lets any string pass for a callout kind. */
export type RejectArbitraryKinds = Assert<string extends Kind ? false : true>;
