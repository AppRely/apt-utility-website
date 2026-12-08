'use client';

import { FormEvent, KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Bot, Check, Copy, Loader2, Maximize2, MessageCircle, Minimize2, Send, X } from 'lucide-react';

type Message = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
};

const welcomeMessage: Message = {
  id: 0,
  role: 'assistant',
  content: "Hi! I'm your APT AI Assistant. How can I help you?",
};

function renderMessageContent(content: string): ReactNode {
  const linkPattern = /(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<]+)/g;

  return content.split(linkPattern).map((part, index) => {
    const markdownLink = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    const plainUrl = part.match(/^(https?:\/\/[^\s<]+)$/);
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
  const nextId = useRef(1);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault();
    const message = input.trim();
    if (!message || isLoading) return;

    setMessages((current) => [
      ...current,
      { id: nextId.current++, role: 'user', content: message },
    ]);
    setInput('');
    setError(null);
    setIsLoading(true);

    try {
      const apiUrl = process.env.NEXT_PUBLIC_AGENT_API_URL || 'http://127.0.0.1:9000';
      const response = await fetch(`${apiUrl.replace(/\/$/, '')}/agent/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });

      const data: { success?: boolean; response?: string; error?: string } = await response.json();
      if (!response.ok || !data.success || typeof data.response !== 'string') {
        throw new Error(data.error || 'The assistant could not process that request.');
      }

      setMessages((current) => [
        ...current,
        { id: nextId.current++, role: 'assistant', content: data.response as string },
      ]);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reach the AI assistant.');
    } finally {
      setIsLoading(false);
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
            {messages.map((message) => (
              <div key={message.id} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`group relative max-w-[85%] rounded-lg px-3 py-2 text-sm ${message.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground shadow-sm'}`}>
                  <div className="whitespace-pre-wrap pr-6">{renderMessageContent(message.content)}</div>
                  <button type="button" onClick={() => void copyMessage(message)} className="absolute right-1 top-1 rounded p-1 opacity-0 transition-opacity hover:bg-black/10 group-hover:opacity-100" aria-label="Copy message" title="Copy message">
                    {copiedMessageId === message.id ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  </button>
                </div>
              </div>
            ))}
            {isLoading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                Thinking...
              </div>
            )}
            {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
            <div ref={messagesEndRef} />
          </div>

          <form onSubmit={sendMessage} className="flex gap-2 border-t bg-background p-3">
            <input value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={handleKeyDown} placeholder="Ask about APT..." disabled={isLoading} aria-label="Message the assistant" className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50" />
            <button type="submit" disabled={!input.trim() || isLoading} className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50" aria-label="Send message">
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </section>
      )}

      <button type="button" onClick={() => setIsOpen((open) => !open)} className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2" aria-label={isOpen ? 'Close APT AI Assistant' : 'Open APT AI Assistant'}>
        {isOpen ? <X className="h-6 w-6" aria-hidden="true" /> : <MessageCircle className="h-6 w-6" aria-hidden="true" />}
      </button>
    </div>
  );
}
