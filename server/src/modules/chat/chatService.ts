import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { s3Client } from "../../Shared/storage/r2.js";
import { supabaseAdmin } from "../../Shared/database/banco.js";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "../../config/env.js";
import {
  isConversationInHelperScope,
  resolveHelperPermissionScope,
  type HelperPermissionScope,
} from "../admin/helperPermissions.js";

export type StatusProjeto =
  | "ORCAMENTO"
  | "EM_ANDAMENTO"
  | "AGUARDANDO_CLIENTE"
  | "APROVADO"
  | "CONCLUIDO"
  | "CANCELADO";

export type TipoMensagem = "TEXTO" | "ARQUIVO" | "PROPOSTA";

export interface ConversaRow {
  id: string;
  remetente_id: string;
  destinatario_id: string;
  status_projeto: StatusProjeto;
  created_at: string;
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
  tipo_arquivo: "MAPA" | "COORDENADAS" | "PROJETO" | "COMPROVANTE" | "OUTRO";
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

export interface EnrichedConversa extends ConversaRow {
  unreadCount: number;
  cliente?: {
    id: string;
    nome: string;
    tipo_perfil: string;
    documento: string | null;
    foto_url: string | null;
  };
  atendente?: {
    id: string;
    nome: string;
    foto_url: string | null;
  };
}

interface ChatAccessResult {
  conversa: ConversaRow;
  isStaff: boolean;
}

export class ChatDomainError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = "ChatDomainError";
  }
}

type ChatHelperPermission = "responder_chat" | "acessar_baixar_arquivos";
type AllowedHelperScope = Extract<HelperPermissionScope, { allowed: true }>;

// Usado apenas para rotulagem visual de remetente no histórico (nunca para autorização).
function isStaffSenderRole(role: string): boolean {
  return role === "ADMIN" || role === "AUXILIAR";
}

async function requireHelperChatScope(
  userId: string,
  permission: ChatHelperPermission,
): Promise<AllowedHelperScope> {
  const result = await resolveHelperPermissionScope(userId, permission);
  if (!result.ok) {
    throw new Error(result.message);
  }

  if (!result.scope.allowed) {
    throw new ChatDomainError(
      "FORBIDDEN",
      permission === "acessar_baixar_arquivos"
        ? "Acesso negado: você não tem permissão para acessar ou enviar arquivos no chat."
        : "Acesso negado: você não tem permissão para atender no chat.",
      403,
    );
  }

  return result.scope;
}

async function getUserProfileStatus(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from("perfis")
    .select("status")
    .eq("id", userId)
    .maybeSingle<{ status: string | null }>();

  if (error) {
    throw new Error(`Erro ao verificar status do perfil: ${error.message}`);
  }

  return data?.status?.trim().toUpperCase() ?? null;
}

const CHAT_LIMITED_ACCESS_MESSAGE =
  "Seu acesso a este chat foi limitado. Por favor, consulte a empresa em que você está inserido ou o administrador para mais informações.";

async function assertUserNotSuspended(userId: string): Promise<void> {
  const status = await getUserProfileStatus(userId);
  if (status === "AFASTADO") {
    throw new ChatDomainError(
      "ACCOUNT_SUSPENDED",
      CHAT_LIMITED_ACCESS_MESSAGE,
      403,
    );
  }
}

async function resolveClientOwnerId(
  userId: string,
  role: string,
): Promise<string> {
  if (role !== "MEMBRO_EMPRESA") {
    return userId;
  }

  const { data: link, error: linkError } = await supabaseAdmin
    .from("membros_empresa")
    .select("empresa_id")
    .eq("funcionario_id", userId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ empresa_id: string | null }>();

  if (linkError) {
    throw new Error(`Erro ao verificar vínculo da empresa: ${linkError.message}`);
  }

  if (!link?.empresa_id) {
    throw new ChatDomainError(
      "COMPANY_LINK_NOT_FOUND",
      "Vínculo ativo com a empresa não encontrado.",
      403,
    );
  }

  const companyStatus = await getUserProfileStatus(link.empresa_id);
  if (!companyStatus || companyStatus === "EXCLUIDO") {
    throw new ChatDomainError(
      "COMPANY_UNAVAILABLE",
      "A empresa vinculada não está disponível.",
      403,
    );
  }

  return link.empresa_id;
}

async function assertUserNotInactive(
  userId: string,
  role?: string,
): Promise<void> {
  const status = await getUserProfileStatus(userId);
  if (status === "AFASTADO") {
    throw new ChatDomainError(
      "ACCOUNT_SUSPENDED",
      CHAT_LIMITED_ACCESS_MESSAGE,
      403,
    );
  }
  if (status === "INATIVO") {
    throw new ChatDomainError(
      "ACCOUNT_INACTIVE",
      "Sua conta está temporariamente inativa.",
      403,
    );
  }

  if (role === "MEMBRO_EMPRESA") {
    const ownerId = await resolveClientOwnerId(userId, role);
    const ownerStatus = await getUserProfileStatus(ownerId);
    if (ownerStatus === "INATIVO") {
      throw new ChatDomainError(
        "ACCOUNT_INACTIVE",
        "A conta da empresa vinculada está temporariamente inativa.",
        403,
      );
    }
  }
}

