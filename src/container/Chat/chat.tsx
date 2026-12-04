import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import DxfViewer from "../../components/DxfViewer/DxfViewer";
import type { PaymentApprovedDetails } from "../../components/Pop-Up/Pagamento/pagamento.types";
import { useAuth } from "../../hook/useAuth";
import { getAvatarPublicUrl } from "../../utils/users/urlConversor";
import {
  ChatApiError,
  checkProposalPaymentStatusApi,
  createBudgetProposalApi,
  fetchConversationMessages,
  fetchConversations,
  getFileDownloadUrlApi,
  parseBudgetPayload,
  parseFileMessagePayload,
  respondBudgetProposalApi,
  sendTextMessageApi,
  submitProposalPaymentApi,
  submitRatingApi,
  updateConversationStatusApi,
  uploadChatFile3Step,
  type ArquivoChatRow,
  type AvaliacaoRow,
  type BudgetPayload,
  type CategoriaArquivo,
  type ConversaRow,
  type EnrichedConversa,
  type MensagemRow,
  type RemetenteLado,
  type StatusProjeto,
} from "./chat.service";
import "./chat.css";

const Pagamento = lazy(
  () => import("../../components/Pop-Up/Pagamento/pagamento"),
);

interface SelectedProposalForPayment {
  mensagemId: string;
  conversaId: string;
  orderCode: string;
  serviceTitle: string;
  description: string;
  amountCents: number;
  amountReais: number;
}

interface RenegotiationTarget {
  mensagemId: string;
  serviceTitle: string;
  amountCents: number;
}

interface AdminClientChatSummary {
  id: string;
  ticketCode: string;
  title: string;
  lastMessageTime: string;
  unreadCount: number;
  chatStatus: "open" | "closed";
  statusProjeto: StatusProjeto;
}

interface AdminClientGroup {
  id: string;
  clientName: string;
  clientType: "pessoa" | "empresa";
  document: string;
  avatarUrl?: string | null;
  lastInteractionTime: string;
  chats: AdminClientChatSummary[];
}

function ChatAvatarContent({
  avatarUrl,
  alt,
  fallback,
}: {
  avatarUrl?: string | null;
  alt: string;
  fallback: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const resolvedUrl = avatarUrl ? getAvatarPublicUrl(avatarUrl) : undefined;
  const canRenderImage = Boolean(resolvedUrl && failedUrl !== resolvedUrl);

  if (!canRenderImage || !resolvedUrl) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailedUrl(resolvedUrl)}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        borderRadius: "50%",
        display: "block",
      }}
    />
  );
}

const MAX_BUDGET_CENTS = 99_999_999_99;
const POLL_INTERVAL_MS = 5000;

const brlFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatCentsToBRL(cents: number): string {
  return brlFormatter.format(cents / 100);
}

function extractCentsFromDigits(raw: string): number {
  const digits = raw.replace(/\D/g, "").replace(/^0+/, "").slice(0, 11);
  if (!digits) return 0;
  return Math.min(Number(digits), MAX_BUDGET_CENTS);
}

