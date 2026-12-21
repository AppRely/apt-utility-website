'use client';

import Link from 'next/link';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { agentApiUrl, ApiKeyStatus, getApiKeyStatus } from '@/lib/agentApi';

function extractApiError(data: Record<string, unknown>, fallback: string): string {
  if (typeof data.detail === 'string' && data.detail) return data.detail;
  if (typeof data.error === 'string' && data.error) return data.error;
  for (const field of ['api_key', 'model', 'non_field_errors']) {
    const value = data[field];
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    if (typeof value === 'string' && value) return value;
  }
  return fallback;
}

export default function AISettingsPage() {
  const [status, setStatus] = useState<ApiKeyStatus | null>(null);
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [showKey, setShowKey] = useState(false);
  const [editingKey, setEditingKey] = useState(false);
  const [editingModel, setEditingModel] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  async function loadModels(apiKey?: string) {
    try {
      const response = await fetch(`${agentApiUrl()}${apiKey ? '/api/v1/ai/models/discover/' : '/api/v1/ai/models/'}`, {
        method: apiKey ? 'POST' : 'GET',
        headers: apiKey ? { 'Content-Type': 'application/json' } : undefined,
        body: apiKey ? JSON.stringify({ api_key: apiKey }) : undefined,
        cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Unable to load Claude models.');
      setModels(data.models || []);
      if (data.selected_model && data.models?.includes(data.selected_model)) setModel(data.selected_model);
      else if (data.models?.length) setModel(data.models[0]);
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : 'Unable to load Claude models.', error: true });
    }
  }

  useEffect(() => {
    void getApiKeyStatus().then((value) => {
      setStatus(value);
      if (value.configured) {
        if (value.model) setModel(value.model);
        void loadModels();
      }
    }).catch((error) => setMessage({ text: error instanceof Error ? error.message : 'Unable to load settings.', error: true })).finally(() => setBusy(false));
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    const trimmedKey = key.trim();
    if ((!trimmedKey && !editingModel) || !model) return;
    setBusy(true); setMessage(null);
    try {
      // Omit api_key when only updating the model so DRF doesn't treat "" as a blank key.
      const payload = trimmedKey ? { api_key: trimmedKey, model } : { model };
      const response = await fetch(`${agentApiUrl()}/api/v1/ai/api-key/`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) {
        const fallback = trimmedKey ? 'The API key could not be validated.' : 'Unable to update the Claude model.';
        throw new Error(extractApiError(data, fallback));
      }
      setKey(''); setEditingKey(false); setEditingModel(false); setStatus({ configured: true, provider: 'anthropic', masked_key: data.masked_key, model: data.model }); await loadModels();
      setMessage({ text: trimmedKey ? 'Claude API key and model validated and saved.' : 'Claude model updated.' });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : 'Unable to save the settings.', error: true }); }
    finally { setBusy(false); }
  }

  async function discoverModels() {
    if (!key.trim()) return;
    setBusy(true); setMessage(null);
    await loadModels(key.trim());
    setBusy(false);
  }

  async function remove() {
    if (!window.confirm('Remove the configured Anthropic API key?')) return;
    setBusy(true);
    try { const response = await fetch(`${agentApiUrl()}/api/v1/ai/api-key/`, { method: 'DELETE' }); if (!response.ok) throw new Error('Unable to remove the API key.'); setStatus({ configured: false, provider: 'anthropic' }); setKey(''); setModel(''); setModels([]); setEditingKey(false); setEditingModel(false); setMessage({ text: 'API key removed.' }); }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : 'Unable to remove the API key.', error: true }); }
    finally { setBusy(false); }
  }

  const modelPicker = <label className="block text-sm font-medium">Claude model<select value={model} onChange={(event) => setModel(event.target.value)} disabled={!models.length} className="mt-2 h-10 w-full rounded-md border px-3 outline-none">{models.length ? models.map((item) => <option key={item} value={item}>{item}</option>) : <option value="">Enter API key first</option>}</select><button type="button" onClick={() => void discoverModels()} disabled={busy || !key.trim()} className="mt-2 rounded-md border px-3 py-2 text-sm disabled:opacity-50">Load models</button></label>;

  return <main className="min-h-screen bg-[#F8F9FB] px-6 py-8 text-slate-900"><div className="mx-auto max-w-3xl"><Link href="/dashboard" className="mb-8 inline-flex items-center gap-2 text-sm text-slate-600"><ArrowLeft className="h-4 w-4" /> Back to dashboard</Link><h1 className="text-3xl font-semibold">AI Settings</h1><p className="mt-2 text-slate-600">Configure the Claude model and Anthropic API key used by the APT AI Assistant.</p><section className="mt-8 rounded-xl border border-slate-200 bg-white p-6 shadow-sm"><h2 className="text-lg font-semibold">AI Provider Configuration</h2><div className="mt-6 flex items-center gap-3 rounded-lg bg-slate-50 p-4"><div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[#D97757] text-lg font-bold text-white">A</div><div><p className="font-medium">Anthropic Claude</p><p className="text-sm text-slate-500">AI provider for the assistant</p></div>{status?.configured && <span className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-emerald-700"><CheckCircle2 className="h-4 w-4" /> Connected</span>}</div>{busy && !status ? <div className="mt-6 flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading configuration…</div> : status?.configured ? <div className="mt-6"><p className="text-sm text-slate-600">Configured key</p><p className="mt-1 rounded-md border bg-slate-50 px-3 py-2 font-mono text-sm">{status.masked_key}</p><div className="mt-4 flex gap-3"><button type="button" onClick={() => { setEditingModel(true); void loadModels(); }} className="rounded-md border px-3 py-2 text-sm">Change Model</button><button type="button" onClick={() => setEditingKey(true)} className="rounded-md border px-3 py-2 text-sm">Change API Key</button><button type="button" onClick={remove} disabled={busy} className="inline-flex items-center gap-2 rounded-md border border-red-200 px-3 py-2 text-sm text-red-700"><Trash2 className="h-4 w-4" /> Remove Key</button></div>{(editingKey || editingModel) && <form onSubmit={save} className="mt-6 space-y-4">{editingModel && modelPicker}{editingKey && <label className="block text-sm font-medium">New API key<input required value={key} onChange={(event) => setKey(event.target.value)} type={showKey ? 'text' : 'password'} placeholder="sk-ant-…" className="mt-2 h-10 w-full rounded-md border px-3 outline-none" /></label>}<button disabled={busy || (!key.trim() && !editingModel) || !model} className="rounded-md bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50">{editingModel && !editingKey ? 'Save Model' : 'Validate & Save'}</button></form>}</div> : <form onSubmit={save} className="mt-6 space-y-4">{modelPicker}<label className="block text-sm font-medium">Anthropic API key<div className="relative mt-2"><input required value={key} onChange={(event) => setKey(event.target.value)} type={showKey ? 'text' : 'password'} placeholder="sk-ant-…" className="h-10 w-full rounded-md border px-3 pr-10 font-mono outline-none" /><button type="button" onClick={() => setShowKey((value) => !value)} className="absolute right-2 top-2 text-slate-500" aria-label={showKey ? 'Hide API key' : 'Show API key'}>{showKey ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button></div></label><p className="text-sm text-slate-600">Enter your Anthropic API key. It is validated and stored only in the backend environment.</p><button disabled={busy || !key.trim() || !model} className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"><KeyRound className="h-4 w-4" /> Validate &amp; Save</button></form>}{message && <p className={`mt-5 rounded-md px-3 py-2 text-sm ${message.error ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`} role="status">{message.text}</p>}</section></div></main>;
}