function isConversationClosed(status: StatusProjeto): boolean {
  return status === "CONCLUIDO" || status === "CANCELADO";
}

async function assertChatAccess(
  userId: string,
  role: string,
  conversaId: string,
  requiredHelperPermission: ChatHelperPermission = "responder_chat",
): Promise<ChatAccessResult> {
  await assertUserNotSuspended(userId);

  const { data: chatData, error: chatError } = await supabaseAdmin
    .from("conversas")
    .select("id, remetente_id, destinatario_id, status_projeto, created_at")
    .eq("id", conversaId)
    .maybeSingle<ConversaRow>();

  if (chatError) {
    throw new Error(`Erro ao buscar chat: ${chatError.message}`);
  }
  if (!chatData) {
    throw new ChatDomainError(
      "CHAT_NOT_FOUND",
      "Conversa não encontrada.",
      404,
    );
  }

  if (role === "ADMIN") {
    return { conversa: chatData, isStaff: true };
  }

  if (role === "AUXILIAR") {
    const helperScope = await requireHelperChatScope(
      userId,
      requiredHelperPermission,
    );
    if (!isConversationInHelperScope(helperScope, chatData)) {
      throw new ChatDomainError(
        "FORBIDDEN",
        "Acesso negado: você não tem permissão para acessar esta conversa.",
        403,
      );
    }
    return { conversa: chatData, isStaff: true };
  }

  const ownerId = await resolveClientOwnerId(userId, role);
  if (chatData.remetente_id !== ownerId) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Acesso negado: você não tem permissão para acessar esta conversa.",
      403,
    );
  }

  return { conversa: chatData, isStaff: false };
}

export async function getOrCreateClientConversation(
  userId: string,
): Promise<ConversaRow> {
  const { data: existingChat, error: existingChatError } = await supabaseAdmin
    .from("conversas")
    .select("id, remetente_id, destinatario_id, status_projeto, created_at")
    .eq("remetente_id", userId)
    .not("status_projeto", "in", '("CONCLUIDO","CANCELADO")')
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<ConversaRow>();

  if (existingChatError) {
    throw new Error(
      `Erro ao buscar chat existente: ${existingChatError.message}`,
    );
  }

  if (existingChat) {
    return existingChat;
  }

  await assertUserNotInactive(userId);

  const { data: adminUser, error: adminUserError } = await supabaseAdmin
    .from("perfis")
    .select("id")
    .eq("tipo_perfil", "ADMIN")
    .eq("status", "ATIVO")
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (adminUserError) {
    throw new Error(
      `Erro ao buscar usuário administrador: ${adminUserError.message}`,
    );
  }

  if (!adminUser) {
    throw new ChatDomainError(
      "NO_ADMIN_AVAILABLE",
      "Nenhum técnico administrador disponível para iniciar o atendimento.",
      503,
    );
  }

  const { data: newChat, error: newChatError } = await supabaseAdmin
    .from("conversas")
    .insert({
      remetente_id: userId,
      destinatario_id: adminUser.id,
      status_projeto: "ORCAMENTO",
    })
    .select("id, remetente_id, destinatario_id, status_projeto, created_at")
    .single<ConversaRow>();

  if (newChatError) {
    throw new Error(`Erro ao criar novo chat: ${newChatError.message}`);
  }

  return newChat;
}

