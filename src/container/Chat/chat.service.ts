import { jwt } from "zod";
import { apiRequest } from "../../lib/apiClient";
import { getAvatarPublicUrl } from "../../utils/users/urlConversor";
import type {
  PaymentBrickSubmitPayload,
  PaymentPixStatusResult,
  PaymentSubmissionResult,
} from "../../components/Pop-Up/Pagamento/pagamento.types";

export type StatusProjeto =
  | "ORCAMENTO"
  | "EM_ANDAMENTO"
  | "AGUARDANDO_CLIENTE"
  | "APROVADO"
  | "CONCLUIDO"
  | "CANCELADO";

export type TipoMensagem = "TEXTO" | "ARQUIVO" | "PROPOSTA";

export type CategoriaArquivo =
  | "MAPA"
  | "COORDENADAS"
  | "PROJETO"
  | "COMPROVANTE"
  | "OUTRO";

export type UploadMimeType =
  | "application/pdf"
  | "application/dxf"
  | "image/vnd.dxf";

export interface ConversaRow {
  id: string;
  remetente_id: string;
  destinatario_id: string;
  status_projeto: StatusProjeto;
  created_at: string;
}

export interface EnrichedConversa extends ConversaRow {
  unreadCount: number;
  cliente?: {
    id: string;
    nome: string;
    tipo_perfil: string;
    documento: string | null;
    foto_url?: string | null;
  };
  atendente?: {
    id: string;
    nome: string;
    foto_url?: string | null;
  };
}

export type RemetenteLado = "EQUIPE_LIFE" | "CLIENTE";

export interface MensagemRow {
  id: string;
  conversa_id: string;
  remetente_id: string;
  tipo_mensagem: TipoMensagem;
  conteudo: string;
  lida: boolean;
  created_at: string;
  remetente_nome?: string | null;
  remetente_lado?: RemetenteLado;
  remetente_foto_url?: string | null;
}

export interface ArquivoChatRow {
  id: string;
  conversa_id: string;
  remetente_id: string;
  tipo_arquivo: CategoriaArquivo;
  nome_arquivo: string;
  url_arquivo: string;
  created_at: string;
}

export interface AvaliacaoRow {
  id: string;
  conversa_id: string;
  avaliador_id: string;
  nota: number;
  comentario: string | null;
  created_at: string;
}

export interface BudgetPayload {
  serviceTitle: string;
  amountCents: number;
  description: string;
  status: "PENDENTE" | "ACEITA" | "REJEITADA" | "PAGA";
  paymentId?: string;
  paidAt?: string;
}

export interface FileMessagePayload {
  nomeArquivo: string;
  tipoArquivo: CategoriaArquivo;
  objectKey: string;
}

export interface ConversationDetailResponse {
  conversa: ConversaRow;
  mensagens: MensagemRow[];
  arquivos: ArquivoChatRow[];
  avaliacao: AvaliacaoRow | null;
}

export class ChatApiError extends Error {
  public readonly status?: number;
  public readonly code?: string;

  constructor(
    message: string,
    options?: { status?: number; code?: string },
  ) {
    super(message);
    this.name = "ChatApiError";
    this.status = options?.status;
    this.code = options?.code;
  }
}

const MAX_SIZE_BY_MIME: Record<UploadMimeType, number> = {
  "application/pdf": 20 * 1024 * 1024,
  "application/dxf": 5 * 1024 * 1024,
  "image/vnd.dxf": 5 * 1024 * 1024,
};

export function parseBudgetPayload(conteudo: string): BudgetPayload | null {
  try {
    const parsed = JSON.parse(conteudo) as Partial<BudgetPayload>;
    if (
      !parsed ||
      typeof parsed.serviceTitle !== "string" ||
      typeof parsed.amountCents !== "number"
    ) {
      return null;
    }
    return {
      serviceTitle: parsed.serviceTitle,
      amountCents: parsed.amountCents,
      description: typeof parsed.description === "string" ? parsed.description : "",
      status:
        parsed.status === "PAGA" ||
        parsed.status === "ACEITA" ||
        parsed.status === "REJEITADA"
          ? parsed.status
          : "PENDENTE",
      ...(typeof parsed.paymentId === "string"
        ? { paymentId: parsed.paymentId }
        : {}),
      ...(typeof parsed.paidAt === "string" ? { paidAt: parsed.paidAt } : {}),
    };
  } catch {
    return null;
  }
}

export function parseFileMessagePayload(
  conteudo: string,
): FileMessagePayload | null {
  try {
    const parsed = JSON.parse(conteudo) as Partial<FileMessagePayload>;
    if (
      !parsed ||
      typeof parsed.nomeArquivo !== "string" ||
      typeof parsed.objectKey !== "string"
    ) {
      return null;
    }
    return {
      nomeArquivo: parsed.nomeArquivo,
      tipoArquivo: parsed.tipoArquivo ?? "OUTRO",
      objectKey: parsed.objectKey,
    };
  } catch {
    return null;
  }
}

