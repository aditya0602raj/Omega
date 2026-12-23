import { OmegaConnectStore } from "../connect/store.js";
import { OmegaProviderStore } from "../providers/provider-store.js";

/** The two files with saved keys in each of `homes`. `OMEGA_PROVIDERS_FILE` names one file for all of them. */
export function keyStores(homes: readonly string[], env: NodeJS.ProcessEnv) {
  return homes.map((dir) => ({
    connectStore: new OmegaConnectStore({ dir }),
    providerStore: env.OMEGA_PROVIDERS_FILE?.trim()
      ? new OmegaProviderStore({ env })
      : new OmegaProviderStore({ env, dir }),
  }));
}