export async function listConversations(
  userId: string,
  role: string,
): Promise<{ isStaff: boolean; conversas: EnrichedConversa[] }> {
  await assertUserNotSuspended(userId);

  let helperScope: AllowedHelperScope | null = null;

  if (role === "AUXILIAR") {
    helperScope = await requireHelperChatScope(userId, "responder_chat");
  }

  const isStaff = role === "ADMIN" || role === "AUXILIAR";
  if (!isStaff) {
    const ownerId = await resolveClientOwnerId(userId, role);
    const userStatus = await getUserProfileStatus(userId);
    const ownerStatus =
      ownerId === userId ? userStatus : await getUserProfileStatus(ownerId);
    if (userStatus !== "INATIVO" && ownerStatus !== "INATIVO") {
      await getOrCreateClientConversation(ownerId);
    }

    const [conversasRes, unreadRes] = await Promise.all([
      supabaseAdmin
        .from("conversas")
        .select("id, remetente_id, destinatario_id, status_projeto, created_at")
        .eq("remetente_id", ownerId)
        .order("created_at", { ascending: false })
        .returns<ConversaRow[]>(),
      supabaseAdmin
        .from("mensagens")
        .select("conversa_id")
        .eq("lida", false)
        .neq("remetente_id", userId)
        .returns<{ conversa_id: string }[]>(),
    ]);

    if (conversasRes.error) {
      throw new Error(
        `Erro ao listar conversas do cliente: ${conversasRes.error.message}`,
      );
    }

    const unreadMap = new Map<string, number>();
    for (const msg of unreadRes.data ?? []) {
      unreadMap.set(msg.conversa_id, (unreadMap.get(msg.conversa_id) ?? 0) + 1);
    }

    const clientConversas = conversasRes.data ?? [];
    const uniqueAttendantIds = Array.from(
      new Set(
        clientConversas
          .map((c) => c.destinatario_id)
          .filter((id): id is string => Boolean(id)),
      ),
    );

    interface AttendantPerfilResumo {
      id: string;
      nome_ou_razao: string | null;
      foto_url: string | null;
    }

    const attendantsMap = new Map<string, AttendantPerfilResumo>();
    if (uniqueAttendantIds.length > 0) {
      const { data: attendantsData, error: attendantsError } =
        await supabaseAdmin
          .from("perfis")
          .select("id, nome_ou_razao, foto_url")
          .in("id", uniqueAttendantIds)
          .returns<AttendantPerfilResumo[]>();

      if (attendantsError) {
        throw new Error(
          `Erro ao buscar perfis dos atendentes: ${attendantsError.message}`,
        );
      }

      for (const attendant of attendantsData ?? []) {
        attendantsMap.set(attendant.id, attendant);
      }
    }

    const enriched: EnrichedConversa[] = clientConversas.map((conv) => {
      const attendant = attendantsMap.get(conv.destinatario_id);
      return {
        ...conv,
        unreadCount: unreadMap.get(conv.id) ?? 0,
        atendente: attendant
          ? {
              id: attendant.id,
              nome: attendant.nome_ou_razao ?? "Life Topografia",
              foto_url: attendant.foto_url?.trim() || null,
            }
          : undefined,
      };
    });

    return { isStaff: false, conversas: enriched };
  }

  // Visão Staff (ADMIN ou AUXILIAR autorizado): aplica escopo quando o auxiliar não é Global
  let conversasQuery = supabaseAdmin
    .from("conversas")
    .select("id, remetente_id, destinatario_id, status_projeto, created_at");

  if (helperScope && !helperScope.isGlobal) {
    const targetList = helperScope.allowedTargetIds.join(",");
    conversasQuery = conversasQuery.or(
      `remetente_id.in.(${targetList}),destinatario_id.in.(${targetList})`,
    );
  }

  const [conversasRes, unreadRes] = await Promise.all([
    conversasQuery
      .order("created_at", { ascending: false })
      .returns<ConversaRow[]>(),
    supabaseAdmin
      .from("mensagens")
      .select("conversa_id, remetente_id")
      .eq("lida", false)
      .returns<{ conversa_id: string; remetente_id: string }[]>(),
  ]);
  if (conversasRes.error) {
    throw new Error(`Erro ao listar conversas: ${conversasRes.error.message}`);
  }

  const rawConversas = conversasRes.data ?? [];
  const allConversas =
    helperScope && !helperScope.isGlobal
      ? rawConversas.filter((conv) => isConversationInHelperScope(helperScope, conv))
      : rawConversas;
  const uniqueClientIds = Array.from(
    new Set(allConversas.map((c) => c.remetente_id)),
  );

  interface PerfilResumo {
    id: string;
    nome_ou_razao: string | null;
    tipo_perfil: string;
    cnpj: string | null;
    foto_url: string | null;
  }

  const perfisMap = new Map<string, PerfilResumo>();
  if (uniqueClientIds.length > 0) {
    const { data: perfisData, error: perfisError } = await supabaseAdmin
      .from("perfis")
      .select("id, nome_ou_razao, tipo_perfil, cnpj, foto_url")
      .in("id", uniqueClientIds)
      .returns<PerfilResumo[]>();
      
    if (perfisError) {
      throw new Error(
        `Erro ao buscar perfis dos clientes: ${perfisError.message}`,
      );
    }

    for (const p of perfisData ?? []) {
      perfisMap.set(p.id, p);
    }
  }

  // Conta mensagens não lidas enviadas pelo cliente dono de cada conversa
  const clientOwnerByConv = new Map<string, string>();
  for (const c of allConversas) {
    clientOwnerByConv.set(c.id, c.remetente_id);
  }

  const unreadByConv = new Map<string, number>();
  for (const msg of unreadRes.data ?? []) {
    const ownerId = clientOwnerByConv.get(msg.conversa_id);
    if (ownerId && msg.remetente_id === ownerId) {
      unreadByConv.set(
        msg.conversa_id,
        (unreadByConv.get(msg.conversa_id) ?? 0) + 1,
      );
    }
  }

  const enriched: EnrichedConversa[] = allConversas.map((conv) => {
    const perfil = perfisMap.get(conv.remetente_id);
    return {
      ...conv,
      unreadCount: unreadByConv.get(conv.id) ?? 0,
      cliente: perfil
        ? {
            id: perfil.id,
            nome: perfil.nome_ou_razao ?? "Cliente sem nome",
            tipo_perfil: perfil.tipo_perfil,
            documento: perfil.cnpj ?? null,
            foto_url: perfil.foto_url?.trim() || null,
          }
        : undefined,
    };
  });
  return { isStaff: true, conversas: enriched };
}