function unwrapSupabaseRow<T>(candidate: unknown): T | null {
  if (!candidate || typeof candidate !== "object") return null;
  const record = candidate as Record<string, unknown>;
  if ("id" in record) {
    return record as T;
  }
  if (
    "data" in record &&
    record.data &&
    typeof record.data === "object" &&
    "id" in (record.data as Record<string, unknown>)
  ) {
    return record.data as T;
  }
  return null;
}

export function resolveChatUploadMimeType(file: File): UploadMimeType | null {
  const normalizedType = file.type.toLowerCase();
  const lowerName = file.name.toLowerCase();

  if (normalizedType === "application/pdf" || lowerName.endsWith(".pdf")) {
    return "application/pdf";
  }
  if (normalizedType === "image/vnd.dxf") {
    return "image/vnd.dxf";
  }
  if (normalizedType === "application/dxf" || lowerName.endsWith(".dxf")) {
    return "application/dxf";
  }
  return null;
}

function inferCategoriaArquivo(fileName: string): CategoriaArquivo {
  return fileName.toLowerCase().endsWith(".dxf") ? "PROJETO" : "MAPA";
}

export async function fetchConversations(
  signal?: AbortSignal,
): Promise<{ isStaff: boolean; conversas: EnrichedConversa[] }> {
  const response = await apiRequest<{
    isStaff: boolean;
    conversas: EnrichedConversa[];
  }>("/api/chat/conversas", {
    method: "GET",
    signal,
  });
  console.log("Resposta da API de conversas:", jwt);
  if (!response.ok) {
    throw new ChatApiError(
      response.message ?? "Não foi possível carregar as conversas.",
      { status: response.status, code: response.code },
    );
  }

  return {
    ...response.data,
    conversas: (response.data.conversas ?? []).map((conv) => ({
      ...conv,
      ...(conv.cliente
        ? {
            cliente: {
              ...conv.cliente,
              foto_url: getAvatarPublicUrl(conv.cliente.foto_url) ?? null,
            },
          }
        : {}),
      ...(conv.atendente
        ? {
            atendente: {
              ...conv.atendente,
              foto_url: getAvatarPublicUrl(conv.atendente.foto_url) ?? null,
            },
          }
        : {}),
    })),
  };
}

export async function fetchConversationMessages(
  conversaId: string,
  signal?: AbortSignal,
): Promise<ConversationDetailResponse> {
  const response = await apiRequest<ConversationDetailResponse>(
    `/api/chat/conversas/${encodeURIComponent(conversaId)}/mensagens`,
    {
      method: "GET",
      signal,
    },
  );

  if (!response.ok) {
    throw new ChatApiError(
      response.message ?? "Não foi possível carregar o histórico da conversa.",
      { status: response.status, code: response.code },
    );
  }

  return {
    ...response.data,
    mensagens: (response.data.mensagens ?? []).map((msg) => ({
      ...msg,
      remetente_foto_url: getAvatarPublicUrl(msg.remetente_foto_url) ?? null,
    })),
  };
}

export async function sendTextMessageApi(
  conversaId: string,
  texto: string,
): Promise<MensagemRow | null> {
  const response = await apiRequest<unknown>(
    `/api/chat/conversas/${encodeURIComponent(conversaId)}/mensagens`,
    {
      method: "POST",
      body: { texto },
    },
  );

  if (!response.ok) {
    throw new Error(response.message ?? "Erro ao enviar mensagem.");
  }

  const candidate = response.data as Partial<MensagemRow> | null;
  if (
    candidate &&
    typeof candidate.id === "string" &&
    typeof candidate.conteudo === "string"
  ) {
    return candidate as MensagemRow;
  }

  return null;
}

export async function createBudgetProposalApi(
  conversaId: string,
  input: {
    serviceTitle: string;
    amountCents: number;
    description?: string;
  },
): Promise<MensagemRow> {
  const response = await apiRequest<MensagemRow>(
    `/api/chat/conversas/${encodeURIComponent(conversaId)}/propostas`,
    {
      method: "POST",
      body: input,
    },
  );

  if (!response.ok) {
    throw new Error(
      response.message ?? "Erro ao enviar proposta de orçamento.",
    );
  }

  return response.data;
}

export async function respondBudgetProposalApi(
  mensagemId: string,
  action: "ACEITA" | "REJEITADA",
): Promise<{ proposal: MensagemRow; confirmationMessage: MensagemRow }> {
  const response = await apiRequest<{
    proposal: MensagemRow;
    confirmationMessage: MensagemRow;
  }>(`/api/chat/mensagens/${encodeURIComponent(mensagemId)}/proposta`, {
    method: "PATCH",
    body: { action },
  });

  if (!response.ok) {
    throw new Error(
      response.message ?? "Erro ao responder à proposta de orçamento.",
    );
  }

  return response.data;
}

export async function updateConversationStatusApi(
  conversaId: string,
  status: "FECHADO" | "COMPLETO",
): Promise<ConversaRow> {
  const response = await apiRequest<ConversaRow>(
    `/api/chat/conversas/${encodeURIComponent(conversaId)}/status`,
    {
      method: "PATCH",
      body: { status },
    },
  );

  if (!response.ok) {
    throw new Error(
      response.message ?? "Erro ao atualizar status do atendimento.",
    );
  }

  return response.data;
}

