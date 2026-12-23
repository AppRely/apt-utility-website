'use client';

import { FormEvent, KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Bot, Check, Copy, ExternalLink, Loader2, Maximize2, MessageCircle, Minimize2, Send, X, Settings, KeyRound, PanelLeft } from 'lucide-react';
import Link from 'next/link';
import { agentApiUrl, AgentApiError, getAiStatus, getApiKeyStatus } from '@/lib/agentApi';
import { registerGeneratedPage } from '@/lib/generatedPages';

type Message = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  previewUrl?: string;
  previewTitle?: string;
  action?: LinkAction;
  actionType?: 'confirmation_required';
  candidateSelection?: CandidateSelection;
  requestId?: string;
  executionLog?: ExecutionEvent[];
  activityLogs?: ActivityEvent[];
};
type ConversationSummary = { conversation_id: string; title: string; updated_at?: string };

type ExecutionEvent = { step: string; status: string; timestamp?: string; agent?: string; tool?: string; action?: string };
type ActivityEvent = { id: string; message: string; stage: string; status: 'running' | 'completed' | 'failed'; timestamp: string };

const TERMINAL_STATUSES = ['completed', 'failed'];

function mergeActivity(streamed: ActivityEvent[] = [], final: ActivityEvent[] = [], terminal: 'completed' | 'failed'): ActivityEvent[] {
  const byId = new Map<string, ActivityEvent>();
  const order: string[] = [];
  // The backend's final list is authoritative (already deduplicated); streamed entries are only a fallback.
  for (const entry of final.length ? final : streamed) {
    const existing = byId.get(entry.id);
    if (!existing) order.push(entry.id);
    // Never let a late/stale "running" entry overwrite a terminal status.
    if (existing && TERMINAL_STATUSES.includes(existing.status) && entry.status === 'running') continue;
    byId.set(entry.id, entry);
  }
  return order.map((id) => {
    const entry = byId.get(id) as ActivityEvent;
    return entry.status === 'running' ? { ...entry, status: terminal } : entry;
  });
}

async function readAssistantStream(response: Response, onActivity: (event: ActivityEvent) => void) {
  if (!response.body) throw new Error('The AI backend did not provide a response stream.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalData: Record<string, unknown> | null = null;
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const block of blocks) {
      const eventName = block.match(/^event:\s*(\S+)/m)?.[1];
      const dataLine = block.match(/^data:\s*(.*)$/m)?.[1];
      if (!dataLine) continue;
      let payload: Record<string, unknown>;
      try { payload = JSON.parse(dataLine); } catch { continue; }
      if (eventName === 'activity') onActivity(payload as ActivityEvent);
      if (eventName === 'final') finalData = payload;
      if (eventName === 'error') throw new Error(typeof payload.response === 'string' ? payload.response : 'The AI request failed.');
    }
    if (done) break;
  }
  if (!finalData) throw new Error('The AI backend ended without a final response.');
  return finalData;
}

type LinkAction = {
  action_id: string;
  project_id: number;
  action_kind?: 'interpolation';
  object_id?: number | null;
  gap_count?: number;
  object_1_id?: number;
  object_1_start?: number;
  object_1_end?: number;
  object_2_id?: number;
  object_2_start?: number;
  object_2_end?: number;
};

type Candidate = {
  object_id: number;
  start_frame?: number;
  start_coordinate?: number[];
  coordinate_distance?: number;
  distance?: number;
};

type CandidateSelection = {
  selection_id: string;
  project_id: number;
  source_object_id: number;
  source_end_frame?: number;
  candidates: Candidate[];
};

const welcomeMessage: Message = {
  id: 0,
  role: 'assistant',
  content: "Hi! I'm your APT AI Assistant. How can I help you?",
};

function getExplicitProjectId(message: string): number | null {
  const match = message.match(/\bproject\s*[_-]?\s*id\s*[:=]?\s*(\d+)\b/i);
  if (!match) return null;

  const projectId = Number(match[1]);
  return Number.isSafeInteger(projectId) ? projectId : null;
}