export async function getConversationMessages(
  userId: string,
  role: string,
  conversaId: string,
): Promise<{
  conversa: ConversaRow;
  mensagens: MensagemRow[];
  arquivos: ArquivoChatRow[];
  avaliacao: AvaliacaoRow | null;
}> {
  const { conversa } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "responder_chat",
  );

  // Marca como lida apenas mensagens enviadas pelo outro participante
  const { error: readError } = await supabaseAdmin
    .from("mensagens")
    .update({ lida: true })
    .eq("conversa_id", conversaId)
    .eq("lida", false)
    .neq("remetente_id", userId);

  if (readError) {
    throw new Error(`Erro ao atualizar leitura: ${readError.message}`);
  }

  // Busca histórico, arquivos e avaliação concorrentemente
  const [mensagensRes, arquivosRes, avaliacaoRes] = await Promise.all([
    supabaseAdmin
      .from("mensagens")
      .select(
        "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
      )
      .eq("conversa_id", conversaId)
      .order("created_at", { ascending: true })
      .returns<MensagemRow[]>(),
    supabaseAdmin
      .from("arquivos_chat")
      .select(
        "id, conversa_id, remetente_id, tipo_arquivo, nome_arquivo, url_arquivo, created_at",
      )
      .eq("conversa_id", conversaId)
      .order("created_at", { ascending: true })
      .returns<ArquivoChatRow[]>(),
    supabaseAdmin
      .from("avaliacoes")
      .select("id, conversa_id, avaliador_id, nota, comentario, created_at")
      .eq("conversa_id", conversaId)
      .maybeSingle<AvaliacaoRow>(),
  ]);

  if (mensagensRes.error) {
    throw new Error(`Erro ao buscar mensagens: ${mensagensRes.error.message}`);
  }
  if (arquivosRes.error) {
    throw new Error(`Erro ao buscar arquivos: ${arquivosRes.error.message}`);
  }
  if (avaliacaoRes.error) {
    throw new Error(`Erro ao buscar avaliação: ${avaliacaoRes.error.message}`);
  }

  const rawMessages = mensagensRes.data ?? [];
  const uniqueSenderIds = Array.from(
    new Set(
      rawMessages
        .map((m) => m.remetente_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  interface SenderPerfilRow {
    id: string;
    nome_ou_razao: string | null;
    tipo_perfil: string | null;
    foto_url: string | null;
  }

  const sendersMap = new Map<string, SenderPerfilRow>();
  if (uniqueSenderIds.length > 0) {
    const { data: sendersData, error: sendersError } = await supabaseAdmin
      .from("perfis")
      .select("id, nome_ou_razao, tipo_perfil, foto_url")
      .in("id", uniqueSenderIds)
      .returns<SenderPerfilRow[]>();

    if (sendersError) {
      throw new Error(
        `Erro ao buscar remetentes das mensagens: ${sendersError.message}`,
      );
    }

    for (const s of sendersData ?? []) {
      sendersMap.set(s.id, s);
    }
  }

  const enrichedMessages: MensagemRow[] = rawMessages.map((msg) => {
    const sender = sendersMap.get(msg.remetente_id);
    const remetenteLado: RemetenteLado = sender?.tipo_perfil
      ? isStaffSenderRole(sender.tipo_perfil)
        ? "EQUIPE_LIFE"
        : "CLIENTE"
      : msg.remetente_id === conversa.remetente_id
        ? "CLIENTE"
        : "EQUIPE_LIFE";

    return {
      ...msg,
      remetente_nome: sender?.nome_ou_razao?.trim() || null,
      remetente_lado: remetenteLado,
      remetente_foto_url: sender?.foto_url?.trim() || null,
    };
  });

  return {
    conversa,
    mensagens: enrichedMessages,
    arquivos: arquivosRes.data ?? [],
    avaliacao: avaliacaoRes.data ?? null,
  };
}

export async function sendTextMessage(
  userId: string,
  role: string,
  conversaId: string,
  texto: string,
): Promise<MensagemRow> {
  await assertUserNotInactive(userId, role);
  const { conversa } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "responder_chat",
  );

  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Não é possível enviar mensagens em uma conversa encerrada.",
      400,
    );
  }

  const { data: newMessage, error } = await supabaseAdmin
    .from("mensagens")
    .insert({
      conversa_id: conversaId,
      remetente_id: userId,
      tipo_mensagem: "TEXTO",
      conteudo: texto,
      lida: false,
    })
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .single<MensagemRow>();

  if (error) {
    throw new Error(`Erro ao enviar mensagem: ${error.message}`);
  }

  return newMessage;
}

