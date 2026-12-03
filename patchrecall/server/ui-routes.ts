/** Shared UI destinations used in navigation and recovery messages. Safe to import in the browser. */
export const connectionsRoute = { label: "Connections", href: "/workspace?view=connections" } as const;
export const timeoutSetting = { id: "model-timeout", label: "Timeout (seconds)", section: "Advanced settings", href: `${connectionsRoute.href}#model-timeout` } as const;
export const timeoutSettingLocation = `${connectionsRoute.label} → ${timeoutSetting.section} → "${timeoutSetting.label}"`;
