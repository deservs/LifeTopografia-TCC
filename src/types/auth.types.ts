export type AccountRole =
  | "PESSOA_FISICA"
  | "EMPRESA"
  | "ADMIN"
  | "AUXILIAR"
  | "MEMBRO_EMPRESA"
  | "PESSOA_JURIDICA";

export type ProfileStatus =
  | "ATIVO"
  | "INATIVO"
  | "EXCLUIDO"
  | "AFASTADO"
  | "PENDENTE";

export interface HelperPermissions {
  visualizar_cadastro_users: boolean;
  revisar_matricula_ocr: boolean;
  responder_chat: boolean;
  editar_inativar_users: boolean;
  acessar_baixar_arquivos: boolean;
  criar_editar_faq: boolean;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  role: AccountRole;
  status: ProfileStatus;
  cnpj?: string;
  avatarUrl?: string;
  helperPermissions?: HelperPermissions;
}

export interface CompanyMember {
  id: string;
  name: string;
  email: string;
  status: ProfileStatus;
  avatarUrl?: string;
}

function normalizeToken(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
}

export function normalizeAccountRole(
  rawRole: unknown,
  cnpj?: string | null,
): AccountRole {
  const token = normalizeToken(rawRole);

  if (token === "ADMIN" || token === "ADMINISTRADOR") {
    return "ADMIN";
  }
  if (token === "AUXILIAR") {
    return "AUXILIAR";
  }
  if (token === "MEMBRO_EMPRESA") {
    return "MEMBRO_EMPRESA";
  }
  if (token === "PESSOA_JURIDICA" || token === "PJ") {
    return "PESSOA_JURIDICA";
  }
  if (token === "EMPRESA") {
    return "EMPRESA";
  }
  if (cnpj && cnpj.trim().length > 0) {
    return "EMPRESA";
  }
  return "PESSOA_FISICA";
}

export function normalizeProfileStatus(rawStatus: unknown): ProfileStatus {
  const token = normalizeToken(rawStatus);
  if (token === "INATIVO") return "INATIVO";
  if (token === "EXCLUIDO") return "EXCLUIDO";
  if (token === "AFASTADO") return "AFASTADO";
  if (token === "PENDENTE") return "PENDENTE";
  return "ATIVO";
}

export function isCompanyRole(role?: AccountRole | string | null): boolean {
  if (!role) return false;
  const normalized = normalizeAccountRole(role);
  return normalized === "EMPRESA" || normalized === "PESSOA_JURIDICA";
}

export function formatRoleLabel(role: AccountRole | string): string {
  switch (normalizeAccountRole(role)) {
    case "ADMIN":
      return "Administrador";
    case "EMPRESA":
    case "PESSOA_JURIDICA":
      return "Empresa";
    case "AUXILIAR":
      return "Auxiliar";
    case "MEMBRO_EMPRESA":
      return "Membro da Empresa";
    default:
      return "Pessoa Física";
  }
}