function formatMessageTime(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  if (isToday) {
    return date.toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  return date.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatShortDate(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const isToday =
    date.getDate() === now.getDate() &&
    date.getMonth() === now.getMonth() &&
    date.getFullYear() === now.getFullYear();

  return isToday
    ? date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function formatProjectStatusLabel(status?: StatusProjeto): string {
  switch (status) {
    case "ORCAMENTO":
      return "Em Orçamento";
    case "AGUARDANDO_CLIENTE":
      return "Aguardando Cliente";
    case "APROVADO":
      return "Orçamento Aprovado";
    case "EM_ANDAMENTO":
      return "Em Andamento";
    case "CONCLUIDO":
      return "Concluído";
    case "CANCELADO":
      return "Cancelado";
    default:
      return "Atendimento";
  }
}

function formatFileCategoryLabel(
  categoria: CategoriaArquivo,
  isDxf: boolean,
): string {
  if (isDxf) return "Arquivo CAD (DXF)";
  switch (categoria) {
    case "MAPA":
      return "Matrícula / Mapa (PDF)";
    case "COORDENADAS":
      return "Memorial / Coordenadas";
    case "PROJETO":
      return "Projeto Técnico";
    case "COMPROVANTE":
      return "Comprovante";
    default:
      return "Documento Anexo";
  }
}

function isStatusClosed(status?: StatusProjeto): boolean {
  return status === "CONCLUIDO" || status === "CANCELADO";
}

function isRejectedProposalTextMessage(conteudo: string): boolean {
  const trimmed = conteudo.trim();
  return (
    (trimmed.startsWith("Proposta") &&
      trimmed.toLowerCase().includes("renegociação")) ||
    trimmed.startsWith("Motivo da renegociação (")
  );
}

function mergeUniqueMessages(
  current: MensagemRow[],
  incoming: MensagemRow[],
): MensagemRow[] {
  const map = new Map<string, MensagemRow>();
  for (const m of current) map.set(m.id, m);
  for (const m of incoming) map.set(m.id, m);
  return Array.from(map.values()).sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
}

export default function Chat() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();

  const initialRequestedConversaId =
    (location.state as { conversaId?: string } | null)?.conversaId ||
    searchParams.get("conversaId") ||
    null;
  const preferredConversaIdRef = useRef<string | null>(
    initialRequestedConversaId,
  );
  const dxfContentCacheRef = useRef<Map<string, string>>(new Map());

  const fallbackIsStaff =
    user?.role === "ADMIN" || user?.role === "AUXILIAR";

  const [accessLimitedByApi, setAccessLimitedByApi] = useState(false);
  const isUserSuspended = user?.status === "AFASTADO" || accessLimitedByApi;

  const [isStaff, setIsStaff] = useState<boolean>(fallbackIsStaff);
  const [conversas, setConversas] = useState<EnrichedConversa[]>([]);
  const [activeConversaId, setActiveConversaId] = useState<string | null>(null);
  const [activeConversaDetail, setActiveConversaDetail] =
    useState<ConversaRow | null>(null);
  const [messages, setMessages] = useState<MensagemRow[]>([]);
  const [arquivos, setArquivos] = useState<ArquivoChatRow[]>([]);
  const [avaliacao, setAvaliacao] = useState<AvaliacaoRow | null>(null);
  const [expandedClientIds, setExpandedClientIds] = useState<
    Record<string, boolean>
  >({});

  // Estados de carregamento, bloqueio e erro
  const [loadingConversations, setLoadingConversations] = useState(
    () => user?.status !== "AFASTADO",
  );
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [submittingBudget, setSubmittingBudget] = useState(false);
  const [respondingProposalId, setRespondingProposalId] = useState<
    string | null
  >(null);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [submittingRating, setSubmittingRating] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(
    null,
  );
  const [dxfPreviewModal, setDxfPreviewModal] = useState<{
    fileName: string;
    objectKey: string;
    content: string | null;
    loading: boolean;
    error: string | null;
  } | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  // Inputs e modais
  const [inputText, setInputText] = useState("");
  const [showQuickActions, setShowQuickActions] = useState(false);

  const [showBudgetModal, setShowBudgetModal] = useState(false);
  const [budgetTitle, setBudgetTitle] = useState("");
  const [budgetCents, setBudgetCents] = useState<number>(0);
  const [budgetAmountError, setBudgetAmountError] = useState("");
  const [budgetDescription, setBudgetDescription] = useState("");

  const [showRatingModal, setShowRatingModal] = useState(false);
  const [rating, setRating] = useState(0);
  const [ratingComment, setRatingComment] = useState("");
  const [propostaPagamentoSelecionada, setPropostaPagamentoSelecionada] =
    useState<SelectedProposalForPayment | null>(null);

  const [renegotiationTarget, setRenegotiationTarget] =
    useState<RenegotiationTarget | null>(null);
  const [renegotiationReason, setRenegotiationReason] = useState("");
  const [renegotiationError, setRenegotiationError] = useState("");
  const [submittingRenegotiation, setSubmittingRenegotiation] = useState(false);
  const renegotiationTextareaRef = useRef<HTMLTextAreaElement>(null);

  // Busca e filtro na lista de clientes (visão staff)
  const [searchTerm, setSearchTerm] = useState("");
  const [sidebarFilter, setSidebarFilter] = useState<"all" | "unread">("all");

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const pollInFlightRef = useRef(false);
  const lastLoadedMsgCountRef = useRef<{
    conversaId: string | null;
    lastId: string | null;
    count: number;
  }>({ conversaId: null, lastId: null, count: 0 });

  // Controle de scroll e navegação responsiva mobile
  const [isInputScrollable, setIsInputScrollable] = useState(false);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const isScrolledUpRef = useRef(false);
  const pendingScrollBehaviorRef = useRef<"instant" | "smooth" | null>(
    "instant",
  );
  const [unreadWhileScrolled, setUnreadWhileScrolled] = useState(0);
  const [mobileView, setMobileView] = useState<"list" | "chat">(() =>
    fallbackIsStaff ? "list" : "chat",
  );

  const closeBudgetModal = () => {
    if (submittingBudget) return;
    setShowBudgetModal(false);
    setBudgetAmountError("");
  };

  const scrollToBottom = useCallback(
    (behavior: "instant" | "smooth" = "smooth") => {
      const container = messagesContainerRef.current;
      if (!container) return;

      if (behavior === "instant") {
        container.scrollTop = container.scrollHeight;
      } else {
        container.scrollTo({
          top: container.scrollHeight,
          behavior: "smooth",
        });
      }

      setIsScrolledUp(false);
      isScrolledUpRef.current = false;
      setUnreadWhileScrolled(0);
    },
    [],
  );

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceToBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAway = distanceToBottom > 90;
    setIsScrolledUp(isAway);
    isScrolledUpRef.current = isAway;
    if (!isAway) {
      setUnreadWhileScrolled(0);
    }
  };

  const loadConversations = useCallback(
    async (options: { silent?: boolean; signal?: AbortSignal } = {}) => {
      if (!options.silent) {
        setLoadingConversations(true);
      }

      try {
        const result = await fetchConversations(options.signal);
        if (options.signal?.aborted) return;

        setIsStaff(result.isStaff);
        setConversas(result.conversas);

        const preferredId = preferredConversaIdRef.current;
        const preferredConv = preferredId
          ? (result.conversas.find((c) => c.id === preferredId) ?? null)
          : null;

        setActiveConversaId((current) => {
          if (preferredConv) {
            return preferredConv.id;
          }
          if (current && result.conversas.some((c) => c.id === current)) {
            return current;
          }
          if (!result.isStaff) {
            const openConv = result.conversas.find(
              (c) => !isStatusClosed(c.status_projeto),
            );
            return openConv?.id ?? result.conversas[0]?.id ?? null;
          }
          return result.conversas[0]?.id ?? null;
        });

        if (result.isStaff && result.conversas.length > 0) {
          const targetConv = preferredConv ?? result.conversas[0];
          const targetClientId =
            targetConv.cliente?.id ?? targetConv.remetente_id;
          setExpandedClientIds((prev) =>
            preferredConv
              ? { ...prev, [targetClientId]: true }
              : Object.keys(prev).length === 0
                ? { [targetClientId]: true }
                : prev,
          );
        }

        if (!options.silent) {
          setMobileView(
            preferredConv ? "chat" : result.isStaff ? "list" : "chat",
          );
        }

        if (preferredConv) {
          preferredConversaIdRef.current = null;
          navigate(location.pathname, { replace: true, state: null });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (
          err instanceof ChatApiError &&
          err.status === 403 &&
          err.code === "ACCOUNT_SUSPENDED"
        ) {
          setAccessLimitedByApi(true);
          setConversas([]);
          setActiveConversaId(null);
          setActiveConversaDetail(null);
          setMessages([]);
          setArquivos([]);
          setAvaliacao(null);
          setApiError(null);
          return;
        }
        if (!options.silent) {
          setApiError(
            err instanceof Error
              ? err.message
              : "Não foi possível carregar os atendimentos.",
          );
        }
      } finally {
        if (!options.silent && !options.signal?.aborted) {
          setLoadingConversations(false);
        }
      }
    },
    [location.pathname, navigate],
  );

  const loadMessages = useCallback(
    async (
      conversaId: string,
      options: { silent?: boolean; signal?: AbortSignal } = {},
    ) => {
      if (!options.silent) {
        setLoadingMessages(true);
      }

      try {
        const detail = await fetchConversationMessages(
          conversaId,
          options.signal,
        );
        if (options.signal?.aborted) return;

        setActiveConversaDetail(detail.conversa);
        setMessages(detail.mensagens);
        setArquivos(detail.arquivos);
        setAvaliacao(detail.avaliacao);

        setConversas((prev) =>
          prev.map((c) =>
            c.id === conversaId
              ? {
                  ...c,
                  status_projeto: detail.conversa.status_projeto,
                  unreadCount: 0,
                }
              : c,
          ),
        );

        const lastMsg = detail.mensagens[detail.mensagens.length - 1] ?? null;
        const prevTracker = lastLoadedMsgCountRef.current;
        const isSameConv = prevTracker.conversaId === conversaId;
        const addedCount =
          isSameConv && detail.mensagens.length > prevTracker.count
            ? detail.mensagens.length - prevTracker.count
            : 0;
        const hasNewIncoming =
          addedCount > 0 ||
          (isSameConv &&
            Boolean(lastMsg?.id) &&
            lastMsg?.id !== prevTracker.lastId);

        lastLoadedMsgCountRef.current = {
          conversaId,
          lastId: lastMsg?.id ?? null,
          count: detail.mensagens.length,
        };

        if (!isSameConv || !options.silent) {
          pendingScrollBehaviorRef.current = "instant";
          setIsScrolledUp(false);
          isScrolledUpRef.current = false;
          setUnreadWhileScrolled(0);
        } else if (hasNewIncoming) {
          if (!isScrolledUpRef.current) {
            pendingScrollBehaviorRef.current = "smooth";
          } else {
            setUnreadWhileScrolled((prev) => prev + Math.max(addedCount, 1));
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (
          err instanceof ChatApiError &&
          err.status === 403 &&
          err.code === "ACCOUNT_SUSPENDED"
        ) {
          setAccessLimitedByApi(true);
          setConversas([]);
          setActiveConversaId(null);
          setActiveConversaDetail(null);
          setMessages([]);
          setArquivos([]);
          setAvaliacao(null);
          setApiError(null);
          return;
        }
        if (!options.silent) {
          setApiError(
            err instanceof Error
              ? err.message
              : "Não foi possível carregar as mensagens da conversa.",
          );
        }
      } finally {
        if (!options.silent && !options.signal?.aborted) {
          setLoadingMessages(false);
        }
      }
    },
    [],
  );

  // Carrega conversas iniciais ao autenticar
  useEffect(() => {
    if (!user?.id || isUserSuspended) {
      setLoadingConversations(false);
      return;
    }
    const controller = new AbortController();
    void loadConversations({ signal: controller.signal });
    return () => controller.abort();
  }, [user?.id, isUserSuspended, loadConversations]);

  // Carrega mensagens ao selecionar uma conversa
  useEffect(() => {
    if (isUserSuspended || !activeConversaId) {
      setActiveConversaDetail(null);
      setMessages([]);
      setArquivos([]);
      setAvaliacao(null);
      return;
    }

    const controller = new AbortController();
    void loadMessages(activeConversaId, { signal: controller.signal });
    return () => controller.abort();
  }, [activeConversaId, isUserSuspended, loadMessages]);

  // Polling leve (5s) apenas enquanto a aba estiver visível
  useEffect(() => {
    if (!user?.id || !activeConversaId || isUserSuspended) return;

    const runPoll = async () => {
      if (
        document.visibilityState !== "visible" ||
        pollInFlightRef.current
      ) {
        return;
      }
      pollInFlightRef.current = true;
      try {
        await Promise.all([
          loadMessages(activeConversaId, { silent: true }),
          loadConversations({ silent: true }),
        ]);
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void runPoll();
    }, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void runPoll();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [user?.id, activeConversaId, isUserSuspended, loadMessages, loadConversations]);

  // Limpa controles temporários ao trocar de atendimento
  useEffect(() => {
    setShowQuickActions(false);
    setShowBudgetModal(false);
    setInputText("");
    setBudgetTitle("");
    setBudgetCents(0);
    setBudgetAmountError("");
    setBudgetDescription("");
    setRating(0);
    setRatingComment("");
    setShowRatingModal(false);
    setRenegotiationTarget(null);
    setRenegotiationReason("");
    setRenegotiationError("");
    setApiError(null);
    pendingScrollBehaviorRef.current = "instant";
    setIsScrolledUp(false);
    isScrolledUpRef.current = false;
    setUnreadWhileScrolled(0);
  }, [activeConversaId]);

  // Fecha modais e menus de ação com tecla Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowQuickActions(false);
        if (!submittingBudget) setShowBudgetModal(false);
        if (!submittingRating) setShowRatingModal(false);
        if (!submittingRenegotiation) {
          setRenegotiationTarget(null);
          setRenegotiationReason("");
          setRenegotiationError("");
        }
        setDxfPreviewModal(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [submittingBudget, submittingRating, submittingRenegotiation]);

  useEffect(() => {
    if (renegotiationTarget) {
      renegotiationTextareaRef.current?.focus();
    }
  }, [renegotiationTarget]);

  // Habilita rolagem interna no textarea apenas quando o texto ultrapassa max-height
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || !inputText) {
      setIsInputScrollable(false);
      return;
    }
    const maxHeight = parseFloat(window.getComputedStyle(el).maxHeight) || 120;
    setIsInputScrollable(el.scrollHeight > maxHeight + 1);
  }, [inputText, activeConversaId]);

  // Ancora no fim das mensagens assim que o DOM é atualizado (carregamento inicial, troca de conversa, abertura no mobile e novas mensagens)
  useLayoutEffect(() => {
    if (loadingConversations || loadingMessages || !activeConversaId) return;

    const container = messagesContainerRef.current;
    if (!container || container.clientHeight === 0) return;

    const behavior = pendingScrollBehaviorRef.current;
    if (!behavior) return;

    pendingScrollBehaviorRef.current = null;
    scrollToBottom(behavior);

    if (behavior === "instant") {
      const rafId = window.requestAnimationFrame(() => {
        if (!isScrolledUpRef.current) {
          scrollToBottom("instant");
        }
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [
    activeConversaId,
    messages,
    loadingConversations,
    loadingMessages,
    mobileView,
    scrollToBottom,
  ]);

  // Agrupa conversas por cliente para a gaveta administrativa
  const adminClients = useMemo<AdminClientGroup[]>(() => {
    if (!isStaff) return [];

    const byClient = new Map<
      string,
      {
        clientName: string;
        clientType: "pessoa" | "empresa";
        document: string;
        avatarUrl: string | null;
        chats: EnrichedConversa[];
      }
    >();

    for (const conv of conversas) {
      const clientId = conv.cliente?.id ?? conv.remetente_id;
      const tipo = conv.cliente?.tipo_perfil?.toUpperCase() ?? "";
      const clientType: "pessoa" | "empresa" =
        tipo === "EMPRESA" || tipo === "PESSOA_JURIDICA" ? "empresa" : "pessoa";
      const docText = conv.cliente?.documento
        ? `${clientType === "empresa" ? "CNPJ" : "Doc."} ${conv.cliente.documento}`
        : "Documento não informado";
      const clientAvatarUrl = conv.cliente?.foto_url ?? null;

      const group = byClient.get(clientId);
      if (group) {
        if (!group.avatarUrl && clientAvatarUrl) {
          group.avatarUrl = clientAvatarUrl;
        }
        group.chats.push(conv);
      } else {
        byClient.set(clientId, {
          clientName: conv.cliente?.nome ?? "Cliente",
          clientType,
          document: docText,
          avatarUrl: clientAvatarUrl,
          chats: [conv],
        });
      }
    }

    return Array.from(byClient.entries()).map(([clientId, group]) => {
      const totalChats = group.chats.length;
      const chats: AdminClientChatSummary[] = group.chats.map((conv, idx) => ({
        id: conv.id,
        ticketCode: `#${String(totalChats - idx).padStart(2, "0")}`,
        title: formatProjectStatusLabel(conv.status_projeto),
        lastMessageTime: formatShortDate(conv.created_at),
        unreadCount: conv.unreadCount,
        chatStatus: isStatusClosed(conv.status_projeto) ? "closed" : "open",
        statusProjeto: conv.status_projeto,
      }));

      return {
        id: clientId,
        clientName: group.clientName,
        clientType: group.clientType,
        document: group.document,
        avatarUrl: group.avatarUrl,
        lastInteractionTime: chats[0]?.lastMessageTime ?? "",
        chats,
      };
    });
  }, [isStaff, conversas]);

  const activeConversa = useMemo(
    () => conversas.find((c) => c.id === activeConversaId) ?? null,
    [conversas, activeConversaId],
  );

  const activeSelection = useMemo(() => {
    if (!isStaff || !activeConversaId) return null;
    for (const client of adminClients) {
      const found = client.chats.find((chat) => chat.id === activeConversaId);
      if (found) {
        return { client, chat: found };
      }
    }
    return null;
  }, [isStaff, adminClients, activeConversaId]);

  const activeStatusProjeto: StatusProjeto | undefined =
    activeConversaDetail?.status_projeto ?? activeConversa?.status_projeto;
  const isAccountInactive = user?.status === "INATIVO";
  const activeChatIsClosed =
    !activeConversaId || isStatusClosed(activeStatusProjeto);

  const canExtractPdf =
    isStaff &&
    (user?.role === "ADMIN" ||
      Boolean(user?.helperPermissions?.revisar_matricula_ocr));

  const activeClientOwnerId =
    activeConversaDetail?.remetente_id ?? activeConversa?.remetente_id ?? "";

  const activeHeaderAvatarUrl = isStaff
    ? (activeSelection?.client.avatarUrl ?? activeConversa?.cliente?.foto_url)
    : activeConversa?.atendente?.foto_url;

  const currentChatTitle = isStaff
    ? activeSelection
      ? `${activeSelection.client.clientName} (${activeSelection.client.clientType === "empresa" ? "Empresa" : "Pessoa Física"})`
      : "Atendimento ao Cliente"
    : "Life Topografia • Atendimento & Engenharia";

  const currentChatSubtitle = isStaff
    ? activeSelection
      ? `Chamado ${activeSelection.chat.ticketCode} — ${formatProjectStatusLabel(activeStatusProjeto)} • ${activeSelection.client.document}`
      : "Selecione um chamado na fila"
    : `${formatProjectStatusLabel(activeStatusProjeto)} • Canal Oficial com agrimensores (CREA/SP)`;

  const inputPlaceholder = isStaff
    ? "Responder cliente como Equipe Técnica..."
    : "Digite sua mensagem para a Life Topografia...";

  const handleToggleClientDrawer = (clientId: string) => {
    setExpandedClientIds((previous) => ({
      ...previous,
      [clientId]: !previous[clientId],
    }));
  };

  const handleSelectAdminChat = (clientId: string, chatId: string) => {
    pendingScrollBehaviorRef.current = "instant";
    isScrolledUpRef.current = false;
    setIsScrolledUp(false);
    setUnreadWhileScrolled(0);
    setActiveConversaId(chatId);
    setExpandedClientIds((previous) => ({
      ...previous,
      [clientId]: true,
    }));
    setConversas((prev) =>
      prev.map((c) => (c.id === chatId ? { ...c, unreadCount: 0 } : c)),
    );
    setMobileView("chat");
  };

  const handleSendMessage = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (
      isAccountInactive ||
      !activeConversaId ||
      activeChatIsClosed ||
      sendingMessage
    ) {
      return;
    }
    const text = inputText.trim();
    if (!text) return;

    setSendingMessage(true);
    setApiError(null);
    setShowQuickActions(false);

    try {
      const created = await sendTextMessageApi(activeConversaId, text);
      pendingScrollBehaviorRef.current = "smooth";
      isScrolledUpRef.current = false;
      if (created) {
        setMessages((prev) => mergeUniqueMessages(prev, [created]));
      } else {
        await loadMessages(activeConversaId, { silent: true });
      }
      setInputText("");
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao enviar mensagem.",
      );
    } finally {
      setSendingMessage(false);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (
      isAccountInactive ||
      !file ||
      !activeConversaId ||
      activeChatIsClosed ||
      uploadingFile
    ) {
      return;
    }

    setUploadingFile(true);
    setApiError(null);
    setShowQuickActions(false);

    try {
      const result = await uploadChatFile3Step(activeConversaId, file);
      pendingScrollBehaviorRef.current = "smooth";
      isScrolledUpRef.current = false;
      if (result.arquivo) {
        setArquivos((prev) =>
          prev.some((a) => a.id === result.arquivo!.id)
            ? prev
            : [...prev, result.arquivo!],
        );
      }
      if (result.mensagem) {
        setMessages((prev) => mergeUniqueMessages(prev, [result.mensagem!]));
      }
      await loadMessages(activeConversaId, { silent: true });
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao enviar arquivo.",
      );
    } finally {
      setUploadingFile(false);
    }
  };

  const handleDownloadFile = async (objectKey: string) => {
    if (!activeConversaId || downloadingFileId) return;

    let targetFile = arquivos.find((a) => a.url_arquivo === objectKey);
    if (!targetFile) {
      try {
        const refreshed = await fetchConversationMessages(activeConversaId);
        setArquivos(refreshed.arquivos);
        targetFile = refreshed.arquivos.find(
          (a) => a.url_arquivo === objectKey,
        );
      } catch (err) {
        setApiError(
          err instanceof Error
            ? err.message
            : "Não foi possível localizar o anexo.",
        );
        return;
      }
    }

    if (!targetFile) {
      setApiError("Registro do arquivo não encontrado para download.");
      return;
    }

    setDownloadingFileId(targetFile.id);
    setApiError(null);
    try {
      const { downloadUrl } = await getFileDownloadUrlApi(targetFile.id);
      window.open(downloadUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao baixar arquivo.",
      );
    } finally {
      setDownloadingFileId(null);
    }
  };

  const handleOpenPdfInReader = async (
    objectKey: string,
    fileName: string,
  ) => {
    if (!activeConversaId || !canExtractPdf) return;

    let targetFile = arquivos.find((a) => a.url_arquivo === objectKey);
    if (!targetFile) {
      try {
        const refreshed = await fetchConversationMessages(activeConversaId);
        setArquivos(refreshed.arquivos);
        targetFile = refreshed.arquivos.find(
          (a) => a.url_arquivo === objectKey,
        );
      } catch (err) {
        setApiError(
          err instanceof Error
            ? err.message
            : "Não foi possível localizar o anexo.",
        );
        return;
      }
    }

    if (!targetFile) {
      setApiError("Registro do arquivo não encontrado para abrir no leitor.");
      return;
    }

    navigate(
      `/gerar-dxf?chatArquivoId=${encodeURIComponent(targetFile.id)}&conversaId=${encodeURIComponent(activeConversaId)}`,
      {
        state: {
          fromChatArquivoId: targetFile.id,
          conversaId: activeConversaId,
          fileName: fileName || targetFile.nome_arquivo,
        },
      },
    );
  };

  const handlePreviewDxfFile = async (objectKey: string, fileName: string) => {
    if (!activeConversaId) return;

    const cached = dxfContentCacheRef.current.get(objectKey);
    if (cached) {
      setDxfPreviewModal({
        fileName,
        objectKey,
        content: cached,
        loading: false,
        error: null,
      });
      return;
    }

    setDxfPreviewModal({
      fileName,
      objectKey,
      content: null,
      loading: true,
      error: null,
    });

    try {
      let targetFile = arquivos.find((a) => a.url_arquivo === objectKey);
      if (!targetFile) {
        const refreshed = await fetchConversationMessages(activeConversaId);
        setArquivos(refreshed.arquivos);
        targetFile = refreshed.arquivos.find(
          (a) => a.url_arquivo === objectKey,
        );
      }

      if (!targetFile) {
        throw new Error("Registro do arquivo DXF não encontrado.");
      }

      const { downloadUrl } = await getFileDownloadUrlApi(targetFile.id);
      const dxfRes = await fetch(downloadUrl);
      if (!dxfRes.ok) {
        throw new Error("Não foi possível carregar o conteúdo do arquivo DXF.");
      }

      const text = await dxfRes.text();
      dxfContentCacheRef.current.set(objectKey, text);
      setDxfPreviewModal({
        fileName,
        objectKey,
        content: text,
        loading: false,
        error: null,
      });
    } catch (err) {
      setDxfPreviewModal({
        fileName,
        objectKey,
        content: null,
        loading: false,
        error:
          err instanceof Error
            ? err.message
            : "Erro ao carregar pré-visualização do DXF.",
      });
    }
  };

  const handleBudgetAmountChange = (e: ChangeEvent<HTMLInputElement>) => {
    const nextCents = extractCentsFromDigits(e.target.value);
    setBudgetCents(nextCents);
    if (nextCents > 0) {
      setBudgetAmountError("");
    }
  };

  const handleBudgetAmountPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData("text");
    if (pasted.replace(/\D/g, "").length === 0) return;

    const nextCents = extractCentsFromDigits(pasted);
    setBudgetCents(nextCents);
    if (nextCents > 0) {
      setBudgetAmountError("");
    }
  };

  const handleSendBudgetProposal = async (e: FormEvent) => {
    e.preventDefault();
    if (!isStaff || !activeConversaId || activeChatIsClosed || submittingBudget) {
      return;
    }

    const trimmedTitle = budgetTitle.trim();
    if (trimmedTitle.length < 3) {
      setApiError("O título do serviço deve ter pelo menos 3 caracteres.");
      return;
    }

    if (budgetCents <= 0) {
      setBudgetAmountError("Informe um valor maior que R$ 00,00.");
      return;
    }

    setSubmittingBudget(true);
    setApiError(null);

    try {
      const created = await createBudgetProposalApi(activeConversaId, {
        serviceTitle: trimmedTitle,
        amountCents: budgetCents,
        description: budgetDescription.trim() || undefined,
      });

      pendingScrollBehaviorRef.current = "smooth";
      isScrolledUpRef.current = false;
      setMessages((prev) => mergeUniqueMessages(prev, [created]));
      setActiveConversaDetail((prev) =>
        prev ? { ...prev, status_projeto: "AGUARDANDO_CLIENTE" } : prev,
      );
      setConversas((prev) =>
        prev.map((c) =>
          c.id === activeConversaId
            ? { ...c, status_projeto: "AGUARDANDO_CLIENTE" }
            : c,
        ),
      );

      setBudgetTitle("");
      setBudgetCents(0);
      setBudgetAmountError("");
      setBudgetDescription("");
      setShowBudgetModal(false);
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : "Erro ao emitir proposta de orçamento.",
      );
    } finally {
      setSubmittingBudget(false);
    }
  };

  const handleClientBudgetDecision = async (
    mensagemId: string,
    decision: "ACEITA" | "REJEITADA",
  ) => {
    if (
      isAccountInactive ||
      isStaff ||
      !activeConversaId ||
      activeChatIsClosed ||
      respondingProposalId
    ) {
      return;
    }

    setRespondingProposalId(mensagemId);
    setApiError(null);

    try {
      const { proposal, confirmationMessage } =
        await respondBudgetProposalApi(mensagemId, decision);

      const nextStatus: StatusProjeto =
        decision === "ACEITA" ? "APROVADO" : "ORCAMENTO";

      pendingScrollBehaviorRef.current = "smooth";
      isScrolledUpRef.current = false;
      setMessages((prev) =>
        mergeUniqueMessages(
          prev.map((m) => (m.id === proposal.id ? proposal : m)),
          [confirmationMessage],
        ),
      );
      setActiveConversaDetail((prev) =>
        prev ? { ...prev, status_projeto: nextStatus } : prev,
      );
      setConversas((prev) =>
        prev.map((c) =>
          c.id === activeConversaId
            ? { ...c, status_projeto: nextStatus }
            : c,
        ),
      );
    } catch (err) {
      setApiError(
        err instanceof Error
          ? err.message
          : "Erro ao responder à proposta de orçamento.",
      );
    } finally {
      setRespondingProposalId(null);
    }
  };

  const handleOpenRenegotiationModal = (
    mensagemId: string,
    payload: BudgetPayload,
  ) => {
    if (
      isAccountInactive ||
      isStaff ||
      !activeConversaId ||
      activeChatIsClosed ||
      Boolean(respondingProposalId) ||
      submittingRenegotiation
    ) {
      return;
    }

    setApiError(null);
    setRenegotiationError("");
    setRenegotiationReason("");
    setRenegotiationTarget({
      mensagemId,
      serviceTitle: payload.serviceTitle,
      amountCents: payload.amountCents,
    });
  };

  const closeRenegotiationModal = () => {
    if (submittingRenegotiation) return;
    setRenegotiationTarget(null);
    setRenegotiationReason("");
    setRenegotiationError("");
  };

  const handleConfirmRenegotiation = async (e: FormEvent) => {
    e.preventDefault();

    const trimmedReason = renegotiationReason.trim();
    if (!trimmedReason) {
      setRenegotiationError(
        "Informe o motivo ou as condições para renegociação antes de enviar.",
      );
      renegotiationTextareaRef.current?.focus();
      return;
    }

    if (
      !renegotiationTarget ||
      isAccountInactive ||
      isStaff ||
      !activeConversaId ||
      activeChatIsClosed ||
      submittingRenegotiation ||
      respondingProposalId
    ) {
      return;
    }

    const currentTarget = renegotiationTarget;
    const formattedReason = `Motivo da renegociação (${currentTarget.serviceTitle} — ${formatCentsToBRL(currentTarget.amountCents)}):\n${trimmedReason}`;

    setSubmittingRenegotiation(true);
    setRespondingProposalId(currentTarget.mensagemId);
    setRenegotiationError("");
    setApiError(null);

    try {
      const { proposal, confirmationMessage } =
        await respondBudgetProposalApi(currentTarget.mensagemId, "REJEITADA");

      pendingScrollBehaviorRef.current = "smooth";
      isScrolledUpRef.current = false;
      setMessages((prev) =>
        mergeUniqueMessages(
          prev.map((m) => (m.id === proposal.id ? proposal : m)),
          [confirmationMessage],
        ),
      );
      setActiveConversaDetail((prev) =>
        prev ? { ...prev, status_projeto: "ORCAMENTO" } : prev,
      );
      setConversas((prev) =>
        prev.map((c) =>
          c.id === activeConversaId
            ? { ...c, status_projeto: "ORCAMENTO" }
            : c,
        ),
      );

      try {
        const reasonMessage = await sendTextMessageApi(
          activeConversaId,
          formattedReason,
        );
        pendingScrollBehaviorRef.current = "smooth";
        isScrolledUpRef.current = false;
        if (reasonMessage) {
          setMessages((prev) => mergeUniqueMessages(prev, [reasonMessage]));
        } else {
          await loadMessages(activeConversaId, { silent: true });
        }
        setRenegotiationTarget(null);
        setRenegotiationReason("");
        setRenegotiationError("");
      } catch (sendErr) {
        setRenegotiationTarget(null);
        setRenegotiationReason("");
        setRenegotiationError("");
        setInputText(formattedReason);
        setApiError(
          sendErr instanceof Error
            ? `A proposta foi marcada para revisão, mas não foi possível enviar o motivo automaticamente (${sendErr.message}). O texto foi mantido no campo de mensagem para reenvio.`
            : "A proposta foi marcada para revisão, mas não foi possível enviar o motivo automaticamente. O texto foi mantido no campo de mensagem para reenvio.",
        );
      }
    } catch (err) {
      setRenegotiationError(
        err instanceof Error
          ? err.message
          : "Erro ao enviar solicitação de renegociação.",
      );
    } finally {
      setSubmittingRenegotiation(false);
      setRespondingProposalId(null);
    }
  };

  const handleOpenPaymentModal = (
    mensagemId: string,
    payload: BudgetPayload,
  ) => {
    if (
      isStaff ||
      !activeConversaId ||
      isAccountInactive ||
      activeChatIsClosed
    ) {
      return;
    }

    const amountReais = Number((payload.amountCents / 100).toFixed(2));
    if (!Number.isFinite(amountReais) || amountReais <= 0) {
      setApiError("O valor desta proposta é inválido para pagamento.");
      return;
    }

    setApiError(null);
    setPropostaPagamentoSelecionada({
      mensagemId,
      conversaId: activeConversaId,
      orderCode: mensagemId.slice(0, 8).toUpperCase(),
      serviceTitle: payload.serviceTitle,
      description: payload.description,
      amountCents: payload.amountCents,
      amountReais,
    });
  };

  const handlePaymentApproved = (details: PaymentApprovedDetails) => {
    const updatedProposal = details.proposal as MensagemRow | undefined;
    const confirmationMessage = details.confirmationMessage as
      | MensagemRow
      | null
      | undefined;

    pendingScrollBehaviorRef.current = "smooth";
    isScrolledUpRef.current = false;
    setMessages((prev) => {
      const mapped = prev.map((msg) => {
        if (msg.id !== details.mensagemId) return msg;
        if (updatedProposal?.id) return updatedProposal;
        const parsed = parseBudgetPayload(msg.conteudo);
        if (!parsed) return msg;
        return {
          ...msg,
          conteudo: JSON.stringify({
            ...parsed,
            status: "PAGA",
            paymentId: details.paymentId,
            paidAt: details.approvedAt ?? new Date().toISOString(),
          }),
        };
      });
      return confirmationMessage?.id
        ? mergeUniqueMessages(mapped, [confirmationMessage])
        : mapped;
    });

    const nextProjectStatus =
      (details.statusProjeto as StatusProjeto | undefined) ?? "EM_ANDAMENTO";

    setActiveConversaDetail((prev) =>
      prev && prev.id === details.conversaId
        ? { ...prev, status_projeto: nextProjectStatus }
        : prev,
    );
    setConversas((prev) =>
      prev.map((c) =>
        c.id === details.conversaId
          ? { ...c, status_projeto: nextProjectStatus }
          : c,
      ),
    );

    setPropostaPagamentoSelecionada(null);
  };

  const handleCloseChat = async () => {
    if (!activeConversaId || activeChatIsClosed || updatingStatus) return;

    const confirmed = window.confirm(
      "Deseja realmente encerrar esta conversa? O serviço não será marcado como concluído.",
    );
    if (!confirmed) return;

    setUpdatingStatus(true);
    setApiError(null);
    setShowQuickActions(false);

    try {
      const updated = await updateConversationStatusApi(
        activeConversaId,
        "FECHADO",
      );
      setActiveConversaDetail(updated);
      setConversas((prev) =>
        prev.map((c) =>
          c.id === updated.id
            ? { ...c, status_projeto: updated.status_projeto }
            : c,
        ),
      );
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao encerrar conversa.",
      );
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleCompleteService = async () => {
    if (
      !isStaff ||
      !activeConversaId ||
      activeChatIsClosed ||
      updatingStatus
    ) {
      return;
    }

    const confirmed = window.confirm(
      "Confirma que o serviço deste cliente foi concluído? Esta ação também encerrará a conversa.",
    );
    if (!confirmed) return;

    setUpdatingStatus(true);
    setApiError(null);
    setShowQuickActions(false);

    try {
      const updated = await updateConversationStatusApi(
        activeConversaId,
        "COMPLETO",
      );
      setActiveConversaDetail(updated);
      setConversas((prev) =>
        prev.map((c) =>
          c.id === updated.id
            ? { ...c, status_projeto: updated.status_projeto }
            : c,
        ),
      );
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao concluir o serviço.",
      );
    } finally {
      setUpdatingStatus(false);
    }
  };

  const handleSubmitRating = async (e: FormEvent) => {
    e.preventDefault();
    if (
      isStaff ||
      !activeConversaId ||
      rating < 1 ||
      rating > 5 ||
      activeStatusProjeto !== "CONCLUIDO" ||
      submittingRating
    ) {
      return;
    }

    setSubmittingRating(true);
    setApiError(null);

    try {
      const saved = await submitRatingApi(
        activeConversaId,
        rating,
        ratingComment.trim() || undefined,
      );
      setAvaliacao(saved);
      setShowRatingModal(false);
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : "Erro ao enviar avaliação.",
      );
    } finally {
      setSubmittingRating(false);
    }
  };

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredAdminClients = adminClients
    .map((client) => {
      const visibleChats =
        sidebarFilter === "unread"
          ? client.chats.filter((chat) => chat.unreadCount > 0)
          : client.chats;
      return { ...client, chats: visibleChats };
    })
    .filter((client) => {
      if (client.chats.length === 0) return false;
      if (!normalizedSearch) return true;
      return (
        client.clientName.toLowerCase().includes(normalizedSearch) ||
        client.document.toLowerCase().includes(normalizedSearch) ||
        client.chats.some(
          (chat) =>
            chat.ticketCode.toLowerCase().includes(normalizedSearch) ||
            chat.title.toLowerCase().includes(normalizedSearch),
        )
      );
    });

  if (isUserSuspended) {
    return (
      <>
        <title>Acesso Limitado ao Chat - Life Topografia</title>
        <meta
          name="description"
          content="Seu acesso ao chat da Life Topografia está temporariamente limitado."
        />
        <div className="chat-page chat-page--limited">
          <main className="chat-main chat-main--limited">
            <section
              className="chat-limited-access-card"
              role="alert"
              aria-labelledby="chat-limited-access-title"
            >
              <div className="chat-limited-access-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="32"
                  height="32"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </div>
              <span className="chat-limited-access-badge">ACESSO LIMITADO</span>
              <h1
                id="chat-limited-access-title"
                className="chat-limited-access-title"
              >
                Acesso ao chat indisponível
              </h1>
              <div
                className="title-divider chat-limited-access-divider"
                aria-hidden="true"
              >
                <span className="line" />
                <span className="rhombus" />
                <span className="line" />
              </div>
              <p className="chat-limited-access-message">
                Seu acesso a este chat foi limitado. Por favor, consulte a
                empresa a qual você faz parte ou o administrador para mais
                informações.
              </p>
              <div className="chat-limited-access-actions">
                <Link
                  to="/perfil"
                  className="chat-limited-btn chat-limited-btn--primary"
                >
                  Ir para meu perfil
                </Link>
                <Link
                  to="/"
                  className="chat-limited-btn chat-limited-btn--secondary"
                >
                  Voltar ao início
                </Link>
              </div>
            </section>
          </main>
        </div>
      </>
    );
  }

  return (
    <>
      <title>Chat e Orçamentos - Life Topografia</title>
      <meta
        name="description"
        content="Converse com a equipe da Life Topografia, envie documentos e acompanhe suas propostas de orçamento."
      />
      <div className="chat-page">
        <main className="chat-main">
          <div className="chat-title-container">
            <div className="chat-badge-row">
              <span
                className={`chat-hierarchy-pill ${isStaff ? "pill-admin" : "pill-client"}`}
              >
                {isStaff
                  ? "PAINEL ADMINISTRATIVO (ATENDIMENTO & ORÇAMENTOS)"
                  : "ATENDIMENTO AO CLIENTE (PESSOA FÍSICA & EMPRESA)"}
              </span>
            </div>
            <h1 className="chat-title">
              {isStaff
                ? "GERENCIAMENTO DE ATENDIMENTOS"
                : "ATENDIMENTO & SUPORTE"}
            </h1>
            <p className="chat-subtitle">
              {isStaff
                ? "Receba matrículas em PDF ou arquivos DXF dos clientes, tire dúvidas técnicas e emita propostas oficiais de orçamento."
                : "Converse com os agrimensores da Life Topografia, envie a certidão de matrícula em PDF e aprove seu orçamento com pagamento Mercado Pago."}
            </p>
            <div className="title-divider" aria-hidden="true">
              <span className="line" />
              <span className="rhombus" />
              <span className="line" />
            </div>
          </div>

          <section
            className={`chat-card ${
              isStaff
                ? mobileView === "list"
                  ? "mobile-view--list"
                  : "mobile-view--chat"
                : "is-client-view"
            }`}
            aria-label="Central de Mensagens"
          >
            {/* PAINEL LATERAL */}
            <aside className="chat-sidebar-panel">
              <div className="chat-sidebar-panel__header">
                <div className="sidebar-header-top">
                  <h2>{isStaff ? "Atendimentos" : "Canal Oficial"}</h2>
                  {isStaff && (
                    <div
                      className="sidebar-filter-tabs"
                      role="group"
                      aria-label="Filtrar atendimentos"
                    >
                      <button
                        type="button"
                        className={`sidebar-filter-tab ${sidebarFilter === "all" ? "is-active" : ""}`}
                        aria-pressed={sidebarFilter === "all"}
                        onClick={() => setSidebarFilter("all")}
                      >
                        Todos
                      </button>
                      <button
                        type="button"
                        className={`sidebar-filter-tab ${sidebarFilter === "unread" ? "is-active" : ""}`}
                        aria-pressed={sidebarFilter === "unread"}
                        onClick={() => setSidebarFilter("unread")}
                      >
                        Não lidos
                      </button>
                    </div>
                  )}
                </div>
                {isStaff && (
                  <div className="chat-search-box">
                    <span className="search-icon" aria-hidden="true">
                      🔍
                    </span>
                    <input
                      type="text"
                      placeholder="Buscar nome, CNPJ ou status..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      aria-label="Buscar clientes ou chamados"
                    />
                  </div>
                )}
              </div>

              <div className="chat-conversations-list" role="list">
                {loadingConversations ? (
                  <div className="chat-empty-search" role="status">
                    <p>Carregando atendimentos…</p>
                  </div>
                ) : isStaff ? (
                  filteredAdminClients.length === 0 ? (
                    <div className="chat-empty-search" role="status">
                      <span className="empty-search-icon" aria-hidden="true">
                        🔍
                      </span>
                      <p>
                        {normalizedSearch
                          ? `Nenhum cliente encontrado para "${searchTerm}".`
                          : sidebarFilter === "unread"
                            ? "Nenhum atendimento não lido no momento."
                            : "Nenhum atendimento registrado no momento."}
                      </p>
                    </div>
                  ) : (
                    filteredAdminClients.map((client) => {
                      const isExpanded =
                        Boolean(expandedClientIds[client.id]) ||
                        normalizedSearch.length > 0 ||
                        sidebarFilter === "unread";
                      const totalUnread = client.chats.reduce(
                        (sum, item) => sum + item.unreadCount,
                        0,
                      );
                      const hasOpenChat = client.chats.some(
                        (item) => item.chatStatus === "open",
                      );
                      const hasActiveChat = client.chats.some(
                        (item) => item.id === activeConversaId,
                      );
                      const drawerId = `client-drawer-${client.id}`;

                      return (
                        <div
                          key={client.id}
                          role="listitem"
                          className={`client-drawer-group ${hasActiveChat ? "has-active-chat" : ""}`}
                        >
                          <button
                            type="button"
                            className={`client-drawer-trigger ${isExpanded ? "is-expanded" : ""}`}
                            aria-expanded={isExpanded}
                            aria-controls={drawerId}
                            onClick={() => handleToggleClientDrawer(client.id)}
                          >
                            <div className="conversation-avatar-box is-compact">
                              <div className="conversation-avatar">
                                <ChatAvatarContent
                                  avatarUrl={client.avatarUrl}
                                  alt=""
                                  fallback={client.clientName
                                    .charAt(0)
                                    .toUpperCase()}
                                />
                              </div>
                              {hasOpenChat && (
                                <span
                                  className="online-indicator"
                                  title="Cliente com atendimento aberto"
                                />
                              )}
                            </div>

                            <span className="client-drawer-name">
                              {client.clientName}
                            </span>

                            <span className="client-trigger-meta">
                              {totalUnread > 0 && (
                                <span
                                  className="client-unread-badge"
                                  aria-label={`${totalUnread} mensagem(ns) não lida(s)`}
                                >
                                  {totalUnread}
                                </span>
                              )}
                              <span
                                className="client-drawer-chevron"
                                aria-hidden="true"
                              >
                                {isExpanded ? "▾" : "▸"}
                              </span>
                            </span>
                          </button>

                          {isExpanded && (
                            <div
                              id={drawerId}
                              className="client-chats-sublist"
                              role="list"
                              aria-label={`Atendimentos de ${client.clientName}`}
                            >
                              {client.chats.map((chat) => {
                                const isChatActive =
                                  chat.id === activeConversaId;

                                return (
                                  <button
                                    key={chat.id}
                                    type="button"
                                    role="listitem"
                                    className={`client-chat-item ${isChatActive ? "is-active" : ""} ${chat.chatStatus === "closed" ? "is-closed" : ""}`}
                                    onClick={() =>
                                      handleSelectAdminChat(client.id, chat.id)
                                    }
                                  >
                                    <div className="client-chat-item__top">
                                      <span
                                        className={`chat-status-dot ${chat.chatStatus === "open" ? "is-open" : "is-closed"}`}
                                        title={
                                          chat.chatStatus === "open"
                                            ? "Aberto"
                                            : "Encerrado"
                                        }
                                        aria-hidden="true"
                                      />
                                      <span className="client-chat-item__title">
                                        {chat.ticketCode} • {chat.title}
                                      </span>
                                      <span className="client-chat-item__time">
                                        {chat.lastMessageTime}
                                      </span>
                                    </div>

                                    <div className="client-chat-item__bottom">
                                      <span className="client-chat-item__preview">
                                        {chat.chatStatus === "closed"
                                          ? "Atendimento encerrado"
                                          : "Atendimento ativo"}
                                      </span>
                                      {chat.unreadCount > 0 && (
                                        <span className="client-chat-item__meta">
                                          <span
                                            className="chat-unread-dot"
                                            aria-label="Mensagem não lida"
                                          />
                                        </span>
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )
                ) : conversas.length > 0 ? (
                  conversas.map((conv, index) => {
                    const isSelected = conv.id === activeConversaId;
                    const closed = isStatusClosed(conv.status_projeto);
                    const ticketNum = String(conversas.length - index).padStart(
                      2,
                      "0",
                    );
                    return (
                      <button
                        key={conv.id}
                        type="button"
                        className={`conversation-item ${isSelected ? "is-active" : ""}`}
                        onClick={() => setActiveConversaId(conv.id)}
                        style={{
                          width: "100%",
                          border: "none",
                          textAlign: "left",
                        }}
                      >
                        <div className="conversation-avatar-box">
                          <div className="conversation-avatar brand-avatar">
                            <ChatAvatarContent
                              avatarUrl={conv.atendente?.foto_url}
                              alt=""
                              fallback="LT"
                            />
                          </div>
                          {!closed && (
                            <span
                              className="online-indicator"
                              title="Conversa aberta"
                            />
                          )}
                        </div>
                        <div className="conversation-details">
                          <div className="conversation-top-row">
                            <span className="conversation-name">
                              Life Topografia #{ticketNum}
                            </span>
                            <span className="conversation-time">
                              {formatShortDate(conv.created_at)}
                            </span>
                          </div>
                          <span className="conversation-role">
                            {formatProjectStatusLabel(conv.status_projeto)}
                          </span>
                          <p className="conversation-preview">
                            {conv.unreadCount > 0
                              ? `${conv.unreadCount} nova(s) mensagem(ns)`
                              : closed
                                ? "Atendimento encerrado."
                                : "Atendimento direto com os responsáveis técnicos."}
                          </p>
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <div className="conversation-item is-active">
                    <div className="conversation-avatar-box">
                      <div className="conversation-avatar brand-avatar">LT</div>
                    </div>
                    <div className="conversation-details">
                      <div className="conversation-top-row">
                        <span className="conversation-name">
                          Life Topografia
                        </span>
                      </div>
                      <span className="conversation-role">
                        CREA/SP • Engenharia &amp; Topografia
                      </span>
                      <p className="conversation-preview">
                        Atendimento direto com os responsáveis técnicos.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="chat-sidebar-panel__footer">
                <span className="channel-badge">
                  {isStaff
                    ? "🛡️ Modo Equipe: Acesso administrativo ao atendimento"
                    : "🔒 Conexão Segura: Cliente verificado via Supabase"}
                </span>
              </div>
            </aside>

            {/* PAINEL PRINCIPAL: Janela de Mensagens */}
            <div className="chat-window-panel">
              <header className="chat-active-header">
                <div className="chat-header-main">
                  <div className="chat-header-row-top">
                    {isStaff && (
                      <button
                        type="button"
                        className="btn-mobile-back"
                        onClick={() => setMobileView("list")}
                        aria-label="Voltar para lista de clientes"
                        title="Voltar para lista de clientes"
                      >
                        <svg
                          viewBox="0 0 24 24"
                          width="16"
                          height="16"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <polyline points="15 18 9 12 15 6" />
                        </svg>
                        <span>Clientes</span>
                      </button>
                    )}

                    <div
                      className={`active-attendant-avatar ${isStaff ? "" : "brand-avatar"}`}
                      aria-hidden="true"
                    >
                      <ChatAvatarContent
                        avatarUrl={activeHeaderAvatarUrl}
                        alt=""
                        fallback={
                          isStaff
                            ? currentChatTitle.charAt(0).toUpperCase()
                            : "LT"
                        }
                      />
                      {!activeChatIsClosed && (
                        <span
                          className="online-indicator"
                          title="Conversa ativa"
                        />
                      )}
                    </div>

                    <div className="active-attendant-text">
                      <div className="active-attendant-title-row">
                        <h3
                          className="active-attendant-name"
                          title={currentChatTitle}
                        >
                          {currentChatTitle}
                        </h3>
                        {activeConversaId && (
                          <span
                            className={`chat-status-label ${
                              activeChatIsClosed ? "is-closed" : "is-open"
                            }`}
                          >
                            <span className="status-dot" aria-hidden="true" />
                            <span className="status-label-text">
                              {activeChatIsClosed
                                ? "Chat encerrado"
                                : "Chat aberto"}
                            </span>
                          </span>
                        )}
                      </div>

                      <span
                        className="active-attendant-status active-attendant-status--desktop"
                        title={currentChatSubtitle}
                      >
                        {activeChatIsClosed ? (
                          `Atendimento encerrado • ${currentChatSubtitle}`
                        ) : (
                          <span className="online-status-line">
                            <span className="pulse-dot" aria-hidden="true" />
                            <span className="online-status-text">
                              {currentChatSubtitle}
                            </span>
                          </span>
                        )}
                      </span>
                    </div>
                  </div>

                  <span
                    className="active-attendant-status active-attendant-status--mobile"
                    title={currentChatSubtitle}
                  >
                    {currentChatSubtitle}
                  </span>
                </div>

                <div className="active-header-actions">
                  {isStaff && activeConversaId && (
                    <>
                      <button
                        type="button"
                        className="btn-header-budget"
                        onClick={() => setShowBudgetModal(true)}
                        disabled={activeChatIsClosed || updatingStatus}
                      >
                        + Orçamento
                      </button>

                      {!activeChatIsClosed && (
                        <button
                          type="button"
                          className="btn-complete-service"
                          onClick={() => void handleCompleteService()}
                          disabled={updatingStatus}
                        >
                          Concluir
                          <span className="action-btn-extra"> Serviço</span>
                        </button>
                      )}
                    </>
                  )}

                  {activeConversaId && !activeChatIsClosed && (
                    <button
                      type="button"
                      className="btn-close-chat"
                      onClick={() => void handleCloseChat()}
                      disabled={updatingStatus}
                      title="Encerrar conversa atual"
                    >
                      Encerrar
                      <span className="action-btn-extra"> Chat</span>
                    </button>
                  )}
                </div>
              </header>

              {apiError && (
                <div
                  className="chat-closed-notice"
                  role="alert"
                  style={{
                    backgroundColor: "#fef2f2",
                    color: "#b91c1c",
                    borderBottom: "1px solid #fecaca",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <span>{apiError}</span>
                  <button
                    type="button"
                    className="btn-close-modal"
                    onClick={() => setApiError(null)}
                    aria-label="Fechar aviso de erro"
                  >
                    ✕
                  </button>
                </div>
              )}

              {/* Área de Mensagens */}
              <div
                className="chat-messages-area"
                role="log"
                aria-live="polite"
                ref={messagesContainerRef}
                onScroll={handleMessagesScroll}
              >
                <div className="chat-date-badge">
                  <span>Canal Oficial de Atendimento • Life Topografia</span>
                </div>

                {loadingConversations || loadingMessages ? (
                  <div className="chat-empty-messages" role="status">
                    <p>Carregando histórico da conversa…</p>
                  </div>
                ) : !activeConversaId ? (
                  <div className="chat-empty-messages">
                    <p>
                      {isStaff
                        ? "Selecione um atendimento na lista lateral para visualizar o histórico."
                        : "Nenhuma conversa disponível no momento."}
                    </p>
                  </div>
                ) : (
                  <>
                    {messages.length === 0 && (
                      <div className="chat-empty-messages">
                        <p>
                          Nenhuma mensagem nesta conversa ainda. Inicie o
                          atendimento enviando uma mensagem ou arquivo.
                        </p>
                      </div>
                    )}

                    {messages.map((msg) => {
                      const senderSide: RemetenteLado =
                        msg.remetente_lado ??
                        (msg.remetente_id === user?.id
                          ? isStaff
                            ? "EQUIPE_LIFE"
                            : "CLIENTE"
                          : msg.remetente_id === activeClientOwnerId
                            ? "CLIENTE"
                            : "EQUIPE_LIFE");
                      const isUser = isStaff
                        ? senderSide === "EQUIPE_LIFE"
                        : senderSide === "CLIENTE";
                      const resolvedSenderName =
                        msg.remetente_nome?.trim() || "";
                      const senderName = isStaff
                        ? senderSide === "EQUIPE_LIFE"
                          ? resolvedSenderName ||
                            user?.name ||
                            "Life Topografia (Equipe)"
                          : resolvedSenderName ||
                            activeSelection?.client.clientName ||
                            "Cliente"
                        : senderSide === "CLIENTE"
                          ? resolvedSenderName ||
                            (msg.remetente_id === user?.id
                              ? user?.name || "Você"
                              : "Empresa")
                          : resolvedSenderName
                            ? `${resolvedSenderName} • Atendimento Técnico`
                            : "Life Topografia (Atendimento Técnico)";
                      const timeLabel = formatMessageTime(msg.created_at);

                      const filePayload =
                        msg.tipo_mensagem === "ARQUIVO"
                          ? parseFileMessagePayload(msg.conteudo)
                          : null;
                      const matchedArquivo = filePayload
                        ? arquivos.find(
                            (a) => a.url_arquivo === filePayload.objectKey,
                          )
                        : undefined;
                      const isDxfFile = Boolean(
                        filePayload &&
                          (filePayload.nomeArquivo
                            .toLowerCase()
                            .endsWith(".dxf") ||
                            (filePayload.tipoArquivo as string) ===
                              "application/dxf" ||
                            (filePayload.tipoArquivo as string) ===
                              "image/vnd.dxf"),
                      );
                      const isPdfFile = Boolean(
                        filePayload &&
                          !isDxfFile &&
                          (filePayload.nomeArquivo
                            .toLowerCase()
                            .endsWith(".pdf") ||
                            (filePayload.tipoArquivo as string) ===
                              "application/pdf"),
                      );

                      const budgetPayload =
                        msg.tipo_mensagem === "PROPOSTA"
                          ? parseBudgetPayload(msg.conteudo)
                          : null;

                      const budgetBadgeStatus =
                        budgetPayload?.status === "PAGA"
                          ? "paid"
                          : budgetPayload?.status === "ACEITA"
                            ? "accepted"
                            : budgetPayload?.status === "REJEITADA"
                              ? "rejected"
                              : "pending";

                      const isRejectedProposalNotice =
                        msg.tipo_mensagem === "TEXTO" &&
                        isRejectedProposalTextMessage(msg.conteudo);

                      const senderAvatarUrl =
                        msg.remetente_foto_url ??
                        (msg.remetente_id === activeClientOwnerId
                          ? (activeSelection?.client.avatarUrl ??
                            activeConversa?.cliente?.foto_url)
                          : msg.remetente_id === activeConversa?.destinatario_id
                            ? activeConversa?.atendente?.foto_url
                            : undefined);

                      return (
                        <div
                          key={msg.id}
                          className={`message-row ${isUser ? "message-row--user" : "message-row--attendant"}`}
                        >
                          {!isUser && (
                            <div
                              className="message-sender-avatar"
                              aria-hidden="true"
                            >
                              <ChatAvatarContent
                                avatarUrl={senderAvatarUrl}
                                alt=""
                                fallback={senderName.charAt(0).toUpperCase()}
                              />
                            </div>
                          )}

                          <div
                            className={`message-bubble ${isUser ? "bubble--user" : "bubble--attendant"}`}
                            style={
                              isRejectedProposalNotice
                                ? {
                                    backgroundColor: "#fef3c7",
                                    color: "#92400e",
                                    border: "1px solid #f59e0b",
                                  }
                                : undefined
                            }
                          >
                            <span
                              className="message-sender-label"
                              style={
                                isRejectedProposalNotice
                                  ? { color: "#78350f" }
                                  : undefined
                              }
                            >
                              {senderName}
                            </span>

                            {/* Texto */}
                            {msg.tipo_mensagem === "TEXTO" && (
                              <p
                                className="message-text"
                                style={
                                  isRejectedProposalNotice
                                    ? { whiteSpace: "pre-line" }
                                    : undefined
                                }
                              >
                                {msg.conteudo}
                              </p>
                            )}

                            {/* Arquivo (PDF ou DXF) */}
                            {msg.tipo_mensagem === "ARQUIVO" && filePayload && (
                              <div
                                className={`file-attachment-card ${isDxfFile ? "card-dxf" : "card-pdf"}`}
                              >
                                <div
                                  className="file-icon-badge"
                                  aria-hidden="true"
                                >
                                  {isDxfFile ? "📐" : "📄"}
                                </div>
                                <div className="file-info">
                                  <span className="file-name">
                                    {filePayload.nomeArquivo}
                                  </span>
                                  <span className="file-meta">
                                    {formatFileCategoryLabel(
                                      filePayload.tipoArquivo,
                                      isDxfFile,
                                    )}
                                  </span>
                                </div>

                                <div className="file-actions-group">
                                  {isDxfFile && (
                                    <button
                                      type="button"
                                      className="file-action-btn"
                                      onClick={() =>
                                        void handlePreviewDxfFile(
                                          filePayload.objectKey,
                                          filePayload.nomeArquivo,
                                        )
                                      }
                                    >
                                      👁 Visualizar Desenho
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    className={`file-action-btn ${isDxfFile ? "btn-dxf-download" : ""}`}
                                    disabled={
                                      Boolean(matchedArquivo) &&
                                      downloadingFileId === matchedArquivo?.id
                                    }
                                    onClick={() =>
                                      void handleDownloadFile(
                                        filePayload.objectKey,
                                      )
                                    }
                                  >
                                    {matchedArquivo &&
                                    downloadingFileId === matchedArquivo.id
                                      ? "Baixando…"
                                      : isDxfFile
                                        ? "Baixar DXF"
                                        : "Baixar"}
                                  </button>

                                  {canExtractPdf && isPdfFile && (
                                    <button
                                      type="button"
                                      className="btn-convert-dxf"
                                      disabled={Boolean(downloadingFileId)}
                                      onClick={() =>
                                        void handleOpenPdfInReader(
                                          filePayload.objectKey,
                                          filePayload.nomeArquivo,
                                        )
                                      }
                                    >
                                      📐 Extrair / Ler Matrícula
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* Proposta de Orçamento Mercado Pago */}
                            {msg.tipo_mensagem === "PROPOSTA" &&
                              budgetPayload && (
                                <div className="MercadoPago-proposal-card">
                                  <div className="MercadoPago-card-header">
                                    <span className="MercadoPago-brand-tag">
                                      MercadoPago®
                                    </span>
                                    <span
                                      className={`budget-status-badge status-${budgetBadgeStatus}`}
                                      style={
                                        budgetPayload.status === "REJEITADA"
                                          ? {
                                              backgroundColor: "#fef3c7",
                                              color: "#92400e",
                                              border: "1px solid #f59e0b",
                                            }
                                          : undefined
                                      }
                                    >
                                      {budgetPayload.status === "PENDENTE" &&
                                        "⏳ Aguardando Aprovação"}
                                      {budgetPayload.status === "ACEITA" &&
                                        "✓ Proposta Aceita"}
                                      {budgetPayload.status === "PAGA" &&
                                        "✓ Pagamento Confirmado"}
                                      {budgetPayload.status === "REJEITADA" &&
                                        "✕ Proposta Recusada"}
                                    </span>
                                  </div>

                                  <h4 className="MercadoPago-service-name">
                                    {budgetPayload.serviceTitle}
                                  </h4>
                                  <p className="MercadoPago-service-desc">
                                    {budgetPayload.description}
                                  </p>

                                  <div className="MercadoPago-pricing-row">
                                    <span className="MercadoPago-label">
                                      Valor total do serviço:
                                    </span>
                                    <span className="MercadoPago-price">
                                      {formatCentsToBRL(
                                        budgetPayload.amountCents,
                                      )}
                                    </span>
                                  </div>

                                  {!isStaff &&
                                    budgetPayload.status === "PENDENTE" && (
                                      <div className="budget-client-actions">
                                        <button
                                          type="button"
                                          className="btn-accept-budget"
                                          onClick={() =>
                                            void handleClientBudgetDecision(
                                              msg.id,
                                              "ACEITA",
                                            )
                                          }
                                          disabled={
                                            isAccountInactive ||
                                            activeChatIsClosed ||
                                            respondingProposalId === msg.id
                                          }
                                        >
                                          {respondingProposalId === msg.id
                                            ? "Processando…"
                                            : "✓ Aceitar Orçamento"}
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-reject-budget"
                                          onClick={() =>
                                            handleOpenRenegotiationModal(
                                              msg.id,
                                              budgetPayload,
                                            )
                                          }
                                          disabled={
                                            isAccountInactive ||
                                            activeChatIsClosed ||
                                            respondingProposalId === msg.id ||
                                            submittingRenegotiation
                                          }
                                        >
                                          Renegociar
                                        </button>
                                      </div>
                                    )}

                                  {budgetPayload.status === "ACEITA" && (
                                    <div className="MercadoPago-footer-actions">
                                      {!isStaff ? (
                                        <button
                                          type="button"
                                          className="MercadoPago-pay-button"
                                          disabled={
                                            isAccountInactive ||
                                            activeChatIsClosed
                                          }
                                          onClick={() =>
                                            handleOpenPaymentModal(
                                              msg.id,
                                              budgetPayload,
                                            )
                                          }
                                        >
                                          💳 Pagar com Mercado Pago (Cartão ou
                                          Pix) →
                                        </button>
                                      ) : (
                                        <p className="MercadoPago-paid-notice is-waiting">
                                          ⏳ Aguardando pagamento do cliente
                                        </p>
                                      )}
                                    </div>
                                  )}

                                  {budgetPayload.status === "PAGA" && (
                                    <div className="MercadoPago-footer-actions">
                                      <p className="MercadoPago-paid-notice is-confirmed">
                                        ✓ Pago via Mercado Pago
                                        {budgetPayload.paymentId
                                          ? ` (ID ${budgetPayload.paymentId})`
                                          : ""}
                                      </p>
                                    </div>
                                  )}
                                </div>
                              )}

                            <span
                              className="message-time"
                              style={
                                isRejectedProposalNotice
                                  ? { color: "#92400e" }
                                  : undefined
                              }
                            >
                              {timeLabel}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Botão flutuante para descer ao fim das mensagens */}
              {isScrolledUp && (
                <button
                  type="button"
                  className="btn-scroll-bottom"
                  onClick={() => scrollToBottom("smooth")}
                  aria-label="Rolar para mensagens recentes"
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                  <span>Recentes</span>
                  {unreadWhileScrolled > 0 && (
                    <span className="scroll-bottom-badge">
                      {unreadWhileScrolled}
                    </span>
                  )}
                </button>
              )}

              {/* Menu de Ações Rápidas */}
              {showQuickActions &&
                !activeChatIsClosed &&
                !isAccountInactive && (
                <>
                  <div
                    className="quick-actions-backdrop"
                    onClick={() => setShowQuickActions(false)}
                    aria-hidden="true"
                  />
                  <div className="quick-actions-drawer" role="menu">
                    <button
                      type="button"
                      className="quick-action-item"
                      disabled={uploadingFile}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <span className="quick-action-icon">📄</span>
                      <div>
                        <strong>
                          {uploadingFile
                            ? "Enviando arquivo…"
                            : "Enviar Arquivo (PDF ou DXF)"}
                        </strong>
                        <p>
                          Certidão de matrícula em PDF (até 20 MB) ou projeto DXF
                          (até 5 MB)
                        </p>
                      </div>
                    </button>

                    {isStaff ? (
                      <button
                        type="button"
                        className="quick-action-item"
                        onClick={() => {
                          setShowQuickActions(false);
                          setShowBudgetModal(true);
                        }}
                      >
                        <span className="quick-action-icon">💼</span>
                        <div>
                          <strong>Gerar Proposta de Orçamento</strong>
                          <p>
                            Emitir proposta oficial com cobrança via Mercado
                            Pago®
                          </p>
                        </div>
                      </button>
                    ) : (
                      <div className="client-permission-hint">
                        ℹ️ Para solicitar orçamentos, envie a matrícula em PDF e
                        converse com a equipe no chat.
                      </div>
                    )}
                  </div>
                </>
              )}

              {activeChatIsClosed ? (
                <div className="chat-closed-notice" role="status">
                  {activeConversaId
                    ? isAccountInactive
                      ? "Sua conta está temporariamente inativa (modo apenas leitura). Histórico disponível apenas para consulta."
                      : "Este atendimento foi encerrado. Histórico disponível apenas para consulta."
                    : isStaff
                      ? "Selecione um atendimento para enviar mensagens."
                      : isAccountInactive
                        ? "Sua conta está temporariamente inativa (modo apenas leitura). A abertura de novos chamados está desabilitada."
                        : "Carregando canal de atendimento…"}
                </div>
              ) : (
                <>
                  {isAccountInactive && (
                    <div
                      className="chat-closed-notice"
                      role="alert"
                      style={{
                        backgroundColor: "#fffbeb",
                        color: "#92400e",
                        borderTopColor: "#fde68a",
                      }}
                    >
                      ⚠️ Sua conta está temporariamente inativa (modo apenas
                      leitura). O envio de mensagens, anexos e abertura de novos
                      chamados está desabilitado.
                    </div>
                  )}

                  <form className="chat-input-bar" onSubmit={handleSendMessage}>
                    <input
                      type="file"
                      ref={fileInputRef}
                      style={{ display: "none" }}
                      disabled={isAccountInactive}
                      accept=".pdf,.dxf,application/pdf,application/dxf,image/vnd.dxf"
                      onChange={(e) => void handleFileUpload(e)}
                    />

                    <button
                      type="button"
                      className={`btn-action-trigger ${showQuickActions ? "is-active" : ""}`}
                      onClick={() => setShowQuickActions(!showQuickActions)}
                      disabled={
                        isAccountInactive || uploadingFile || sendingMessage
                      }
                      aria-label="Abrir opções de anexo"
                      title={
                        isAccountInactive
                          ? "Conta temporariamente inativa (somente leitura)"
                          : "Anexar PDF/DXF ou ações rápidas"
                      }
                    >
                      +
                    </button>

                    <div
                      className="chat-input-pill"
                      data-replicated-value={
                        isAccountInactive
                          ? "Conta temporariamente inativa (modo apenas leitura)"
                          : inputText || inputPlaceholder
                      }
                    >
                      <textarea
                        ref={textareaRef}
                        rows={1}
                        className={`chat-text-input ${isInputScrollable ? "is-scrollable" : ""}`}
                        placeholder={
                          isAccountInactive
                            ? "Conta temporariamente inativa (modo apenas leitura)"
                            : uploadingFile
                              ? "Enviando arquivo para o servidor…"
                              : inputPlaceholder
                        }
                        value={inputText}
                        disabled={
                          isAccountInactive || sendingMessage || uploadingFile
                        }
                        onChange={(e) => setInputText(e.target.value)}
                        aria-label="Mensagem de atendimento"
                      />
                    </div>

                    <button
                      type="submit"
                      className="btn-send-message"
                      disabled={
                        isAccountInactive ||
                        !inputText.trim() ||
                        sendingMessage ||
                        uploadingFile
                      }
                      aria-label="Enviar mensagem"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z" />
                      </svg>
                    </button>
                  </form>
                </>
              )}
            </div>
          </section>

          {!isStaff &&
            !isAccountInactive &&
            activeStatusProjeto === "CONCLUIDO" &&
            !avaliacao && (
              <section
                className="service-rating-prompt"
                aria-labelledby="rating-prompt-title"
              >
                <h3 id="rating-prompt-title">Como foi sua experiência?</h3>
                <p>
                  Seu serviço foi concluído. Avalie o atendimento da Life
                  Topografia.
                </p>
                <button
                  type="button"
                  className="btn-open-rating"
                  onClick={() => setShowRatingModal(true)}
                >
                  Avaliar Atendimento
                </button>
              </section>
            )}

          {!isStaff && avaliacao && (
            <p className="rating-success-message" role="status">
              Obrigado pela sua avaliação! Nota registrada: {avaliacao.nota}/5.
            </p>
          )}

          {/* MODAL EXCLUSIVO DA EQUIPE: Criar Proposta de Orçamento */}
          {showBudgetModal && isStaff && (
            <div className="budget-modal-backdrop" onClick={closeBudgetModal}>
              <div
                className="budget-modal-content"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="modal-budget-title"
              >
                <header className="budget-modal-header">
                  <span className="MercadoPago-badge-pill">
                    MercadoPago® emissão oficial
                  </span>
                  <h3 id="modal-budget-title">Gerar Proposta de Orçamento</h3>
                  <button
                    type="button"
                    className="btn-close-modal"
                    onClick={closeBudgetModal}
                    disabled={submittingBudget}
                    aria-label="Fechar modal"
                  >
                    ✕
                  </button>
                </header>

                <form
                  onSubmit={(e) => void handleSendBudgetProposal(e)}
                  className="budget-modal-form"
                >
                  <div className="modal-field-group">
                    <label htmlFor="budget-service-name">
                      Serviço Topográfico:
                    </label>
                    <input
                      id="budget-service-name"
                      type="text"
                      placeholder="Ex.: Demarcação de Divisa com GNSS RTK"
                      value={budgetTitle}
                      minLength={3}
                      maxLength={160}
                      disabled={submittingBudget}
                      onChange={(e) => setBudgetTitle(e.target.value)}
                      required
                    />
                  </div>

                  <div className="modal-field-group">
                    <label htmlFor="budget-service-amount">Valor Total:</label>
                    <input
                      id="budget-service-amount"
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="R$ 00,00"
                      value={formatCentsToBRL(budgetCents)}
                      disabled={submittingBudget}
                      onChange={handleBudgetAmountChange}
                      onPaste={handleBudgetAmountPaste}
                      aria-invalid={Boolean(budgetAmountError)}
                      aria-describedby="budget-amount-feedback"
                      required
                    />
                    {budgetAmountError ? (
                      <p
                        id="budget-amount-feedback"
                        className="modal-field-error"
                        role="alert"
                      >
                        {budgetAmountError}
                      </p>
                    ) : budgetCents <= 0 ? (
                      <p
                        id="budget-amount-feedback"
                        className="modal-field-hint"
                      >
                        Informe um valor maior que{" "}
                        <span className="nowrap-value">R$ 00,00</span>.
                      </p>
                    ) : null}
                  </div>

                  <div className="modal-field-group">
                    <label htmlFor="budget-service-desc">
                      Escopo Técnico e Entregáveis:
                    </label>
                    <textarea
                      id="budget-service-desc"
                      rows={3}
                      maxLength={2000}
                      placeholder="Ex.: Levantamento planialtimétrico cadastral, emissão de ART registrada no CREA/SP, memorial descritivo e arquivo DXF."
                      value={budgetDescription}
                      disabled={submittingBudget}
                      onChange={(e) => setBudgetDescription(e.target.value)}
                    />
                  </div>

                  <footer className="budget-modal-footer">
                    <button
                      type="button"
                      className="btn-modal-cancel"
                      onClick={closeBudgetModal}
                      disabled={submittingBudget}
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="btn-modal-submit"
                      disabled={
                        submittingBudget ||
                        budgetCents <= 0 ||
                        budgetTitle.trim().length < 3
                      }
                    >
                      {submittingBudget
                        ? "Enviando…"
                        : "Enviar Proposta ao Cliente"}
                    </button>
                  </footer>
                </form>
              </div>
            </div>
          )}

          {showRatingModal && !isStaff && (
            <div
              className="budget-modal-backdrop"
              onClick={() => {
                if (!submittingRating) setShowRatingModal(false);
              }}
            >
              <div
                className="budget-modal-content rating-modal-content"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="rating-modal-title"
              >
                <header className="budget-modal-header">
                  <h3 id="rating-modal-title">Avaliar Atendimento</h3>
                  <button
                    type="button"
                    className="btn-close-modal"
                    onClick={() => setShowRatingModal(false)}
                    disabled={submittingRating}
                    aria-label="Fechar avaliação"
                  >
                    ✕
                  </button>
                </header>

                <form
                  onSubmit={(e) => void handleSubmitRating(e)}
                  className="budget-modal-form"
                >
                  <fieldset className="rating-fieldset">
                    <legend>Selecione uma nota de 1 a 5:</legend>
                    <div className="rating-stars">
                      {[1, 2, 3, 4, 5].map((value) => (
                        <button
                          key={value}
                          type="button"
                          className={value <= rating ? "is-selected" : ""}
                          disabled={submittingRating}
                          onClick={() => setRating(value)}
                          aria-label={`${value} ${value === 1 ? "estrela" : "estrelas"}`}
                          aria-pressed={rating === value}
                        >
                          ★
                        </button>
                      ))}
                    </div>
                  </fieldset>

                  <div className="modal-field-group">
                    <label htmlFor="rating-comment">
                      Comentário (opcional):
                    </label>
                    <textarea
                      id="rating-comment"
                      rows={4}
                      maxLength={1000}
                      placeholder="Conte como foi sua experiência..."
                      value={ratingComment}
                      disabled={submittingRating}
                      onChange={(e) => setRatingComment(e.target.value)}
                    />
                  </div>

                  <footer className="budget-modal-footer">
                    <button
                      type="button"
                      className="btn-modal-cancel"
                      onClick={() => setShowRatingModal(false)}
                      disabled={submittingRating}
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="btn-modal-submit"
                      disabled={rating === 0 || submittingRating}
                    >
                      {submittingRating ? "Enviando…" : "Enviar Avaliação"}
                    </button>
                  </footer>
                </form>
              </div>
            </div>
          )}

          {dxfPreviewModal && (
            <div
              className="budget-modal-backdrop"
              onClick={() => setDxfPreviewModal(null)}
            >
              <div
                className="budget-modal-content"
                style={{ maxWidth: "860px", width: "95%" }}
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="dxf-preview-modal-title"
              >
                <header className="budget-modal-header">
                  <span className="MercadoPago-badge-pill">
                    Pré-visualização CAD (DXF)
                  </span>
                  <h3 id="dxf-preview-modal-title">
                    {dxfPreviewModal.fileName}
                  </h3>
                  <button
                    type="button"
                    className="btn-close-modal"
                    onClick={() => setDxfPreviewModal(null)}
                    aria-label="Fechar pré-visualização DXF"
                  >
                    ✕
                  </button>
                </header>

                <div className="budget-modal-form">
                  {dxfPreviewModal.loading ? (
                    <div
                      role="status"
                      style={{
                        padding: "48px 20px",
                        textAlign: "center",
                        color: "#475569",
                        fontWeight: 600,
                      }}
                    >
                      Carregando desenho DXF…
                    </div>
                  ) : dxfPreviewModal.error ? (
                    <p className="modal-field-error" role="alert">
                      {dxfPreviewModal.error}
                    </p>
                  ) : dxfPreviewModal.content ? (
                    <DxfViewer
                      dxfContent={dxfPreviewModal.content}
                      fileName={dxfPreviewModal.fileName}
                      height={460}
                    />
                  ) : null}

                  <footer className="budget-modal-footer">
                    <button
                      type="button"
                      className="btn-modal-cancel"
                      onClick={() => setDxfPreviewModal(null)}
                    >
                      Fechar
                    </button>
                    <button
                      type="button"
                      className="btn-modal-submit"
                      onClick={() =>
                        void handleDownloadFile(dxfPreviewModal.objectKey)
                      }
                    >
                      Baixar DXF
                    </button>
                  </footer>
                </div>
              </div>
            </div>
          )}

          {renegotiationTarget && !isStaff && (
            <div
              className="budget-modal-backdrop"
              onClick={closeRenegotiationModal}
            >
              <div
                className="budget-modal-content"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="renegotiation-modal-title"
                aria-describedby="renegotiation-modal-desc"
              >
                <header className="budget-modal-header">
                  <span className="MercadoPago-badge-pill">
                    Renegociação de Orçamento
                  </span>
                  <h3 id="renegotiation-modal-title">Solicitar renegociação</h3>
                  <button
                    type="button"
                    className="btn-close-modal"
                    onClick={closeRenegotiationModal}
                    disabled={submittingRenegotiation}
                    aria-label="Fechar modal de renegociação"
                  >
                    ✕
                  </button>
                </header>

                <p
                  id="renegotiation-modal-desc"
                  className="modal-field-hint"
                  style={{ marginBottom: "14px" }}
                >
                  Proposta:{" "}
                  <strong>{renegotiationTarget.serviceTitle}</strong> (
                  {formatCentsToBRL(renegotiationTarget.amountCents)})
                </p>

                <form
                  onSubmit={(e) => void handleConfirmRenegotiation(e)}
                  className="budget-modal-form"
                  noValidate
                >
                  <div className="modal-field-group">
                    <label htmlFor="renegotiation-reason">
                      Motivo da renegociação:
                    </label>
                    <textarea
                      id="renegotiation-reason"
                      ref={renegotiationTextareaRef}
                      rows={4}
                      maxLength={3500}
                      placeholder="Descreva o motivo ou as condições para renegociação..."
                      value={renegotiationReason}
                      disabled={submittingRenegotiation}
                      aria-required="true"
                      aria-invalid={Boolean(renegotiationError)}
                      aria-describedby="renegotiation-reason-feedback"
                      style={
                        renegotiationError
                          ? { borderColor: "#dc2626" }
                          : undefined
                      }
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setRenegotiationReason(nextVal);
                        if (renegotiationError && nextVal.trim()) {
                          setRenegotiationError("");
                        }
                      }}
                    />
                    {renegotiationError ? (
                      <p
                        id="renegotiation-reason-feedback"
                        className="modal-field-error"
                        role="alert"
                      >
                        {renegotiationError}
                      </p>
                    ) : (
                      <p
                        id="renegotiation-reason-feedback"
                        className="modal-field-hint"
                      >
                        Explique os ajustes desejados (valor, prazo ou escopo)
                        para a equipe revisar a proposta.
                      </p>
                    )}
                  </div>

                  <footer className="budget-modal-footer">
                    <button
                      type="button"
                      className="btn-modal-cancel"
                      onClick={closeRenegotiationModal}
                      disabled={submittingRenegotiation}
                      style={
                        submittingRenegotiation
                          ? { opacity: 0.5, cursor: "not-allowed" }
                          : undefined
                      }
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      className="btn-modal-submit"
                      disabled={
                        submittingRenegotiation ||
                        isAccountInactive ||
                        activeChatIsClosed
                      }
                    >
                      {submittingRenegotiation
                        ? "Enviando…"
                        : "Enviar renegociação"}
                    </button>
                  </footer>
                </form>
              </div>
            </div>
          )}

          {propostaPagamentoSelecionada && (
            <Suspense fallback={null}>
              <Pagamento
                isOpen={true}
                onClose={() => setPropostaPagamentoSelecionada(null)}
                idPedido={propostaPagamentoSelecionada.orderCode}
                conversaId={propostaPagamentoSelecionada.conversaId}
                mensagemId={propostaPagamentoSelecionada.mensagemId}
                tituloServico={propostaPagamentoSelecionada.serviceTitle}
                descricaoServico={propostaPagamentoSelecionada.description}
                valorPedido={propostaPagamentoSelecionada.amountReais}
                payerEmail={user?.email}
                onSubmitPayment={(payload) =>
                  submitProposalPaymentApi(
                    propostaPagamentoSelecionada.mensagemId,
                    payload,
                  )
                }
                onCheckPixStatus={(paymentId) =>
                  checkProposalPaymentStatusApi(
                    propostaPagamentoSelecionada.mensagemId,
                    paymentId,
                  )
                }
                onPaymentSuccess={handlePaymentApproved}
              />
            </Suspense>
          )}
        </main>
      </div>
    </>
  );
}
