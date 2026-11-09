<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import { OPERATION_LABELS, OPERATIONS, PROVIDERS } from "../../utils/platforms";
import { ROSTER_CLASS, ROSTER_TABLE_UI } from "../../utils/roster";

/** Keep to one platform, for a platform's own page. Without it the roster lists every provider. */
const props = defineProps<{ platform?: string }>();

interface Row {
  readonly key: string;
  readonly platform: string;
  readonly icon: string;
  readonly to: string;
  readonly host: string;
  readonly operations: string;
  readonly served: number;
  /** Place in the fallback order of its platform, from 1. */
  readonly place: number;
}

const rows = PROVIDERS.filter((provider) => props.platform === undefined || provider.platform.key === props.platform).map<Row>(
  (provider) => ({
    key: provider.key,
    platform: provider.platform.name,
    icon: provider.platform.icon,
    to: provider.platform.to,
    host: provider.host,
    operations: provider.operations.map((operation) => OPERATION_LABELS[operation]).join(" · "),
    served: provider.operations.length,
    place:
      PROVIDERS.filter((other) => other.platform.key === provider.platform.key).findIndex(
        (other) => other.key === provider.key,
      ) + 1,
  }),
);

/** Says what the registry says, so the line can't outlive a provider that wants a key. */
const keyed = rows.length - PROVIDERS.filter((provider) => provider.keyless && rows.some((row) => row.key === provider.key)).length;

const sorting = ref<{ id: string; desc: boolean }[]>([]);
const roster = useTemplateRef<HTMLElement>("roster");
useRosterFlip(
  () => roster.value,
  () => sorting.value,
);

const columns: TableColumn<Row>[] = [
  { accessorKey: "key", header: "Provider", sortingFn: "text", meta: { class: { th: "w-[13rem]" } } },
  { accessorKey: "platform", header: "Platform", sortingFn: "text", meta: { class: { th: "w-[9rem]" } } },
  { accessorKey: "host", header: "Endpoint", sortingFn: "text", meta: { class: { td: "min-w-0" } } },
  { accessorKey: "served", header: "Serves", meta: { class: { th: "w-[13rem]" } } },
];

const order = computed(() => {
  const [first] = sorting.value;
  if (first === undefined) return "fallback order";
  const label = columns.find((column) => "accessorKey" in column && column.accessorKey === first.id)?.header;
  return `by ${String(label).toLowerCase()} ${first.desc ? "descending" : "ascending"}`;
});
</script>

<template>
  <section ref="roster" class="roster not-prose my-6" aria-label="Providers">
    <span class="console-cross console-cross-tl" aria-hidden="true">+</span>
    <span class="console-cross console-cross-br" aria-hidden="true">+</span>
    <header :class="ROSTER_CLASS.bar">
      <span :class="ROSTER_CLASS.title">listProviders()</span>
      <span :class="ROSTER_CLASS.meta">{{ rows.length }} {{ rows.length === 1 ? "provider" : "providers" }} · {{ order }}</span>
    </header>
    <div class="roster-ruler" aria-hidden="true" />
    <UTable v-model:sorting="sorting" :data="rows" :columns="columns" :get-row-id="(row) => row.key" :ui="ROSTER_TABLE_UI">
      <template #key-header="{ column }"><RosterSort :column="column" label="Provider" /></template>
      <template #platform-header="{ column }"><RosterSort :column="column" label="Platform" /></template>
      <template #host-header="{ column }"><RosterSort :column="column" label="Endpoint" /></template>
      <template #served-header="{ column }"><RosterSort :column="column" label="Serves" /></template>
      <template #key-cell="{ row }">
        <NuxtLink :to="row.original.to" :class="[ROSTER_CLASS.name, 'max-w-full items-baseline']">
          <UIcon :name="row.original.icon" class="relative top-0.5 size-3.5 flex-none" aria-hidden="true" />
          <span class="truncate">{{ row.original.key }}</span>
          <span :class="[ROSTER_CLASS.id, 'flex-none']">#{{ row.original.place }}</span>
        </NuxtLink>
      </template>
      <template #platform-cell="{ row }">
        <span class="whitespace-nowrap text-highlighted">{{ row.original.platform }}</span>
      </template>
      <template #host-cell="{ row }">
        <UTooltip :text="row.original.host">
          <span class="block truncate text-muted" tabindex="0">{{ row.original.host }}</span>
        </UTooltip>
      </template>
      <template #served-cell="{ row }">
        <UTooltip :text="row.original.operations">
          <span :class="ROSTER_CLASS.count" tabindex="0"
            ><span :class="ROSTER_CLASS.leader" aria-hidden="true" /><span class="min-w-0 truncate text-highlighted"
              >{{ row.original.served }} of {{ OPERATIONS.length }} operations</span
            ></span
          >
        </UTooltip>
      </template>
    </UTable>
    <footer :class="ROSTER_CLASS.footer">
      <span>read from the registry</span>
      <span :class="ROSTER_CLASS.meta">{{ keyed === 0 ? "none of them wants a key" : `${keyed} want a key` }}</span>
    </footer>
  </section>
</template>
