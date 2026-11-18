type Channel = { on: (type: string, filter: { event: string }, callback: () => void) => Channel; subscribe: () => Channel };
type SignalClient = {
  realtime?: { setAuth?: () => unknown };
  channel: (name: string, options?: { config: { private: boolean } }) => Channel;
  removeChannel: (channel: Channel) => unknown;
};

/** Private Realtime topic published by the database when a message of this opportunity's chat is stored. */
export const chatSignalTopic = (opportunityId: string) => `whatsapp:opp:${opportunityId}`;

/**
 * Calls `onSignal` whenever a message of the opportunity's chat is stored. The signal carries no
 * content: the caller re-reads the history through the checked RPC. Returns the cleanup.
 * Best-effort: when Realtime is unavailable the caller's polling still keeps the view current.
 */
export function watchChatSignals(client: SignalClient, opportunityId: string, onSignal: () => void): () => void {
  let closed = false;
  let channel: Channel | undefined;
  void (async () => {
    try { await client.realtime?.setAuth?.(); } catch { /* polling covers it */ }
    if (closed) return;
    try {
      channel = client.channel(chatSignalTopic(opportunityId), { config: { private: true } })
        .on('broadcast', { event: 'message' }, () => onSignal())
        .subscribe();
    } catch { /* polling covers it */ }
  })();
  return () => {
    closed = true;
    if (channel) void client.removeChannel(channel);
  };
}
