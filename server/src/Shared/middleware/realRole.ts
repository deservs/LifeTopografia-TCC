import { ChatDomainError } from "../../modules/chat/chatService.js";
import { supabaseAdmin } from "../database/banco.js";

export default async function getRealRole(
  userId: string,
): Promise<
  "ADMIN" | "MEMBRO_EMPRESA" | "PESSOA_FISICA" | "EMPRESA" | "AUXILIAR"
> {
  const { data, error } = await supabaseAdmin
    .from("perfis")
    .select("tipo_perfil, nome_ou_razao")
    .eq("id", userId)
    .eq("status", "ATIVO")
    .maybeSingle();

  if (error) {
    throw new Error(`Erro ao buscar o perfil do usuário`);
  }
  if (!data) {
    throw new ChatDomainError(
      "PERFIL_NAO_ENCONTRADO",
      "Perfil do usuário não encontrado.",
      403,
    );
  }
  return data?.tipo_perfil || null;
}
