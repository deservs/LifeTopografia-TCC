import { supabaseAdmin } from "../../Shared/database/banco.js";

const PERMISSIONS_TABLE = "permissoes_auxiliar";

export type HelperPermissions = {
  visualizar_cadastro_users: boolean;
  revisar_matricula_ocr: boolean;
  responder_chat: boolean;
  editar_inativar_users: boolean;
  acessar_baixar_arquivos: boolean;
  criar_editar_faq: boolean;
};

export const DEFAULT_HELPER_PERMISSIONS: HelperPermissions = {
  visualizar_cadastro_users: false,
  revisar_matricula_ocr: false,
  responder_chat: false,
  editar_inativar_users: false,
  acessar_baixar_arquivos: false,
  criar_editar_faq: false,
};

export type HelperRulesRecord = {
  id: string;
  targetUserName?: string | null;
  targetUserId: string | null;
  targetUserDocument?: string | null;
  permissions: HelperPermissions;
};

export type HelperWithPermissionsRecord = {
  id: string;
  name: string;
  email: string;
  status: "ATIVO" | "PENDENTE" | "AFASTADO" | "EXCLUIDO";
  rules: HelperRulesRecord[];
};

export type HelperPermissionScope =
  | { allowed: false }
  | { allowed: true; isGlobal: true; allowedTargetIds: string[] }
  | { allowed: true; isGlobal: false; allowedTargetIds: string[] };

const PERMISSION_SELECT_COLUMNS =
  "id,target_user_id,auxiliar_id, visualizar_cadastro_users, revisar_matricula_ocr, responder_chat, editar_inativar_users, acessar_baixar_arquivos, criar_editar_faq";

function normalizePermissions(
  row?: Partial<Record<keyof HelperPermissions, unknown>> | null,
): HelperPermissions {
  return {
    visualizar_cadastro_users: Boolean(row?.visualizar_cadastro_users),
    revisar_matricula_ocr: Boolean(row?.revisar_matricula_ocr),
    responder_chat: Boolean(row?.responder_chat),
    editar_inativar_users: Boolean(row?.editar_inativar_users),
    acessar_baixar_arquivos: Boolean(row?.acessar_baixar_arquivos),
    criar_editar_faq: Boolean(row?.criar_editar_faq),
  };
}

function normalizeHelperStatus(
  rawStatus: unknown,
): HelperWithPermissionsRecord["status"] {
  if (
    rawStatus === "ATIVO" ||
    rawStatus === "PENDENTE" ||
    rawStatus === "AFASTADO" ||
    rawStatus === "EXCLUIDO"
  ) {
    return rawStatus;
  }
  return "ATIVO";
}

async function isAuthorizedHelper(
  userId: string,
): Promise<
  | { ok: true; authorized: boolean }
  | { ok: false; code: string; message: string }