export async function createBudgetProposal(
  userId: string,
  role: string,
  conversaId: string,
  input: {
    serviceTitle: string;
    amountCents: number;
    description?: string;
  },
): Promise<MensagemRow> {
  const { conversa, isStaff } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "responder_chat",
  );

  if (!isStaff) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas administradores ou auxiliares podem emitir orçamentos.",
      403,
    );
  }

  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Não é possível enviar propostas em uma conversa encerrada.",
      400,
    );
  }

  const payload: BudgetPayload = {
    serviceTitle: input.serviceTitle,
    amountCents: input.amountCents,
    description:
      input.description?.trim() ||
      "Proposta técnica detalhada com ART, planta topográfica e memorial descritivo.",
    status: "PENDENTE",
  };

  // 1. Insere a proposta primeiro para garantir que o registro exista antes de mudar o status
  const { data: proposalMessage, error: insertError } = await supabaseAdmin
    .from("mensagens")
    .insert({
      conversa_id: conversaId,
      remetente_id: userId,
      tipo_mensagem: "PROPOSTA",
      conteudo: JSON.stringify(payload),
      lida: false,
    })
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .single<MensagemRow>();

  if (insertError) {
    throw new Error(`Erro ao criar proposta: ${insertError.message}`);
  }

  // 2. Atualiza o status da conversa para AGUARDANDO_CLIENTE
  const { error: statusError } = await supabaseAdmin
    .from("conversas")
    .update({ status_projeto: "AGUARDANDO_CLIENTE" })
    .eq("id", conversaId);

  if (statusError) {
    throw new Error(
      `Erro ao atualizar status da conversa: ${statusError.message}`,
    );
  }

  return proposalMessage;
}

export async function respondBudgetProposal(
  userId: string,
  role: string,
  mensagemId: string,
  decision: "ACEITA" | "REJEITADA",
): Promise<{ proposal: MensagemRow; confirmationMessage: MensagemRow }> {
  await assertUserNotInactive(userId, role);

  const { data: msg, error: fetchError } = await supabaseAdmin
    .from("mensagens")
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .eq("id", mensagemId)
    .maybeSingle<MensagemRow>();

  if (fetchError) {
    throw new Error(`Erro ao buscar proposta: ${fetchError.message}`);
  }
  if (!msg || msg.tipo_mensagem !== "PROPOSTA") {
    throw new ChatDomainError(
      "PROPOSAL_NOT_FOUND",
      "Proposta de orçamento não encontrada.",
      404,
    );
  }

  const { conversa, isStaff } = await assertChatAccess(
    userId,
    role,
    msg.conversa_id,
    "responder_chat",
  );

  if (isStaff) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas o cliente titular pode aceitar ou recusar o orçamento.",
      403,
    );
  }

  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Esta conversa já foi encerrada.",
      400,
    );
  }

  let parsed: BudgetPayload;
  try {
    parsed = JSON.parse(msg.conteudo) as BudgetPayload;
  } catch {
    throw new ChatDomainError(
      "INVALID_PROPOSAL_DATA",
      "Conteúdo da proposta inválido no banco.",
      500,
    );
  }

  if (parsed.status !== "PENDENTE") {
    throw new ChatDomainError(
      "PROPOSAL_ALREADY_ANSWERED",
      "Esta proposta já foi respondida anteriormente.",
      409,
    );
  }

  const updatedPayload: BudgetPayload = {
    ...parsed,
    status: decision,
  };

  // Trava otimista via filtro eq("conteudo", msg.conteudo) contra duplo clique concorrente
  const { data: updatedProposal, error: updateError } = await supabaseAdmin
    .from("mensagens")
    .update({ conteudo: JSON.stringify(updatedPayload) })
    .eq("id", mensagemId)
    .eq("conteudo", msg.conteudo)
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .maybeSingle<MensagemRow>();

  if (updateError) {
    throw new Error(`Erro ao atualizar proposta: ${updateError.message}`);
  }
  if (!updatedProposal) {
    throw new ChatDomainError(
      "CONCURRENT_MODIFICATION",
      "Esta proposta acabou de ser processada.",
      409,
    );
  }

  const nextProjectStatus: StatusProjeto =
    decision === "ACEITA" ? "APROVADO" : "ORCAMENTO";

  const confirmationText =
    decision === "ACEITA"
      ? `Proposta "${parsed.serviceTitle}" aceita! Prosseguindo para pagamento.`
      : `Proposta "${parsed.serviceTitle}" entrou em renegociação.`;

  const [statusRes, confirmMsgRes] = await Promise.all([
    supabaseAdmin
      .from("conversas")
      .update({ status_projeto: nextProjectStatus })
      .eq("id", msg.conversa_id),
    supabaseAdmin
      .from("mensagens")
      .insert({
        conversa_id: msg.conversa_id,
        remetente_id: userId,
        tipo_mensagem: "TEXTO",
        conteudo: confirmationText,
        lida: false,
      })
      .select(
        "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
      )
      .single<MensagemRow>(),
  ]);

  if (statusRes.error) {
    throw new Error(
      `Erro ao atualizar status do projeto: ${statusRes.error.message}`,
    );
  }
  if (confirmMsgRes.error) {
    throw new Error(
      `Erro ao registrar mensagem de confirmação: ${confirmMsgRes.error.message}`,
    );
  }

  return {
    proposal: updatedProposal,
    confirmationMessage: confirmMsgRes.data,
  };
}

