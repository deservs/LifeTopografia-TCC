import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { apiRequest } from "../../lib/apiClient";
import type { HelperPermissions } from "../../types/auth.types";

export type PermissionKey = keyof HelperPermissions;
export type HelperStatus = "ATIVO" | "PENDENTE";

export interface HelperRuleDto {
  id: string;
  targetUserId: string | null;
  targetUserName?: string | null;
  targetUserDocument?: string | null;
  permissions: HelperPermissions;
}

export interface AdminHelperDto {
  id: string;
  name: string;
  email: string;
  status: HelperStatus;
  rules: HelperRuleDto[];
}

export interface CreateHelperRequest {
  name: string;
  email: string;
}

export interface DeleteHelperResponse {
  id: string;
  removed: true;
}

export interface CreateHelperRuleRequest {
  targetUserId: string | null;
  permissions: HelperPermissions;
}

export interface DeleteHelperRuleResponse {
  id: string;
  removed: true;
}

interface AdminUserScopeDto {
  id: string;
  name?: string | null;
  nome_ou_razao?: string | null;
  email?: string | null;
  accountType?: string | null;
  tipo_perfil?: string | null;
  cnpj?: string | null;
  status?: string | null;
}

interface AdminUsersPaginationDto {
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
}

interface PermissionOption {
  key: PermissionKey;
  label: string;
}

interface TargetScopeOption {
  id: string;
  label: string;
  shortLabel: string;
  isGlobal: boolean;
}

interface FeedbackState {
  message: string;
  isError: boolean;
}

const GLOBAL_SCOPE_ID = "global";

const GLOBAL_SCOPE_OPTION: TargetScopeOption = {
  id: GLOBAL_SCOPE_ID,
  label: "Todos os usuários (Acesso Global)",
  shortLabel: "Global",
  isGlobal: true,
};

const PERMISSION_OPTIONS: readonly PermissionOption[] = [
  { key: "visualizar_cadastro_users", label: "Visualizar cadastro de usuários" },
  { key: "editar_inativar_users", label: "Editar / inativar usuários" },
  { key: "revisar_matricula_ocr", label: "Revisar matrículas e OCR" },
  { key: "acessar_baixar_arquivos", label: "Acessar / baixar arquivos DXF" },
  { key: "responder_chat", label: "Responder chat de suporte" },
  { key: "criar_editar_faq", label: "Criar / editar FAQ" },
];

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  visualizar_cadastro_users: "Visualizar cadastro de usuários",
  editar_inativar_users: "Editar / inativar usuários",
  revisar_matricula_ocr: "Revisar matrículas e OCR",
  acessar_baixar_arquivos: "Acessar / baixar arquivos DXF",
  responder_chat: "Responder chat de suporte",
  criar_editar_faq: "Criar / editar FAQ",
};

const EMPTY_PERMISSIONS: HelperPermissions = {
  visualizar_cadastro_users: false,
  revisar_matricula_ocr: false,
  responder_chat: false,
  editar_inativar_users: false,
  acessar_baixar_arquivos: false,
  criar_editar_faq: false,
};

const ALLOWED_SCOPE_ROLES = new Set([
  "PESSOA_FISICA",
  "EMPRESA",
  "PESSOA_JURIDICA",
]);

function normalizePermissions(
  perms?: Partial<HelperPermissions> | null,
): HelperPermissions {
  return {
    visualizar_cadastro_users: Boolean(perms?.visualizar_cadastro_users),
    revisar_matricula_ocr: Boolean(perms?.revisar_matricula_ocr),
    responder_chat: Boolean(perms?.responder_chat),
    editar_inativar_users: Boolean(perms?.editar_inativar_users),
    acessar_baixar_arquivos: Boolean(perms?.acessar_baixar_arquivos),
    criar_editar_faq: Boolean(perms?.criar_editar_faq),
  };
}

function permissionsObjToKeys(perms: HelperPermissions): PermissionKey[] {
  return PERMISSION_OPTIONS.map((opt) => opt.key).filter((key) =>
    Boolean(perms[key]),
  );
}

function keysToPermissionsObj(keys: PermissionKey[]): HelperPermissions {
  const result: HelperPermissions = { ...EMPTY_PERMISSIONS };
  for (const key of keys) {
    result[key] = true;
  }
  return result;
}