> {
  const { data: authorizedHelper, error: authError } = await supabaseAdmin
    .from("funcionario_autorizado")
    .select("id")
    .eq("id", userId)
    .maybeSingle();

  if (authError) {
    console.error("Erro ao verificar se o auxiliar é autorizado:", authError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }

  return { ok: true, authorized: Boolean(authorizedHelper) };
}

export async function resolveHelperPermissionScope(
  userId: string,
  permissionKey: keyof HelperPermissions,
): Promise<
  | { ok: true; scope: HelperPermissionScope }
  | { ok: false; code: string; message: string }
> {
  const { data: perfil, error: perfilError } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, status")
    .eq("id", userId)
    .maybeSingle();

  if (perfilError) {
    console.error("Erro ao verificar perfil do auxiliar:", perfilError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }

  const normalizedStatus =
    typeof perfil?.status === "string"
      ? perfil.status.trim().toUpperCase()
      : null;

  if (
    !perfil ||
    perfil.tipo_perfil !== "AUXILIAR" ||
    normalizedStatus !== "ATIVO"
  ) {
    return { ok: true, scope: { allowed: false } };
  }

  const authorizedResult = await isAuthorizedHelper(userId);
  if (!authorizedResult.ok) {
    return authorizedResult;
  }

  if (!authorizedResult.authorized) {
    return { ok: true, scope: { allowed: false } };
  }

  const { data: permRows, error: permError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .select("target_user_id")
    .eq("auxiliar_id", userId)
    .eq(permissionKey, true);

  if (permError) {
    console.error("Erro ao consultar escopo de permissão do auxiliar:", permError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }

  const rows = permRows ?? [];
  if (rows.length === 0) {
    return { ok: true, scope: { allowed: false } };
  }

  if (rows.some((row) => row.target_user_id === null)) {
    return {
      ok: true,
      scope: { allowed: true, isGlobal: true, allowedTargetIds: [] },
    };
  }

  const allowedTargetIds = Array.from(
    new Set(
      rows
        .map((row) => row.target_user_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  );

  if (allowedTargetIds.length === 0) {
    return { ok: true, scope: { allowed: false } };
  }

  return {
    ok: true,
    scope: { allowed: true, isGlobal: false, allowedTargetIds },
  };
}

export function isConversationInHelperScope(
  scope: Extract<HelperPermissionScope, { allowed: true }>,
  conversa: { remetente_id: string; destinatario_id: string },
): boolean {
  if (scope.isGlobal) return true;
  return (
    scope.allowedTargetIds.includes(conversa.remetente_id) ||
    scope.allowedTargetIds.includes(conversa.destinatario_id)
  );
}

export async function getOwnHelperPermissions(
  userId: string,
): Promise<
  | { ok: true; data: HelperPermissions | null }
  | { ok: false; code: string; message: string }
> {
  const { data: perfil, error: perfilError } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, status")
    .eq("id", userId)
    .maybeSingle();

  if (perfilError) {
    console.error("Erro ao verificar perfil do auxiliar:", perfilError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }

  if (
    !perfil ||
    perfil.status !== "ATIVO" ||
    perfil.tipo_perfil !== "AUXILIAR"
  ) {
    return { ok: true, data: null };
  }

  const authorizedResult = await isAuthorizedHelper(userId);
  if (!authorizedResult.ok) {
    return authorizedResult;
  }

  if (!authorizedResult.authorized) {
    return { ok: true, data: null };
  }

  const { data: permRow, error: permError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .select(PERMISSION_SELECT_COLUMNS)
    .eq("auxiliar_id", userId);

  if (permError) {
    console.error("Erro ao buscar permissões do auxiliar:", permError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }
  const mergedPermissions = (permRow ?? []).reduce<HelperPermissions>(
    (acc, row) => ({
      visualizar_cadastro_users:
        acc.visualizar_cadastro_users || Boolean(row.visualizar_cadastro_users),
      revisar_matricula_ocr:
        acc.revisar_matricula_ocr || Boolean(row.revisar_matricula_ocr),
      responder_chat: acc.responder_chat || Boolean(row.responder_chat),
      editar_inativar_users:
        acc.editar_inativar_users || Boolean(row.editar_inativar_users),
      acessar_baixar_arquivos:
        acc.acessar_baixar_arquivos || Boolean(row.acessar_baixar_arquivos),
      criar_editar_faq: acc.criar_editar_faq || Boolean(row.criar_editar_faq),
    }),
    { ...DEFAULT_HELPER_PERMISSIONS },
  );
  return {
    ok: true,
    data: normalizePermissions(mergedPermissions),
  };
}

export async function canManageFaq(userId: string): Promise<boolean> {
  const { data: perfil, error } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, status")
    .eq("id", userId)
    .maybeSingle();

  if (error || !perfil || perfil.status !== "ATIVO") {
    return false;
  }

  if (perfil.tipo_perfil === "ADMIN") {
    return true;
  }

  if (perfil.tipo_perfil === "AUXILIAR") {
    const authResult = await isAuthorizedHelper(userId);
    if (!authResult.ok || !authResult.authorized) {
      return false;
    }
    const { data: perm, error: permError } = await supabaseAdmin
      .from(PERMISSIONS_TABLE)
      .select("criar_editar_faq")
      .eq("auxiliar_id", userId)
      .eq("criar_editar_faq", true)
      .limit(1);

    return Boolean(!permError && perm && perm.length > 0);
  }

  return false;
}

export async function listHelpersWithPermissions(): Promise<
  | { ok: true; data: HelperWithPermissionsRecord[] }
  | { ok: false; code: string; message: string }
> {
  const { data: rows, error } = await supabaseAdmin
    .from("perfis")
    .select("id, nome_ou_razao, email, status")
    .eq("tipo_perfil", "AUXILIAR")
    .neq("status", "EXCLUIDO")
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Erro ao listar ajudantes:", error);
    return {
      ok: false,
      code: "HELPERS_LIST_FAILED",
      message: "Não foi possível consultar os ajudantes cadastrados.",
    };
  }

  const allHelperRows = rows ?? [];
  if (allHelperRows.length === 0) {
    return {
      ok: true,
      data: [],
    };
  }
  const allHelperIds = allHelperRows.map((row) => row.id);
  const { data: authRows, error: authError } = await supabaseAdmin
    .from("funcionario_autorizado")
    .select("id")
    .in("id", allHelperIds);
  if (authError) {
    console.error("Erro ao listar ajudantes autorizados:", authError);
    return {
      ok: false,
      code: "HELPERS_LIST_FAILED",
      message: "Não foi possível consultar os ajudantes autorizados.",
    };
  }
  const authorizedIds = new Set(authRows?.map((row) => row.id) ?? []);
  const helperRows = allHelperRows.filter((row) => authorizedIds.has(row.id));

  if (!helperRows || helperRows.length === 0) {
    return {
      ok: true,
      data: [],
    };
  }

  const helperIds = helperRows.map((row) => row.id);

  const { data: permRows, error: permError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .select(PERMISSION_SELECT_COLUMNS)
    .in("auxiliar_id", helperIds);

  if (permError) {
    console.error("Erro ao listar permissões dos ajudantes:", permError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões dos ajudantes.",
    };
  }

  const allPermRows = permRows ?? [];

  const targetUserIds = Array.from(
    new Set(
      allPermRows
        .map((r) => r.target_user_id)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const targetUserMap = new Map<
    string,
    { name: string | null; document: string | null }
  >();

  if (targetUserIds.length > 0) {
    const { data: targetUsers, error: targetUserError } = await supabaseAdmin
      .from("perfis")
      .select("id, nome_ou_razao, cnpj, email")
      .in("id", targetUserIds);

    if (targetUserError) {
      console.error("Erro ao buscar usuários alvo:", targetUserError);
      return {
        ok: false,
        code: "HELPER_PERMISSIONS_FETCH_FAILED",
        message: "Não foi possível consultar os usuários alvo das permissões.",
      };
    }
    for (const tp of targetUsers ?? []) {
      targetUserMap.set(tp.id, {
        name: tp.nome_ou_razao ?? null,
        document: tp.cnpj ?? tp.email ?? null,
      });
    }
  }
  const ruleesByHelperId = new Map<string, HelperRulesRecord[]>();
  for (const permRow of allPermRows) {
    if (!permRow.auxiliar_id) continue;
    const targetUserInfo = permRow.target_user_id
      ? targetUserMap.get(permRow.target_user_id)
      : undefined;
    const rule: HelperRulesRecord = {
      id: permRow.id,
      targetUserId: permRow.target_user_id ?? null,
      targetUserName: targetUserInfo?.name ?? null,
      targetUserDocument: targetUserInfo?.document ?? null,
      permissions: normalizePermissions(permRow),
    };
    const currentRules = ruleesByHelperId.get(permRow.auxiliar_id) ?? [];
    currentRules.push(rule);
    ruleesByHelperId.set(permRow.auxiliar_id, currentRules);
  }
  const helpers: HelperWithPermissionsRecord[] = helperRows.map((row) => ({
    id: row.id,
    name: row.nome_ou_razao,
    email: row.email,
    status: normalizeHelperStatus(row.status),
    rules: ruleesByHelperId.get(row.id) ?? [],
  }));
  return { ok: true, data: helpers };
}

export async function upsertHelperPermissions(
  auxiliarId: string,
  permissions: HelperPermissions,
  targetUserId?: string | null,
): Promise<
  | { ok: true; data: HelperRulesRecord[] }
  | { ok: false; httpStatus: 404 | 500; code: string; message: string }
> {
  const { data: perfil, error: perfilError } = await supabaseAdmin
    .from("perfis")
    .select("id, tipo_perfil")
    .eq("id", auxiliarId)
    .eq("tipo_perfil", "AUXILIAR")
    .maybeSingle();

  if (perfilError) {
    console.error("Erro ao verificar ajudante:", perfilError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível validar o ajudante informado.",
    };
  }

  if (!perfil) {
    return {
      ok: false,
      httpStatus: 404,
      code: "HELPER_NOT_FOUND",
      message: "Ajudante não encontrado.",
    };
  }
  const authorizedResult = await isAuthorizedHelper(auxiliarId);
  if (!authorizedResult.ok) {
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível validar o ajudante informado.",
    };
  }
  if (!authorizedResult.authorized) {
    return {
      ok: false,
      httpStatus: 404,
      code: "HELPER_NOT_AUTHORIZED",
      message: "O ajudante informado não está autorizado.",
    };
  }
  const normalizedTargetId = targetUserId ?? null;
  if (normalizedTargetId) {
    const { data: existingUser, error: existingUserError } = await supabaseAdmin
      .from("perfis")
      .select("id")
      .eq("id", normalizedTargetId)
      .neq("status", "EXCLUIDO")
      .maybeSingle();

    if (existingUserError) {
      console.error("Erro ao verificar usuário alvo:", existingUserError);
      return {
        ok: false,
        httpStatus: 500,
        code: "HELPER_PERMISSIONS_SAVE_FAILED",
        message: "Não foi possível validar o usuário alvo informado.",
      };
    }
    if (!existingUser) {
      return {
        ok: false,
        httpStatus: 404,
        code: "TARGET_USER_NOT_FOUND",
        message: "Usuário alvo não encontrado.",
      };
    }
  }

  const normalized = normalizePermissions(permissions);

  let existingQuery = supabaseAdmin
  .from(PERMISSIONS_TABLE)
  .select("id")
  .eq("auxiliar_id", auxiliarId);

  existingQuery = normalizedTargetId === null ? existingQuery.is("target_user_id", null) : existingQuery.eq("target_user_id", normalizedTargetId);

  const { data: existingRow, error: existingError } = await existingQuery.maybeSingle();

  if (existingError) {
    console.error("Erro ao verificar permissões existentes:", existingError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível verificar as permissões existentes.",
    };
  }
  if (existingRow) {
    const { error: updateError } = await supabaseAdmin
      .from(PERMISSIONS_TABLE)
      .update(normalized)
      .eq("id", existingRow.id);

    if (updateError) {
      console.error("Erro ao atualizar permissões existentes:", updateError);
      return {
        ok: false,
        httpStatus: 500,
        code: "HELPER_PERMISSIONS_SAVE_FAILED",
        message: "Não foi possível atualizar as permissões existentes.",
      };
    }
  }else {
    const { error: insertError } = await supabaseAdmin
      .from(PERMISSIONS_TABLE)
      .insert({
        auxiliar_id: auxiliarId,
        target_user_id: normalizedTargetId,
        ...normalized,
      });

    if (insertError) {
      console.error("Erro ao inserir novas permissões:", insertError);
      return {
        ok: false,
        httpStatus: 500,
        code: "HELPER_PERMISSIONS_SAVE_FAILED",
        message: "Não foi possível inserir as novas permissões.",
      };
    }
  }
  const changes = await listHelpersWithPermissions();
  if (!changes.ok) {
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível atualizar as permissões do ajudante.",
    };
  }
  const saved = changes.data.find((h) => h.id === auxiliarId);
  if (!saved) {
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível atualizar as permissões do ajudante.",
    };
  }
  return {
    ok: true,
    data: saved.rules,
  };
}

export async function deleteHelperRule(
  auxiliarId: string,
  ruleId: string,
): Promise<
  | { ok: true; data: { id: string; removed: true } }
  | { ok: false; httpStatus: 404 | 500; code: string; message: string }
> {
  const { data, error } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .delete()
    .eq("id", ruleId)
    .eq("auxiliar_id", auxiliarId)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("Erro ao excluir regra de permissão do ajudante:", error);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_RULE_DELETE_FAILED",
      message: "Não foi possível excluir a regra de permissão.",
    };
  }

  if (!data) {
    return {
      ok: false,
      httpStatus: 404,
      code: "HELPER_RULE_NOT_FOUND",
      message: "Regra de permissão não encontrada.",
    };
  }

  return {
    ok: true,
    data: { id: ruleId, removed: true },
  };
}

export async function removeHelper(
  auxiliarId: string,
): Promise<
  | { ok: true; data: { id: string; removed: true } }
  | { ok: false; httpStatus: 404 | 500; code: string; message: string }
> {
  const { data: perfil, error: perfilError } = await supabaseAdmin
    .from("perfis")
    .select("id")
    .eq("id", auxiliarId)
    .eq("tipo_perfil", "AUXILIAR")
    .neq("status", "EXCLUIDO")
    .maybeSingle();

  if (perfilError) {
    console.error("Erro ao verificar ajudante para remoção:", perfilError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_REMOVE_FAILED",
      message: "Não foi possível validar o ajudante informado.",
    };
  }

  if (!perfil) {
    return {
      ok: false,
      httpStatus: 404,
      code: "HELPER_NOT_FOUND",
      message: "Ajudante não encontrado.",
    };
  }

  const { error: permError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .delete()
    .eq("auxiliar_id", auxiliarId);

  if (permError) {
    console.error("Erro ao remover permissões do ajudante:", permError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_REMOVE_FAILED",
      message: "Não foi possível remover as permissões do ajudante.",
    };
  }

  const { error: authTableError } = await supabaseAdmin
    .from("funcionario_autorizado")
    .delete()
    .eq("id", auxiliarId);

  if (authTableError) {
    console.error(
      "Erro ao remover ajudante de funcionario_autorizado:",
      authTableError,
    );
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_REMOVE_FAILED",
      message: "Não foi possível remover a autorização do ajudante.",
    };
  }

  const { error: updatePerfilError } = await supabaseAdmin
    .from("perfis")
    .update({ status: "EXCLUIDO" })
    .eq("id", auxiliarId)
    .eq("tipo_perfil", "AUXILIAR");

  if (updatePerfilError) {
    console.error("Erro ao marcar ajudante como excluído:", updatePerfilError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_REMOVE_FAILED",
      message: "Não foi possível marcar o ajudante como excluído.",
    };
  }

  const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(
    auxiliarId,
    {
      email: `deleted_${auxiliarId}_${Date.now()}@anon.lifetopografia.local`,
      email_confirm: true,
      ban_duration: "876000h",
      user_metadata: { deleted_at: new Date().toISOString() },
    },
  );

  if (authError) {
    console.error("Erro ao revogar acesso do ajudante no Auth:", authError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_REMOVE_FAILED",
      message: "Não foi possível revogar o acesso do ajudante.",
    };
  }

  return {
    ok: true,
    data: { id: auxiliarId, removed: true },
  };
}