function renderMessageContent(content: string): ReactNode {
  const linkPattern = /(\[[^\]]+\]\((?:https?:\/\/|\/(?!home\/|tmp\/|Users\/))[^\s)]+\)|(?:https?:\/\/|\/(?!home\/|tmp\/|Users\/))[^\s<]+)/g;

  return content.split(linkPattern).map((part, index) => {
    const markdownLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    const plainUrl = part.match(/^((?:https?:\/\/|\/(?!home\/|tmp\/|Users\/))[^\s<]+)$/);
    const rawUrl = markdownLink?.[2] ?? plainUrl?.[1];
    if (!rawUrl) return <span key={`${part}-${index}`}>{part}</span>;

    const punctuation = rawUrl.match(/[.,!?;:]+$/)?.[0] ?? '';
    const url = punctuation ? rawUrl.slice(0, -punctuation.length) : rawUrl;

    return (
      <span key={`${url}-${index}`}>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-600 underline underline-offset-2 hover:text-blue-800"
        >
          {markdownLink?.[1] ?? url}
        </a>
        {punctuation}
      </span>
    );
  });
}

export default function AIAssistant() {
  const [isOpen, setIsOpen] = useState(false);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [messages, setMessages] = useState<Message[]>([welcomeMessage]);
  const [error, setError] = useState<string | null>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [copiedMessageId, setCopiedMessageId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<string | null>(null);
  const [apiStatus, setApiStatus] = useState<'loading' | 'connected' | 'missing' | 'disabled' | 'unavailable' | 'unexpected'>('loading');
  const [activeActivityId, setActiveActivityId] = useState<number | null>(null);
  const [currentActivity, setCurrentActivity] = useState<ActivityEvent | null>(null);
  const nextId = useRef(1);
  const conversationId = useRef<string | null>(null);
  const clientId = useRef<string | null>(null);
  const [conversationList, setConversationList] = useState<ConversationSummary[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  async function refreshApiStatus() {
    setApiStatus('loading');
    try {
      const [aiStatus, keyStatus] = await Promise.all([getAiStatus(), getApiKeyStatus()]);
      if (!aiStatus.enabled) {
        setApiStatus('disabled');
      } else if (!keyStatus.configured || !keyStatus.model?.trim()) {
        setApiStatus('missing');
      } else {
        setApiStatus('connected');
      }
    }
    catch (error) { setApiStatus(error instanceof AgentApiError && error.kind === 'unexpected' ? 'unexpected' : 'unavailable'); }
  }

  useEffect(() => {
    let id = window.localStorage.getItem('apt-ai-client-id');
    if (!id) { id = crypto.randomUUID(); window.localStorage.setItem('apt-ai-client-id', id); }
    clientId.current = id;
    conversationId.current = window.localStorage.getItem('apt-ai-conversation-id');
    void refreshApiStatus();
  }, []);
  useEffect(() => {
    const handleShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        setIsSidebarOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, []);
  async function loadConversations() {
    if (!clientId.current) return;
    const response = await fetch(`${agentApiUrl().replace(/\/$/, '')}/api/v1/ai/conversations/?client_id=${clientId.current}`);
    if (response.ok) setConversationList((await response.json()).conversations || []);
  }
  async function openConversation(id: string) {
    if (!clientId.current) return;
    const response = await fetch(`${agentApiUrl().replace(/\/$/, '')}/api/v1/ai/conversations/${id}/?client_id=${clientId.current}`);
    if (!response.ok) return;
    const data = await response.json(); conversationId.current = id; window.localStorage.setItem('apt-ai-conversation-id', id);
    setMessages((data.messages || []).map((item: { id: number; role: 'user' | 'assistant'; content: string }) => ({ id: item.id, role: item.role, content: item.content })));
    setError(null); setSelectedCandidate(null); setCurrentActivity(null);
  }
  async function newConversation() {
    if (!clientId.current) return;
    const response = await fetch(`${agentApiUrl().replace(/\/$/, '')}/api/v1/ai/conversations/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId.current }) });
    if (!response.ok) return;
    const data = await response.json(); conversationId.current = data.conversation_id; window.localStorage.setItem('apt-ai-conversation-id', data.conversation_id);
    setMessages([welcomeMessage]); setError(null); setSelectedCandidate(null); await loadConversations();
  }
  async function renameConversation(id: string, currentTitle: string) {
    const title = window.prompt('Conversation title', currentTitle)?.trim();
    if (!title || !clientId.current) return;
    await fetch(`${agentApiUrl().replace(/\/$/, '')}/api/v1/ai/conversations/${id}/`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId.current, title }) });
    await loadConversations();
  }
  async function deleteConversation(id: string) {
    if (!clientId.current || !window.confirm('Delete this conversation?')) return;
    const response = await fetch(`${agentApiUrl().replace(/\/$/, '')}/api/v1/ai/conversations/${id}/`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: clientId.current }) });
    if (!response.ok) {
      setError('Unable to delete this conversation.');
      return;
    }
    if (conversationId.current === id) {
      conversationId.current = null;
      window.localStorage.removeItem('apt-ai-conversation-id');
      setMessages([welcomeMessage]);
      setSelectedCandidate(null);
      setCurrentActivity(null);
    }
    await loadConversations();
  }
  useEffect(() => { if (isOpen) void loadConversations(); }, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    void refreshApiStatus();
    const handleFocus = () => { void refreshApiStatus(); };
    window.addEventListener('focus', handleFocus);
    return () => window.removeEventListener('focus', handleFocus);
  }, [isOpen]);

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    const message = input.trim();
    if (!message || isLoading || apiStatus !== 'connected') return;

    const assistantId = nextId.current++;
    setActiveActivityId(assistantId);
    setCurrentActivity(null);
    setMessages((current) => [
      ...current,
      { id: nextId.current++, role: 'user', content: message },
      { id: assistantId, role: 'assistant', content: '', activityLogs: [] },
    ]);
    setInput('');
    setError(null);
    setIsLoading(true);

    try {
      const activeProjectId = Number(sessionStorage.getItem('projectId'));
      const projectId = getExplicitProjectId(message) ?? (
        Number.isSafeInteger(activeProjectId) ? activeProjectId : null
      );
      const apiUrl = agentApiUrl();
      const requestBody: { message: string; project_id: number | null; conversation_id?: string; client_id: string } = {
        message,
        project_id: projectId,
        client_id: clientId.current || '',
      };
      if (typeof conversationId.current === 'string' && conversationId.current.trim()) {
        requestBody.conversation_id = conversationId.current;
      }
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/v1/ai/request/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const data = await readAssistantStream(response, (event) => {
        // Every newly started backend operation replaces the single live message.
        if (event.status === 'running') setCurrentActivity({ ...event });
        setMessages((current) => current.map((item) => {
          if (item.id !== assistantId) return item;
          const history = item.activityLogs || [];
          const index = history.findIndex((entry) => entry.id === event.id);
          const next = index < 0 ? [...history, event] : history.map((entry, position) => position === index ? event : entry);
          return { ...item, activityLogs: next };
        }));
      }) as { success?: boolean; agent?: string; response?: string; preview_url?: string; preview_title?: string; error?: string; action_type?: string; action?: LinkAction; candidate_selection?: CandidateSelection; conversation_id?: string; request_id?: string; execution_log?: ExecutionEvent[]; activity_logs?: ActivityEvent[] };
      if (data.conversation_id) { conversationId.current = data.conversation_id; window.localStorage.setItem('apt-ai-conversation-id', data.conversation_id); void loadConversations(); }
      if (!response.ok || !data.success || typeof data.response !== 'string') {
        throw new Error(data.error || 'The assistant could not process that request.');
      }

      setMessages((current) => current.map((item) => item.id === assistantId ? {
          id: assistantId,
          role: 'assistant',
          content: data.agent === 'CODE' && data.preview_url
            ? `${data.response}\n\nSuccess — this page is also available in the AI Generated Pages sidebar.`
            : data.response as string,
          previewUrl: data.agent === 'CODE' && data.preview_url ? data.preview_url : undefined,
          previewTitle: data.agent === 'CODE' ? data.preview_title : undefined,
          action: (data.action_type === 'confirmation_required' || data.action_type === 'interpolation_confirmation_required') ? data.action : undefined,
          actionType: data.action_type === 'interpolation_confirmation_required' || data.action?.action_kind === 'interpolation'
            ? 'interpolation_confirmation_required'
            : data.action_type === 'confirmation_required' ? 'confirmation_required' : undefined,
          candidateSelection: data.action_type === 'candidate_selection_required' ? data.candidate_selection : undefined,
          requestId: data.request_id,
          executionLog: data.execution_log,
          activityLogs: mergeActivity(item.activityLogs, data.activity_logs, 'completed'),
        } : item));
      setCurrentActivity(null);
      if (data.agent === 'CODE' && data.preview_url) {
        registerGeneratedPage({ url: data.preview_url, title: data.preview_title?.trim() || 'AI Generated Page' });
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reach the AI assistant.');
      setMessages((current) => current.map((item) => item.id === assistantId
        ? { ...item, activityLogs: mergeActivity(item.activityLogs, [], 'failed') } : item));
    } finally {
      setCurrentActivity(null);
      setActiveActivityId(null);
      setIsLoading(false);
    }
  }


  async function handleLinkAction(action: LinkAction, operation: 'confirm' | 'cancel', messageId: number) {
    if (actionLoading) return;
    setActionLoading(messageId.toString());
    setError(null);
    try {
      const apiUrl = agentApiUrl();
      // The backend dispatches link vs. interpolation by the pending action's kind.
      const endpoint = operation === 'confirm' ? '/api/v1/ai/write/confirm/' : '/api/v1/ai/write/cancel/';
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation_id: action.action_id }),
      });
      const data: { success?: boolean; response?: string; error?: string } = await response.json();
      if (!response.ok || typeof data.response !== 'string') {
        throw new Error(data.error || 'The link action could not be completed.');
      }
      setMessages((current) => [
        ...current,
        { id: nextId.current++, role: 'assistant', content: data.response as string },
      ]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to complete the link action.');
    } finally {
      setActionLoading(null);
      setMessages((current) => current.map((message) => (
        message.id === messageId ? { ...message, action: undefined } : message
      )));
    }
  }

  async function selectLinkCandidate(selection: CandidateSelection, candidateId: number, messageId: number) {
    if (actionLoading) return;
    setSelectedCandidate(`${messageId}:${candidateId}`);
    setActionLoading(messageId.toString());
    setError(null);
    try {
      const apiUrl = agentApiUrl();
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}/api/v1/ai/link/select/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selection_id: selection.selection_id, candidate_id: candidateId }),
      });
      const data: { success?: boolean; response?: string; error?: string; action_type?: string; action?: LinkAction } = await response.json();
      if (!response.ok || !data.success || typeof data.response !== 'string') {
        throw new Error(data.error || data.response || 'The candidate could not be selected.');
      }
      setMessages((current) => [
        ...current,
        {
          id: nextId.current++,
          role: 'assistant',
          content: data.response as string,
          action: data.action_type === 'confirmation_required' ? data.action : undefined,
        },
      ]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to select the candidate.');
    } finally {
      setActionLoading(null);
      setSelectedCandidate(null);
      setMessages((current) => current.map((message) => (
        message.id === messageId ? { ...message, candidateSelection: undefined } : message
      )));
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void sendMessage();
    }
  }

  async function copyMessage(message: Message) {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMessageId(message.id);
      window.setTimeout(() => setCopiedMessageId(null), 1500);
    } catch {
      setError('Unable to copy this message.');
    }
  }

  return (
    <div className="absolute bottom-4 right-4 z-50 flex flex-col items-end gap-3">
      {isOpen && (
        <section className={`${isExpanded ? 'h-[min(800px,calc(100vh-5rem))] w-[min(960px,calc(100vw-2rem))]' : 'h-[min(600px,calc(100vh-7rem))] w-[min(520px,calc(100vw-2rem))]'} flex flex-col overflow-hidden rounded-xl border bg-background shadow-2xl`} aria-label="APT AI Assistant">
          <header className="flex items-center justify-between bg-primary px-4 py-3 text-primary-foreground">
            <div className="flex items-center gap-2">
              <Bot className="h-5 w-5" aria-hidden="true" />
              <h2 className="font-semibold">APT AI Assistant</h2>
              {apiStatus === 'connected' && <span className="rounded-full bg-emerald-400/20 px-2 py-0.5 text-[10px] font-medium text-emerald-100">Claude Connected</span>}
            </div>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setIsExpanded((expanded) => !expanded)} className="rounded-md p-1 hover:bg-primary-foreground/15" aria-label={isExpanded ? 'Shrink assistant' : 'Expand assistant'} title={isExpanded ? 'Shrink' : 'Expand'}>
                {isExpanded ? <Minimize2 className="h-4 w-4" aria-hidden="true" /> : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
              </button>
              <Link href="/ai-settings" target="_blank" rel="noopener noreferrer" className="rounded-md p-1 hover:bg-primary-foreground/15" aria-label="AI Settings" title="AI Settings">
                <Settings className="h-4 w-4" aria-hidden="true" />
              </Link>
              <button type="button" onClick={() => setIsOpen(false)} className="rounded-md p-1 hover:bg-primary-foreground/15" aria-label="Close assistant">
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="flex min-h-0 flex-1">
            {isSidebarOpen && <aside className="w-44 shrink-0 overflow-y-auto border-r bg-background p-2 text-xs">
              <div className="mb-2 flex items-center gap-1">
                <button type="button" onClick={() => void newConversation()} className="flex-1 rounded-md bg-primary px-2 py-1.5 text-left font-medium text-primary-foreground">+ New Chat</button>
                <div className="group relative">
                  <button type="button" onClick={() => setIsSidebarOpen((open) => !open)} className="rounded-md border p-1.5 text-muted-foreground hover:bg-muted" aria-label="Toggle sidebar" aria-expanded={isSidebarOpen}>
                    <PanelLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div role="tooltip" className="pointer-events-none absolute right-0 top-full z-50 mt-2 hidden whitespace-nowrap rounded-md bg-gray-950 px-2.5 py-1.5 text-xs text-white shadow-lg group-hover:block">
                    Toggle sidebar <kbd className="ml-1 rounded border border-gray-600 px-1 py-0.5 font-mono text-[10px]">⌘B / Ctrl+B</kbd>
                  </div>
                </div>
              </div>
              {conversationList.map((conversation) => <div key={conversation.conversation_id} className="group mb-1 flex items-center rounded hover:bg-muted"><button type="button" onClick={() => void openConversation(conversation.conversation_id)} className={`min-w-0 flex-1 truncate px-2 py-1.5 text-left ${conversation.conversation_id === conversationId.current ? 'font-medium' : ''}`}>{conversation.title}</button><button type="button" title="Rename" onClick={() => void renameConversation(conversation.conversation_id, conversation.title)} className="hidden px-1 text-muted-foreground group-hover:inline">✎</button><button type="button" title="Delete" onClick={() => void deleteConversation(conversation.conversation_id)} className="hidden px-1 text-destructive group-hover:inline">×</button></div>)}
            </aside>}
            {!isSidebarOpen && <div className="group relative shrink-0 border-r bg-background p-1">
              <button type="button" onClick={() => setIsSidebarOpen(true)} className="rounded-md border p-1.5 text-muted-foreground hover:bg-muted" aria-label="Open sidebar" aria-expanded={false}>
                <PanelLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <div role="tooltip" className="pointer-events-none absolute left-full top-0 z-50 mt-0 hidden whitespace-nowrap rounded-md bg-gray-950 px-2.5 py-1.5 text-xs text-white shadow-lg group-hover:block">
                Toggle sidebar <kbd className="ml-1 rounded border border-gray-600 px-1 py-0.5 font-mono text-[10px]">⌘B / Ctrl+B</kbd>
              </div>
            </div>}
            <div className="flex-1 space-y-3 overflow-y-auto bg-muted/20 p-4">
            {apiStatus === 'loading' && <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Checking Claude connection…</div>}
            {(apiStatus === 'missing' || apiStatus === 'disabled') && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-orange-200 bg-orange-50 p-6 text-center text-orange-950"><div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#D97757] text-2xl font-bold text-white">A</div><h3 className="mt-4 text-lg font-semibold">{apiStatus === 'disabled' ? 'AI Assistant Disabled' : 'AI Not Configured'}</h3><p className="mt-2 max-w-xs text-sm">{apiStatus === 'disabled' ? 'The APT AI Assistant is currently disabled.' : 'Configure an Anthropic API key and Claude model to use the APT AI Assistant.'}</p>{apiStatus === 'missing' && <Link href="/ai-settings" target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex items-center gap-2 rounded-md bg-orange-900 px-4 py-2 text-sm font-medium text-white hover:bg-orange-950"><KeyRound className="h-4 w-4" /> Configure AI</Link>}</div>}
            {apiStatus === 'unavailable' && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50 p-6 text-center text-red-900"><h3 className="text-lg font-semibold">Claude connection unavailable</h3><p className="mt-2 max-w-xs text-sm">APT could not reach the AI backend. Your API key status is unknown.</p><button type="button" onClick={() => void refreshApiStatus()} className="mt-5 rounded-md bg-red-900 px-4 py-2 text-sm font-medium text-white">Retry connection</button></div>}
            {apiStatus === 'unexpected' && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50 p-6 text-center text-red-900"><h3 className="text-lg font-semibold">Unexpected AI backend response</h3><p className="mt-2 max-w-xs text-sm">APT could not understand the backend’s configuration response.</p><button type="button" onClick={() => void refreshApiStatus()} className="mt-5 rounded-md bg-red-900 px-4 py-2 text-sm font-medium text-white">Retry connection</button></div>}
            {apiStatus === 'connected' && messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`group relative max-w-[85%] ${message.role === 'assistant' && activeActivityId === message.id && !message.content ? 'text-sm text-muted-foreground' : `rounded-lg px-3 py-2 text-sm ${message.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground shadow-sm'}`}`}>
                  <div className="whitespace-pre-wrap pr-6">{renderMessageContent(message.content)}</div>
                  {message.activityLogs && (activeActivityId === message.id ? (() => {
                    if (!currentActivity) return null;
                    return <div className="mt-3 border-t pt-2 text-xs" aria-live="polite">
                      <div className="text-muted-foreground">
                        <Loader2 className="mr-1 inline-block h-3 w-3 animate-spin" aria-label="In progress" /> {currentActivity.message}
                      </div>
                    </div>;
                  })() : <details className="mt-3 border-t pt-2 text-xs"><summary className="cursor-pointer text-muted-foreground">Activity · {message.activityLogs.length} steps</summary><div className="mt-2 space-y-1">{message.activityLogs.map((event) => <div key={event.id} className={event.status === 'failed' ? 'text-destructive' : event.status === 'completed' ? 'text-emerald-700' : 'text-muted-foreground'}>{event.status === 'completed' ? '✓' : event.status === 'failed' ? '!' : <Loader2 className="mr-1 inline-block h-3 w-3 animate-spin" aria-label="In progress" />} {event.message}</div>)}</div></details>)}
                  {message.previewUrl && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2">
                      <a href={message.previewUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 underline underline-offset-2 hover:text-blue-800">
                        <ExternalLink className="mr-1 inline-block h-3.5 w-3.5" aria-hidden="true" /> Open in New Tab
                      </a>
                    </div>
                  )}
                  {message.action && (
                    <div className="mt-3 flex gap-2 border-t pt-2">
                      <button type="button" disabled={actionLoading !== null} onClick={() => void handleLinkAction(message.action!, 'confirm', message.id)} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50">
                        {actionLoading === message.id.toString() ? 'Processing…' : message.action.action_kind === 'interpolation' ? 'Confirm Interpolation' : 'Confirm Link'}
                      </button>
                      <button type="button" disabled={actionLoading !== null} onClick={() => void handleLinkAction(message.action!, 'cancel', message.id)} className="rounded-md border px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50">
                        {message.action.action_kind === 'interpolation' ? 'Cancel Interpolation' : 'Cancel Link'}
                      </button>
                    </div>
                  )}
                  {message.candidateSelection && (
                    <div className="mt-3 space-y-2 border-t pt-3">
                      <p className="text-xs font-medium text-muted-foreground">Choose a candidate to continue</p>
                      {message.candidateSelection.candidates.map((candidate, candidateIndex) => (
                        <button
                          key={`${candidate.object_id}-${candidateIndex}`}
                          type="button"
                          disabled={actionLoading !== null}
                          onClick={() => void selectLinkCandidate(message.candidateSelection!, candidate.object_id, message.id)}
                          className={`block w-full rounded-md border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${selectedCandidate === `${message.id}:${candidate.object_id}` ? 'border-primary bg-primary/10 ring-1 ring-primary/20' : 'border-border bg-background hover:border-primary/50 hover:bg-primary/5'}`}
                        >
                          <span className="flex items-center justify-between gap-3 text-sm">
                            <span className="font-semibold">Object {candidate.object_id}</span>
                            <span className="text-xs text-muted-foreground">
                              Distance {typeof (candidate.coordinate_distance ?? candidate.distance) === 'number'
                                ? (candidate.coordinate_distance ?? candidate.distance)?.toFixed(3)
                                : '—'}
                            </span>
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            Starts at frame {candidate.start_frame ?? '—'}
                            {candidate.start_coordinate && ` · (${candidate.start_coordinate.join(', ')})`}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {message.content && <button type="button" onClick={() => void copyMessage(message)} className="absolute right-1 top-1 rounded p-1 opacity-0 transition-opacity hover:bg-black/10 group-hover:opacity-100" aria-label="Copy message" title="Copy message">
                    {copiedMessageId === message.id ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>}
                </div>
              </div>
            ))}
            {apiStatus === 'connected' && error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
              <div ref={messagesEndRef} />
            </div>
          </div>

          {apiStatus === 'connected' && <form onSubmit={sendMessage} className="flex gap-2 border-t bg-background p-3">
            <input value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={handleKeyDown} placeholder="Ask about APT..." disabled={isLoading} aria-label="Message the assistant" className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50" />
            <button type="submit" disabled={!input.trim() || isLoading} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50" aria-label="Send message">
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>}
        </section>
      )}

      <button type="button" onClick={() => setIsOpen((open) => !open)} className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" aria-label={isOpen ? 'Close APT AI Assistant' : 'Open APT AI Assistant'}>
        {isOpen ? <X className="h-6 w-6" aria-hidden="true" /> : <MessageCircle className="h-6 w-6" aria-hidden="true" />}
      </button>
    </div>
  );
}
