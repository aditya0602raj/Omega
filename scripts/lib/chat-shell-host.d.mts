// Types for chat-shell-host.mjs (plain JavaScript so the docs gates load it without a build).
export interface ChatShellHost {
  readonly unconfined: boolean;
  readonly reason?: string;
  readonly unknown?: string;
}
export declare const MOUNT_NAMESPACE_REQUIREMENT: "mount-namespace";
export declare function chatShellHost(options?: {
  root?: string;
  platform?: string;
  loadProbe?: () => Promise<() => { ok: boolean; reason?: string }>;
}): Promise<ChatShellHost>;
export declare function mountNamespaceSkip(host: ChatShellHost): string | false;
