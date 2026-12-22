import { inventory } from '../inventory';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { CopilotKitContext, CopilotKitCoreReact, EMPTY_SET } from '@copilotkit/react-core/v2/context';
import { useAgent } from '@copilotkit/react-core/v2/headless';
import { ArrowUp, CheckCircle2, History, Plus, Sparkles, Square } from 'lucide-react';
import './style.css';

const host =
  location.port === '4181'
    ? 'http://waypoint.localhost:4180'
    : location.port === '4177'
      ? 'http://store.localhost:4176'
      : 'http://127.0.0.1:4173';
const root = createRoot(document.querySelector('#root')!);
type Session = {
  mode: 'memory' | 'local-intelligence';
  token: string;
  expires: number;
  title: string;
  supportUrl: string;
  activities: string[];
  presentation: { theme: string; intro: string; prompts: string[]; placeholder: string };
};
type Chat = { threadId: string; updated: number; pending?: boolean };
const date = (time: string | number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function unavailable() {
  root.render(
    <p role="alert">
      Chat unavailable. Close and reopen the panel, or contact support in the host application.
    </p>,
  );
}
async function bootstrap({ source, origin, data }: MessageEvent) {
  if (source !== parent || origin !== host || typeof data?.code !== 'string') return;
  window.removeEventListener('message', bootstrap);
  try {
    const response = await fetch('/v1/sessions/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: data.code }),
    });
    if (!response.ok) throw new Error();
    const session: Session = await response.json();
    document.title = session.title;
    document.body.dataset.theme = session.presentation.theme;
    const copilotkit = new CopilotKitCoreReact({
      runtimeUrl: `${location.origin}/api`,
      runtimeTransport: 'rest',
      headers: { Authorization: `Bearer ${session.token}` },
    });
    setTimeout(unavailable, session.expires - Date.now());
    root.render(
      <CopilotKitContext.Provider value={{ copilotkit, executingToolCallIds: EMPTY_SET }}>
        <Panel session={session} />
      </CopilotKitContext.Provider>,
    );
    parent.postMessage('open', host);
  } catch {
    unavailable();
  }
}
window.addEventListener('message', bootstrap);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') parent.postMessage('close', host);
});
parent.postMessage('ready', host);

