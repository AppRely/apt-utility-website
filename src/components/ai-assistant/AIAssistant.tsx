'use client';

import { FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Bot, Check, Copy, Loader2, Maximize2, MessageCircle, Minimize2, Send, X, Settings, KeyRound, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { agentApiUrl, AgentApiError, getApiKeyStatus } from '@/lib/agentApi';

type Message = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  previewUrl?: string;
  previewTitle?: string;
  action?: LinkAction;
  actionType?: 'confirmation_required';
  candidateSelection?: CandidateSelection;
};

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
  const linkPattern = /(\[[^\]]+\]\((?:https?:\/\/|\/)[^\s)]+\)|(?:https?:\/\/|\/)[^\s<]+)/g;

  return content.split(linkPattern).map((part, index) => {
    const markdownLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    const plainUrl = part.match(/^((?:https?:\/\/|\/)[^\s<]+)$/);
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
  const [copiedMessageId, setCopiedMessageId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<string | null>(null);
  const [apiStatus, setApiStatus] = useState<'loading' | 'connected' | 'missing' | 'unavailable' | 'unexpected'>('loading');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [previewMaximized, setPreviewMaximized] = useState(false);
  const [previewMinimized, setPreviewMinimized] = useState(false);
  const [previewFrame, setPreviewFrame] = useState({ x: 24, y: 24, width: 1200, height: 800 });
  const [previewRestoreFrame, setPreviewRestoreFrame] = useState<typeof previewFrame | null>(null);
  const previewInteraction = useRef<{ mode: 'drag' | 'resize'; edge?: string; startX: number; startY: number; frame: typeof previewFrame } | null>(null);
  const nextId = useRef(1);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  async function refreshApiStatus() {
    setApiStatus('loading');
    try { setApiStatus((await getApiKeyStatus()).configured ? 'connected' : 'missing'); }
    catch (error) { setApiStatus(error instanceof AgentApiError && error.kind === 'unexpected' ? 'unexpected' : 'unavailable'); }
  }

  useEffect(() => { void refreshApiStatus(); }, []);
  useEffect(() => { if (isOpen) void refreshApiStatus(); }, [isOpen]);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const interaction = previewInteraction.current;
      if (!interaction || previewMaximized) return;
      const dx = event.clientX - interaction.startX;
      const dy = event.clientY - interaction.startY;
      const minWidth = 360;
      const minHeight = 240;
      if (interaction.mode === 'drag') {
        setPreviewFrame((frame) => ({ ...frame, x: Math.max(0, Math.min(window.innerWidth - frame.width, interaction.frame.x + dx)), y: Math.max(0, Math.min(window.innerHeight - frame.height, interaction.frame.y + dy)) }));
      } else {
        const edge = interaction.edge || '';
        const right = interaction.frame.x + interaction.frame.width;
        const bottom = interaction.frame.y + interaction.frame.height;
        const next = { ...interaction.frame };
        if (edge.includes('e')) next.width = Math.max(minWidth, Math.min(window.innerWidth - next.x, interaction.frame.width + dx));
        if (edge.includes('s')) next.height = Math.max(minHeight, Math.min(window.innerHeight - next.y, interaction.frame.height + dy));
        if (edge.includes('w')) { const x = Math.max(0, Math.min(right - minWidth, interaction.frame.x + dx)); next.x = x; next.width = right - x; }
        if (edge.includes('n')) { const y = Math.max(0, Math.min(bottom - minHeight, interaction.frame.y + dy)); next.y = y; next.height = bottom - y; }
        setPreviewFrame(next);
      }
    };
    const stop = () => { previewInteraction.current = null; };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
  }, [previewMaximized]);

  function beginPreviewInteraction(event: ReactPointerEvent, mode: 'drag' | 'resize', edge?: string) {
    if (previewMaximized || (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    previewInteraction.current = { mode, edge, startX: event.clientX, startY: event.clientY, frame: previewFrame };
  }

  function togglePreviewMaximized() {
    if (previewMaximized) { setPreviewMaximized(false); if (previewRestoreFrame) setPreviewFrame(previewRestoreFrame); }
    else { setPreviewRestoreFrame(previewFrame); setPreviewMaximized(true); }
  }

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    const message = input.trim();
    if (!message || isLoading || apiStatus !== 'connected') return;

    setMessages((current) => [
      ...current,
      { id: nextId.current++, role: 'user', content: message },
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
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}/agent/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, project_id: projectId }),
      });

      const data: { success?: boolean; agent?: string; response?: string; preview_url?: string; preview_title?: string; error?: string; action_type?: string; action?: LinkAction; candidate_selection?: CandidateSelection } = await response.json();
      if (!response.ok || !data.success || typeof data.response !== 'string') {
        throw new Error(data.error || 'The assistant could not process that request.');
      }

      setMessages((current) => [
        ...current,
        {
          id: nextId.current++,
          role: 'assistant',
          content: data.response as string,
          previewUrl: data.agent === 'CODE' && data.preview_url ? data.preview_url : undefined,
          previewTitle: data.agent === 'CODE' ? data.preview_title : undefined,
          action: (data.action_type === 'confirmation_required' || data.action_type === 'interpolation_confirmation_required') ? data.action : undefined,
          actionType: data.action_type === 'interpolation_confirmation_required' || data.action?.action_kind === 'interpolation'
            ? 'interpolation_confirmation_required'
            : data.action_type === 'confirmation_required' ? 'confirmation_required' : undefined,
          candidateSelection: data.action_type === 'candidate_selection_required' ? data.candidate_selection : undefined,
        },
      ]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reach the AI assistant.');
    } finally {
      setIsLoading(false);
    }
  }

  function openPreview(url: string) {
    const resolved = new URL(url, window.location.origin);
    if (resolved.origin !== window.location.origin) {
      setPreviewError(true);
      setPreviewUrl(null);
      return;
    }
    setPreviewError(false);
    setPreviewLoading(true);
    setPreviewMinimized(false);
    setPreviewMaximized(false);
    setPreviewRestoreFrame(null);
    setPreviewFrame({
      x: Math.max(12, Math.round((window.innerWidth - Math.min(1200, window.innerWidth - 24)) / 2)),
      y: Math.max(12, Math.round((window.innerHeight - Math.min(800, window.innerHeight - 24)) / 2)),
      width: Math.min(1200, Math.max(360, window.innerWidth - 24)),
      height: Math.min(800, Math.max(240, window.innerHeight - 24)),
    });
    setPreviewUrl(resolved.toString());
  }

  async function handleLinkAction(action: LinkAction, operation: 'confirm' | 'cancel', messageId: number) {
    if (actionLoading) return;
    setActionLoading(messageId.toString());
    setError(null);
    try {
      const apiUrl = process.env.NEXT_PUBLIC_AGENT_API_URL || 'http://127.0.0.1:9000';
      // The backend dispatches link vs. interpolation by the pending action's kind.
      const endpoint = `/agent/link/${operation}`;
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_id: action.action_id }),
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
      const apiUrl = process.env.NEXT_PUBLIC_AGENT_API_URL || 'http://127.0.0.1:9000';
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}/agent/link/select`, {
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
        <section className={`${isExpanded ? 'h-[min(800px,calc(100vh-5rem))] w-[min(720px,calc(100vw-2rem))]' : 'h-[min(600px,calc(100vh-7rem))] w-[min(380px,calc(100vw-2rem))]'} flex flex-col overflow-hidden rounded-xl border bg-background shadow-2xl`} aria-label="APT AI Assistant">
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
              <button type="button" onClick={() => setIsOpen(false)} className="rounded-md p-1 hover:bg-primary-foreground/15" aria-label="Close assistant">
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto bg-muted/20 p-4">
            {apiStatus === 'loading' && <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Checking Claude connection…</div>}
            {apiStatus === 'missing' && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-orange-200 bg-orange-50 p-6 text-center text-orange-950"><div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#D97757] text-2xl font-bold text-white">A</div><h3 className="mt-4 text-lg font-semibold">Connect Claude to APT</h3><p className="mt-2 max-w-xs text-sm">To use the APT AI Assistant, you need to configure your Anthropic API key.</p><Link href="/ai-settings" className="mt-5 inline-flex items-center gap-2 rounded-md bg-orange-900 px-4 py-2 text-sm font-medium text-white hover:bg-orange-950"><KeyRound className="h-4 w-4" /> Configure API Key</Link><a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer" className="mt-3 text-xs underline">Open Anthropic Console</a></div>}
            {apiStatus === 'unavailable' && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50 p-6 text-center text-red-900"><h3 className="text-lg font-semibold">Claude connection unavailable</h3><p className="mt-2 max-w-xs text-sm">APT could not reach the AI backend. Your API key status is unknown.</p><button type="button" onClick={() => void refreshApiStatus()} className="mt-5 rounded-md bg-red-900 px-4 py-2 text-sm font-medium text-white">Retry connection</button></div>}
            {apiStatus === 'unexpected' && <div className="flex h-full flex-col items-center justify-center rounded-xl border border-red-200 bg-red-50 p-6 text-center text-red-900"><h3 className="text-lg font-semibold">Unexpected AI backend response</h3><p className="mt-2 max-w-xs text-sm">APT could not understand the backend’s configuration response.</p><button type="button" onClick={() => void refreshApiStatus()} className="mt-5 rounded-md bg-red-900 px-4 py-2 text-sm font-medium text-white">Retry connection</button></div>}
            {apiStatus === 'connected' && messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`group relative max-w-[85%] rounded-lg px-3 py-2 text-sm ${message.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground shadow-sm'}`}>
                  <div className="whitespace-pre-wrap pr-6">{renderMessageContent(message.content)}</div>
                  {message.previewUrl && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2">
                      <button type="button" onClick={() => openPreview(message.previewUrl!)} className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> Preview Generated Page
                      </button>
                      <a href={message.previewUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 underline underline-offset-2 hover:text-blue-800">
                        Open {message.previewTitle || 'Generated Page'}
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
                      {message.candidateSelection.candidates.map((candidate) => (
                        <button
                          key={candidate.object_id}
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
                  <button type="button" onClick={() => void copyMessage(message)} className="absolute right-1 top-1 rounded p-1 opacity-0 transition-opacity hover:bg-black/10 group-hover:opacity-100" aria-label="Copy message" title="Copy message">
                    {copiedMessageId === message.id ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>
            ))}
            {apiStatus === 'connected' && isLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Thinking...
              </div>
            )}
            {apiStatus === 'connected' && error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
            <div ref={messagesEndRef} />
          </div>

          {apiStatus === 'connected' && <form onSubmit={sendMessage} className="flex gap-2 border-t bg-background p-3">
            <input value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={handleKeyDown} placeholder="Ask about APT..." disabled={isLoading} aria-label="Message the assistant" className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50" />
            <button type="submit" disabled={!input.trim() || isLoading} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50" aria-label="Send message">
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>}
        </section>
      )}

      {previewUrl && (
        <div className="fixed inset-0 z-[70] bg-black/30" role="dialog" aria-modal="true" aria-label="Generated page preview">
          {previewMinimized ? <button type="button" onClick={() => setPreviewMinimized(false)} className="fixed bottom-4 right-4 rounded-lg border bg-background px-4 py-3 text-sm font-medium shadow-xl">Generated Page Preview</button> : <div style={previewMaximized ? { inset: 12, position: 'fixed' } : { left: previewFrame.x, top: previewFrame.y, width: `min(${previewFrame.width}px, calc(100vw - 24px))`, height: `min(${previewFrame.height}px, calc(100vh - 24px))`, position: 'fixed' }} className="isolate flex flex-col overflow-visible rounded-xl bg-background shadow-2xl">
            <div className="pointer-events-none absolute -inset-2 z-[80]">
              {['n','s','e','w','nw','ne','sw','se'].map((edge) => <div key={edge} onPointerDown={(event) => beginPreviewInteraction(event, 'resize', edge)} className={`pointer-events-auto absolute ${edge.includes('n') ? 'top-1' : edge.includes('s') ? 'bottom-1' : 'top-2 bottom-2'} ${edge.includes('w') ? 'left-1' : edge.includes('e') ? 'right-1' : 'left-2 right-2'} ${edge.length === 1 ? 'z-[81]' : 'z-[82]'} ${edge.length === 2 ? 'h-4 w-4' : edge === 'n' || edge === 's' ? 'h-3' : 'w-3'} touch-none select-none ${edge.includes('n') && edge.includes('w') ? 'cursor-nwse-resize' : edge.includes('n') && edge.includes('e') ? 'cursor-nesw-resize' : edge.includes('s') && edge.includes('w') ? 'cursor-nesw-resize' : edge.includes('s') && edge.includes('e') ? 'cursor-nwse-resize' : edge === 'n' || edge === 's' ? 'cursor-ns-resize' : 'cursor-ew-resize'}`} />)}
            </div>
            <header onPointerDown={(event) => beginPreviewInteraction(event, 'drag')} className="flex shrink-0 cursor-move items-center justify-between border-b px-4 py-3">
              <h2 className="font-semibold">Generated Page Preview</h2>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setPreviewMinimized(true)} className="rounded-md p-1 hover:bg-muted" aria-label="Minimize preview"><Minimize2 className="h-4 w-4" /></button>
                <button type="button" onClick={togglePreviewMaximized} className="rounded-md p-1 hover:bg-muted" aria-label={previewMaximized ? 'Restore preview size' : 'Maximize preview'}>
                  {previewMaximized ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
                <button type="button" onClick={() => { setPreviewUrl(null); setPreviewLoading(false); setPreviewError(false); setPreviewMaximized(false); setPreviewMinimized(false); setPreviewRestoreFrame(null); }} className="rounded-md p-1 hover:bg-muted" aria-label="Close preview"><X className="h-4 w-4" /></button>
              </div>
            </header>
            <div className="relative min-h-0 flex-1 bg-muted/20">
              {previewLoading && !previewError && <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background/80 text-sm text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /> Loading preview…</div>}
              {previewError ? <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"><p className="text-sm text-muted-foreground">The generated page could not be loaded in the preview.</p><a href={previewUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 underline">Open page in a new tab</a></div> : <iframe title="Generated page" src={previewUrl} onLoad={() => setPreviewLoading(false)} onError={() => { setPreviewLoading(false); setPreviewError(true); }} className="h-full w-full border-0" sandbox="allow-scripts allow-same-origin allow-forms" />}
            </div>
          </div>}
        </div>
      )}

      <button type="button" onClick={() => setIsOpen((open) => !open)} className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" aria-label={isOpen ? 'Close APT AI Assistant' : 'Open APT AI Assistant'}>
        {isOpen ? <X className="h-6 w-6" aria-hidden="true" /> : <MessageCircle className="h-6 w-6" aria-hidden="true" />}
      </button>
    </div>
  );
}
