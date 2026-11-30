import { supabaseAdmin } from "../../Shared/database/banco.js";
import { DeleteFileFromS3 } from "../../Shared/storage/r2.js";

export interface ServicoRecord {
  id: number;
  categoria: string;
  titulo: string;
  descricao_curta: string;
  descricao_longa: string | null;
  imagem_url: string | null;
  created_at: string;
}

export interface CreateServicoInput {
  categoria: string;
  titulo: string;
  descricao_curta: string;
  descricao_longa?: string;
  imagem_url?: string | null;
}

export interface UpdateServicoInput {
  categoria?: string;
  titulo?: string;
  descricao_curta?: string;
  descricao_longa?: string;
  imagem_url?: string | null;
}

const SERVICOS_COLUMNS =
  "id, categoria, titulo, descricao_curta, descricao_longa, imagem_url, created_at";

export async function listServicos(): Promise<
  | { ok: true; data: ServicoRecord[] }
  | { ok: false; code: string; message: string }
> {
  const { data, error } = await supabaseAdmin
    .from("servicos")
    .select(SERVICOS_COLUMNS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (error) {
    console.error("Erro ao listar servicos/FAQ:", error);
    return {
      ok: false,
      code: "SERVICOS_LIST_FAILED",
      message: "Não foi possível carregar os itens de FAQ/serviços.",
    };
  }

  return { ok: true, data: (data ?? []) as ServicoRecord[] };
}

export async function createServico(input: CreateServicoInput): Promise<
  | { ok: true; data: ServicoRecord }
  | { ok: false; httpStatus: 500; code: string; message: string }
> {
  const { data, error } = await supabaseAdmin
    .from("servicos")
    .insert({
      categoria: input.categoria,
      titulo: input.titulo,
      descricao_curta: input.descricao_curta,
      descricao_longa: input.descricao_longa ?? "",
      imagem_url: input.imagem_url ? input.imagem_url : null,
    })
    .select(SERVICOS_COLUMNS)
    .single();

  if (error || !data) {
    console.error("Erro ao criar item em servicos:", error);
    return {
      ok: false,
      httpStatus: 500,
      code: "SERVICO_CREATE_FAILED",
      message: "Não foi possível adicionar o item de FAQ/serviço.",
    };
  }

  return { ok: true, data: data as ServicoRecord };
}

export async function updateServico(
  id: number,
  input: UpdateServicoInput,
): Promise<
  | { ok: true; data: ServicoRecord }
  | { ok: false; httpStatus: 404 | 500; code: string; message: string }
> {
  let previousImageUrl: string | null = null;
  if (input.imagem_url !== undefined) {
    const { data: existing } = await supabaseAdmin
      .from("servicos")
      .select("imagem_url")
      .eq("id", id)
      .maybeSingle();

    previousImageUrl = existing?.imagem_url ?? null;
  }

  const updates: Record<string, string | null> = {};
  if (input.categoria !== undefined) updates.categoria = input.categoria;
  if (input.titulo !== undefined) updates.titulo = input.titulo;
  if (input.descricao_curta !== undefined) {
    updates.descricao_curta = input.descricao_curta;
  }
  if (input.descricao_longa !== undefined) {
    updates.descricao_longa = input.descricao_longa;
  }
  if (input.imagem_url !== undefined) {
    updates.imagem_url = input.imagem_url ? input.imagem_url : null;
  }

  const { data, error } = await supabaseAdmin
    .from("servicos")
    .update(updates)
    .eq("id", id)
    .select(SERVICOS_COLUMNS)
    .maybeSingle();

  if (error) {
    console.error("Erro ao atualizar item em servicos:", error);
    return {
      ok: false,
      httpStatus: 500,
      code: "SERVICO_UPDATE_FAILED",
      message: "Não foi possível atualizar o item de FAQ/serviço.",
    };
  }

  if (!data) {
    return {
      ok: false,
      httpStatus: 404,
      code: "SERVICO_NOT_FOUND",
      message: "Item de FAQ/serviço não encontrado.",
    };
  }

  const nextImageUrl = data.imagem_url ?? null;
  if (
    input.imagem_url !== undefined &&
    previousImageUrl &&
    previousImageUrl.startsWith("users/") &&
    previousImageUrl !== nextImageUrl
  ) {
    try {
      await DeleteFileFromS3(previousImageUrl);
    } catch (deleteError) {
      console.error(
        "Aviso: falha ao excluir imagem antiga do item de FAQ no R2:",
        deleteError,
      );
    }
  }

  return { ok: true, data: data as ServicoRecord };
}

export async function deleteServico(id: number): Promise<
  | { ok: true; data: { id: number; deleted: true } }
  | { ok: false; httpStatus: 404 | 500; code: string; message: string }
> {
  const { data, error } = await supabaseAdmin
    .from("servicos")
    .delete()
    .eq("id", id)
    .select("id, imagem_url")
    .maybeSingle();

  if (error) {
    console.error("Erro ao excluir item em servicos:", error);
    return {
      ok: false,
      httpStatus: 500,
      code: "SERVICO_DELETE_FAILED",
      message: "Não foi possível excluir o item de FAQ/serviço.",
    };
  }

  if (!data) {
    return {
      ok: false,
      httpStatus: 404,
      code: "SERVICO_NOT_FOUND",
      message: "Item de FAQ/serviço não encontrado.",
    };
  }

  if (data.imagem_url && data.imagem_url.startsWith("users/")) {
    try {
      await DeleteFileFromS3(data.imagem_url);
    } catch (deleteError) {
      console.error(
        "Aviso: falha ao excluir imagem do item de FAQ no R2:",
        deleteError,
      );
    }
  }

  return { ok: true, data: { id: data.id, deleted: true } };
}
