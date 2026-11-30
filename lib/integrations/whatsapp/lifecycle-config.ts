// Production stays on the existing CRM workflow. Never use this as a substitute for the
// server-side command configuration or the database's deployment-local lifecycle gate.
export const isLifecycleDevProject = (url: string | undefined): boolean =>
  url === 'https://whbqrracrxmeuyerrbdg.supabase.co';

// Require an independently selected dev bot destination before using the shared command channel.
export const matchesLifecycleBot = (env: Record<string, string | undefined>): boolean =>
  Boolean(env.WHATSAPP_LIFECYCLE_BOT_URL && env.WHATSAPP_LIFECYCLE_BOT_URL === env.WHATSAPP_CRM_EVENTS_URL);
