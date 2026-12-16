import { PageTitle } from '@/components/ui/workspace';
import { contactDisplay } from '@/lib/contact-display';
import { useClinicMode } from '@/contexts/ClinicMode'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { format, isSameDay } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  Bot, Check, ClipboardList, ChevronDown, Clock3, Download, Image as ImageIcon, Inbox, Loader2, MessageCircle, Mic, Pause,
  Maximize2, Paperclip, Pencil, Phone, Plus, RefreshCcw, Search, Send, Smile,
  Settings2, StickyNote, Tag, Trash2, User, X, Play,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { aiAgentsApi, campaignsApi, conversationsApi, leadsApi, whatsappTemplatesApi } from '@/lib/api';
import { validateMediaUpload } from '@/lib/media-upload';
import type { WhatsAppTemplate } from '@/components/whatsapp/TemplateCatalog';
import { ChatTemplatePreview } from '@/components/whatsapp/ChatTemplatePreview';
import { getChatTemplatePreview, getChatTemplateTokens } from '@/lib/chat-template-preview';
import { Link, useSearchParams } from 'react-router-dom';

type Message = {
  id: number;
  sender: 'bot' | 'cliente' | 'profissional';
  content: string;
  origin?: string | null;
  rawJson?: {
    mediaUrl?: string;
    mediaType?: 'image' | 'video' | 'audio' | 'document';
    mediaState?: 'pending' | 'ready' | 'failed';
    providerMediaType?: string;
    isSticker?: boolean;
  } | null;
  createdAt: string;
  deliveryStatus?: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | null;
  errorMessage?: string | null;
};

type Conversation = {
  id: number;
  phone?: string | null;
  agentId?: number | null;
  botSession?: { paused: boolean; reason?: string | null; responseCount: number } | null;
  channel?: string | null;
  startedAt: string;
  updatedAt: string;
  lead?: { id: number; name: string; phone?: string | null; avatar?: string | null; convertedAt?: string | null; convertedToClientId?: number | null } | null;
  client?: { id: number; name: string; phone?: string | null; avatar?: string | null } | null;
  agent?: { id: number; name: string } | null;
  whatsappProvider?: string | null;
  status?: ConversationStatus;
  unreadCount?: number;
  lastMessageAt?: string | null;
  lastInboundAt?: string | null;
  assignedProfessional?: TeamMember | null;
  assignedUser?: TeamMember | null;
  labels?: ConversationLabel[];
  serviceWindow?: { isOfficial: boolean; isOpen: boolean; expiresAt?: string | null; remainingSeconds?: number | null };
  mensagens: Message[];
};

type AiAgent = { id: number; name: string; isActive: boolean };
type ConversationStatus = 'OPEN' | 'PENDING' | 'RESOLVED';
type ConversationLabel = { id: number; name: string; color: string };
type TeamMember = { id: number; name: string; email?: string | null };
type ConversationNote = {
  id: number;
  content: string;
  createdAt: string;
  authorProfessional?: TeamMember | null;
  authorUser?: TeamMember | null;
};
type ConversationWorkspace = {
  labels: ConversationLabel[];
  professionals: TeamMember[];
  users: TeamMember[];
  canManageConversations?: boolean;
};
type PendingMedia = { file: File; previewUrl: string; type: 'image' | 'video' | 'audio' };
type PreviewMedia = { url: string; alt: string; type: 'image' | 'video' };

const EMOJIS = ['😀', '😊', '😂', '😍', '🙏', '👍', '👏', '🎉', '❤️', '✅', '📅', '🦷', '💬', '✨', '🚀', '😉'];
const VOICE_WAVEFORM = [10, 16, 25, 37, 22, 48, 34, 57, 42, 29, 51, 64, 38, 24, 46, 33, 55, 68, 42, 30, 49, 37, 61, 45, 27, 40, 58, 35, 23, 47, 31, 52, 39, 21, 34, 18];

const CONVERSATION_FILTER_LABELS: Record<string, string> = {
  all: 'Todas as conversas',
  unread: 'Não lidas',
  in_progress: 'Em andamento',
  converted: 'Convertidas',
};

const STATUS_FILTER_LABELS: Record<string, string> = {
  all: 'Todos os status',
  OPEN: 'Abertas',
  PENDING: 'Pendentes',
  RESOLVED: 'Resolvidas',
};

function contactName(conversation: Conversation) {
  return contactDisplay(conversation.client?.name, contactPhone(conversation), conversation.lead?.name);
}

function contactPhone(conversation: Conversation) {
  return conversation.phone || conversation.client?.phone || conversation.lead?.phone || '';
}

function contactAvatar(conversation: Conversation) {
  return conversation.client?.avatar || conversation.lead?.avatar || null;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'WA';
}

function isConverted(conversation: Conversation) {
  return Boolean(conversation.lead?.convertedAt || conversation.lead?.convertedToClientId || conversation.client);
}

function messageDate(message: Message) {
  return new Date(message.createdAt);
}

function mediaFileName(url: string) {
  try {
    const pathname = new URL(url, window.location.origin).pathname;
    return decodeURIComponent(pathname.split('/').filter(Boolean).pop() || 'midia-whatsapp');
  } catch {
    return 'midia-whatsapp';
  }
}

