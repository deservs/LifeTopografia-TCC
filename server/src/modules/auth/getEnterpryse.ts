import { supabaseAdmin } from "../../Shared/database/banco.js";

type AdminCheck = { ok: true } | { ok: false; message: string; title: string; code: number };

export async function isEnterpriseUser(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, status")
    .eq("id", userId)
    .maybeSingle();

  if (error || !data) {
    return false;
  }

  return data.tipo_perfil === "EMPRESA" && data.status === "ATIVO";
}

export async function thisAdminUser(userId: string): Promise<AdminCheck> {
  const { data: target, error } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    console.error(error, "Erro ao consultar o perfil alvo");
    return {
      ok: false,
      title: "PROFILE_LOOKUP_FAILED",
      message: "Não foi possível validar o perfil alvo.",
      code: 500,
    };
  }

  if (!target) {
    return {
      ok: false,
      title: "USER_NOT_FOUND",
      message: "Usuário não encontrado.",
      code: 404,
    };
  }

  if (target.tipo_perfil === "ADMIN") {
    return {
      ok: false,
      title: "FORBIDDEN",
      message: "Não é permitido alterar o status de um administrador.",
      code: 403,
    };
  }
  return {
    ok: true,
  };
}
