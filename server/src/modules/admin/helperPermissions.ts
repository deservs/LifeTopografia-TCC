import { supabaseAdmin } from "../../Shared/database/banco.js";

const PERMISSIONS_TABLE = "permissões_auxiliar";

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

export type HelperWithPermissionsRecord = {
  id: string;
  name: string;
  email: string;
  status: "ATIVO" | "PENDENTE" | "AFASTADO" | "EXCLUIDO";
  permissions: HelperPermissions;
};

const PERMISSION_SELECT_COLUMNS =
  "auxiliar_id, visualizar_cadastro_users, revisar_matricula_ocr, responder_chat, editar_inativar_users, acessar_baixar_arquivos, criar_editar_faq";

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

export async function getOwnHelperPermissions(userId: string): Promise<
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

  const { data: permRow, error: permError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .select(PERMISSION_SELECT_COLUMNS)
    .eq("auxiliar_id", userId)
    .maybeSingle();

  if (permError) {
    console.error("Erro ao buscar permissões do auxiliar:", permError);
    return {
      ok: false,
      code: "HELPER_PERMISSIONS_FETCH_FAILED",
      message: "Não foi possível consultar as permissões do auxiliar.",
    };
  }

  return {
    ok: true,
    data: normalizePermissions(permRow),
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
    const { data: perm, error: permError } = await supabaseAdmin
      .from(PERMISSIONS_TABLE)
      .select("criar_editar_faq")
      .eq("auxiliar_id", userId)
      .maybeSingle();

    return Boolean(!permError && perm?.criar_editar_faq === true);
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

  const helperRows = rows ?? [];
  const helperIds = helperRows.map((row) => row.id);
  const permByHelperId = new Map<string, HelperPermissions>();

  if (helperIds.length > 0) {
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

    for (const permRow of permRows ?? []) {
      if (!permRow.auxiliar_id) continue;
      permByHelperId.set(permRow.auxiliar_id, normalizePermissions(permRow));
    }
  }

  const helpers: HelperWithPermissionsRecord[] = helperRows.map((row) => ({
    id: row.id,
    name: row.nome_ou_razao ?? "Ajudante sem nome",
    email: row.email ?? "",
    status: normalizeHelperStatus(row.status),
    permissions:
      permByHelperId.get(row.id) ?? { ...DEFAULT_HELPER_PERMISSIONS },
  }));

  return { ok: true, data: helpers };
}

export async function upsertHelperPermissions(
  auxiliarId: string,
  permissions: HelperPermissions,
): Promise<
  | { ok: true; data: HelperPermissions }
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

  const normalized = normalizePermissions(permissions);

  const { data: saved, error: upsertError } = await supabaseAdmin
    .from(PERMISSIONS_TABLE)
    .upsert(
      {
        auxiliar_id: auxiliarId,
        ...normalized,
      },
      { onConflict: "auxiliar_id" },
    )
    .select(PERMISSION_SELECT_COLUMNS)
    .single();

  if (upsertError || !saved) {
    console.error("Erro ao salvar permissões do ajudante:", upsertError);
    return {
      ok: false,
      httpStatus: 500,
      code: "HELPER_PERMISSIONS_SAVE_FAILED",
      message: "Não foi possível salvar as permissões do ajudante.",
    };
  }

  return {
    ok: true,
    data: normalizePermissions(saved),
  };
}