function formatCnpj(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const clean = trimmed.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  if (clean.length === 14) {
    return clean.replace(
      /^([A-Z0-9]{2})([A-Z0-9]{3})([A-Z0-9]{3})([A-Z0-9]{4})([A-Z0-9]{2})$/,
      "$1.$2.$3/$4-$5",
    );
  }
  return trimmed;
}

function formatClientScopeLabel(
  name: string,
  options: { isCompany: boolean; cnpj?: string | null; email?: string | null },
): string {
  const cleanName = name.trim() || "Cliente sem nome";
  if (options.isCompany) {
    const formattedCnpj = formatCnpj(options.cnpj);
    return formattedCnpj ? `${cleanName} — CNPJ ${formattedCnpj}` : cleanName;
  }

  const cleanEmail = options.email?.trim();
  return cleanEmail ? `${cleanName} — ${cleanEmail}` : cleanName;
}

function normalizeHelperDto(raw: AdminHelperDto): AdminHelperDto {
  const rules: HelperRuleDto[] = Array.isArray(raw.rules)
    ? raw.rules.map((rule) => ({
        id: rule.id,
        targetUserId: rule.targetUserId ?? null,
        targetUserName: rule.targetUserName ?? null,
        targetUserDocument: rule.targetUserDocument ?? null,
        permissions: normalizePermissions(rule.permissions),
      }))
    : [];

  return {
    id: raw.id,
    name: raw.name?.trim() || "Ajudante sem nome",
    email: raw.email?.trim() || "",
    status: raw.status === "PENDENTE" ? "PENDENTE" : "ATIVO",
    rules,
  };
}

function resolveRuleScope(
  rule: HelperRuleDto,
  scopes: TargetScopeOption[],
): { isGlobal: boolean; label: string } {
  if (rule.targetUserId === null) {
    return { isGlobal: true, label: GLOBAL_SCOPE_OPTION.shortLabel };
  }

  const matchedScope = scopes.find(
    (scope) => !scope.isGlobal && scope.id === rule.targetUserId,
  );
  const rawName = rule.targetUserName?.trim();
  const rawDoc = rule.targetUserDocument?.trim();

  if (rawName) {
    if (rawDoc) {
      if (rawDoc.includes("@")) {
        return { isGlobal: false, label: `${rawName} — ${rawDoc}` };
      }
      const cleanDoc = rawDoc.replace(/[^a-zA-Z0-9]/g, "");
      if (cleanDoc.length === 14) {
        return {
          isGlobal: false,
          label: `${rawName} — CNPJ ${formatCnpj(rawDoc)}`,
        };
      }
      return { isGlobal: false, label: `${rawName} — ${rawDoc}` };
    }

    if (matchedScope) {
      return { isGlobal: false, label: matchedScope.shortLabel };
    }

    return { isGlobal: false, label: rawName };
  }

  if (matchedScope) {
    return { isGlobal: false, label: matchedScope.shortLabel };
  }

  return { isGlobal: false, label: "Cliente específico" };
}