export async function getProposalForPayment(
  userId: string,
  role: string,
  mensagemId: string,
): Promise<{
  msg: MensagemRow;
  conversa: ConversaRow;
  parsed: BudgetPayload;
  amountReais: number;
}> {
  await assertUserNotInactive(userId, role);

  const { data: msg, error: fetchError } = await supabaseAdmin
    .from("mensagens")
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .eq("id", mensagemId)
    .maybeSingle<MensagemRow>();

  if (fetchError) {
    throw new Error(`Erro ao buscar proposta: ${fetchError.message}`);
  }
  if (!msg || msg.tipo_mensagem !== "PROPOSTA") {
    throw new ChatDomainError(
      "PROPOSAL_NOT_FOUND",
      "Proposta de orçamento não encontrada.",
      404,
    );
  }

  const { conversa, isStaff } = await assertChatAccess(
    userId,
    role,
    msg.conversa_id,
    "responder_chat",
  );

  if (isStaff) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas o cliente titular pode efetuar o pagamento do orçamento.",
      403,
    );
  }

  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Esta conversa já foi encerrada.",
      400,
    );
  }

  let parsed: BudgetPayload;
  try {
    parsed = JSON.parse(msg.conteudo) as BudgetPayload;
  } catch {
    throw new ChatDomainError(
      "INVALID_PROPOSAL_DATA",
      "Conteúdo da proposta inválido no banco.",
      500,
    );
  }

  if (
    !parsed ||
    typeof parsed.amountCents !== "number" ||
    !Number.isFinite(parsed.amountCents) ||
    parsed.amountCents <= 0
  ) {
    throw new ChatDomainError(
      "INVALID_PROPOSAL_DATA",
      "O valor da proposta é inválido para pagamento.",
      400,
    );
  }

  return {
    msg,
    conversa,
    parsed,
    amountReais: Number((parsed.amountCents / 100).toFixed(2)),
  };
}

export async function markProposalAsPaid(
  userId: string,
  msg: MensagemRow,
  parsed: BudgetPayload,
  details: {
    paymentId: string;
    paidAt: string;
    paymentMethodLabel: string;
  },
): Promise<{
  proposal: MensagemRow;
  confirmationMessage: MensagemRow | null;
  statusProjeto: "EM_ANDAMENTO";
}> {
  const paidPayload: BudgetPayload = {
    ...parsed,
    status: "PAGA",
    paymentId: details.paymentId,
    paidAt: details.paidAt,
  };

  const { data: updatedProposal, error: updateError } = await supabaseAdmin
    .from("mensagens")
    .update({ conteudo: JSON.stringify(paidPayload) })
    .eq("id", msg.id)
    .eq("conteudo", msg.conteudo)
    .select(
      "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
    )
    .maybeSingle<MensagemRow>();

  if (updateError) {
    throw new Error(`Erro ao atualizar proposta paga: ${updateError.message}`);
  }

  let finalProposal = updatedProposal;
  if (!finalProposal) {
    const { data: reloaded } = await supabaseAdmin
      .from("mensagens")
      .select(
        "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
      )
      .eq("id", msg.id)
      .maybeSingle<MensagemRow>();

    if (!reloaded) {
      throw new ChatDomainError(
        "PROPOSAL_NOT_FOUND",
        "Proposta não encontrada ao confirmar pagamento.",
        404,
      );
    }

    return {
      proposal: reloaded,
      confirmationMessage: null,
      statusProjeto: "EM_ANDAMENTO",
    };
  }

  const confirmationText = `✓ Pagamento da proposta "${parsed.serviceTitle}" confirmado (${details.paymentMethodLabel})! Serviço em andamento.`;

  const [statusRes, confirmMsgRes] = await Promise.all([
    supabaseAdmin
      .from("conversas")
      .update({ status_projeto: "EM_ANDAMENTO" })
      .eq("id", msg.conversa_id),
    supabaseAdmin
      .from("mensagens")
      .insert({
        conversa_id: msg.conversa_id,
        remetente_id: userId,
        tipo_mensagem: "TEXTO",
        conteudo: confirmationText,
        lida: false,
      })
      .select(
        "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
      )
      .single<MensagemRow>(),
  ]);

  if (statusRes.error) {
    throw new Error(
      `Erro ao atualizar status do projeto para em andamento: ${statusRes.error.message}`,
    );
  }
  if (confirmMsgRes.error) {
    throw new Error(
      `Erro ao registrar confirmação de pagamento: ${confirmMsgRes.error.message}`,
    );
  }

  return {
    proposal: finalProposal,
    confirmationMessage: confirmMsgRes.data,
    statusProjeto: "EM_ANDAMENTO",
  };
}

