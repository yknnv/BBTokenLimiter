import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isSupported, canonicalProvider } from "./providers";
import { z } from "zod";
export type Account = {
  id: string;
  provider: string;
  label: string;
  email: string | null;
  plan: string | null;
  status: string;
  observedAt: number | null;
  windows: {
    id: string;
    kind: string;
    label: string;
    model?: string | null;
    usedPercent: number;
    resetsAt: string | null;
  }[];
};
const inventory = z.object({
  resources: z
    .array(
      z.object({
        id: z.string(),
        providerId: z.string(),
        label: z.string(),
        accountKey: z.string().nullable().optional(),
        scope: z.object({ kind: z.string() }).passthrough(),
      }),
    )
    .max(100),
});
const reading = z.object({
  observedAt: z.number().nullable(),
  accountKey: z.string().nullable().optional(),
  usage: z.object({
    status: z.string(),
    accountEmail: z.string().nullable().optional(),
    planLabel: z.string().nullable().optional(),
    windows: z
      .array(
        z.object({
          id: z.string(),
          kind: z.string().default("custom"),
          label: z.string(),
          model: z.string().nullable().optional(),
          usedPercent: z.number().finite().min(0),
          resetsAt: z.string().nullable(),
        }),
      )
      .max(30)
      .optional(),
  }),
});
/** Provider-owned cache: no credentials, email-based merging, or Agent usage dependency. */
export class Accounts {
  value: Account[] = [];
  available = false;
  private next = 0;
  constructor(private plugins: BbPluginApi["sdk"]["plugins"]) {}
  async refresh(force = false) {
    if (!force && Date.now() < this.next) return;
    this.next = Date.now() + 120000;
    try {
      const sources = await this.plugins.experimental_discoverRpc({
        method: "provider-usage.v1.listResources",
      });
      const result: Account[] = [];
      for (const source of sources.slice(0, 20)) {
        try {
          const list = await this.plugins.callRpc({
            pluginId: source.pluginId,
            method: "provider-usage.v1.listResources",
            input: {},
            outputSchema: inventory,
          });
          for (const r of list.resources.filter((x) =>
            isSupported(x.providerId),
          )) {
            const id = source.pluginId + ":" + r.id;
            try {
              const read = await this.plugins.callRpc({
                pluginId: source.pluginId,
                method: "provider-usage.v1.getResource",
                input: { resourceId: r.id, refresh: false },
                outputSchema: reading,
              });
              result.push({
                id,
                provider: canonicalProvider(r.providerId),
                label: r.label,
                email: read.usage.accountEmail || null,
                plan: read.usage.planLabel || null,
                status: read.usage.status,
                observedAt: read.observedAt,
                windows: read.usage.windows || [],
              });
            } catch {
              result.push({
                id,
                provider: canonicalProvider(r.providerId),
                label: r.label,
                email: null,
                plan: null,
                status: "error",
                observedAt: null,
                windows: [],
              });
            }
          }
        } catch {
          /* One source must not hide the other provider. */
        }
      }
      this.available = sources.length > 0;
      this.value = result;
    } catch {
      this.available = false;
    }
  }
}