function Panel({ session }: { session: Session }) {
  const [id, select] = useState('');
  const [history, show] = useState<Chat[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [confirming, confirm] = useState('');
  const [notice, notify] = useState('');
  const headers = { Authorization: `Bearer ${session.token}` };
  async function remove(chat: Chat) {
    confirm('');
    setBusy(true);
    try {
      const r = await fetch(`/api/chats/${chat.threadId}`, { method: 'DELETE', headers });
      if (!r.ok) throw new Error();
      notify('Conversation deleted.');
      show(history!.filter((item) => item.threadId !== chat.threadId));
      if (id === chat.threadId) select('');
    } catch {
      // A lost response is ambiguous. Don't offer stale locally cached history.
      notify('Deletion not confirmed. Check chat history and retry if needed.');
      await load('list');
    } finally {
      setBusy(false);
    }
  }
  async function load(mode: 'open' | 'new' | 'list') {
    confirm('');
    setBusy(true);
    try {
      const request = async (method: string) => {
        const r = await fetch('/api/chats', { method, headers });
        if (!r.ok) throw new Error();
        return r.json();
      };
      const chats: Chat[] = mode === 'new' ? [] : await request('GET');
      const active = chats.find((chat) => !chat.pending);
      if (mode === 'list' || (chats.length && !active)) show(chats);
      else {
        select((active ?? (await request('POST'))).threadId);
        show(null);
      }
      setBusy(false);
    } catch {
      unavailable();
    }
  }
  useEffect(() => {
    void load('open');
  }, []);
  return (
    <>
      <header>
        <strong>{session.title}</strong>
        <button
          aria-label="Chat history"
          disabled={busy}
          onClick={() => {
            notify('');
            void load(history ? 'open' : 'list');
          }}
        >
          <History />
        </button>
        <button aria-label="New chat" disabled={busy} onClick={() => load('new')}>
          <Plus />
        </button>
      </header>
      {history ? (
        <main>
          <h2>Chat history</h2>
          <p>
            {session.mode === 'memory'
              ? 'Available while the demo server is running.'
              : 'Saved in Local Intelligence for this demo account.'}
          </p>
          {notice && <p role="status">{notice}</p>}
          {!history.length && <p>No conversations. Choose New chat to start.</p>}
          {history.map((chat, i) =>
            confirming === chat.threadId ? (
              <section key={chat.threadId}>
                <p>Delete chat {history.length - i} from Local Intelligence? This cannot be undone.</p>
                <div className="history-row">
                  <button className="choice" onClick={() => confirm('')}>
                    Cancel
                  </button>
                  <button className="remove" onClick={() => remove(chat)}>
                    Confirm deletion
                  </button>
                </div>
              </section>
            ) : (
              <div className="history-row" key={chat.threadId}>
                <button
                  className="choice"
                  disabled={busy || chat.pending}
                  onClick={() => {
                    notify('');
                    confirm('');
                    select(chat.threadId);
                    show(null);
                  }}
                >
                  Chat {history.length - i} · {date(chat.updated)}
                </button>
                {session.mode !== 'memory' && (
                  <button
                    className="remove"
                    disabled={busy}
                    onClick={() => (chat.pending ? remove(chat) : confirm(chat.threadId))}
                  >
                    {chat.pending ? 'Retry deletion' : 'Delete'}
                    <span className="sr"> chat {history.length - i}</span>
                  </button>
                )}
              </div>
            ),
          )}
        </main>
      ) : (
        id && <Conversation session={session} key={id} id={id} setBusy={setBusy} />
      )}
      <footer>
        {session.mode === 'memory' ? 'Demo · In memory' : 'Demo · Local Intelligence'} ·{' '}
        <a href={session.supportUrl} target="_blank" rel="noreferrer">
          Contact support ↗
        </a>
      </footer>
    </>
  );
}

function Conversation({
  session,
  id,
  setBusy,
}: {
  session: Session;
  id: string;
  setBusy: (busy: boolean) => void;
}) {
  const { agent, isReady } = useAgent({ agentId: `chat-${id}`, runtimeAgentId: 'default', threadId: id });
  const [state, setState] = useState<'connecting' | 'idle' | 'running' | 'failed' | 'stopped'>('connecting');
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLElement>(null);
  const stopped = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const sent = useRef(false);
  const pending = state === 'connecting' || state === 'running';
  // The client can move replayed activity messages ahead of their text. Preserve
  // the Runtime snapshot's order, appending subsequently streamed IDs normally.
  const [order, setOrder] = useState(new Map<string, number>());
  const messages = [...agent.messages].sort(
    (a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size),
  );
  const full = messages.filter((m) => m.role === 'user').length >= 12;
  useEffect(() => {
    setBusy(pending);
    if (!pending && sent.current) {
      input.current?.focus();
      sent.current = false;
    }
  }, [pending, setBusy]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [agent.messages, state]);

  async function turn(text?: string) {
    const sending = text !== undefined;
    stopped.current = false;
    setState(sending ? 'running' : 'connecting');
    let result: 'idle' | 'failed' | 'stopped' = 'idle';
    const events = {
      onMessagesSnapshotEvent({ event }: { event: { messages: { id: string }[] } }) {
        setOrder(new Map(event.messages.map((m, i) => [m.id, i])));
      },
      onRunErrorEvent() {
        result = 'failed';
      },
      onRunFinishedEvent({ outcome }: { outcome: string }) {
        result = outcome === 'cancelled' ? 'stopped' : 'idle';
      },
    };
    try {
      if (sending) {
        sent.current = true;
        agent.addMessage({ id: crypto.randomUUID(), role: 'user', content: text });
        setDraft('');
        await agent.runAgent({ runId: crypto.randomUUID() }, events);
      } else {
        await agent.connectAgent({ runId: crypto.randomUUID() }, events);
      }
    } catch {
      result = 'failed';
    }
    setState(stopped.current ? 'stopped' : result);
  }
  useEffect(() => {
    if (isReady) void turn();
    else {
      const timer = setTimeout(unavailable, 10_000);
      return () => clearTimeout(timer);
    }
  }, [agent, isReady]);
  const empty = !messages.length && state === 'idle';
  return (
    <>
      <main ref={log} aria-label="Conversation">
        {empty && (
          <section className="start">
            <Sparkles size={30} />
            <h1>How can I help?</h1>
            <p>{session.presentation.intro} Please use made-up information only.</p>
            {session.presentation.prompts.map((q) => (
              <button className="choice" key={q} onClick={() => turn(q)}>
                {q}
              </button>
            ))}
          </section>
        )}
        {messages.map((m) => {
          if (m.role === 'user' || m.role === 'assistant')
            return (
              <p key={m.id} className={m.role}>
                <span className="sr">{m.role === 'user' ? 'You' : 'Assistant'}: </span>
                {String(m.content)}
              </p>
            );
          if (m.role !== 'activity' || !session.activities.includes(m.activityType)) return null;
          if (m.activityType === 'device.inventory.v1') {
            const parsed = inventory.safeParse(m.content);
            if (!parsed.success) return <p key={m.id}>Inventory unavailable.</p>;
            return (
              <section className="status" key={m.id}>
                <strong>Assigned equipment</strong>
                {parsed.data.devices.map((device) => (
                  <p key={device.asset}>
                    <b>{device.name}</b> · {device.asset}
                    <br />
                    Warranty ends {device.warranty}
                  </p>
                ))}
                <p>
                  <time dateTime={parsed.data.asOf}>Last checked {date(parsed.data.asOf)}</time>
                </p>
              </section>
            );
          }
          if (m.activityType === 'aio.delivery.v1' && m.content.status === 'in-transit') {
            const asOf = String(m.content.asOf);
            const days = Number(m.content.etaDays);
            return (
              <section key={m.id} className="status">
                <strong>
                  In transit · {days} {days === 1 ? 'day' : 'days'} to delivery
                </strong>
                <p>Source: Parcel dispatch</p>
                <time dateTime={asOf}>Last checked {date(asOf)}</time>
              </section>
            );
          }
          if (m.activityType === 'aio.status.v1' && m.content.status === 'ready') {
            const asOf = String(m.content.asOf);
            return (
              <section key={m.id} className="status">
                <strong>
                  <CheckCircle2 size={19} /> Ready for pickup
                </strong>
                <p>Source: Juniper Pharmacy</p>
                <time dateTime={asOf}>Last checked {date(asOf)}</time>
              </section>
            );
          }
        })}
        <div role="status">
          {state === 'connecting' && 'Connecting…'}
          {state === 'running' && 'Answering…'}
          {state === 'failed' && 'Answer interrupted. Reopen chat to check history before asking again.'}
          {state === 'stopped' && 'Response stopped. This answer may be incomplete.'}
          {state === 'idle' && !empty && <span className="sr">Answer available in conversation.</span>}
          {full && ' Start a new chat to keep asking questions.'}
        </div>
      </main>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending && !full && draft.trim()) void turn(draft.trim());
        }}
      >
        <input
          ref={input}
          aria-label="Message"
          autoComplete="off"
          placeholder={session.presentation.placeholder}
          value={draft}
          maxLength={500}
          disabled={pending || full}
          onChange={(e) => setDraft(e.target.value)}
        />
        {state === 'running' ? (
          <button
            type="button"
            aria-label="Stop response"
            onClick={() => {
              stopped.current = true;
              agent.abortRun();
            }}
          >
            <Square size={16} fill="currentColor" />
          </button>
        ) : (
          <button type="submit" aria-label="Send" disabled={pending || !draft.trim()}>
            <ArrowUp />
          </button>
        )}
      </form>
    </>
  );
}