export async function updateChatStatus(
  userId: string,
  role: string,
  conversaId: string,
  action: "FECHADO" | "COMPLETO",
): Promise<ConversaRow> {
  const { conversa, isStaff } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "responder_chat",
  );

  if (action === "COMPLETO" && !isStaff) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas administradores ou auxiliares podem concluir o serviço.",
      403,
    );
  }

  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_ALREADY_CLOSED",
      "Este atendimento já está encerrado.",
      400,
    );
  }

  const nextStatus: StatusProjeto =
    action === "COMPLETO" ? "CONCLUIDO" : "CANCELADO";

  const { data: updated, error } = await supabaseAdmin
    .from("conversas")
    .update({ status_projeto: nextStatus })
    .eq("id", conversaId)
    .select("id, remetente_id, destinatario_id, status_projeto, created_at")
    .single<ConversaRow>();

  if (error) {
    throw new Error(`Erro ao atualizar status da conversa: ${error.message}`);
  }

  return updated;
}

export async function submitRating(
  userId: string,
  role: string,
  conversaId: string,
  nota: number,
  comentario?: string,
): Promise<AvaliacaoRow> {
  if (role === "ADMIN" || role === "AUXILIAR") {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas o cliente pode avaliar o atendimento.",
      403,
    );
  }

  const { conversa, isStaff } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "responder_chat",
  );

  if (isStaff) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Apenas o cliente pode avaliar o atendimento.",
      403,
    );
  }

  if (conversa.status_projeto !== "CONCLUIDO") {
    throw new ChatDomainError(
      "SERVICE_NOT_COMPLETED",
      "O atendimento só pode ser avaliado após a conclusão do serviço.",
      400,
    );
  }

  const { data: existing, error: existingError } = await supabaseAdmin
    .from("avaliacoes")
    .select("id")
    .eq("conversa_id", conversaId)
    .maybeSingle<{ id: string }>();

  if (existingError) {
    throw new Error(`Erro ao verificar avaliação: ${existingError.message}`);
  }
  if (existing) {
    throw new ChatDomainError(
      "ALREADY_RATED",
      "Este atendimento já foi avaliado.",
      409,
    );
  }

  const { data: created, error: insertError } = await supabaseAdmin
    .from("avaliacoes")
    .insert({
      conversa_id: conversaId,
      avaliador_id: userId,
      nota,
      comentario: comentario?.trim() || null,
    })
    .select("id, conversa_id, avaliador_id, nota, comentario, created_at")
    .single<AvaliacaoRow>();

  if (insertError) {
    throw new Error(`Erro ao registrar avaliação: ${insertError.message}`);
  }

  return created;
}

const MAX_SIZE_BY_MIME: Record<string, number> = {
  "application/pdf": 20 * 1024 * 1024,
  "application/dxf": 5 * 1024 * 1024,
  "image/vnd.dxf": 5 * 1024 * 1024,
};

export async function requestChatUploadUrl(
  userId: string,
  role: string,
  conversaId: string,
  input: {
    tipo_arquivo: "application/pdf" | "application/dxf" | "image/vnd.dxf";
    tamanho_bytes: number;
    nome_arquivo: string;
  },
) {
  await assertUserNotInactive(userId, role);
  const { conversa } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "acessar_baixar_arquivos",
  );
  const safeName = input.nome_arquivo.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Não é possível enviar arquivos em uma conversa encerrada.",
      400,
    );
  }
  if (input.tamanho_bytes > MAX_SIZE_BY_MIME[input.tipo_arquivo]) {
    throw new ChatDomainError(
      "FILE_TOO_LARGE",
      "O tamanho do arquivo excede o limite de " +
        MAX_SIZE_BY_MIME[input.tipo_arquivo] +
        " bytes.",
      400,
    );
  }
  const objectKey = `chat/${conversaId}/${crypto.randomUUID()}-${safeName}`;
  const command = new PutObjectCommand({
    Bucket: env.AWS_S3_BUCKET_NAME!,
    Key: objectKey,
    ContentType: input.tipo_arquivo,
    ContentLength: input.tamanho_bytes,
  });
  const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 300 });
  return {
    uploadUrl,
    objectKey,
  };
}