function downloadMedia(url: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = mediaFileName(url);
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function formatVoiceTime(seconds: number) {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(safeSeconds / 60)}:${String(safeSeconds % 60).padStart(2, '0')}`;
}

function VoiceMessagePlayer({
  url,
  incoming,
  avatarUrl,
  avatarName,
}: {
  url: string;
  incoming: boolean;
  avatarUrl?: string | null;
  avatarName: string;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;
  const completedBars = Math.round(progress * VOICE_WAVEFORM.length);
  const lightText = incoming ? 'text-slate-500' : 'text-slate-300';

  useEffect(() => () => { audioRef.current?.pause(); }, []);

  const togglePlayback = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
      } catch {
        setIsPlaying(false);
      }
      return;
    }
    audio.pause();
  };

  const seek = (value: string) => {
    const audio = audioRef.current;
    const nextTime = Number(value);
    if (!audio || !Number.isFinite(nextTime)) return;
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  return (
    <div className="flex w-[min(340px,calc(100vw-9rem))] items-center gap-2 p-2 sm:w-[340px]">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => { setIsPlaying(false); setCurrentTime(0); }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={`h-9 w-9 flex-shrink-0 rounded-full ${incoming ? 'text-slate-800 hover:bg-slate-100 hover:text-slate-950' : 'text-white hover:bg-white/10 hover:text-white'}`}
        onClick={() => void togglePlayback()}
        aria-label={isPlaying ? 'Pausar audio' : 'Reproduzir audio'}
        title={isPlaying ? 'Pausar audio' : 'Reproduzir audio'}
      >
        {isPlaying ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
      </Button>
      <div className="min-w-0 flex-1">
        <div className="relative flex h-8 items-center gap-px">
          {VOICE_WAVEFORM.map((height, index) => (
            <span
              key={`${height}-${index}`}
              className={`flex-1 rounded-full transition-colors ${index < completedBars ? (incoming ? 'bg-orange-500' : 'bg-sky-400') : (incoming ? 'bg-slate-300' : 'bg-white/30')}`}
              style={{ height: `${height}%` }}
            />
          ))}
          <input
            type="range"
            min="0"
            max={duration || 0}
            step="0.1"
            value={Math.min(currentTime, duration || 0)}
            onChange={(event) => seek(event.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label="Avancar audio"
          />
        </div>
        <div className={`mt-1 flex items-center justify-between text-[10px] font-semibold ${lightText}`}>
          <span>{formatVoiceTime(currentTime || duration)}</span>
          <span>{isPlaying ? 'Reproduzindo' : 'Audio'}</span>
        </div>
      </div>
      <div className="relative h-10 w-10 flex-shrink-0 overflow-visible rounded-full">
        <div className={`flex h-10 w-10 items-center justify-center overflow-hidden rounded-full border ${incoming ? 'border-slate-200 bg-slate-100 text-slate-600' : 'border-white/20 bg-slate-700 text-white'}`}>
          {avatarUrl ? <img src={avatarUrl} alt={avatarName} className="h-full w-full object-cover" /> : <span className="text-xs font-black">{initials(avatarName).slice(0, 1)}</span>}
        </div>
        <span className="absolute -bottom-0.5 -left-0.5 flex h-4 w-4 items-center justify-center rounded-full border-2 border-white bg-sky-500 text-white"><Mic className="h-2.5 w-2.5" /></span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={`h-7 w-7 flex-shrink-0 ${incoming ? 'text-slate-400 hover:text-slate-700' : 'text-white/55 hover:bg-white/10 hover:text-white'}`}
        onClick={() => downloadMedia(url)}
        aria-label="Baixar audio"
        title="Baixar audio"
      >
        <Download className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

function AudioDraftPlayer({ url }: { url: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [waveform, setWaveform] = useState<number[]>(() => Array.from({ length: 64 }, (_, index) => Math.max(0.12, VOICE_WAVEFORM[index % VOICE_WAVEFORM.length] / 75)));
  const progress = duration > 0 ? Math.min(currentTime / duration, 1) : 0;
  const completedBars = Math.round(progress * waveform.length);

  useEffect(() => () => { audioRef.current?.pause(); }, []);

  useEffect(() => {
    let cancelled = false;
    let audioContext: AudioContext | null = null;
    void fetch(url)
      .then((response) => response.arrayBuffer())
      .then(async (buffer) => {
        const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioContextClass || cancelled) return;
        audioContext = new AudioContextClass();
        const decoded = await audioContext.decodeAudioData(buffer.slice(0));
        if (cancelled) return;
        const channel = decoded.getChannelData(0);
        const barCount = 64;
        const bucketSize = Math.max(1, Math.floor(channel.length / barCount));
        const peaks = Array.from({ length: barCount }, (_, index) => {
          const start = index * bucketSize;
          const end = Math.min(channel.length, start + bucketSize);
          const step = Math.max(1, Math.floor((end - start) / 180));
          let sum = 0;
          let count = 0;
          for (let sampleIndex = start; sampleIndex < end; sampleIndex += step) {
            const sample = channel[sampleIndex] || 0;
            sum += sample * sample;
            count += 1;
          }
          return count ? Math.sqrt(sum / count) : 0;
        });
        const strongest = Math.max(...peaks, 0.01);
        setWaveform(peaks.map((peak) => Math.max(0.12, Math.min(1, Math.pow(peak / strongest, 0.55)))));
        setDuration(decoded.duration || 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (audioContext?.state !== 'closed') void audioContext?.close();
    };
  }, [url]);

  const togglePlayback = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try { await audio.play(); } catch { setIsPlaying(false); }
    } else {
      audio.pause();
    }
  };

  return (
    <div className="flex min-w-0 flex-1 items-center gap-4">
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => { setIsPlaying(false); setCurrentTime(0); }}
      />
      <button
        type="button"
        onClick={() => void togglePlayback()}
        className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm transition-all hover:bg-emerald-700 active:scale-95"
        aria-label={isPlaying ? 'Pausar prévia do áudio' : 'Reproduzir prévia do áudio'}
      >
        {isPlaying ? <Pause className="h-[18px] w-[18px] fill-current" /> : <Play className="ml-0.5 h-[18px] w-[18px] fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="relative flex h-9 items-center gap-0.5 overflow-hidden">
          {waveform.map((height, index) => (
            <span
              key={index}
              className={`min-w-[2px] max-w-[4px] flex-1 basis-0 rounded-full transition-colors ${index < completedBars ? 'bg-emerald-600' : 'bg-emerald-900/20'}`}
              style={{ height: `${Math.max(4, Math.round(height * 30))}px` }}
            />
          ))}
          <input
            type="range"
            min="0"
            max={duration || 0}
            step="0.1"
            value={Math.min(currentTime, duration || 0)}
            onChange={(event) => {
              const nextTime = Number(event.target.value);
              if (!audioRef.current || !Number.isFinite(nextTime)) return;
              audioRef.current.currentTime = nextTime;
              setCurrentTime(nextTime);
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            aria-label="Avançar prévia do áudio"
          />
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-semibold tabular-nums text-slate-500">
          <Mic className="h-2.5 w-2.5 text-emerald-600" />
          <span>{isPlaying ? formatVoiceTime(currentTime) : formatVoiceTime(duration)}</span>
        </div>
      </div>
    </div>
  );
}

const Conversations = () => {
  const { toast } = useToast();
  const { individual } = useClinicMode()
  const { professional, hasModuleAccess } = useAuth();
  const [searchParams] = useSearchParams();
  const requestedConversationId = Number(searchParams.get('conversationId')) || undefined;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [filter, setFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [labelFilter, setLabelFilter] = useState('all');
  const [conversationPage, setConversationPage] = useState(1);
  const [conversationTotal, setConversationTotal] = useState(0);
  const conversationPageSize = 100;
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState('');
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showEmojis, setShowEmojis] = useState(false);
  const [pendingMedia, setPendingMedia] = useState<PendingMedia | null>(null);
  const [previewMedia, setPreviewMedia] = useState<PreviewMedia | null>(null);
  const [agents, setAgents] = useState<AiAgent[]>([]);
  const [assigningAgent, setAssigningAgent] = useState(false);
  const [showTemplateDialog, setShowTemplateDialog] = useState(false);
  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateParameters, setTemplateParameters] = useState<string[]>([]);
  const [sendingTemplate, setSendingTemplate] = useState(false);
  const [, setClock] = useState(Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<ConversationWorkspace>({ labels: [], professionals: [], users: [] });
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [leadEdit, setLeadEdit] = useState<{ id: number; name: string; phone: string } | null>(null);
  const [savingLead, setSavingLead] = useState(false);
  const [labelManagementOpen, setLabelManagementOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const [notesLoading, setNotesLoading] = useState(false);
  const [newNote, setNewNote] = useState('');
  const [savingDetails, setSavingDetails] = useState(false);
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#f97316');
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingLevels, setRecordingLevels] = useState<number[]>([]);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  const messagesContentRef = useRef<HTMLDivElement>(null);
  const followLatestMessage = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const conversationsRequestVersion = useRef(0);
  const hasLoadedConversations = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingWaveFrameRef = useRef<number | null>(null);
  const recordingAudioContextRef = useRef<AudioContext | null>(null);
  const cancelRecordingRef = useRef(false);

  const loadConversations = useCallback(async (silent = false) => {
    const requestVersion = ++conversationsRequestVersion.current;
    if (silent) setRefreshing(true); else setLoading(true);
    try {
      const response = await conversationsApi.list({
        status: statusFilter === 'all' ? undefined : statusFilter,
        labelId: labelFilter === 'all' ? undefined : Number(labelFilter),
        conversion: filter === 'in_progress' || filter === 'converted' ? filter : undefined,
        unreadOnly: filter === 'unread' ? true : undefined,
        search: debouncedSearchTerm,
        page: conversationPage,
        pageSize: conversationPageSize,
        summary: true,
      });
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel carregar as conversas.');
      if (requestVersion !== conversationsRequestVersion.current) return;
      let items = (response.data || []).map((conversation: Conversation) => ({
        ...conversation,
        mensagens: [...(conversation.mensagens || [])].sort((a, b) => messageDate(a).getTime() - messageDate(b).getTime()),
      }));
      const detailId = selectedId && items.some(item => item.id === selectedId) ? selectedId : requestedConversationId;
      if (detailId) {
        const requestedResponse = await conversationsApi.getById(detailId);
        if (requestVersion !== conversationsRequestVersion.current) return;
        if (requestedResponse.success && requestedResponse.data) {
          const requested = requestedResponse.data as Conversation;
          const detail = {
            ...requested,
            mensagens: [...(requested.mensagens || [])].sort((a, b) => messageDate(a).getTime() - messageDate(b).getTime()),
          };
          items = items.some(item => item.id === detail.id) ? items.map(item => item.id === detail.id ? detail : item) : [detail, ...items];
        }
      }
      items.sort((a, b) => {
        const aLast = a.lastMessageAt || a.mensagens.at(-1)?.createdAt || a.updatedAt || a.startedAt;
        const bLast = b.lastMessageAt || b.mensagens.at(-1)?.createdAt || b.updatedAt || b.startedAt;
        return new Date(bLast).getTime() - new Date(aLast).getTime() || b.id - a.id;
      });
      setConversations(items);
      setConversationTotal(response.pagination?.total ?? items.length);
      setSelectedId((current) => current && items.some((item) => item.id === current)
        ? current
        : requestedConversationId && items.some((item) => item.id === requestedConversationId)
          ? requestedConversationId
          : null);
      setLoadError(null);
    } catch (error: any) {
      if (requestVersion !== conversationsRequestVersion.current) return;
      setLoadError(error.message || 'Erro ao carregar conversas.');
      if (!silent) toast({ title: 'Erro nas conversas', description: error.message, variant: 'destructive' });
    } finally {
      if (requestVersion === conversationsRequestVersion.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [conversationPage, debouncedSearchTerm, filter, labelFilter, requestedConversationId, selectedId, statusFilter, toast]);

  useEffect(() => {
    setConversationPage(1);
  }, [debouncedSearchTerm, filter, labelFilter, statusFilter]);

  const loadWorkspace = async () => {
    const response = await conversationsApi.workspace();
    if (response.success && response.data) setWorkspace(response.data);
  };

  useEffect(() => {
    void aiAgentsApi.list().then((response) => {
      if (response.success) setAgents((response.data || []).filter((agent: AiAgent) => agent.isActive));
    });
    void whatsappTemplatesApi.list('APPROVED').then((response) => {
      if (response.success) setTemplates(response.data || []);
    });
    void loadWorkspace();
    const clockTimer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => {
      window.clearInterval(clockTimer);
      if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
      if (recordingWaveFrameRef.current) window.cancelAnimationFrame(recordingWaveFrameRef.current);
      if (recordingAudioContextRef.current?.state !== 'closed') void recordingAudioContextRef.current?.close();
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearchTerm(searchTerm), 250);
    return () => window.clearTimeout(timeout);
  }, [searchTerm]);

  useEffect(() => {
    void loadConversations(hasLoadedConversations.current);
    hasLoadedConversations.current = true;
    const refreshVisible = () => {
      if (!document.hidden) void loadConversations(true);
    };
    const refreshTimer = window.setInterval(refreshVisible, 10000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(refreshTimer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [loadConversations]);

  const selected = conversations.find((conversation) => conversation.id === selectedId) || null;

  async function saveLeadName() {
    const name = leadEdit?.name.trim();
    if (!leadEdit || !name || savingLead) return;
    const leadId = leadEdit.id;
    setSavingLead(true);
    try {
      const response = await leadsApi.update(leadId, { name });
      if (!response.success) throw new Error(response.error?.message || 'Não foi possível editar o lead.');
      setConversations((current) => current.map((conversation) => conversation.lead?.id === leadId
        ? { ...conversation, lead: { ...conversation.lead, name: response.data?.name ?? name } }
        : conversation));
      setLeadEdit(null);
      toast({ title: 'Nome do lead atualizado' });
      void loadConversations(true);
    } catch (error) {
      toast({ title: 'Erro ao editar lead', description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setSavingLead(false);
    }
  }

  const openConversationId = selected?.id;
  const latestMessageId = selected?.mensagens.at(-1)?.id;

  useLayoutEffect(() => {
    const viewport = messagesViewportRef.current;
    const content = messagesContentRef.current;
    if (!viewport || !content) return;

    followLatestMessage.current = true;
    viewport.scrollTop = viewport.scrollHeight;

    const observer = new ResizeObserver(() => {
      if (followLatestMessage.current) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [openConversationId]);

  useLayoutEffect(() => {
    const viewport = messagesViewportRef.current;
    if (viewport && followLatestMessage.current) viewport.scrollTop = viewport.scrollHeight;
  }, [latestMessageId]);

  useEffect(() => {
    if (!selectedId || !selected?.unreadCount) return;
    void conversationsApi.markRead(selectedId).then((response) => {
      if (response.success) setConversations((current) => current.map((item) => item.id === selectedId ? { ...item, unreadCount: 0 } : item));
    });
  }, [selectedId, selected?.unreadCount]);

  useEffect(() => {
    if (!notesOpen || !selectedId) return;
    let cancelled = false;
    setNotesLoading(true);
    void conversationsApi.listNotes(selectedId).then((response) => {
      if (!cancelled && response.success) setNotes(response.data || []);
    }).finally(() => {
      if (!cancelled) setNotesLoading(false);
    });
    return () => { cancelled = true; };
  }, [notesOpen, selectedId]);

  useEffect(() => {
    setNotes([]);
    setNewNote('');
  }, [selectedId]);

  const filtered = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    const phoneQuery = query.replace(/\D/g, '');
    return conversations.filter((conversation) => {
      const converted = isConverted(conversation);
      const matchesFilter = filter === 'all'
        || (filter === 'unread' ? Boolean(conversation.unreadCount) : filter === 'converted' ? converted : !converted);
      const matchesSearch = !query
        || contactName(conversation).toLowerCase().includes(query)
        || contactPhone(conversation).includes(query)
        || (phoneQuery.length >= 3 && contactPhone(conversation).replace(/\D/g, '').includes(phoneQuery));
      const matchesStatus = statusFilter === 'all' || conversation.status === statusFilter;
      const matchesLabel = labelFilter === 'all' || Boolean(conversation.labels?.some((label) => String(label.id) === labelFilter));
      return matchesFilter && matchesSearch && matchesStatus && matchesLabel;
    });
  }, [conversations, filter, labelFilter, searchTerm, statusFilter]);

  const convertedCount = conversations.filter(isConverted).length;
  const activeCount = conversations.length - convertedCount;
  const conversionRate = conversations.length ? Math.round((convertedCount / conversations.length) * 100) : 0;
  const conversationTotalPages = Math.max(1, Math.ceil(conversationTotal / conversationPageSize));

  const formatRelativeTime = (value: string) => {
    const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000));
    if (minutes < 1) return 'agora';
    if (minutes < 60) return `${minutes}m`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
    return format(new Date(value), 'dd/MM', { locale: ptBR });
  };

  const getWindowRemaining = (conversation: Conversation | null) => {
    if (!conversation?.serviceWindow?.isOfficial) return null;
    if (!conversation.serviceWindow.expiresAt) return 0;
    return Math.max(0, Math.floor((new Date(conversation.serviceWindow.expiresAt).getTime() - Date.now()) / 1000));
  };

  const formatWindowRemaining = (seconds: number) => {
    if (seconds <= 0) return 'Janela encerrada';
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}min restantes`;
  };

  const clearPendingMedia = () => {
    if (pendingMedia) URL.revokeObjectURL(pendingMedia.previewUrl);
    setPendingMedia(null);
  };

  const selectMedia = (file?: File) => {
    if (!file) return;
    const validation = validateMediaUpload(file);
    if (!validation.type) {
      toast({ title: 'Arquivo nao suportado', description: validation.error, variant: 'destructive' });
      return;
    }
    clearPendingMedia();
    setPendingMedia({ file, type: validation.type, previewUrl: URL.createObjectURL(file) });
  };

  const finishRecording = (cancel = false) => {
    cancelRecordingRef.current = cancel;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  };

  const stopLiveWaveform = () => {
    if (recordingWaveFrameRef.current) window.cancelAnimationFrame(recordingWaveFrameRef.current);
    recordingWaveFrameRef.current = null;
    const audioContext = recordingAudioContextRef.current;
    recordingAudioContextRef.current = null;
    if (audioContext?.state !== 'closed') void audioContext?.close();
    setRecordingLevels([]);
  };

  const startLiveWaveform = (stream: MediaStream) => {
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;

    try {
      const audioContext = new AudioContextClass();
      const analyser = audioContext.createAnalyser();
      const source = audioContext.createMediaStreamSource(stream);
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      const samples = new Uint8Array(analyser.fftSize);
      source.connect(analyser);
      recordingAudioContextRef.current = audioContext;
      setRecordingLevels([]);
      let lastSampleAt = 0;

      const readLevel = (timestamp: number) => {
        if (timestamp - lastSampleAt >= 65) {
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (const sample of samples) {
            const normalized = (sample - 128) / 128;
            sum += normalized * normalized;
          }
          const rms = Math.sqrt(sum / samples.length);
          const level = Math.min(1, Math.max(0.06, rms * 7));
          setRecordingLevels((current) => current.length < 120 ? [...current, level] : [...current.slice(1), level]);
          lastSampleAt = timestamp;
        }
        recordingWaveFrameRef.current = window.requestAnimationFrame(readLevel);
      };

      recordingWaveFrameRef.current = window.requestAnimationFrame(readLevel);
    } catch {
      setRecordingLevels([]);
    }
  };

  const startRecording = async () => {
    if (isRecording || sending) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toast({ title: 'Gravacao indisponivel', description: 'Este navegador nao permite gravar audio.', variant: 'destructive' });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType: preferredType, audioBitsPerSecond: 32000 });
      recordingStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      startLiveWaveform(stream);
      audioChunksRef.current = [];
      cancelRecordingRef.current = false;
      recorder.ondataavailable = (event) => { if (event.data.size) audioChunksRef.current.push(event.data); };
      recorder.onstop = () => {
        if (!cancelRecordingRef.current && audioChunksRef.current.length) {
          const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
          selectMedia(new File([blob], `audio-${Date.now()}.webm`, { type: 'audio/webm' }));
        }
        stream.getTracks().forEach((track) => track.stop());
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
        stopLiveWaveform();
        recordingTimerRef.current = null;
        recordingStreamRef.current = null;
        mediaRecorderRef.current = null;
        audioChunksRef.current = [];
        setIsRecording(false);
        setRecordingSeconds(0);
      };
      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => setRecordingSeconds((value) => value + 1), 1000);
    } catch (error) {
      toast({ title: 'Microfone nao liberado', description: 'Autorize o uso do microfone para gravar uma mensagem.', variant: 'destructive' });
    }
  };

  const formatRecordingTime = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

  const updateConversationStatus = async (status: ConversationStatus) => {
    if (!selected || savingDetails) return;
    setSavingDetails(true);
    try {
      const response = await conversationsApi.setStatus(selected.id, status);
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel alterar o status.');
      setConversations((current) => current.map((conversation) => (
        conversation.id === selected.id
          ? { ...conversation, ...(response.data || {}), status }
          : conversation
      )));
    } catch (error: any) {
      toast({ title: 'Status nao alterado', description: error.message, variant: 'destructive' });
    } finally {
      setSavingDetails(false);
    }
  };

  const assignConversation = async (value: string) => {
    if (!selected || savingDetails) return;
    const [type, rawId] = value.split(':');
    setSavingDetails(true);
    try {
      const response = await conversationsApi.assign(selected.id, type === 'none' ? { assigneeType: null } : {
        assigneeType: type as 'professional' | 'user',
        assigneeId: Number(rawId),
      });
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel atribuir a conversa.');
      await loadConversations(true);
    } catch (error: any) {
      toast({ title: 'Responsavel nao alterado', description: error.message, variant: 'destructive' });
    } finally {
      setSavingDetails(false);
    }
  };

  const toggleConversationLabel = async (label: ConversationLabel) => {
    if (!selected || savingDetails) return;
    const attached = Boolean(selected.labels?.some((item) => item.id === label.id));
    setSavingDetails(true);
    try {
      const response = attached
        ? await conversationsApi.removeLabel(selected.id, label.id)
        : await conversationsApi.addLabel(selected.id, label.id);
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel alterar a etiqueta.');
      await loadConversations(true);
    } catch (error: any) {
      toast({ title: 'Etiqueta nao alterada', description: error.message, variant: 'destructive' });
    } finally {
      setSavingDetails(false);
    }
  };

  const createConversationLabel = async () => {
    if (!newLabelName.trim() || savingDetails) return;
    setSavingDetails(true);
    try {
      const response = await conversationsApi.createLabel({ name: newLabelName.trim(), color: newLabelColor });
      if (!response.success || !response.data) throw new Error(response.error?.message || 'Nao foi possivel criar a etiqueta.');
      setWorkspace((current) => ({ ...current, labels: [...current.labels, response.data] }));
      setNewLabelName('');
      setLabelManagementOpen(true);
      toast({ title: 'Etiqueta criada', description: 'Agora selecione a etiqueta para aplicá-la a esta conversa.' });
    } catch (error: any) {
      toast({ title: 'Etiqueta nao criada', description: error.message, variant: 'destructive' });
    } finally {
      setSavingDetails(false);
    }
  };

  const addConversationNote = async () => {
    if (!selected || !newNote.trim() || savingDetails) return;
    setSavingDetails(true);
    try {
      const response = await conversationsApi.addNote(selected.id, newNote.trim());
      if (!response.success || !response.data) throw new Error(response.error?.message || 'Nao foi possivel salvar a nota.');
      setNotes((current) => [response.data, ...current]);
      setNewNote('');
    } catch (error: any) {
      toast({ title: 'Nota nao salva', description: error.message, variant: 'destructive' });
    } finally {
      setSavingDetails(false);
    }
  };

  const sendMessage = async () => {
    const content = newMessage.trim();
    if (!selected || (!content && !pendingMedia) || sending) return;
    const remaining = getWindowRemaining(selected);
    if (remaining !== null && remaining <= 0) {
      toast({ title: 'Janela de 24 horas encerrada', description: 'Na API oficial, use um template aprovado para retomar esta conversa.', variant: 'destructive' });
      return;
    }

    setSending(true);
    try {
      let media: { url: string; type: 'image' | 'video' | 'audio' } | undefined;
      if (pendingMedia) {
        setUploading(true);
        const upload = await campaignsApi.uploadMedia(pendingMedia.file);
        if (!upload.success || !upload.data?.url) throw new Error(upload.error?.message || 'Nao foi possivel enviar o arquivo.');
        media = { url: upload.data.url, type: pendingMedia.type };
      }
      const response = await conversationsApi.sendMessage(selected.id, content, media);
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel enviar a mensagem.');
      setNewMessage('');
      clearPendingMedia();
      await loadConversations(true);
    } catch (error: any) {
      toast({ title: 'Mensagem nao enviada', description: error.message, variant: 'destructive' });
    } finally {
      setSending(false);
      setUploading(false);
    }
  };

  const assignAgent = async (value: string) => {
    if (!selected || assigningAgent) return;
    if (value === 'new') {
      window.location.assign('/configuracoes?tab=atendimento');
      return;
    }
    setAssigningAgent(true);
    try {
      const response = await conversationsApi.update(selected.id, { agentId: value === 'manual' ? null : Number(value) });
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel alterar o atendimento.');
      await loadConversations(true);
      toast({ title: value === 'manual' ? 'Atendimento manual ativado' : 'Agente vinculado a conversa' });
    } catch (error: any) {
      toast({ title: 'Erro ao atribuir agente', description: error.message, variant: 'destructive' });
    } finally {
      setAssigningAgent(false);
    }
  };

  const windowRemaining = getWindowRemaining(selected);
  const officialWindowClosed = windowRemaining !== null && windowRemaining <= 0;

  const selectedTemplate = templates.find((template) => String(template.id) === selectedTemplateId);
  const templateTokens = useMemo(() => getChatTemplateTokens(selectedTemplate), [selectedTemplate]);
  const templateParameterCount = templateTokens.length;
  const templatePreview = selectedTemplate && selected ? getChatTemplatePreview(selectedTemplate, templateParameters, {
    name: contactName(selected), phone: contactPhone(selected),
  }) : null;

  useEffect(() => {
    setTemplateParameters(Array.from({ length: templateParameterCount }, () => ''));
  }, [selectedTemplateId, selectedId, templateParameterCount]);

  const sendTemplate = async () => {
    if (!selected || !selectedTemplate || sendingTemplate) return;
    if (templatePreview?.incomplete || templateParameters.length !== templateParameterCount) {
      toast({ title: 'Preencha as variaveis', description: 'Todas as variaveis do template precisam de um valor.', variant: 'destructive' });
      return;
    }
    setSendingTemplate(true);
    try {
      const response = await conversationsApi.sendTemplate(selected.id, {
        templateId: selectedTemplate.id,
        parameterValues: templateParameters,
      });
      if (!response.success) throw new Error(response.error?.message || 'Nao foi possivel enviar o template.');
      setShowTemplateDialog(false);
      await loadConversations(true);
      toast({ title: 'Template enviado', description: 'A conversa foi reaberta pela API Oficial.' });
    } catch (error: any) {
      toast({ title: 'Template nao enviado', description: error.message, variant: 'destructive' });
    } finally {
      setSendingTemplate(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <header className="flex flex-shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
        <div>
          <PageTitle compact>Conversas</PageTitle>
          {loadError && <p className="mt-1 text-xs font-semibold text-red-600">{loadError}</p>}
        </div>
        <div className="hidden items-center gap-8 md:flex">
          {[{ label: 'Ativas', value: activeCount }, { label: 'Convertidas', value: convertedCount }, { label: 'Conversao', value: `${conversionRate}%` }].map((stat) => (
            <div key={stat.label} className="text-center"><p className="text-xl font-extrabold leading-none text-slate-950">{stat.value}</p><p className="mt-1 text-[10px] font-bold uppercase text-slate-400">{stat.label}</p></div>
          ))}
        </div>
        <Button variant="outline" size="sm" onClick={() => loadConversations(true)} disabled={refreshing}><RefreshCcw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />Atualizar</Button>
      </header>

      <main className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-80 flex-shrink-0 flex-col border-r border-slate-200 bg-white">
          <div className="space-y-2 border-b border-slate-200 bg-slate-50 p-3">
            <div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><Input placeholder="Buscar por nome ou telefone" value={searchTerm} onChange={(event) => setSearchTerm(event.target.value)} className="h-9 bg-white pl-9" /></div>
            <Select value={filter} onValueChange={setFilter}>
              <SelectTrigger className="h-9 bg-white text-xs font-semibold">
                <span className="truncate">{CONVERSATION_FILTER_LABELS[filter] || 'Todas as conversas'}</span>
              </SelectTrigger>
              <SelectContent><SelectItem value="all">Todas as conversas</SelectItem><SelectItem value="unread">Não lidas</SelectItem><SelectItem value="in_progress">Em andamento</SelectItem><SelectItem value="converted">Convertidas</SelectItem></SelectContent></Select>
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.25rem] gap-2">
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="h-9 min-w-0 bg-white text-xs">
                  <span className="truncate">{STATUS_FILTER_LABELS[statusFilter] || 'Status'}</span>
                </SelectTrigger>
                <SelectContent><SelectItem value="all">Todos os status</SelectItem><SelectItem value="OPEN">Abertas</SelectItem><SelectItem value="PENDING">Pendentes</SelectItem><SelectItem value="RESOLVED">Resolvidas</SelectItem></SelectContent>
              </Select>
              <Select value={labelFilter} onValueChange={setLabelFilter}>
                <SelectTrigger className="h-9 min-w-0 bg-white text-xs">
                  <span className="truncate">{labelFilter === 'all' ? 'Todas etiquetas' : workspace.labels.find(label => String(label.id) === labelFilter)?.name || 'Etiqueta'}</span>
                </SelectTrigger>
                <SelectContent><SelectItem value="all">Todas etiquetas</SelectItem>{workspace.labels.map((label) => <SelectItem key={label.id} value={String(label.id)}>{label.name}</SelectItem>)}</SelectContent>
              </Select>
              <Button type="button" variant={labelManagementOpen ? 'secondary' : 'outline'} size="icon" className="h-9 w-9" onClick={() => setLabelManagementOpen(true)} aria-label="Gerenciar etiquetas" title="Gerenciar etiquetas">
                <Settings2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <div className="border-b border-slate-100 px-4 py-2 text-[10px] font-bold uppercase text-slate-400">{filtered.length} conversa{filtered.length === 1 ? '' : 's'}</div>
          <div className="flex-1 overflow-y-auto">
            {loading ? <div className="flex h-40 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-slate-400" /></div> : filtered.length === 0 ? (
              <div className="px-6 py-16 text-center"><Inbox className="mx-auto h-10 w-10 text-slate-300" /><p className="mt-3 text-sm font-bold text-slate-600">Nenhuma conversa real ainda</p><p className="mt-1 text-xs leading-relaxed text-slate-400">Quando uma mensagem chegar pelo webhook, ela aparecera aqui.</p></div>
            ) : filtered.map((conversation) => {
              const name = contactName(conversation);
              const phone = contactPhone(conversation);
              const lastMessage = conversation.mensagens.at(-1);
              const active = selectedId === conversation.id;
              const serviceWindowOpen = conversation.serviceWindow?.isOpen !== false;
              const statusLabel = conversation.status === 'RESOLVED' ? 'Resolvida' : conversation.status === 'PENDING' ? 'Pendente' : 'Aberta';
              const statusClass = conversation.status === 'RESOLVED' ? 'text-slate-500' : conversation.status === 'PENDING' ? 'text-amber-600' : 'text-sky-600';
              return (
                <button type="button" key={conversation.id} onClick={() => setSelectedId(conversation.id)} className={`w-full border-b border-slate-100 px-4 py-3 text-left transition-colors ${active ? 'bg-slate-100' : 'hover:bg-slate-50'}`}>
                  <div className="flex gap-3">
                    <div className={`flex h-11 w-11 flex-shrink-0 items-center justify-center overflow-hidden rounded-full text-xs font-black ${active ? 'bg-slate-950 text-white' : 'bg-slate-200 text-slate-700'}`}>
                      {contactAvatar(conversation) ? <img src={contactAvatar(conversation)!} alt="" className="h-full w-full object-cover" /> : initials(name)}
                    </div>
                    <div className="min-w-0 flex-1"><div className="flex items-center justify-between gap-2"><p className="truncate text-sm font-bold text-slate-900">{name}</p><div className="flex items-center gap-1.5"><span className="flex-shrink-0 text-[10px] text-slate-400">{formatRelativeTime(lastMessage?.createdAt || conversation.updatedAt || conversation.startedAt)}</span>{Boolean(conversation.unreadCount) && <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-black text-white">{conversation.unreadCount}</span>}</div></div>
                    {phone && phone !== name && <p className="truncate text-[11px] tabular-nums text-slate-600">{phone}</p>}
                    <p className="mt-0.5 truncate text-xs text-slate-500">{lastMessage?.content || 'Conversa iniciada'}</p><div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-bold"><span className={`h-1.5 w-1.5 rounded-full ${conversation.status === 'RESOLVED' ? 'bg-slate-400' : conversation.status === 'PENDING' ? 'bg-amber-500' : 'bg-sky-500'}`} /><span className={statusClass}>{statusLabel}</span><span className={serviceWindowOpen ? 'text-emerald-600' : 'text-amber-600'}>{serviceWindowOpen ? 'Janela aberta' : 'Janela fechada'}</span>{conversation.labels?.slice(0, 2).map((label) => <span key={label.id} className="rounded-full border px-1.5 py-0.5 font-semibold text-slate-600" style={{ borderColor: label.color, backgroundColor: `${label.color}18` }}>{label.name}</span>)}</div></div>
                  </div>
                </button>
              );
            })}
          </div>
          {conversationTotalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2">
              <span className="text-[10px] font-semibold text-slate-400">Página {conversationPage} de {conversationTotalPages}</span>
              <div className="flex gap-1">
                <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={conversationPage <= 1 || loading} onClick={() => setConversationPage((page) => page - 1)}>Anterior</Button>
                <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" disabled={conversationPage >= conversationTotalPages || loading} onClick={() => setConversationPage((page) => page + 1)}>Próxima</Button>
              </div>
            </div>
          )}
        </aside>

        {selected ? (
          <section className="flex min-w-0 flex-1 flex-col bg-slate-50">
            <div className="flex flex-shrink-0 flex-col gap-4 border-b border-slate-200 bg-white px-6 py-4 xl:flex-row xl:items-center xl:justify-between xl:gap-6">
              <div className="flex min-w-0 items-center gap-4">
                <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-950 text-sm font-black text-white shadow-sm ring-2 ring-slate-100 ring-offset-2">
                  {contactAvatar(selected) ? <img src={contactAvatar(selected)!} alt="" className="h-full w-full object-cover" /> : initials(contactName(selected))}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <p className="truncate text-base font-extrabold leading-tight text-slate-950">{contactName(selected)}</p>
                    {selected.lead && !selected.client && hasModuleAccess('funnel') && (
                      <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-slate-500"
                        aria-label="Editar nome do lead" title="Editar nome do lead"
                        onClick={() => {
                          const lead = selected.lead!;
                          setLeadEdit({ id: lead.id, name: lead.name, phone: contactPhone(selected) });
                        }}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <p className="mr-0.5 flex items-center gap-1.5 text-xs font-semibold text-slate-500"><Phone className="h-3.5 w-3.5 text-slate-400" />{contactPhone(selected)}</p>
                    {selected.labels?.map((label) => (
                      <button key={label.id} type="button" onClick={() => setDetailsOpen(true)} className="rounded-full border px-2 py-0.5 text-[10px] font-bold text-slate-700 transition-opacity hover:opacity-75" style={{ borderColor: label.color, backgroundColor: `${label.color}18` }} title="Gerenciar etiquetas">{label.name}</button>
                    ))}
                    <button type="button" onClick={() => setDetailsOpen(true)} className="flex items-center gap-1 rounded-full border border-dashed border-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-400 transition-colors hover:border-orange-200 hover:bg-orange-50 hover:text-orange-600"><Plus className="h-3 w-3" />Etiqueta</button>
                  </div>
                </div>
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-2 xl:flex-nowrap xl:justify-end">
                {selected.serviceWindow?.isOfficial && (
                  <span className={`flex h-9 items-center gap-2 rounded-xl px-3 text-xs font-semibold ${!officialWindowClosed ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}><Clock3 className="h-3.5 w-3.5" />{formatWindowRemaining(windowRemaining || 0)}</span>
                )}
                <div className="w-[120px]">
                  <Select value={selected.status || 'OPEN'} onValueChange={(value) => void updateConversationStatus(value as ConversationStatus)}>
                    <SelectTrigger disabled={savingDetails} className="h-9 w-full rounded-xl border-slate-200 bg-white text-xs font-semibold shadow-none hover:border-slate-300">
                      <SelectValue>{selected.status === 'PENDING' ? 'Pendente' : selected.status === 'RESOLVED' ? 'Resolvida' : 'Aberta'}</SelectValue>
                    </SelectTrigger>
                    <SelectContent><SelectItem value="OPEN">Aberta</SelectItem><SelectItem value="PENDING">Pendente</SelectItem><SelectItem value="RESOLVED">Resolvida</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="w-[190px]">
                  <Select value={selected.agentId ? String(selected.agentId) : 'manual'} onValueChange={assignAgent}>
                    <SelectTrigger disabled={assigningAgent} className="h-9 w-full rounded-xl border-slate-200 bg-white text-xs font-semibold shadow-none hover:border-slate-300">
                      <div className="flex items-center gap-1.5">
                        {selected.agentId ? <Bot className="h-3.5 w-3.5 text-slate-500" /> : <User className="h-3.5 w-3.5 text-slate-500" />}
                        <SelectValue>{selected.agentId ? agents.find(a => String(a.id) === String(selected.agentId))?.name : 'Atendimento manual'}</SelectValue>
                      </div>
                    </SelectTrigger>
                    <SelectContent><SelectItem value="manual">Assumir atendimento humano</SelectItem>{agents.filter(agent => agent.isActive).map((agent) => <SelectItem key={agent.id} value={String(agent.id)}>Retomar {agent.name}</SelectItem>)}<SelectItem value="new"><span className="flex items-center gap-2"><Plus className="h-3.5 w-3.5" />Configurar n8n</span></SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="ml-0.5 flex items-center gap-0.5 border-l border-slate-200 pl-1.5">
                  <Button variant="ghost" size="icon" className="h-9 w-9 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => setDetailsOpen(true)} aria-label="Abrir organizacao da conversa" title="Responsavel e etiquetas"><Tag className="h-4 w-4" /></Button>
                  {hasModuleAccess('tarefas') && (selected.lead || selected.client) && (
                    <Link to="/tarefas" state={{ taskContact: { companyId: professional?.companyId, lead: selected.lead, client: selected.client } }}
                      className="inline-flex size-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label="Criar tarefa para este contato" title="Criar tarefa">
                      <ClipboardList className="size-4" />
                    </Link>
                  )}
                  <Button variant={notesOpen ? 'secondary' : 'ghost'} size="icon" className="h-9 w-9 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700" onClick={() => setNotesOpen((open) => !open)} aria-label={notesOpen ? 'Fechar notas internas' : 'Abrir notas internas'} title={notesOpen ? 'Fechar notas' : 'Notas internas'}><StickyNote className="h-4 w-4" /></Button>
                </div>
              </div>
            </div>

            {selected.botSession?.paused && <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-900">Bot pausado. A equipe está responsável por esta conversa. Para retomar, selecione o bot ativo no menu de atendimento.</div>}
            {notesOpen && (
              <section className="flex-shrink-0 border-b border-slate-200 bg-slate-50 px-5 py-3" aria-labelledby="conversation-notes-title">
                <div className="mx-auto max-w-5xl">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <StickyNote className="h-4 w-4 flex-shrink-0 text-orange-500" />
                      <div className="min-w-0">
                        <h2 id="conversation-notes-title" className="text-sm font-bold text-slate-900">Notas internas</h2>
                        <p className="text-xs text-slate-500">Visiveis apenas para a equipe.</p>
                      </div>
                    </div>
                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => setNotesOpen(false)} aria-label="Fechar notas internas" title="Fechar notas"><ChevronDown className="h-4 w-4 rotate-180" /></Button>
                  </div>
                  <div className="mt-3 flex items-end gap-2">
                    <Textarea value={newNote} onChange={(event) => setNewNote(event.target.value)} placeholder="Adicionar uma nota para a equipe..." rows={2} maxLength={2000} className="min-h-0 resize-none bg-white text-sm" />
                    <Button size="sm" onClick={() => void addConversationNote()} disabled={!newNote.trim() || savingDetails}>
                      {savingDetails && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Salvar
                    </Button>
                  </div>
                  <div className="mt-3 max-h-40 space-y-3 overflow-y-auto border-t border-slate-200 pt-3 pr-1">
                    {notesLoading ? <div className="flex justify-center py-3"><Loader2 className="h-4 w-4 animate-spin text-slate-400" /></div> : notes.length === 0 ? <p className="py-1 text-xs text-slate-500">Nenhuma nota nesta conversa.</p> : notes.map((note) => (
                      <article key={note.id} className="border-l-2 border-orange-300 pl-3">
                        <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{note.content}</p>
                        <p className="mt-1 text-[10px] font-semibold text-slate-400">
                          {note.authorProfessional?.name || note.authorUser?.name || 'Equipe'} · {format(new Date(note.createdAt), "dd/MM 'as' HH:mm", { locale: ptBR })}
                        </p>
                      </article>
                    ))}
                  </div>
                </div>
              </section>
            )}

            <div ref={messagesViewportRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8"
              onScroll={({ currentTarget }) => {
                const { scrollHeight, scrollTop, clientHeight } = currentTarget;
                followLatestMessage.current = scrollHeight - scrollTop - clientHeight <= 48;
              }}>
              <div ref={messagesContentRef} className={selected.mensagens.length === 0 ? 'h-full' : 'flow-root'}>
              {selected.mensagens.length === 0 ? <div className="flex h-full flex-col items-center justify-center text-center"><MessageCircle className="h-12 w-12 text-slate-300" /><p className="mt-3 font-bold text-slate-600">Conversa sem mensagens</p></div> : selected.mensagens.map((message, index) => {
                const incoming = message.sender === 'cliente';
                const previous = selected.mensagens[index - 1];
                const showDate = !previous || !isSameDay(messageDate(previous), messageDate(message));
                return (
                  <div key={message.id}>
                    {showDate && <div className="my-4 flex justify-center"><span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[10px] font-bold text-slate-500">{format(messageDate(message), "dd 'de' MMMM", { locale: ptBR })}</span></div>}
                    <div className={`mb-3 flex ${incoming ? 'justify-start' : 'justify-end'}`}><div className="max-w-[88%] sm:max-w-[72%]"><div className={`overflow-hidden rounded-2xl text-sm leading-relaxed shadow-sm ${message.rawJson?.isSticker ? 'bg-transparent shadow-none' : incoming ? 'rounded-bl-sm border border-slate-200 bg-white text-slate-800' : 'rounded-br-sm bg-slate-950 text-white'}`}>
                      {message.rawJson?.mediaUrl && message.rawJson.mediaType === 'image' && (
                        <button
                          type="button"
                          className={`group relative block cursor-zoom-in overflow-hidden text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2 ${message.rawJson.isSticker ? 'w-auto' : 'w-full'}`}
                          onClick={() => setPreviewMedia({
                            url: message.rawJson!.mediaUrl!,
                            alt: message.content && !/^\[image\]$/.test(message.content) ? message.content : 'Imagem da conversa',
                            type: 'image',
                          })}
                          aria-label="Ampliar imagem"
                        >
                          <img
                            src={message.rawJson.mediaUrl}
                            alt={message.content && !/^\[image\]$/.test(message.content) ? message.content : 'Imagem da conversa'}
                            className={message.rawJson.isSticker ? 'h-44 w-44 object-contain transition-transform duration-200 group-hover:scale-[1.03]' : 'max-h-[28rem] w-full max-w-[36rem] object-contain transition-transform duration-200 group-hover:scale-[1.01]'}
                          />
                          <span className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-full bg-slate-950/70 text-white opacity-0 transition-opacity group-hover:opacity-100"><Maximize2 className="h-4 w-4" /></span>
                        </button>
                      )}
                      {message.rawJson?.mediaUrl && message.rawJson.mediaType === 'video' && (
                        <div className="relative max-w-[38rem]">
                          <video src={message.rawJson.mediaUrl} controls className="max-h-[32rem] w-full bg-black" />
                          <Button type="button" size="icon" variant="secondary" className="absolute right-2 top-2 h-8 w-8 bg-white/90" onClick={() => setPreviewMedia({ url: message.rawJson!.mediaUrl!, alt: message.content || 'Video da conversa', type: 'video' })} title="Ampliar video"><Maximize2 className="h-4 w-4" /></Button>
                        </div>
                      )}
                      {message.rawJson?.mediaUrl && message.rawJson.mediaType === 'audio' && (
                        <VoiceMessagePlayer
                          url={message.rawJson.mediaUrl}
                          incoming={incoming}
                          avatarUrl={incoming ? contactAvatar(selected) : professional?.photoUrl}
                          avatarName={incoming ? contactName(selected) : professional?.name || 'Equipe'}
                        />
                      )}
                      {message.rawJson?.mediaUrl && /^(?:https:\/\/|\/uploads\/)/i.test(message.rawJson.mediaUrl) && message.rawJson.mediaType === 'document' && (
                        <a className="block px-4 py-2.5 underline" href={message.rawJson.mediaUrl} target="_blank" rel="noreferrer">Abrir documento</a>
                      )}
                      {!message.rawJson?.mediaUrl && message.rawJson?.mediaState && (
                        <p className="px-4 py-2.5">{message.rawJson.mediaState === 'failed' ? 'Anexo indisponível' : 'Anexo aguardando processamento'}</p>
                      )}
                      {message.content && !/^(?:\[(?:image|video|audio|sticker)\]|\(m[ií]dia\))$/i.test(message.content.trim()) && <p className={`px-4 py-2.5 ${message.rawJson?.isSticker ? (incoming ? 'rounded-2xl bg-white text-slate-800' : 'rounded-2xl bg-slate-950 text-white') : ''}`}>{message.content}</p>}
                      <p className={`flex items-center justify-end gap-1 px-3 pb-1 text-[10px] ${incoming ? 'text-slate-400' : 'text-slate-300'}`}>
                        {!incoming && (
                          <span
                            title={message.deliveryStatus === 'failed' ? message.errorMessage || undefined : undefined}
                            className={`font-bold ${message.deliveryStatus === 'failed' ? 'text-red-300' : 'text-sky-300'}`}
                          >
                            {message.sender === 'bot' ? 'IA' : 'Voce'}
                            {message.deliveryStatus ? ` · ${message.deliveryStatus === 'read' ? 'lida' : message.deliveryStatus === 'delivered' ? 'entregue' : message.deliveryStatus === 'failed' ? 'falhou' : 'enviada'}` : ''}
                          </span>
                        )}
                        {format(messageDate(message), 'HH:mm')}
                      </p>
                    </div>
                      {!incoming && message.deliveryStatus === 'failed' && message.errorMessage && (
                        <p className="mt-1 max-w-[260px] truncate text-right text-[10px] font-semibold text-red-600" title={message.errorMessage}>
                          {message.errorMessage}
                        </p>
                      )}
                    </div></div>
                  </div>
                );
              })}
              </div>
            </div>

            <div className="flex-shrink-0 border-t border-slate-200 bg-slate-100/90 px-3 py-3 sm:px-5">
              {pendingMedia?.type === 'audio' ? (
                <div className="mx-auto mb-3 flex w-full max-w-2xl items-center gap-2 rounded-[28px] border border-emerald-200/80 bg-emerald-50/80 py-2.5 pl-3 pr-2 shadow-sm">
                  <AudioDraftPlayer url={pendingMedia.previewUrl} />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-10 w-10 flex-shrink-0 rounded-full text-emerald-800/45 hover:bg-white/80 hover:text-red-600"
                    onClick={clearPendingMedia}
                    aria-label="Descartar áudio"
                    title="Descartar áudio"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : pendingMedia ? (
                <div className="mx-auto mb-3 flex max-w-5xl items-center gap-3 rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm">
                  {pendingMedia.type === 'image' ? (
                    <img src={pendingMedia.previewUrl} alt="Prévia" className="h-14 w-14 rounded-xl object-cover" />
                  ) : (
                    <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-slate-100">
                      <ImageIcon className="h-6 w-6 text-slate-500" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-bold text-slate-800">{pendingMedia.file.name}</p>
                    <p className="text-[10px] font-medium uppercase tracking-wide text-slate-400">{pendingMedia.type}</p>
                  </div>
                  <Button variant="ghost" size="icon" className="h-9 w-9 flex-shrink-0 rounded-full text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={clearPendingMedia} aria-label="Remover anexo">
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : null}
              {officialWindowClosed && <div className="mx-auto mb-2 flex max-w-5xl items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800"><span>A janela de atendimento da Meta terminou. Para retomar, envie um template aprovado.</span><Button size="sm" onClick={() => setShowTemplateDialog(true)} disabled={templates.length === 0}>Usar template</Button></div>}
              <div className="relative mx-auto flex max-w-5xl items-end gap-2.5">
                <input ref={fileInputRef} type="file" accept="image/*,video/*,audio/*" className="hidden" onChange={(event) => { selectMedia(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                {isRecording ? (
                  <div className="flex h-[52px] flex-1 items-center gap-2 rounded-[26px] border border-slate-200 bg-white px-1.5 shadow-sm">
                    <Button variant="ghost" size="icon" className="h-10 w-10 flex-shrink-0 rounded-full text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => finishRecording(true)} aria-label="Cancelar gravação" title="Cancelar gravação"><Trash2 className="h-[18px] w-[18px]" /></Button>
                    <div className="flex flex-shrink-0 items-center gap-2 rounded-full bg-red-50 px-3 py-1.5">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" />
                      <span className="min-w-8 text-sm font-semibold tabular-nums text-slate-700">{formatRecordingTime(recordingSeconds)}</span>
                    </div>
                    <div className="relative flex h-8 min-w-0 flex-1 items-center justify-start gap-[3px] overflow-hidden px-1" aria-label="Nível do microfone ao vivo">
                      <span className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2 bg-slate-100" />
                      {(recordingLevels.length ? recordingLevels : [0.06]).map((level, index) => (
                        <span
                          key={index}
                          className={`relative w-[3px] flex-shrink-0 rounded-full transition-[height,background-color] duration-75 ${level > 0.55 ? 'bg-orange-500' : level > 0.18 ? 'bg-orange-300' : 'bg-slate-300'}`}
                          style={{ height: `${Math.max(3, Math.round(level * 28))}px` }}
                        />
                      ))}
                    </div>
                    <Button size="icon" className="h-10 w-10 flex-shrink-0 rounded-full bg-slate-900 text-white shadow-sm hover:bg-slate-800" onClick={() => finishRecording(false)} aria-label="Finalizar gravação" title="Finalizar gravação"><Check className="h-[18px] w-[18px]" /></Button>
                  </div>
                ) : (
                  <>
                    <div className="flex min-h-[52px] min-w-0 flex-1 items-center rounded-[26px] border border-slate-200 bg-white px-1.5 shadow-sm transition-colors focus-within:border-slate-300 focus-within:shadow-md">
                      <Button variant="ghost" size="icon" className="h-10 w-10 flex-shrink-0 rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800" onClick={() => setShowEmojis((open) => !open)} disabled={sending || officialWindowClosed} aria-label="Adicionar emoji"><Smile className="h-5 w-5" /></Button>
                      <Input value={newMessage} onChange={(event) => setNewMessage(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendMessage(); } }} placeholder="Mensagem" disabled={sending || officialWindowClosed} className="h-11 min-w-0 flex-1 border-0 bg-transparent px-2 text-[15px] shadow-none placeholder:text-slate-400 focus-visible:ring-0" />
                      <Button variant="ghost" size="icon" className="h-10 w-10 flex-shrink-0 rounded-full text-slate-500 hover:bg-slate-100 hover:text-slate-800" onClick={() => fileInputRef.current?.click()} disabled={sending || officialWindowClosed} aria-label="Anexar mídia"><Paperclip className="h-5 w-5" /></Button>
                    </div>
                    {showEmojis && <div className="absolute bottom-16 left-2 z-20 grid w-64 grid-cols-8 gap-1 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl">{EMOJIS.map((emoji) => <button key={emoji} type="button" onClick={() => { setNewMessage((value) => value + emoji); setShowEmojis(false); }} className="h-7 rounded-lg text-lg hover:bg-slate-100">{emoji}</button>)}</div>}
                    <Button
                      size="icon"
                      className="h-[50px] w-[50px] flex-shrink-0 rounded-full bg-slate-900 text-white shadow-md transition-transform hover:scale-[1.03] hover:bg-slate-800"
                      onClick={() => newMessage.trim() || pendingMedia ? void sendMessage() : void startRecording()}
                      disabled={sending || officialWindowClosed}
                      aria-label={newMessage.trim() || pendingMedia ? 'Enviar mensagem' : 'Gravar mensagem de voz'}
                      title={newMessage.trim() || pendingMedia ? 'Enviar mensagem' : 'Gravar mensagem de voz'}
                    >
                      {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : newMessage.trim() || pendingMedia ? <Send className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
                    </Button>
                  </>
                )}
              </div>
              {uploading && <p className="mt-2 text-center text-[10px] font-medium text-slate-400">Enviando mídia...</p>}
            </div>
          </section>
        ) : <section className="flex flex-1 flex-col items-center justify-center bg-slate-50 p-8 text-center"><MessageCircle className="h-14 w-14 text-slate-300" /><p className="mt-4 font-bold text-slate-600">Selecione uma conversa</p><p className="mt-1 max-w-sm text-sm text-slate-400">As mensagens recebidas pelo WhatsApp conectado aparecerao nesta central.</p></section>}
      </main>

      <Dialog open={Boolean(leadEdit)} onOpenChange={(open) => { if (!open && !savingLead) setLeadEdit(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Editar nome do lead</DialogTitle>
            <DialogDescription>{leadEdit?.phone ? `WhatsApp: ${leadEdit.phone}` : 'Atualize o nome no chat e no cadastro do lead.'}</DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void saveLeadName(); }}>
            <div className="space-y-2">
              <Label htmlFor="chat-lead-name">Nome</Label>
              <Input id="chat-lead-name" value={leadEdit?.name ?? ''} disabled={savingLead} required
                onChange={(event) => setLeadEdit((current) => current ? { ...current, name: event.target.value } : current)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={savingLead} onClick={() => setLeadEdit(null)}>Cancelar</Button>
              <Button type="submit" disabled={savingLead || !leadEdit?.name.trim()}>{savingLead ? 'Salvando…' : 'Salvar nome'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
        <SheetContent className="w-full overflow-y-auto p-0 sm:max-w-md">
          <SheetHeader className="border-b border-slate-200 px-6 py-5 text-left">
            <SheetTitle>Organizacao da conversa</SheetTitle>
            <SheetDescription>
              {selected ? `${contactName(selected)} · ${contactPhone(selected)}` : 'Organize etiquetas e responsavel da conversa.'}
            </SheetDescription>
          </SheetHeader>

          {selected && (
            <div className="space-y-7 px-6 py-6">
              {!individual && <>
              <section aria-labelledby="conversation-owner-title">
                <div className="mb-3 flex items-center gap-2">
                  <User className="h-4 w-4 text-orange-500" />
                  <h3 id="conversation-owner-title" className="text-sm font-bold text-slate-900">Responsavel</h3>
                </div>
                <Select
                  value={selected.assignedProfessional ? `professional:${selected.assignedProfessional.id}` : selected.assignedUser ? `user:${selected.assignedUser.id}` : 'none:'}
                  onValueChange={(value) => void assignConversation(value)}
                  disabled={savingDetails || !workspace.canManageConversations}
                >
                  <SelectTrigger className="bg-white">
                    <SelectValue placeholder="Sem responsável">
                      {selected.assignedProfessional
                        ? `${selected.assignedProfessional.name} · Profissional`
                        : selected.assignedUser
                          ? `${selected.assignedUser.name} · Equipe`
                          : 'Sem responsável'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none:">Sem responsável</SelectItem>
                    {workspace.professionals.map((member) => <SelectItem key={`professional-${member.id}`} value={`professional:${member.id}`}>{member.name} · Profissional</SelectItem>)}
                    {workspace.users.map((member) => <SelectItem key={`user-${member.id}`} value={`user:${member.id}`}>{member.name} · Equipe</SelectItem>)}
                  </SelectContent>
                </Select>
              </section>
              </>}

              <section aria-labelledby="conversation-labels-title">
                <div className="mb-3 flex items-center gap-2">
                  <Tag className="h-4 w-4 text-orange-500" />
                  <h3 id="conversation-labels-title" className="text-sm font-bold text-slate-900">Etiquetas</h3>
                </div>
                {workspace.labels.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {workspace.labels.map((label) => {
                      const attached = Boolean(selected.labels?.some((item) => item.id === label.id));
                      return (
                        <button
                          key={label.id}
                          type="button"
                          disabled={savingDetails}
                          onClick={() => void toggleConversationLabel(label)}
                          className={`flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-bold transition-opacity ${attached ? 'text-slate-900' : 'bg-white text-slate-500 opacity-65 hover:opacity-100'}`}
                          style={{ borderColor: label.color, backgroundColor: attached ? `${label.color}20` : undefined }}
                        >
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: label.color }} />
                          {label.name}
                          {attached && <Check className="h-3.5 w-3.5" />}
                        </button>
                      );
                    })}
                  </div>
                ) : <p className="text-xs text-slate-500">Nenhuma etiqueta criada nesta clinica.</p>}
              </section>

            </div>
          )}
        </SheetContent>
      </Sheet>

      <Dialog open={labelManagementOpen} onOpenChange={setLabelManagementOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Gerenciar etiquetas</DialogTitle>
            <DialogDescription>Crie etiquetas da clínica aqui. Para aplicar uma etiqueta, abra uma conversa e selecione-a na seção de etiquetas.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-2">
              <input
                type="color"
                value={newLabelColor}
                onChange={(event) => setNewLabelColor(event.target.value)}
                className="h-10 w-11 cursor-pointer rounded-md border border-slate-200 bg-white p-1"
                aria-label="Cor da nova etiqueta"
              />
              <Input value={newLabelName} onChange={(event) => setNewLabelName(event.target.value)} placeholder="Nova etiqueta" maxLength={40} />
              <Button size="icon" variant="outline" onClick={() => void createConversationLabel()} disabled={!newLabelName.trim() || savingDetails} aria-label="Criar etiqueta"><Plus className="h-4 w-4" /></Button>
            </div>
            {workspace.labels.length > 0 ? (
              <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                {workspace.labels.map((label) => <span key={label.id} className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold" style={{ borderColor: label.color, backgroundColor: `${label.color}18` }}><span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: label.color }} />{label.name}</span>)}
              </div>
            ) : <p className="text-xs text-slate-500">Nenhuma etiqueta criada nesta clínica.</p>}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(previewMedia)} onOpenChange={(open) => { if (!open) setPreviewMedia(null); }}>
        <DialogContent className="h-full w-full max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden bg-slate-950 p-0 sm:h-[calc(100dvh-3rem)] sm:max-h-[calc(100dvh-3rem)] sm:w-[calc(100vw-3rem)] sm:max-w-[1500px] [&>button]:border-white/15 [&>button]:bg-slate-900 [&>button]:text-white [&>button]:hover:bg-slate-800">
          <div className="flex h-16 flex-shrink-0 items-center justify-between border-b border-white/10 px-5 pr-20">
            <DialogTitle className="truncate text-sm font-semibold text-white">
              {previewMedia ? mediaFileName(previewMedia.url) : 'Midia da conversa'}
            </DialogTitle>
            {previewMedia && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-white/20 bg-white/10 text-white hover:bg-white/15 hover:text-white"
                onClick={() => downloadMedia(previewMedia.url)}
              >
                <Download className="mr-2 h-4 w-4" />
                Baixar
              </Button>
            )}
          </div>
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-8">
            {previewMedia?.type === 'image' && (
              <img
                src={previewMedia.url}
                alt={previewMedia.alt}
                className="max-h-full max-w-full object-contain shadow-2xl"
              />
            )}
            {previewMedia?.type === 'video' && (
              <video
                src={previewMedia.url}
                aria-label={previewMedia.alt}
                controls
                autoPlay
                className="max-h-full max-w-full bg-black shadow-2xl"
              />
            )}
          </div>
        </DialogContent>
      </Dialog>



      <Dialog open={showTemplateDialog} onOpenChange={setShowTemplateDialog}>
        <DialogContent role="dialog" aria-label="Enviar template aprovado" className="flex max-h-[100dvh] flex-col gap-0 overflow-hidden p-0 sm:max-h-[90dvh] sm:max-w-3xl sm:p-0">
          <DialogHeader className="shrink-0 border-b p-4 pr-16 sm:p-6 sm:pr-16">
            <DialogTitle>Enviar template aprovado</DialogTitle>
            <DialogDescription>Use um template da Meta para iniciar ou retomar a conversa fora da janela de 24 horas.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
            <div className="min-w-0 space-y-2">
              <Label htmlFor="chat-template">Template</Label>
              <Select value={selectedTemplateId} onValueChange={setSelectedTemplateId}>
                <SelectTrigger id="chat-template" className="h-auto min-h-10 min-w-0 text-left [&>span]:line-clamp-none [&>span]:break-all [&>svg]:shrink-0"><SelectValue placeholder="Selecione um template">{selectedTemplate ? `${selectedTemplate.name} · ${selectedTemplate.language}` : undefined}</SelectValue></SelectTrigger>
                <SelectContent>{templates.map((template) => <SelectItem key={template.id} value={String(template.id)}>{template.name} · {template.language}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 items-start gap-5 sm:grid-cols-2">
            <div className="min-w-0 space-y-4">
            {templateParameters.map((value, index) => (
              <div key={index} className="space-y-2">
                <Label htmlFor={`chat-template-value-${index}`}>Variável {templateTokens[index]}</Label>
                <Input id={`chat-template-value-${index}`} value={value} onChange={(event) => setTemplateParameters((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} placeholder={`Valor de ${templateTokens[index]}`} />
              </div>
            ))}
            {selectedTemplate && templateParameterCount === 0 && <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">Este template nao exige variaveis.</p>}
            </div>
            {selectedTemplate && templatePreview && selected && <ChatTemplatePreview template={selectedTemplate} body={templatePreview.body} incomplete={templatePreview.incomplete} recipient={contactName(selected)} />}
            </div>
          </div>
          <DialogFooter className="shrink-0 gap-2 border-t p-4 sm:gap-0 sm:px-6">
            <Button variant="outline" onClick={() => setShowTemplateDialog(false)}>Cancelar</Button>
            <Button onClick={() => void sendTemplate()} disabled={!selectedTemplate || sendingTemplate || !templatePreview || templatePreview.incomplete || templateParameters.length !== templateParameterCount}>{sendingTemplate && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Enviar template</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Conversations;