export async function submitRatingApi(
  conversaId: string,
  nota: number,
  comentario?: string,
): Promise<AvaliacaoRow> {
  const response = await apiRequest<AvaliacaoRow>(
    `/api/chat/conversas/${encodeURIComponent(conversaId)}/avaliacao`,
    {
      method: "POST",
      body: {
        nota,
        ...(comentario ? { comentario } : {}),
      },
    },
  );

  if (!response.ok) {
    throw new Error(response.message ?? "Erro ao enviar avaliação.");
  }

  return response.data;
}

export async function uploadChatFile3Step(
  conversaId: string,
  file: File,
): Promise<{ arquivo: ArquivoChatRow | null; mensagem: MensagemRow | null }> {
  const mimeType = resolveChatUploadMimeType(file);
  if (!mimeType) {
    throw new Error(
      "Formato inválido. Envie arquivos apenas no formato PDF ou DXF.",
    );
  }

  if (file.size <= 0) {
    throw new Error("O arquivo selecionado está vazio.");
  }

  const maxSize = MAX_SIZE_BY_MIME[mimeType];
  if (file.size > maxSize) {
    const limitMb = Math.round(maxSize / (1024 * 1024));
    throw new Error(`O arquivo excede o tamanho máximo de ${limitMb} MB.`);
  }

  const trimmedName = file.name.trim().slice(0, 180) || "documento";

  // Passo 1: Pedir URL pré-assinada
  const presignRes = await apiRequest<{
    uploadUrl: string;
    objectKey: string;
  }>(`/api/chat/conversas/${encodeURIComponent(conversaId)}/arquivos/presign`, {
    method: "POST",
    body: {
      tipo_arquivo: mimeType,
      tamanho_bytes: file.size,
      nome_arquivo: trimmedName,
    },
  });

  if (!presignRes.ok || !presignRes.data.uploadUrl) {
    throw new Error(
      presignRes.ok
        ? "Erro ao gerar URL de envio do arquivo."
        : presignRes.message,
    );
  }

  // Passo 2: Enviar bytes direto ao R2 (APENAS Content-Type, NUNCA Authorization)
  const putRes = await fetch(presignRes.data.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": mimeType,
    },
    body: file,
  });

  if (!putRes.ok) {
    throw new Error(
      "Falha ao enviar o arquivo para o armazenamento. Tente novamente.",
    );
  }

  // Passo 3: Confirmar registro no banco
  const confirmRes = await apiRequest<{
    arquivo?: unknown;
    mensagem?: unknown;
    message?: unknown;
  }>(`/api/chat/conversas/${encodeURIComponent(conversaId)}/arquivos`, {
    method: "POST",
    body: {
      categoria_arquivo: inferCategoriaArquivo(trimmedName),
      nome_arquivo: trimmedName,
      objectKey: presignRes.data.objectKey,
    },
  });

  if (!confirmRes.ok) {
    throw new Error(
      confirmRes.message ?? "Erro ao confirmar o registro do arquivo.",
    );
  }

  return {
    arquivo: unwrapSupabaseRow<ArquivoChatRow>(confirmRes.data?.arquivo),
    mensagem: unwrapSupabaseRow<MensagemRow>(
      confirmRes.data?.mensagem ?? confirmRes.data?.message,
    ),
  };
}

export async function getFileDownloadUrlApi(
  arquivoId: string,
): Promise<{ downloadUrl: string; nomeArquivo: string }> {
  const response = await apiRequest<{
    downloadUrl: string;
    nomeArquivo: string;
  }>(`/api/chat/arquivos/${encodeURIComponent(arquivoId)}/download`, {
    method: "GET",
  });

  if (!response.ok) {
    throw new Error(
      response.message ?? "Não foi possível gerar o link de download.",
    );
  }

  return response.data;
}

export async function submitProposalPaymentApi(
  mensagemId: string,
  payload: PaymentBrickSubmitPayload,
): Promise<PaymentSubmissionResult> {
  const response = await apiRequest<PaymentSubmissionResult>(
    `/api/chat/propostas/${encodeURIComponent(mensagemId)}/pagamento`,
    {
      method: "POST",
      body: {
        valorPedido: payload.valorPedido,
        paymentType: payload.paymentType,
        selectedPaymentMethod: payload.selectedPaymentMethod,
        formData: payload.formData,
      },
    },
  );

  if (!response.ok) {
    throw new Error(
      response.message ?? "Não foi possível processar o pagamento.",
    );
  }

  return response.data;
}

export async function checkProposalPaymentStatusApi(
  mensagemId: string,
  paymentId: string,
): Promise<PaymentPixStatusResult> {
  const response = await apiRequest<PaymentPixStatusResult>(
    `/api/chat/propostas/${encodeURIComponent(mensagemId)}/pagamento/${encodeURIComponent(paymentId)}/status`,
    {
      method: "GET",
    },
  );

  if (!response.ok) {
    throw new Error(
      response.message ?? "Não foi possível verificar o status do pagamento.",
    );
  }

  return response.data;
}