export async function confirmChatUpload(
  userId: string,
  role: string,
  conversaId: string,
  input: {
    categoria_arquivo: ArquivoChatRow["tipo_arquivo"];
    nome_arquivo: string;
    objectKey: string;
  },
) {
  await assertUserNotInactive(userId, role);
  const { conversa } = await assertChatAccess(
    userId,
    role,
    conversaId,
    "acessar_baixar_arquivos",
  );
  if (isConversationClosed(conversa.status_projeto)) {
    throw new ChatDomainError(
      "CHAT_CLOSED",
      "Não é possível enviar arquivos em uma conversa encerrada.",
      400,
    );
  }
  if (!input.objectKey.startsWith(`chat/${conversaId}/`)) {
    throw new ChatDomainError(
      "INVALID_OBJECT_KEY",
      "Chave de objeto inválida para esta conversa.",
      403,
    );
  }
  try {
    await s3Client.send(
      new HeadObjectCommand({
        Bucket: env.AWS_S3_BUCKET_NAME!,
        Key: input.objectKey,
      }),
    );
  } catch{
    throw new ChatDomainError(
      "FILE_NOT_FOUND",
      "O arquivo não foi encontrado no armazenamento.",
      404,
    );
  }

  const [arquivoResult, message] = await Promise.all([
    supabaseAdmin
      .from("arquivos_chat")
      .insert({
        conversa_id: conversaId,
        remetente_id: userId,
        tipo_arquivo: input.categoria_arquivo,
        nome_arquivo: input.nome_arquivo,
        url_arquivo: input.objectKey,
      })
      .select(
        "id, conversa_id, remetente_id, tipo_arquivo, nome_arquivo, url_arquivo, created_at",
      )
      .single<ArquivoChatRow>(),
    supabaseAdmin
      .from("mensagens")
      .insert({
        conversa_id: conversaId,
        remetente_id: userId,
        tipo_mensagem: "ARQUIVO",
        conteudo: JSON.stringify({
          nomeArquivo: input.nome_arquivo,
          tipoArquivo: input.categoria_arquivo,
          objectKey: input.objectKey,
        }),
        lida: false,
      })
      .select(
        "id, conversa_id, remetente_id, tipo_mensagem, conteudo, lida, created_at",
      )
      .single<MensagemRow>(),
  ]);

  if (arquivoResult.error) {
    throw new Error(
      `Erro ao registrar arquivo: ${arquivoResult.error.message}`,
    );
  }
  if (message.error) {
    throw new Error(
      `Erro ao registrar mensagem de arquivo: ${message.error.message}`,
    );
  }

  return { arquivo: arquivoResult, message: message };
}

export async function getChatFileDownloadUrl(
  userId: string,
  role: string,
  arquivoId: string,
): Promise<{ downloadUrl: string; nomeArquivo: string }> {
  await assertUserNotSuspended(userId);

  const { data: arquivoRes, error: arquivoError } = await supabaseAdmin
    .from("arquivos_chat")
    .select("id, conversa_id, nome_arquivo, url_arquivo")
    .eq("id", arquivoId)
    .maybeSingle<Pick<ArquivoChatRow, "id" | "conversa_id" | "nome_arquivo" | "url_arquivo">>();

  if (arquivoError) {
    throw new Error(`Erro ao buscar arquivo: ${arquivoError.message}`);
  }
  if (!arquivoRes) {
    throw new ChatDomainError(
      "FILE_NOT_FOUND",
      "Arquivo não encontrado para esta conversa.",
      404,
    );
  }
  await assertChatAccess(
    userId,
    role,
    arquivoRes.conversa_id,
    "acessar_baixar_arquivos",
  );
  const safeDispositionName = arquivoRes.nome_arquivo.replace(/[^a-zA-Z0-9._-]/g, "_");
    const command = new GetObjectCommand({
      Bucket: env.AWS_S3_BUCKET_NAME!,
      Key: arquivoRes.url_arquivo,
      ResponseContentDisposition: `attachment; filename="${safeDispositionName}"`,
    });
    const downloadUrl = await getSignedUrl(s3Client, command, {
      expiresIn: 900,
    });

    return { downloadUrl, nomeArquivo: arquivoRes.nome_arquivo };
}