function mapAdminUsersToScopes(users: AdminUserScopeDto[]): TargetScopeOption[] {
  const byId = new Map<string, TargetScopeOption>();

  for (const user of users) {
    if (!user.id) continue;

    const statusToken = (user.status ?? "").trim().toUpperCase();
    if (statusToken === "EXCLUIDO") continue;

    const rawRole = (user.tipo_perfil ?? user.accountType ?? "")
      .trim()
      .toUpperCase();
    if (!ALLOWED_SCOPE_ROLES.has(rawRole)) continue;

    const isCompany =
      rawRole === "EMPRESA" ||
      rawRole === "PESSOA_JURIDICA" ||
      Boolean(user.cnpj && user.cnpj.trim().length > 0);
    const displayName = (user.name ?? user.nome_ou_razao ?? "").trim();
    const label = formatClientScopeLabel(displayName, {
      isCompany,
      cnpj: user.cnpj,
      email: user.email,
    });

    byId.set(user.id, {
      id: user.id,
      label,
      shortLabel: label,
      isGlobal: false,
    });
  }

  const clientScopes = Array.from(byId.values()).sort((a, b) =>
    a.label.localeCompare(b.label, "pt-BR"),
  );

  return [GLOBAL_SCOPE_OPTION, ...clientScopes];
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Painel de gerenciamento de ajudantes e permissões granulares do Administrador.
 */
export default function AdminHelpersPanel() {
  const [helpers, setHelpers] = useState<AdminHelperDto[]>([]);
  const [loadingHelpers, setLoadingHelpers] = useState(true);
  const [loadHelpersError, setLoadHelpersError] = useState<string | null>(null);
  const [selectedHelperId, setSelectedHelperId] = useState<string | null>(null);

  const [targetScopes, setTargetScopes] = useState<TargetScopeOption[]>([
    GLOBAL_SCOPE_OPTION,
  ]);
  const [loadingScopes, setLoadingScopes] = useState(true);
  const [scopesError, setScopesError] = useState<string | null>(null);

  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitingHelper, setInvitingHelper] = useState(false);

  const [helperPendingRemoval, setHelperPendingRemoval] =
    useState<AdminHelperDto | null>(null);
  const [removingHelperId, setRemovingHelperId] = useState<string | null>(null);
  const [removeDialogError, setRemoveDialogError] = useState<string | null>(
    null,
  );

  const [selectedScopeId, setSelectedScopeId] = useState(GLOBAL_SCOPE_ID);
  const [selectedPermissions, setSelectedPermissions] = useState<
    PermissionKey[]
  >([]);
  const [savingRule, setSavingRule] = useState(false);
  const [removingRuleId, setRemovingRuleId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const feedbackTimerRef = useRef<number | null>(null);
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const helpersAbortRef = useRef<AbortController | null>(null);

  const showFeedback = useCallback((message: string, isError = false) => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setFeedback({ message, isError });
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 4500);
  }, []);

  const fetchHelpers = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      helpersAbortRef.current?.abort();
      const controller = new AbortController();
      helpersAbortRef.current = controller;

      if (!silent) {
        setLoadingHelpers(true);
        setLoadHelpersError(null);
      }

      try {
        const response = await apiRequest<AdminHelperDto[]>(
          "/api/admin/helpers/permissions",
          { signal: controller.signal },
        );

        if (controller.signal.aborted) return;

        if (!response.ok) {
          if (!silent) {
            setLoadHelpersError(
              response.message ??
                "Não foi possível carregar os ajudantes cadastrados.",
            );
          }
          return;
        }

        const mapped = (Array.isArray(response.data) ? response.data : []).map(
          normalizeHelperDto,
        );

        setHelpers(mapped);
        setSelectedHelperId((current) => {
          if (current && mapped.some((item) => item.id === current)) {
            return current;
          }
          return !silent ? (mapped[0]?.id ?? null) : null;
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!silent) {
          setLoadHelpersError(
            err instanceof Error
              ? err.message
              : "Não foi possível carregar os ajudantes cadastrados.",
          );
        }
      } finally {
        if (!controller.signal.aborted && !silent) {
          setLoadingHelpers(false);
        }
      }
    },
    [],
  );

  const fetchTargetScopes = useCallback(async (signal?: AbortSignal) => {
    setLoadingScopes(true);
    setScopesError(null);

    try {
      const collectedUsers: AdminUserScopeDto[] = [];
      let page = 1;
      let totalPages = 1;
      const maxPages = 20;

      while (page <= totalPages && page <= maxPages) {
        const response = await apiRequest<AdminUserScopeDto[]>(
          `/api/admin/users?page=${page}&limit=50`,
          { signal },
        );

        if (signal?.aborted) return;

        if (!response.ok) {
          setScopesError(
            response.message ??
              "Não foi possível carregar a lista de clientes para escopo.",
          );
          setTargetScopes([GLOBAL_SCOPE_OPTION]);
          return;
        }

        if (Array.isArray(response.data)) {
          collectedUsers.push(...response.data);
        }

        const pagination = response.pagination as
          | AdminUsersPaginationDto
          | undefined;
        totalPages =
          typeof pagination?.totalPages === "number" &&
          pagination.totalPages >= 1
            ? pagination.totalPages
            : 1;
        page += 1;
      }

      if (signal?.aborted) return;
      setTargetScopes(mapAdminUsersToScopes(collectedUsers));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      setScopesError(
        err instanceof Error
          ? err.message
          : "Não foi possível carregar a lista de clientes para escopo.",
      );
      setTargetScopes([GLOBAL_SCOPE_OPTION]);
    } finally {
      if (!signal?.aborted) {
        setLoadingScopes(false);
      }
    }
  }, []);

  useEffect(() => {
    const scopesController = new AbortController();
    void fetchHelpers();
    void fetchTargetScopes(scopesController.signal);

    return () => {
      helpersAbortRef.current?.abort();
      scopesController.abort();
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, [fetchHelpers, fetchTargetScopes]);

  useEffect(() => {
    if (!helperPendingRemoval) return;
    const dialog = confirmDialogRef.current;
    if (!dialog) return;

    const previouslyFocused = document.activeElement;
    if (!dialog.open) {
      dialog.showModal();
    }

    return () => {
      if (dialog.open) {
        dialog.close();
      }
      if (
        previouslyFocused instanceof HTMLElement &&
        previouslyFocused.isConnected
      ) {
        previouslyFocused.focus();
      }
    };
  }, [helperPendingRemoval]);

  const selectedHelper =
    helpers.find((item) => item.id === selectedHelperId) ?? null;

  async function handleInviteHelper(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invitingHelper) return;

    const trimmedName = inviteName.trim();
    const trimmedEmail = inviteEmail.trim().toLowerCase();

    if (!trimmedName || !trimmedEmail) {
      showFeedback("Informe nome e e-mail do ajudante.", true);
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      showFeedback("Informe um endereço de e-mail válido.", true);
      return;
    }

    const alreadyExists = helpers.some(
      (item) => item.email.toLowerCase() === trimmedEmail,
    );
    if (alreadyExists) {
      showFeedback("Já existe um ajudante cadastrado com este e-mail.", true);
      return;
    }

    setInvitingHelper(true);
    try {
      const payload: CreateHelperRequest = {
        name: trimmedName,
        email: trimmedEmail,
      };
      const response = await apiRequest<AdminHelperDto>("/api/admin/helpers", {
        method: "POST",
        body: payload,
      });

      if (!response.ok) {
        showFeedback(
          response.message ?? "Não foi possível adicionar o ajudante.",
          true,
        );
        return;
      }

      const createdHelper = normalizeHelperDto({
        ...response.data,
        status: response.data.status ?? "PENDENTE",
      });

      setHelpers((previous) =>
        previous.some((item) => item.id === createdHelper.id)
          ? previous.map((item) =>
              item.id === createdHelper.id ? createdHelper : item,
            )
          : [createdHelper, ...previous],
      );
      setSelectedHelperId(createdHelper.id);
      setSelectedScopeId(GLOBAL_SCOPE_ID);
      setSelectedPermissions([]);
      setInviteName("");
      setInviteEmail("");
      showFeedback(
        "Ajudante adicionado com sucesso. O acesso será efetivado após a confirmação do convite.",
      );
    } catch (err) {
      showFeedback(
        err instanceof Error
          ? err.message
          : "Não foi possível adicionar o ajudante.",
        true,
      );
    } finally {
      setInvitingHelper(false);
    }
  }

  function handleSelectHelper(helper: AdminHelperDto) {
    setSelectedHelperId(helper.id);
    setSelectedScopeId(GLOBAL_SCOPE_ID);
    setSelectedPermissions([]);
    void fetchHelpers({ silent: true });
  }

  function handleRequestRemoveHelper(helper: AdminHelperDto) {
    if (removingHelperId !== null) return;
    setRemoveDialogError(null);
    setHelperPendingRemoval(helper);
  }

  function closeRemoveDialog() {
    if (removingHelperId !== null) return;
    setHelperPendingRemoval(null);
    setRemoveDialogError(null);
  }

  async function handleConfirmRemoveHelper() {
    if (!helperPendingRemoval || removingHelperId !== null) return;

    const target = helperPendingRemoval;
    setRemovingHelperId(target.id);
    setRemoveDialogError(null);

    try {
      const response = await apiRequest<DeleteHelperResponse>(
        `/api/admin/helpers/${encodeURIComponent(target.id)}`,
        {
          method: "DELETE",
        },
      );

      if (!response.ok) {
        setRemoveDialogError(
          response.message ?? "Não foi possível remover o ajudante.",
        );
        return;
      }

      setHelpers((previous) =>
        previous.filter((item) => item.id !== target.id),
      );

      if (selectedHelperId === target.id) {
        setSelectedHelperId(null);
        setSelectedPermissions([]);
        setSelectedScopeId(GLOBAL_SCOPE_ID);
      }

      setHelperPendingRemoval(null);
      showFeedback(`Ajudante "${target.name}" removido com sucesso.`);
    } catch (err) {
      setRemoveDialogError(
        err instanceof Error
          ? err.message
          : "Não foi possível remover o ajudante.",
      );
    } finally {
      setRemovingHelperId(null);
    }
  }

  function togglePermission(key: PermissionKey) {
    setSelectedPermissions((previous) =>
      previous.includes(key)
        ? previous.filter((item) => item !== key)
        : [...previous, key],
    );
  }

  async function handleAddRule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedHelper || savingRule || removingRuleId !== null) return;

    if (selectedPermissions.length === 0) {
      showFeedback(
        "Selecione ao menos um conteúdo permitido antes de adicionar a regra.",
        true,
      );
      return;
    }

    const targetUserId =
      selectedScopeId === GLOBAL_SCOPE_ID ? null : selectedScopeId;
    const hadScopeRule = selectedHelper.rules.some(
      (rule) => rule.targetUserId === targetUserId,
    );
    const payload: CreateHelperRuleRequest = {
      targetUserId,
      permissions: keysToPermissionsObj(selectedPermissions),
    };

    setSavingRule(true);
    try {
      const response = await apiRequest<HelperRuleDto[]>(
        `/api/admin/helpers/${encodeURIComponent(selectedHelper.id)}/rules`,
        {
          method: "POST",
          body: payload,
        },
      );

      if (!response.ok) {
        showFeedback(
          response.message ?? "Não foi possível salvar a regra de permissão.",
          true,
        );
        return;
      }

      const updatedRules = (
        Array.isArray(response.data) ? response.data : []
      ).map((rule) => ({
        id: rule.id,
        targetUserId: rule.targetUserId ?? null,
        targetUserName: rule.targetUserName ?? null,
        targetUserDocument: rule.targetUserDocument ?? null,
        permissions: normalizePermissions(rule.permissions),
      }));

      setHelpers((previous) =>
        previous.map((helper) =>
          helper.id === selectedHelper.id
            ? { ...helper, rules: updatedRules }
            : helper,
        ),
      );
      setSelectedPermissions([]);
      showFeedback(
        hadScopeRule
          ? "Permissão atualizada com sucesso para o escopo selecionado."
          : "Permissão adicionada com sucesso.",
      );
    } catch (err) {
      showFeedback(
        err instanceof Error
          ? err.message
          : "Não foi possível salvar a regra de permissão.",
        true,
      );
    } finally {
      setSavingRule(false);
    }
  }

  async function handleRemoveRule(helperId: string, ruleId: string) {
    if (removingRuleId !== null || savingRule) return;

    setRemovingRuleId(ruleId);
    try {
      const response = await apiRequest<DeleteHelperRuleResponse>(
        `/api/admin/helpers/${encodeURIComponent(helperId)}/rules/${encodeURIComponent(ruleId)}`,
        {
          method: "DELETE",
        },
      );

      if (!response.ok) {
        showFeedback(
          response.message ?? "Não foi possível remover a regra de permissão.",
          true,
        );
        return;
      }

      setHelpers((previous) =>
        previous.map((helper) =>
          helper.id === helperId
            ? {
                ...helper,
                rules: helper.rules.filter((rule) => rule.id !== ruleId),
              }
            : helper,
        ),
      );
      showFeedback("Regra de permissão removida com sucesso.");
    } catch (err) {
      showFeedback(
        err instanceof Error
          ? err.message
          : "Não foi possível remover a regra de permissão.",
        true,
      );
    } finally {
      setRemovingRuleId(null);
    }
  }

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
        aria-labelledby="helpers-list-title"
      >
        <h2 id="helpers-list-title" className="profile-helpers-section-title">
          Ajudantes cadastrados
        </h2>

        <form
          className="profile-helpers-invite-form"
          onSubmit={handleInviteHelper}
          noValidate
        >
          <label className="profile-field" htmlFor="helper-invite-name">
            Nome:
            <input
              id="helper-invite-name"
              name="helperName"
              type="text"
              autoComplete="off"
              placeholder="Ex: João Silva"
              maxLength={160}
              disabled={invitingHelper}
              value={inviteName}
              onChange={(event) => setInviteName(event.target.value)}
            />
          </label>
          <label className="profile-field" htmlFor="helper-invite-email">
            E-mail:
            <input
              id="helper-invite-email"
              name="helperEmail"
              type="email"
              autoComplete="off"
              placeholder="ajudante@empresa.com"
              maxLength={254}
              disabled={invitingHelper}
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
            />
          </label>
          <button
            className="profile-primary-button profile-helpers-invite-submit"
            type="submit"
            disabled={invitingHelper}
          >
            {invitingHelper ? "Adicionando…" : "Adicionar ajudante"}
          </button>
        </form>

        {loadingHelpers ? (
          <p className="profile-empty-members" role="status">
            Carregando ajudantes…
          </p>
        ) : loadHelpersError ? (
          <div className="profile-helpers-load-error">
            <p className="profile-feedback profile-feedback--error" role="alert">
              {loadHelpersError}
            </p>
            <button
              type="button"
              className="profile-text-button"
              onClick={() => void fetchHelpers()}
            >
              Tentar novamente
            </button>
          </div>
        ) : helpers.length === 0 ? (
          <p className="profile-empty-members">
            Nenhum ajudante cadastrado no momento. Use o formulário acima para
            convidar o primeiro ajudante.
          </p>
        ) : (
          <ul className="profile-members-list profile-helpers-list">
            {helpers.map((helper) => {
              const isSelected = helper.id === selectedHelperId;
              const isRemoving = removingHelperId === helper.id;
              const initial = helper.name.trim().charAt(0).toUpperCase() || "A";

              return (
                <li
                  key={helper.id}
                  className={`profile-helper-item${isSelected ? " profile-helper-item--selected" : ""}`}
                >
                  <span className="profile-avatar">
                    <span aria-hidden="true">{initial}</span>
                  </span>

                  <div className="profile-member-summary">
                    <span className="profile-helper-name">{helper.name}</span>
                    <span className="profile-helper-email">{helper.email}</span>
                    <span
                      className={`profile-status profile-helper-status-badge profile-status--${helper.status.toLowerCase()}`}
                    >
                      {helper.status}
                    </span>
                  </div>

                  <div className="profile-helper-row-actions">
                    <button
                      type="button"
                      className={`profile-helper-select-btn${isSelected ? " profile-helper-select-btn--active" : ""}`}
                      aria-pressed={isSelected}
                      disabled={isRemoving}
                      onClick={() => handleSelectHelper(helper)}
                    >
                      Permissões
                    </button>
                    <button
                      type="button"
                      className="profile-icon-button profile-helper-remove-icon"
                      aria-label={`Remover ajudante ${helper.name}`}
                      title="Remover ajudante"
                      disabled={isRemoving || removingHelperId !== null}
                      onClick={() => handleRequestRemoveHelper(helper)}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section
        className="profile-helpers-section profile-helpers-permissions"
        aria-labelledby="helpers-permissions-title"
      >
        {!selectedHelper ? (
          <>
            <h2
              id="helpers-permissions-title"
              className="profile-helpers-section-title"
            >
              Permissões granulares
            </h2>
            <p className="profile-empty-members">
              Selecione ou cadastre um ajudante para configurar as permissões
              granulares.
            </p>
          </>
        ) : (
          <>
            <div className="profile-helpers-selected-header">
              <h2
                id="helpers-permissions-title"
                className="profile-helpers-section-title"
              >
                Permissões de:{" "}
                <strong className="profile-helpers-selected-name">
                  {selectedHelper.name}
                </strong>
              </h2>
              <span className="profile-helper-email">
                {selectedHelper.email}
              </span>
            </div>

            <form
              className="profile-helpers-rule-form"
              onSubmit={handleAddRule}
            >
              <label className="profile-field" htmlFor="helper-scope-select">
                Escopo de usuário alvo:
                <select
                  id="helper-scope-select"
                  value={selectedScopeId}
                  disabled={savingRule || loadingScopes}
                  onChange={(event) => setSelectedScopeId(event.target.value)}
                >
                  {targetScopes.map((scope) => (
                    <option key={scope.id} value={scope.id}>
                      {scope.label}
                    </option>
                  ))}
                </select>
                {loadingScopes && (
                  <span className="profile-helpers-scope-note" role="status">
                    Carregando lista de clientes…
                  </span>
                )}
                {!loadingScopes && scopesError && (
                  <span
                    className="profile-helpers-scope-note profile-feedback--error"
                    role="alert"
                  >
                    {scopesError}
                  </span>
                )}
              </label>

              <fieldset
                className="profile-helpers-fieldset"
                disabled={savingRule}
              >
                <legend>Conteúdos permitidos:</legend>
                <div className="profile-helpers-checkboxes">
                  {PERMISSION_OPTIONS.map((option) => (
                    <label key={option.key} className="profile-helper-checkbox">
                      <input
                        type="checkbox"
                        checked={selectedPermissions.includes(option.key)}
                        disabled={savingRule}
                        onChange={() => togglePermission(option.key)}
                      />
                      <span>{option.label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <button
                className="profile-primary-button"
                type="submit"
                disabled={savingRule}
              >
                {savingRule ? "Salvando…" : "Adicionar permissão"}
              </button>
            </form>

            <div className="profile-helpers-rules-block">
              <div className="profile-helpers-rules-heading">
                <h3>Regras ativas</h3>
                <span className="profile-helpers-rules-count">
                  {selectedHelper.rules.length}{" "}
                  {selectedHelper.rules.length === 1 ? "regra" : "regras"}
                </span>
              </div>

              {selectedHelper.rules.length === 0 ? (
                <p className="profile-empty-members profile-helpers-empty-rules">
                  Nenhuma regra de permissão atribuída a este ajudante.
                </p>
              ) : (
                <ul className="profile-helpers-rules-list">
                  {selectedHelper.rules.map((rule) => {
                    const scope = resolveRuleScope(rule, targetScopes);
                    const permKeys = permissionsObjToKeys(rule.permissions);
                    const isRemovingThisRule = removingRuleId === rule.id;

                    return (
                      <li key={rule.id} className="profile-helper-rule-card">
                        <div className="profile-helper-rule-header">
                          <span
                            className={`profile-scope-badge ${scope.isGlobal ? "profile-scope-badge--global" : "profile-scope-badge--client"}`}
                          >
                            {scope.label}
                          </span>
                          <button
                            type="button"
                            className="profile-remove-button profile-helper-rule-remove"
                            disabled={isRemovingThisRule || savingRule}
                            onClick={() =>
                              void handleRemoveRule(selectedHelper.id, rule.id)
                            }
                          >
                            {isRemovingThisRule ? "Removendo…" : "Remover"}
                          </button>
                        </div>
                        <div className="profile-rule-tags">
                          {permKeys.map((permKey) => (
                            <span key={permKey} className="profile-rule-tag">
                              {PERMISSION_LABELS[permKey]}
                            </span>
                          ))}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </>
        )}
      </section>

      {helperPendingRemoval && (
        <dialog
          ref={confirmDialogRef}
          className="profile-dialog"
          aria-labelledby="helper-remove-dialog-title"
          aria-describedby="helper-remove-dialog-description"
          onCancel={(event) => {
            event.preventDefault();
            closeRemoveDialog();
          }}
        >
          <button
            className="profile-dialog-close"
            type="button"
            aria-label="Fechar confirmação"
            disabled={removingHelperId !== null}
            onClick={closeRemoveDialog}
          >
            X
          </button>
          <h2 id="helper-remove-dialog-title" className="profile-sr-only">
            Confirmar remoção de ajudante
          </h2>
          <div className="profile-identity">
            <span className="profile-avatar">
              <span aria-hidden="true">
                {helperPendingRemoval.name.trim().charAt(0).toUpperCase() ||
                  "A"}
              </span>
            </span>
            <p>{helperPendingRemoval.name}</p>
          </div>
          <p
            id="helper-remove-dialog-description"
            className="profile-confirm-description"
          >
            Deseja realmente <span className="profile-danger-text">remover</span>{" "}
            o ajudante{" "}
            <span className="profile-accent-text">
              {helperPendingRemoval.name}
            </span>{" "}
            ({helperPendingRemoval.email})? Todas as regras de permissão
            vinculadas também serão removidas.
          </p>
          {removeDialogError && (
            <p className="profile-feedback profile-feedback--error" role="alert">
              {removeDialogError}
            </p>
          )}
          <div className="profile-helpers-dialog-actions">
            <button
              type="button"
              className="profile-primary-button profile-danger-button"
              disabled={removingHelperId !== null}
              onClick={() => void handleConfirmRemoveHelper()}
            >
              {removingHelperId ? "REMOVENDO…" : "Confirmar remoção"}
            </button>
            <button
              type="button"
              className="profile-delete-cancel"
              disabled={removingHelperId !== null}
              onClick={closeRemoveDialog}
            >
              Cancelar
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
