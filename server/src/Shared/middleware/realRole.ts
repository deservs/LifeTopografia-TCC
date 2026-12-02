import { ChatDomainError } from "../../modules/chat/chatService.js";
import { supabaseAdmin } from "../database/banco.js";

export default async function getRealRole(
  userId: string,
): Promise<
  "ADMIN" | "MEMBRO_EMPRESA" | "PESSOA_FISICA" | "EMPRESA" | "AUXILIAR"
> {
  const { data, error } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, nome_ou_razao, status")
    .eq("id", userId)
    .maybeSingle<{
      tipo_perfil:
        | "ADMIN"
        | "MEMBRO_EMPRESA"
        | "PESSOA_FISICA"
        | "EMPRESA"
        | "AUXILIAR"
        | null;
      nome_ou_razao: string | null;
      status: string | null;
    }>();

  if (error) {
    throw new Error(`Erro ao buscar o perfil do usuário`);
  }
  if (!data || !data.tipo_perfil) {
    throw new ChatDomainError(
      "PERFIL_NAO_ENCONTRADO",
      "Perfil do usuário não encontrado.",
      403,
    );
  }

  const normalizedStatus = data.status?.trim().toUpperCase();
  if (normalizedStatus === "EXCLUIDO") {
    throw new ChatDomainError(
      "ACCOUNT_EXCLUDED",
      "Esta conta foi excluída.",
      403,
    );
  }
  if (normalizedStatus === "AFASTADO") {
    throw new ChatDomainError(
      "ACCOUNT_SUSPENDED",
      "Seu acesso a este chat foi limitado. Por favor, consulte a empresa em que você está inserido ou o administrador para mais informações.",
      403,
    );
  }

  return data.tipo_perfil;
}
