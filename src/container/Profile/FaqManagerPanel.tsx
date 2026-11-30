import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { apiRequest } from "../../lib/apiClient";
import { getAvatarPublicUrl } from "../../utils/users/urlConversor";

export interface ServicoFaqRecord {
  id: number;
  categoria: string;
  titulo: string;
  descricao_curta: string;
  descricao_longa: string | null;
  imagem_url: string | null;
  created_at: string;
}

const FAQ_CATEGORY_OPTIONS = [
  { value: "geral", label: "Geral" },
  { value: "tecnico", label: "Técnico" },
  { value: "orcamento", label: "Orçamento" },
  { value: "seguranca", label: "Segurança" },
] as const;

const CATEGORY_LABELS: Record<string, string> = {
  geral: "Geral",
  tecnico: "Técnico",
  orcamento: "Orçamento",
  seguranca: "Segurança",
};

interface FeedbackState {
  message: string;
  isError: boolean;
}

export default function FaqManagerPanel() {
  const [items, setItems] = useState<ServicoFaqRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);

  const [categoria, setCategoria] = useState("geral");
  const [titulo, setTitulo] = useState("");
  const [descricaoCurta, setDescricaoCurta] = useState("");
  const [descricaoLonga, setDescricaoLonga] = useState("");
  const [imagemUrl, setImagemUrl] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let active = true;

    async function fetchServicos() {
      setLoading(true);
      const response = await apiRequest<ServicoFaqRecord[]>("/api/servicos");
      if (!active) return;

      if (response.ok) {
        setItems(response.data ?? []);
      } else {
        setFeedback({
          message:
            response.message ?? "Não foi possível carregar os itens de FAQ.",
          isError: true,
        });
      }
      setLoading(false);
    }

    void fetchServicos();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl(null);
      return;
    }
    const objectUrl = URL.createObjectURL(imageFile);
    setImagePreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [imageFile]);

  function resetForm() {
    setEditingId(null);
    setCategoria("geral");
    setTitulo("");
    setDescricaoCurta("");
    setDescricaoLonga("");
    setImagemUrl("");
    setImageFile(null);
    if (imageInputRef.current) {
      imageInputRef.current.value = "";
    }
  }

  function handleImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setFeedback({
        message: "Selecione uma imagem JPG, PNG ou WEBP.",
        isError: true,
      });
      event.target.value = "";
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setFeedback({
        message: "A imagem deve ter no máximo 5 MB.",
        isError: true,
      });
      event.target.value = "";
      return;
    }

    setFeedback(null);
    setImageFile(file);
  }

  function handleStartEdit(item: ServicoFaqRecord) {
    setEditingId(item.id);
    setCategoria(item.categoria || "geral");
    setTitulo(item.titulo || "");
    setDescricaoCurta(item.descricao_curta || "");
    setDescricaoLonga(item.descricao_longa || "");
    setImagemUrl(item.imagem_url || "");
    setImageFile(null);
    if (imageInputRef.current) {
      imageInputRef.current.value = "";
    }
    setFeedback(null);
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function uploadImageToR2(file: File): Promise<string> {
    const presign = await apiRequest<{ uploadUrl: string; key: string }>(
      "/api/servicos/upload-image",
      {
        method: "PUT",
        body: {
          imageType: file.type,
          imageSize: file.size,
        },
      },
    );

    if (!presign.ok || !presign.data.uploadUrl) {
      throw new Error(
        presign.ok
          ? "Erro ao gerar URL de upload da imagem."
          : presign.message,
      );
    }

    const uploadResponse = await fetch(presign.data.uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": file.type,
      },
      body: file,
    });

    if (!uploadResponse.ok) {
      throw new Error("Erro ao enviar imagem para o armazenamento.");
    }

    return presign.data.key;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    const trimmedCategoria = categoria.trim();
    const trimmedTitulo = titulo.trim();
    const trimmedCurta = descricaoCurta.trim();
    const trimmedLonga = descricaoLonga.trim();
    let finalImageUrl: string | null = imagemUrl.trim() || null;

    if (!trimmedCategoria || !trimmedTitulo || !trimmedCurta) {
      setFeedback({
        message: "Preencha categoria, título e descrição curta.",
        isError: true,
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    try {
      if (imageFile) {
        finalImageUrl = await uploadImageToR2(imageFile);
      }

      if (editingId !== null) {
        const response = await apiRequest<ServicoFaqRecord>(
          `/api/servicos/${editingId}`,
          {
            method: "PATCH",
            body: {
              categoria: trimmedCategoria,
              titulo: trimmedTitulo,
              descricao_curta: trimmedCurta,
              descricao_longa: trimmedLonga,
              imagem_url: finalImageUrl,
            },
          },
        );
        console.log("Updating FAQ item with ID:", editingId);

        if (!response.ok) {
          setFeedback({
            message: response.message ?? "Erro ao atualizar item de FAQ.",
            isError: true,
          });
          return;
        }

        setItems((previous) =>
          previous.map((item) =>
            item.id === editingId ? response.data : item,
          ),
        );
        resetForm();
        setFeedback({
          message: "Item de FAQ atualizado com sucesso.",
          isError: false,
        });
      } else {
        const response = await apiRequest<ServicoFaqRecord>("/api/servicos", {
          method: "POST",
          body: {
            categoria: trimmedCategoria,
            titulo: trimmedTitulo,
            descricao_curta: trimmedCurta,
            descricao_longa: trimmedLonga,
            imagem_url: finalImageUrl,
          },
        });

        if (!response.ok) {
          setFeedback({
            message: response.message ?? "Erro ao cadastrar item de FAQ.",
            isError: true,
          });
          return;
        }

        setItems((previous) => [response.data, ...previous]);
        resetForm();
        setFeedback({
          message: "Item de FAQ adicionado com sucesso.",
          isError: false,
        });
      }
    } catch (error) {
      setFeedback({
        message:
          error instanceof Error
            ? error.message
            : "Não foi possível salvar o item de FAQ.",
        isError: true,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(item: ServicoFaqRecord) {
    if (deletingId !== null || submitting) return;
    if (
      !window.confirm(`Deseja realmente excluir o item "${item.titulo}"?`)
    ) {
      return;
    }

    setDeletingId(item.id);
    setFeedback(null);

    try {
      const response = await apiRequest<{ id: number; deleted: boolean }>(
        `/api/servicos/${item.id}`,
        {
          method: "DELETE",
        },
      );

      if (!response.ok) {
        setFeedback({
          message: response.message ?? "Erro ao excluir item de FAQ.",
          isError: true,
        });
        return;
      }

      setItems((previous) => previous.filter((entry) => entry.id !== item.id));
      if (editingId === item.id) {
        resetForm();
      }
      setFeedback({
        message: "Item de FAQ excluído com sucesso.",
        isError: false,
      });
    } catch (error) {
      setFeedback({
        message:
          error instanceof Error
            ? error.message
            : "Não foi possível excluir o item de FAQ.",
        isError: true,
      });
    } finally {
      setDeletingId(null);
    }
  }

  const resolvedPreviewSrc =
    imagePreviewUrl ?? getAvatarPublicUrl(imagemUrl.trim()) ?? null;

  const hasCustomCategory =
    categoria.trim().length > 0 &&
    !FAQ_CATEGORY_OPTIONS.some((opt) => opt.value === categoria);

  return (
    <div className="profile-card profile-helpers-card">
      {feedback && (
        <p
          className={`profile-feedback${feedback.isError ? " profile-feedback--error" : ""}`}
          role={feedback.isError ? "alert" : "status"}
        >
          {feedback.message}
        </p>
      )}

      <section
        className="profile-helpers-section"
        aria-labelledby="faq-manager-form-title"
      >
        <div className="profile-faq-header-row">
          <h2
            id="faq-manager-form-title"
            className="profile-helpers-section-title"
          >
            {editingId !== null
              ? "Editar item de FAQ / Serviço"
              : "Adicionar item de FAQ / Serviço"}
          </h2>
          {editingId !== null && (
            <button
              type="button"
              className="profile-helper-select-btn"
              disabled={submitting}
              onClick={resetForm}
            >
              Cancelar edição
            </button>
          )}
        </div>

        <form
          ref={formRef}
          className="profile-faq-form"
          onSubmit={handleSubmit}
        >
          <div className="profile-fields-grid">
            <label className="profile-field" htmlFor="faq-item-categoria">
              Categoria:
              <select
                id="faq-item-categoria"
                value={categoria}
                required
                disabled={submitting}
                onChange={(event) => setCategoria(event.target.value)}
              >
                {FAQ_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                {hasCustomCategory && (
                  <option value={categoria}>{categoria}</option>
                )}
              </select>
            </label>

            <label className="profile-field" htmlFor="faq-item-titulo">
              Título / Pergunta:
              <input
                id="faq-item-titulo"
                type="text"
                placeholder="Ex: Como funciona o levantamento topográfico?"
                value={titulo}
                required
                maxLength={250}
                disabled={submitting}
                onChange={(event) => setTitulo(event.target.value)}
              />
            </label>
          </div>

          <label className="profile-field" htmlFor="faq-item-descricao-curta">
            Descrição curta:
            <textarea
              id="faq-item-descricao-curta"
              rows={2}
              placeholder="Resumo objetivo exibido na listagem."
              value={descricaoCurta}
              required
              maxLength={500}
              disabled={submitting}
              onChange={(event) => setDescricaoCurta(event.target.value)}
            />
          </label>

          <label className="profile-field" htmlFor="faq-item-descricao-longa">
            Descrição longa (opcional):
            <textarea
              id="faq-item-descricao-longa"
              rows={4}
              placeholder="Explicação detalhada exibida ao expandir a pergunta no FAQ."
              value={descricaoLonga}
              maxLength={5000}
              disabled={submitting}
              onChange={(event) => setDescricaoLonga(event.target.value)}
            />
          </label>

          <div className="profile-faq-image-group">
            <label className="profile-field" htmlFor="faq-item-imagem-url">
              Imagem (URL ou upload para R2 — opcional):
              <input
                id="faq-item-imagem-url"
                type="text"
                placeholder="https://... ou envie um arquivo abaixo"
                value={imagemUrl}
                maxLength={1000}
                disabled={submitting}
                onChange={(event) => {
                  setImagemUrl(event.target.value);
                  if (imageFile) {
                    setImageFile(null);
                    if (imageInputRef.current) {
                      imageInputRef.current.value = "";
                    }
                  }
                }}
              />
            </label>

            <div className="profile-faq-upload-controls">
              <input
                ref={imageInputRef}
                id="faq-item-imagem-file"
                className="profile-avatar-input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={submitting}
                onChange={handleImageFileChange}
              />
              <button
                type="button"
                className="profile-helper-select-btn"
                disabled={submitting}
                onClick={() => imageInputRef.current?.click()}
              >
                {imageFile || imagemUrl ? "Trocar imagem" : "Enviar imagem"}
              </button>
              {(imageFile || imagemUrl) && (
                <button
                  type="button"
                  className="profile-remove-button profile-helper-rule-remove"
                  disabled={submitting}
                  onClick={() => {
                    setImagemUrl("");
                    setImageFile(null);
                    if (imageInputRef.current) {
                      imageInputRef.current.value = "";
                    }
                  }}
                >
                  Remover imagem
                </button>
              )}
              <span className="profile-avatar-hint">
                JPG, PNG ou WEBP · até 5 MB
              </span>
            </div>

            {resolvedPreviewSrc && (
              <div className="profile-faq-image-preview">
                <img src={resolvedPreviewSrc} alt="Pré-visualização da imagem" />
              </div>
            )}
          </div>

          <button
            className="profile-primary-button"
            type="submit"
            disabled={submitting}
          >
            {submitting
              ? "SALVANDO…"
              : editingId !== null
                ? "SALVAR ALTERAÇÕES"
                : "ADICIONAR ITEM"}
          </button>
        </form>
      </section>

      <section
        className="profile-helpers-section profile-helpers-permissions"
        aria-labelledby="faq-manager-list-title"
      >
        <div className="profile-helpers-rules-heading">
          <h2
            id="faq-manager-list-title"
            className="profile-helpers-section-title"
          >
            Itens cadastrados
          </h2>
          <span className="profile-helpers-rules-count">
            {items.length} {items.length === 1 ? "item" : "itens"}
          </span>
        </div>

        {loading ? (
          <p role="status" className="profile-empty-members">
            Carregando itens de FAQ…
          </p>
        ) : items.length === 0 ? (
          <p className="profile-empty-members profile-helpers-empty-rules">
            Nenhum item cadastrado na tabela de serviços/FAQ no momento.
          </p>
        ) : (
          <ul className="profile-helpers-rules-list">
            {items.map((item) => {
              const thumbUrl = getAvatarPublicUrl(item.imagem_url);
              const isDeleting = deletingId === item.id;

              return (
                <li key={item.id} className="profile-helper-rule-card">
                  <div className="profile-helper-rule-header">
                    <span className="profile-scope-badge profile-scope-badge--global">
                      {CATEGORY_LABELS[item.categoria] ?? item.categoria}
                    </span>
                    <div className="profile-helper-row-actions">
                      <button
                        type="button"
                        className="profile-helper-select-btn"
                        disabled={submitting || isDeleting}
                        onClick={() => handleStartEdit(item)}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        className="profile-remove-button profile-helper-rule-remove"
                        disabled={submitting || isDeleting}
                        onClick={() => void handleDelete(item)}
                      >
                        {isDeleting ? "Excluindo…" : "Excluir"}
                      </button>
                    </div>
                  </div>

                  <strong className="profile-faq-item-title">
                    {item.titulo}
                  </strong>
                  <p className="profile-faq-item-short">
                    {item.descricao_curta}
                  </p>
                  {item.descricao_longa && (
                    <p className="profile-faq-item-long">
                      {item.descricao_longa}
                    </p>
                  )}
                  {thumbUrl && (
                    <div className="profile-faq-item-thumb">
                      <img src={thumbUrl} alt={item.titulo} loading="lazy" />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
