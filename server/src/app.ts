import fastifyCors from "@fastify/cors";
import fastifyMultipart from "@fastify/multipart";
import { fastify } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";

import { z } from "zod";

import {
  isAdminUser,
  listAdminCompanyMembers,
  listAdminUsers,
} from "./modules/admin/listUsers.js";
import {
  canManageFaq,
  deleteHelperRule,
  getOwnHelperPermissions,
  listHelpersWithPermissions,
  removeHelper,
  upsertHelperPermissions,
} from "./modules/admin/helperPermissions.js";
import {
  createServico,
  deleteServico,
  listServicos,
  updateServico,
} from "./modules/servicos/servicos.js";
import { CheckPassword, DeleteAccount } from "./modules/auth/deleteAccount.js";
import {
  removeCompanyMember,
  updateMemberStatus,
} from "./modules/auth/manageMembers.js";
import { MemberSignUp } from "./modules/auth/memberSignup.js";
import { SearchMemberData } from "./modules/auth/searchMembers.js";
import { Login } from "./modules/auth/userSingin.js";
import { SignUp } from "./modules/auth/userSingup.js";
import {
  updateUserCredentials,
  updateUserProfile,
} from "./modules/auth/userUpdate.js";
import { supabaseAdmin } from "./Shared/database/banco.js";
import getUserFromRequest from "./Shared/middleware/getUser.js";
import getRealRole from "./Shared/middleware/realRole.js";
import { env } from "./config/env.js";

import { gerarHtmlEmail2FA } from "./modules/email/sendHashCode.js";

import { UrlFileGenerator } from "./Shared/storage/r2.js";
import { normalizeCnpj } from "./Shared/utils/cnpj.js";
import { isValidCNPJ } from "./modules/cnpj/verificarCnpj.js";

import {
  ChatDomainError,
  getConversationMessages,
  listConversations,
  sendTextMessage,
  createBudgetProposal,
  respondBudgetProposal,
  updateChatStatus,
  submitRating,
  requestChatUploadUrl,
  getChatFileDownloadUrl,
  confirmChatUpload,
} from "./modules/chat/chatService.js";
import {
  checkProposalPaymentStatus,
  processProposalPayment,
} from "./modules/pagamento/payment.js";

import {
  gerarCodigoOTP,
  verificarCodigoOTP,
  verificarCooldownOTP,
} from "./modules/auth/gerar_hash.js";
import { Resend } from "resend";
import {
  isEnterpriseUser,
  thisAdminUser,
} from "./modules/auth/getEnterpryse.js";

export const app = fastify().withTypeProvider<ZodTypeProvider>();

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

const strongPasswordSchema = z
  .string()
  .min(8, "A senha deve ter pelo menos 8 caracteres.")
  .regex(/[a-z]/, "A senha deve conter pelo menos uma letra minúscula.")
  .regex(/[A-Z]/, "A senha deve conter pelo menos uma letra maiúscula.")
  .regex(/\p{N}/u, "A senha deve conter pelo menos um número.")
  .regex(/[^\p{L}\p{N}\s]/u, "A senha deve conter pelo menos um símbolo.");

app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

async function isUserProfileInactive(userId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("perfis")
    .select("status")
    .eq("id", userId)
    .maybeSingle<{ status: string | null }>();

  if (error) {
    throw new Error(`Erro ao verificar status do perfil: ${error.message}`);
  }

  return data?.status?.trim().toUpperCase() === "INATIVO";
}

// Registra o CORS liberando acesso geral
app.register(fastifyCors, {
  origin: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
});

app.register(fastifyMultipart, {
  limits: {
    fileSize: 10 * 1024 * 1024, // Limite de 10MB por arquivo
  },
});

app.post("/api/login", async (request, reply) => {
  try {
    const parsedBody = z
      .object({
        valor: z
          .string()
          .min(1, { message: "O valor de login não pode estar vazio." }),
        type: z.enum(["cnpj", "email"]),
        password: z
          .string()
          .min(1, { message: "A senha não pode estar vazia." }),
        captchaToken: z
          .string()
          .min(1, { message: "O token do captcha não pode estar vazio." }),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    const { valor, type, password, captchaToken } = parsedBody.data;
    const logar = await Login(valor, type, password, captchaToken);
    if (!logar.ok) {
      return reply.code(401).send({
        ok: false,
        code: "INVALID_CREDENTIALS",
        message: logar.message,
      });
    }

    return reply.code(200).send({
      ok: true,
      data: {
        session: logar.session,
        user: logar.user,
      },
    });
  } catch (error) {
    console.error("Erro ao buscar usuário:", error);
    return reply.code(500).send({
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Erro interno no servidor.",
    });
  }
});

app.post("/api/signup", async (request, reply) => {
  try {
    const parsedBody = z
      .object({
        email: z.string().email({ message: "O email fornecido não é válido." }),
        password: strongPasswordSchema,
        nome: z.string().min(1, { message: "O nome não pode estar vazio." }),
        cnpj: z.string().optional(),
        captchaToken: z
          .string()
          .min(1, { message: "O token do captcha não pode estar vazio." }),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    const { email, password, nome, cnpj, captchaToken } = parsedBody.data;
    let normalizedCnpj: string | null = null;

    if (
      cnpj &&
      cnpj.trim().length > 0 &&
      cnpj !== "null" &&
      cnpj !== "undefined"
    ) {
      const cnpjCheck = await isValidCNPJ(cnpj);
      if (!cnpjCheck.valid) {
        return reply.code(400).send({
          ok: false,
          code: "INVALID_CNPJ",
          message: cnpjCheck.message,
          fieldErrors: { cnpj: [cnpjCheck.message] },
        });
      }
      normalizedCnpj = normalizeCnpj(cnpj);
    }

    const cadastrar = await SignUp(
      email,
      password,
      nome,
      normalizedCnpj,
      captchaToken,
    );
    if (!cadastrar) {
      return reply.code(400).send({
        ok: false,
        code: "SIGNUP_FAILED",
        message: "Falha ao cadastrar usuário. Verifique suas credenciais.",
      });
    }

    return reply.code(200).send({
      ok: true,
      data: { message: "Usuário cadastrado com sucesso!" },
    });
  } catch (error) {
    console.error("Erro ao cadastrar usuário:", error);
    return reply.code(500).send({
      ok: false,
      code: "INTERNAL_ERROR",
      message:
        error instanceof Error ? error.message : "Erro interno no servidor.",
    });
  }
});

app.patch(
  "/api/update-profile",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const parsedBody = z
        .object({
          name: z
            .string()
            .min(1, { message: "O nome não pode estar vazio." })
            .optional(),
          avatarUrl: z
            .string()
            .refine(
              (key) => {
                const escapedUserId = request.user.id.replace(
                  /[.*+?^${}()|[\]\\]/g,
                  "\\$&",
                );
                const pattern = new RegExp(
                  `^users/${escapedUserId}/profile-image-\\d+\\.(jpg|png|webp)$`,
                );
                return pattern.test(key);
              },
              { message: "A chave do avatar fornecida não é válida." },
            )
            .optional(),
        })
        .refine((data) => Object.keys(data).length > 0, {
          message: "Pelo menos um campo deve ser fornecido.",
        })
        .safeParse(request.body);

      if (!parsedBody.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parsedBody.error.flatten().fieldErrors,
        });
      }

      if (await isUserProfileInactive(request.user.id)) {
        return reply.code(403).send({
          ok: false,
          code: "ACCOUNT_INACTIVE",
          message: "Sua conta está temporariamente inativa.",
        });
      }

      const updateResponse = await updateUserProfile(
        request.user,
        parsedBody.data,
      );
      if (!updateResponse.ok) {
        return reply.code(400).send({
          ok: false,
          code: updateResponse.code ?? "PROFILE_UPDATE_FAILED",
          message: updateResponse.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: { message: updateResponse.message },
      });
    } catch (error) {
      request.log.error(error, "Erro ao atualizar perfil do usuário:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.put(
  "/api/updateAvatar",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parseResult = z
      .object({
        avatarType: z.enum(["image/jpeg", "image/png", "image/webp"], {
          message:
            "Tipo de arquivo inválido. Apenas JPEG, PNG e webp são permitidos.",
        }),
        avatarSize: z
          .number()
          .positive("O tamanho do arquivo deve ser maior que zero.")
          .max(5 * 1024 * 1024, {
            message: "O arquivo enviado excede o tamanho máximo de 5MB.",
          }),
      })
      .safeParse(request.body);

    if (!parseResult.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parseResult.error.flatten().fieldErrors,
      });
    }

    const userId = request.user.id;
    const { avatarType, avatarSize } = parseResult.data;

    try {
      if (await isUserProfileInactive(userId)) {
        return reply.code(403).send({
          ok: false,
          code: "ACCOUNT_INACTIVE",
          message: "Sua conta está temporariamente inativa.",
        });
      }

      const newUrl = await UrlFileGenerator(
        userId,
        avatarType,
        avatarSize,
        "profile",
      );
      if (!newUrl.ok) {
        return reply.code(400).send({
          ok: false,
          code: "AVATAR_URL_FAILED",
          message: newUrl.error,
        });
      }
      return reply.code(200).send({
        ok: true,
        data: {
          uploadUrl: newUrl.uploadUrl,
          key: newUrl.key,
        },
      });
    } catch (error) {
      request.log.error(error, "Erro ao gerar URL do avatar:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro ao gerar URL do avatar",
      });
    }
  },
);

app.post(
  "/api/save-member",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parseResult = z
      .object({
        email: z.string().email({ message: "O email fornecido não é válido." }),
        name: z.string().min(1, { message: "O nome não pode estar vazio." }),
      })
      .safeParse(request.body);

    if (!parseResult.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parseResult.error.flatten().fieldErrors,
      });
    }

    const { email, name } = parseResult.data;
    const company_id = request.user.id;

    try {
      const { data: requesterProfile, error: requesterProfileError } =
        await supabaseAdmin
          .from("perfis")
          .select("tipo_perfil, status")
          .eq("id", company_id)
          .maybeSingle<{ tipo_perfil: string | null; status: string | null }>();

      if (requesterProfileError) {
        request.log.error(
          requesterProfileError,
          "Erro ao validar perfil da empresa em /api/save-member:",
        );
        return reply.code(500).send({
          ok: false,
          code: "INTERNAL_ERROR",
          message: "Erro ao verificar permissões do usuário.",
        });
      }

      if (
        !requesterProfile ||
        requesterProfile.tipo_perfil !== "EMPRESA" ||
        requesterProfile.status !== "ATIVO"
      ) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message:
            "Apenas contas do tipo EMPRESA com status ATIVO podem cadastrar membros.",
        });
      }

      const result = await MemberSignUp(email, name, company_id);
      if (!result.ok) {
        return reply.code(400).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao cadastrar membro:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/get-members",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const userId = request.user.id;
    if (!userId) {
      return reply.code(401).send({
        ok: false,
        code: "UNAUTHENTICATED",
        message: "Usuário não autenticado.",
      });
    }

    try {
      const members = await SearchMemberData(userId);
      if (!members.ok) {
        return reply.code(500).send({
          ok: false,
          code: members.code,
          message: members.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: members.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao buscar membros:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.patch(
  "/api/members/:id/status",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID do membro inválido." }),
      })
      .safeParse(request.params);

    const parsedBody = z
      .object({
        status: z.enum(["ATIVO", "AFASTADO"]),
        password: z.string().min(1, { message: "A senha é obrigatória." }),
      })
      .safeParse(request.body);

    if (!parsedParams.success || !parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: {
          ...(parsedParams.success
            ? {}
            : parsedParams.error.flatten().fieldErrors),
          ...(parsedBody.success ? {} : parsedBody.error.flatten().fieldErrors),
        },
      });
    }

    const empresa = await isEnterpriseUser(request.user.id);

    if (!empresa) {
      return reply.code(403).send({
        ok: false,
        code: "FORBIDDEN",
        message:
          "Apenas usuários do tipo EMPRESA podem atualizar o status de membros.",
      });
    }

    const admin = await thisAdminUser(parsedParams.data.id);

    if (!admin.ok) {
      return reply.code(admin.code).send({
        ok: false,
        title: admin.title,
        message: admin.message,
      });
    }

    const userEmail = request.user.email;
    if (!userEmail) {
      return reply.code(400).send({
        ok: false,
        code: "EMAIL_NOT_FOUND",
        message: "Email do usuário não encontrado.",
      });
    }
    try {
      const passwordStatus = await CheckPassword(
        request.user.id,
        parsedBody.data.password,
      );
      if (passwordStatus === "invalid_password") {
        return reply.code(401).send({
          ok: false,
          code: "INVALID_PASSWORD",
          message: "Senha incorreta.",
        });
      }
      if (passwordStatus === "error") {
        return reply.code(500).send({
          ok: false,
          code: "PASSWORD_CHECK_FAILED",
          message: "Não foi possível validar a senha atual.",
        });
      }

      const result = await updateMemberStatus(
        request.user.id,
        parsedParams.data.id,
        parsedBody.data.status,
      );

      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao atualizar status do membro:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.delete(
  "/api/members/:id",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID do membro inválido." }),
      })
      .safeParse(request.params);

    const parsedBody = z
      .object({
        password: z.string().min(1, { message: "A senha é obrigatória." }),
      })
      .safeParse(request.body);

    if (!parsedParams.success || !parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: {
          ...(parsedParams.success
            ? {}
            : parsedParams.error.flatten().fieldErrors),
          ...(parsedBody.success ? {} : parsedBody.error.flatten().fieldErrors),
        },
      });
    }

    const userEmail = request.user.email;
    if (!userEmail) {
      return reply.code(400).send({
        ok: false,
        code: "EMAIL_NOT_FOUND",
        message: "Email do usuário não encontrado.",
      });
    }

    try {
      const passwordStatus = await CheckPassword(
        request.user.id,
        parsedBody.data.password,
      );
      if (passwordStatus === "invalid_password") {
        return reply.code(401).send({
          ok: false,
          code: "INVALID_PASSWORD",
          message: "Senha incorreta.",
        });
      }
      if (passwordStatus === "error") {
        return reply.code(500).send({
          ok: false,
          code: "PASSWORD_CHECK_FAILED",
          message: "Não foi possível validar a senha atual.",
        });
      }

      const result = await removeCompanyMember(
        request.user.id,
        parsedParams.data.id,
      );
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao remover membro:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.delete(
  "/api/delete-account",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedBody = z
      .object({
        password: z
          .string()
          .min(1, { message: "A senha não pode estar vazia." }),
        memberId: z
          .string()
          .min(1, { message: "O ID do membro não pode estar vazio." }),
        code: z
          .string()
          .min(1, { message: "O código de confirmação não pode estar vazio." }),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    if (
      parsedBody.data.memberId &&
      parsedBody.data.memberId !== request.user.id
    ) {
      return reply.code(403).send({
        ok: false,
        code: "FORBIDDEN",
        message: "Você não tem permissão para excluir esta conta.",
      });
    }

    const userId = request.user.id;
    const userEmail = request.user.email;
    const jwt = request.headers.authorization?.split(" ")[1] || "";

    if (!userEmail) {
      return reply.code(400).send({
        ok: false,
        code: "EMAIL_NOT_FOUND",
        message: "Email do usuário não encontrado.",
      });
    }

    try {
      const passwordStatus = await CheckPassword(
        userId,
        parsedBody.data.password,
      );
      if (passwordStatus === "invalid_password") {
        return reply.code(401).send({
          ok: false,
          code: "INVALID_PASSWORD",
          message: "Senha incorreta.",
        });
      }

      if (passwordStatus === "error") {
        return reply.code(500).send({
          ok: false,
          code: "PASSWORD_CHECK_FAILED",
          message: "Não foi possível validar a senha atual.",
        });
      }

      const isCodeValid = await verificarCodigoOTP(
        request.user.id,
        parsedBody.data.code,
      );

      if (!isCodeValid) {
        return reply.code(400).send({
          ok: false,
          code: "INVALID_CODE",
          message: "Código de confirmação inválido.",
        });
      }

      const deleteResponse = await DeleteAccount(userId, jwt);
      if (deleteResponse === "forbidden") {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Você não tem permissão para excluir esta conta.",
        });
      }
      if (deleteResponse === "blocked") {
        return reply.code(403).send({
          ok: false,
          code: "BLOCKED",
          message: "Conta bloqueada.",
        });
      }
      if (deleteResponse === "deleted") {
        return reply.code(200).send({
          ok: true,
          data: {
            status: "deleted",
            message: "Conta excluída com sucesso.",
          },
        });
      }

      request.log.error({ deleteResponse }, "Erro interno em DeleteAccount");
      return reply.code(500).send({
        ok: false,
        code: "DELETE_ACCOUNT_FAILED",
        message: "Erro inesperado ao excluir a conta.",
      });
    } catch (error) {
      request.log.error(error, "Erro ao excluir conta:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/admin/users",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Apenas administradores podem acessar esta listagem.",
        });
      }

      const parsedQuery = z
        .object({
          page: z.coerce.number().int().min(1).default(1),
          limit: z.coerce.number().int().min(1).max(100).default(10),
          search: z.string().trim().max(120).optional(),
          type: z.enum(["PESSOA_FISICA", "EMPRESA"]).optional(),
        })
        .safeParse(request.query);

      if (!parsedQuery.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Parâmetros de consulta inválidos.",
          fieldErrors: parsedQuery.error.flatten().fieldErrors,
        });
      }

      const result = await listAdminUsers(parsedQuery.data);
      if (!result.ok) {
        return reply.code(500).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send(result);
    } catch (error) {
      request.log.error(error, "Erro ao consultar usuários admin:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/admin/users/:companyId/members",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message:
            "Apenas administradores podem consultar membros de empresas.",
        });
      }

      const parsedParams = z
        .object({
          companyId: z.string().uuid({ message: "ID da empresa inválido." }),
        })
        .safeParse(request.params);

      if (!parsedParams.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Parâmetro inválido.",
          fieldErrors: parsedParams.error.flatten().fieldErrors,
        });
      }

      const result = await listAdminCompanyMembers(parsedParams.data.companyId);
      if (!result.ok) {
        return reply.code(500).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send(result);
    } catch (error) {
      request.log.error(error, "Erro ao consultar membros da empresa (admin):");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/send-hash-code",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const email = request.user?.email;
    if (!email) {
      return reply.code(400).send({
        ok: false,
        code: "EMAIL_NOT_FOUND",
        message: "Email do usuário não encontrado.",
      });
    }
    if (!resend) {
      return reply.code(500).send({
        ok: false,
        code: "EMAIL_SERVICE_UNAVAILABLE",
        message: "Serviço de envio de e-mail indisponível.",
      });
    }
    try {
      const cooldown = await verificarCooldownOTP(request.user.id, 60);
      if (!cooldown.allowed) {
        reply.header("Retry-After", String(cooldown.retryAfterSeconds));
        return reply.code(429).send({
          ok: false,
          code: "OTP_COOLDOWN",
          message: `Aguarde ${cooldown.retryAfterSeconds}s antes de solicitar um novo código.`,
        });
      }

      const hash = await gerarCodigoOTP(request.user.id);
      const nome = request.user.user_metadata?.nome_ou_razao || "Usuário";
      const htmlContent = gerarHtmlEmail2FA(nome, hash);
      const { error } = await resend.emails.send({
        from: "LifeTopografia <contato@lifetopografia.app>",
        to: [email],
        subject: "Código de Acesso - LifeTopografia",
        html: htmlContent,
      });
      if (error) {
        return reply.code(500).send({
          ok: false,
          code: "EMAIL_SEND_FAILED",
          message: "Erro ao enviar email.",
        });
      }
      return reply.code(200).send({
        ok: true,
        data: { message: "Código de verificação enviado com sucesso." },
      });
    } catch (error) {
      request.log.error(error, "Erro ao enviar email:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.patch(
  "/api/secure-update",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedBody = z
      .object({
        code: z
          .string()
          .trim()
          .regex(/^\d{6}$/, "O código deve conter 6 dígitos."),
        novoEmail: z.string().trim().email("E-mail inválido.").optional(),
        novaSenha: strongPasswordSchema.optional(),
      })
      .refine((d) => Boolean(d.novoEmail || d.novaSenha), {
        message: "Informe o novo e-mail ou a nova senha.",
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    try {
      const { code, novoEmail, novaSenha } = parsedBody.data;
      const userId = request.user.id;
      const isValid = await verificarCodigoOTP(userId, code);
      if (!isValid) {
        return reply.code(401).send({
          ok: false,
          code: "INVALID_CODE",
          message: "Código de verificação inválido ou expirado.",
        });
      }

      const updateResult = await updateUserCredentials(request.user, {
        novoEmail,
        novaSenha,
      });
      if (!updateResult.ok) {
        return reply.code(updateResult.httpStatus).send({
          ok: false,
          code: updateResult.code,
          message: updateResult.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: { message: "Credenciais atualizadas com sucesso." },
      });
    } catch (error) {
      request.log.error(error, "Erro ao atualizar credenciais com OTP:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/auth/activate-profile",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const { data, error } = await supabaseAdmin
        .from("perfis")
        .update({ status: "ATIVO" })
        .eq("id", request.user.id)
        .eq("status", "PENDENTE")
        .select("id, status")
        .maybeSingle();

      if (error) {
        request.log.error(error, "Erro ao ativar perfil pendente:");
        return reply.code(500).send({
          ok: false,
          code: "PROFILE_ACTIVATE_FAILED",
          message: "Não foi possível ativar o perfil.",
        });
      }

      return reply.code(200).send({
        ok: true,
        data: {
          id: request.user.id,
          activated: Boolean(data),
          status: data?.status ?? "ATIVO",
        },
      });
    } catch (error) {
      request.log.error(error, "Erro ao ativar perfil pendente:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);
app.post(
  "/api/chat/conversas/:id/mensagens",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedBody = z
      .object({
        texto: z
          .string()
          .trim()
          .min(1, { message: "O texto da mensagem não pode estar vazio." })
          .max(4000, {
            message: "O texto da mensagem não pode exceder 4000 caracteres.",
          }),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    const userId = request.user.id;
    try {
      const role = await getRealRole(userId);
      const savedMessage = await sendTextMessage(
        userId,
        role,
        parsedParams.data.id,
        parsedBody.data.texto,
      );
      return reply.code(201).send({
        ok: true,
        data: savedMessage,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao enviar mensagem de texto:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/chat/conversas/:id/mensagens",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    const userId = request.user.id;

    try {
      const conversaId = parsedParams.data.id;
      const role = await getRealRole(userId);
      const conversationResult = await getConversationMessages(
        userId,
        role,
        conversaId,
      );
      return reply.code(200).send({
        ok: true,
        data: conversationResult,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao buscar mensagens da conversa");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/chat/conversas",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const result = await listConversations(userId, role);
      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao listar conversas do usuário");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/chat/conversas/:id/propostas",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedBody = z
      .object({
        serviceTitle: z
          .string()
          .trim()
          .min(3, { message: "O título do serviço não pode estar vazio." })
          .max(160, {
            message: "O título do serviço não pode exceder 160 caracteres.",
          }),
        amountCents: z
          .number()
          .int()
          .positive({ message: "O valor do serviço deve ser positivo." }),
        description: z
          .string()
          .trim()
          .max(2000, {
            message: "A descrição do serviço não pode exceder 2000 caracteres.",
          })
          .optional(),
      })
      .safeParse(request.body);

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const conversaId = parsedParams.data.id;

      const result = await createBudgetProposal(
        userId,
        role,
        conversaId,
        parsedBody.data,
      );

      return reply.code(201).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao criar proposta de orçamento");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.patch(
  "/api/chat/mensagens/:id/proposta",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da mensagem inválido." }),
      })
      .safeParse(request.params);

    const parsedBody = z
      .object({
        action: z.enum(["ACEITA", "REJEITADA"], {
          message: "Status inválido. Deve ser 'ACEITA' ou 'REJEITADA'.",
        }),
      })
      .safeParse(request.body);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }

    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const mensagemId = parsedParams.data.id;
      const action = parsedBody.data.action;

      const result = await respondBudgetProposal(
        userId,
        role,
        mensagemId,
        action,
      );

      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error(
        { err: error },
        "Erro ao atualizar proposta de orçamento",
      );
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/chat/propostas/:mensagemId/pagamento",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        mensagemId: z.string().uuid({ message: "ID da proposta inválido." }),
      })
      .safeParse(request.params);

    const parsedBody = z
      .object({
        valorPedido: z.number().positive().optional(),
        paymentType: z.string().optional(),
        selectedPaymentMethod: z.string().optional(),
        formData: z.record(z.string(), z.unknown()).default({}),
      })
      .safeParse(request.body);

    if (!parsedParams.success || !parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados de pagamento inválidos.",
        fieldErrors: {
          ...(parsedParams.success
            ? {}
            : parsedParams.error.flatten().fieldErrors),
          ...(parsedBody.success ? {} : parsedBody.error.flatten().fieldErrors),
        },
      });
    }

    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const result = await processProposalPayment({
        userId,
        userEmail: request.user.email,
        role,
        mensagemId: parsedParams.data.mensagemId,
        valorPedido: parsedBody.data.valorPedido,
        paymentType: parsedBody.data.paymentType,
        selectedPaymentMethod: parsedBody.data.selectedPaymentMethod,
        formData: parsedBody.data.formData,
      });

      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error(
        { err: error },
        "Erro ao processar pagamento da proposta",
      );
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/chat/propostas/:mensagemId/pagamento/:paymentId/status",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        mensagemId: z.string().uuid({ message: "ID da proposta inválido." }),
        paymentId: z
          .string()
          .trim()
          .min(1, { message: "ID do pagamento inválido." }),
      })
      .safeParse(request.params);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Parâmetros inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const result = await checkProposalPaymentStatus({
        userId,
        role,
        mensagemId: parsedParams.data.mensagemId,
        paymentId: parsedParams.data.paymentId,
      });

      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error(
        { err: error },
        "Erro ao consultar status do pagamento",
      );
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.patch(
  "/api/chat/conversas/:id/status",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);
    const parsedBody = z
      .object({
        status: z.enum(["FECHADO", "COMPLETO"], {
          message: "Status inválido. Deve ser 'FECHADO' ou 'COMPLETO'.",
        }),
      })
      .safeParse(request.body);
    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }
    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }
    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const conversaId = parsedParams.data.id;
      const status = parsedBody.data.status;
      const result = await updateChatStatus(userId, role, conversaId, status);
      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao atualizar status da conversa");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/chat/conversas/:id/avaliacao",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);
    const parsedBody = z
      .object({
        nota: z.number().int().min(1).max(5, {
          message: "A nota deve ser um número inteiro entre 1 e 5.",
        }),
        comentario: z
          .string()
          .max(1000, {
            message: "O comentário não pode exceder 1000 caracteres.",
          })
          .optional(),
      })
      .safeParse(request.body);
    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }
    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }
    try {
      const userId = request.user.id;
      const role = await getRealRole(userId);
      const conversaId = parsedParams.data.id;
      const result = await submitRating(
        userId,
        role,
        conversaId,
        parsedBody.data.nota,
        parsedBody.data.comentario,
      );
      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao enviar avaliação da conversa");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/chat/conversas/:id/arquivos/presign",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);
    const parsedBody = z
      .object({
        tipo_arquivo: z.enum(
          ["application/pdf", "application/dxf", "image/vnd.dxf"],
          {
            message:
              "Tipo de arquivo inválido. Apenas PDF e DXF são permitidos.",
          },
        ),
        tamanho_bytes: z
          .number()
          .int()
          .positive({ message: "O tamanho do arquivo deve ser positivo." }),
        nome_arquivo: z
          .string()
          .trim()
          .min(1, { message: "O nome do arquivo não pode estar vazio." })
          .max(180, {
            message: "O nome do arquivo não pode exceder 180 caracteres.",
          }),
      })
      .safeParse(request.body);
    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }
    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }
    try {
      const response = await getRealRole(request.user.id);
      const userRole = response;
      const userId = request.user.id;
      const conversaId = parsedParams.data.id;
      const result = await requestChatUploadUrl(
        userId,
        userRole,
        conversaId,
        parsedBody.data,
      );
      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao gerar URL pré-assinada");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/chat/arquivos/:id/download",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID do arquivo inválido." }),
      })
      .safeParse(request.params);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    try {
      const userId = request.user.id;
      const fileId = parsedParams.data.id;
      const role = await getRealRole(userId);
      const result = await getChatFileDownloadUrl(userId, role, fileId);
      return reply.code(200).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao gerar URL de download");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/chat/conversas/:id/arquivos",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    const parsedParams = z
      .object({
        id: z.string().uuid({ message: "ID da conversa inválido." }),
      })
      .safeParse(request.params);

    const parsedBody = z
      .object({
        categoria_arquivo: z.enum(
          ["MAPA", "COORDENADAS", "PROJETO", "COMPROVANTE", "OUTRO"],
          {
            message:
              "Tipo de arquivo inválido. Apenas PDF e DXF são permitidos.",
          },
        ),
        nome_arquivo: z
          .string()
          .trim()
          .min(1, { message: "O nome do arquivo não pode estar vazio." })
          .max(180, {
            message: "O nome do arquivo não pode exceder 180 caracteres.",
          }),
        objectKey: z
          .string()
          .trim()
          .min(10, {
            message: "A chave do objeto deve ter pelo menos 10 caracteres.",
          })
          .max(300, {
            message: "A chave do objeto não pode exceder 300 caracteres.",
          }),
      })
      .safeParse(request.body);

    if (!parsedParams.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedParams.error.flatten().fieldErrors,
      });
    }

    if (!parsedBody.success) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_ERROR",
        message: "Dados inválidos.",
        fieldErrors: parsedBody.error.flatten().fieldErrors,
      });
    }
    try {
      const userId = request.user.id;
      const conversaId = parsedParams.data.id;
      const role = await getRealRole(userId);
      const result = await confirmChatUpload(
        userId,
        role,
        conversaId,
        parsedBody.data,
      );
      return reply.code(201).send({
        ok: true,
        data: result,
      });
    } catch (error) {
      if (error instanceof ChatDomainError) {
        return reply.code(error.statusCode).send({
          ok: false,
          code: error.code,
          message: error.message,
        });
      }
      request.log.error({ err: error }, "Erro ao confirmar upload de arquivo");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

const helperPermissionsBodySchema = z.object({
  visualizar_cadastro_users: z.boolean().default(false),
  revisar_matricula_ocr: z.boolean().default(false),
  responder_chat: z.boolean().default(false),
  editar_inativar_users: z.boolean().default(false),
  acessar_baixar_arquivos: z.boolean().default(false),
  criar_editar_faq: z.boolean().default(false),
});

const servicoImageUrlSchema = z
  .string()
  .trim()
  .max(1000, { message: "A URL da imagem é muito longa." })
  .refine(
    (val) => {
      if (val.length === 0) return true;
      if (/^users\/[^/]+\/service-image-\d+\.(jpg|png|webp)$/.test(val))
        return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "Informe uma URL de imagem válida ou envie um arquivo." },
  );

app.get(
  "/api/helper-permissions/me",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const result = await getOwnHelperPermissions(request.user.id);
      if (!result.ok) {
        return reply.code(500).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao consultar permissões do auxiliar:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get(
  "/api/admin/helpers/permissions",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message:
            "Apenas administradores podem consultar permissões de ajudantes.",
        });
      }

      const result = await listHelpersWithPermissions();
      if (!result.ok) {
        return reply.code(500).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao listar permissões dos ajudantes:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/admin/helpers/:auxiliarId/rules",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message:
            "Apenas administradores podem alterar permissões de ajudantes.",
        });
      }

      const parsedParams = z
        .object({
          auxiliarId: z.string().uuid({ message: "ID do ajudante inválido." }),
        })
        .safeParse(request.params);

      const parsedBody = z
        .object({
          targetUserId: z
            .string()
            .uuid({ message: "ID do usuário alvo inválido." })
            .nullable()
            .optional()
            .default(null),
          permissions: helperPermissionsBodySchema.refine(
            (perms) => Object.values(perms).some(Boolean),
            { message: "Selecione ao menos uma permissão." },
          ),
        })
        .safeParse(request.body);

      if (!parsedParams.success || !parsedBody.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: {
            ...(parsedParams.success
              ? {}
              : parsedParams.error.flatten().fieldErrors),
            ...(parsedBody.success
              ? {}
              : parsedBody.error.flatten().fieldErrors),
          },
        });
      }

      const result = await upsertHelperPermissions(
        parsedParams.data.auxiliarId,
        parsedBody.data.permissions,
        parsedBody.data.targetUserId ?? null,
      );

      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao salvar permissões do ajudante:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.get("/api/servicos", async (request, reply) => {
  try {
    const result = await listServicos();
    if (!result.ok) {
      return reply.code(500).send({
        ok: false,
        code: result.code,
        message: result.message,
      });
    }

    return reply.code(200).send({
      ok: true,
      data: result.data,
    });
  } catch (error) {
    request.log.error(error, "Erro ao consultar itens de FAQ/serviços:");
    return reply.code(500).send({
      ok: false,
      code: "INTERNAL_ERROR",
      message: "Erro interno no servidor.",
    });
  }
});

app.put(
  "/api/servicos/upload-image",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const allowed = await canManageFaq(request.user.id);
      if (!allowed) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Você não tem permissão para gerenciar itens de FAQ.",
        });
      }

      const parseResult = z
        .object({
          imageType: z.enum(["image/jpeg", "image/png", "image/webp"], {
            message:
              "Tipo de arquivo inválido. Apenas JPEG, PNG e WEBP são permitidos.",
          }),
          imageSize: z
            .number()
            .positive("O tamanho do arquivo deve ser maior que zero.")
            .max(5 * 1024 * 1024, {
              message: "O arquivo enviado excede o tamanho máximo de 5MB.",
            }),
        })
        .safeParse(request.body);

      if (!parseResult.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parseResult.error.flatten().fieldErrors,
        });
      }

      const newUrl = await UrlFileGenerator(
        request.user.id,
        parseResult.data.imageType,
        parseResult.data.imageSize,
        "service",
      );

      if (!newUrl.ok) {
        return reply.code(400).send({
          ok: false,
          code: "FAQ_IMAGE_URL_FAILED",
          message: newUrl.error,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: {
          uploadUrl: newUrl.uploadUrl,
          key: newUrl.key,
        },
      });
    } catch (error) {
      request.log.error(error, "Erro ao gerar URL de imagem do FAQ:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.post(
  "/api/servicos",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const allowed = await canManageFaq(request.user.id);
      if (!allowed) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Você não tem permissão para criar itens de FAQ.",
        });
      }

      const parsedBody = z
        .object({
          categoria: z
            .string()
            .trim()
            .min(1, { message: "A categoria é obrigatória." })
            .max(100, {
              message: "A categoria não pode exceder 100 caracteres.",
            }),
          titulo: z
            .string()
            .trim()
            .min(1, { message: "O título é obrigatório." })
            .max(250, {
              message: "O título não pode exceder 250 caracteres.",
            }),
          descricao_curta: z
            .string()
            .trim()
            .min(1, { message: "A descrição curta é obrigatória." })
            .max(500, {
              message: "A descrição curta não pode exceder 500 caracteres.",
            }),
          descricao_longa: z
            .string()
            .trim()
            .max(5000, {
              message: "A descrição longa não pode exceder 5000 caracteres.",
            })
            .optional()
            .default(""),
          imagem_url: servicoImageUrlSchema.nullable().optional(),
        })
        .safeParse(request.body);

      if (!parsedBody.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parsedBody.error.flatten().fieldErrors,
        });
      }

      const result = await createServico(parsedBody.data);
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(201).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao criar item de FAQ/serviço:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.patch(
  "/api/servicos/:id",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const allowed = await canManageFaq(request.user.id);
      if (!allowed) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Você não tem permissão para editar itens de FAQ.",
        });
      }

      const parsedParams = z
        .object({
          id: z.coerce
            .number()
            .int()
            .positive({ message: "ID do item inválido." }),
        })
        .safeParse(request.params);

      const parsedBody = z
        .object({
          categoria: z
            .string()
            .trim()
            .min(1, { message: "A categoria não pode estar vazia." })
            .max(100)
            .optional(),
          titulo: z
            .string()
            .trim()
            .min(1, { message: "O título não pode estar vazio." })
            .max(250)
            .optional(),
          descricao_curta: z
            .string()
            .trim()
            .min(1, { message: "A descrição curta não pode estar vazia." })
            .max(500)
            .optional(),
          descricao_longa: z.string().trim().max(5000).optional(),
          imagem_url: servicoImageUrlSchema.nullable().optional(),
        })
        .refine((data) => Object.keys(data).length > 0, {
          message: "Pelo menos um campo deve ser fornecido.",
        })
        .safeParse(request.body);

      if (!parsedParams.success || !parsedBody.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: {
            ...(parsedParams.success
              ? {}
              : parsedParams.error.flatten().fieldErrors),
            ...(parsedBody.success
              ? {}
              : parsedBody.error.flatten().fieldErrors),
          },
        });
      }
      const result = await updateServico(parsedParams.data.id, parsedBody.data);
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao atualizar item de FAQ/serviço:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.delete(
  "/api/servicos/:id",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const allowed = await canManageFaq(request.user.id);
      if (!allowed) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Você não tem permissão para excluir itens de FAQ.",
        });
      }

      const parsedParams = z
        .object({
          id: z.coerce
            .number()
            .int()
            .positive({ message: "ID do item inválido." }),
        })
        .safeParse(request.params);

      if (!parsedParams.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Parâmetro inválido.",
          fieldErrors: parsedParams.error.flatten().fieldErrors,
        });
      }

      const result = await deleteServico(parsedParams.data.id);
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao excluir item de FAQ/serviço:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);
app.delete(
  "/api/admin/helpers/:auxiliarId/rules/:ruleId",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message:
            "Apenas administradores podem alterar permissões de ajudantes.",
        });
      }
      const parsedParams = z
        .object({
          auxiliarId: z.string().uuid({ message: "ID do ajudante inválido." }),
          ruleId: z.string().uuid({ message: "ID da regra inválido." }),
        })
        .safeParse(request.params);

      if (!parsedParams.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parsedParams.error.flatten().fieldErrors,
        });
      }

      const result = await deleteHelperRule(
        parsedParams.data.auxiliarId,
        parsedParams.data.ruleId,
      );
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(
        error,
        "Erro ao excluir regra de permissão de ajudante:",
      );
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);

app.delete(
  "/api/admin/helpers/:auxiliarId",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Apenas administradores podem remover ajudantes.",
        });
      }

      const parsedParams = z
        .object({
          auxiliarId: z.string().uuid({ message: "ID do ajudante inválido." }),
        })
        .safeParse(request.params);

      if (!parsedParams.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parsedParams.error.flatten().fieldErrors,
        });
      }

      const result = await removeHelper(parsedParams.data.auxiliarId);
      if (!result.ok) {
        return reply.code(result.httpStatus).send({
          ok: false,
          code: result.code,
          message: result.message,
        });
      }

      return reply.code(200).send({
        ok: true,
        data: result.data,
      });
    } catch (error) {
      request.log.error(error, "Erro ao remover ajudante:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);
app.post(
  "/api/admin/helpers",
  { preHandler: [getUserFromRequest] },
  async (request, reply) => {
    try {
      const admin = await isAdminUser(request.user.id);
      if (!admin) {
        return reply.code(403).send({
          ok: false,
          code: "FORBIDDEN",
          message: "Apenas administradores podem criar novos ajudantes.",
        });
      }

      const parsedBody = z
        .object({
          email: z.string().email({ message: "Email inválido." }),
          name: z.string().trim().min(1, { message: "O nome é obrigatório." }),
        })
        .safeParse(request.body);

      if (!parsedBody.success) {
        return reply.code(400).send({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "Dados inválidos.",
          fieldErrors: parsedBody.error.flatten().fieldErrors,
        });
      }
      const redirectUrl = `${env.FRONTEND_URL.replace(/\/$/, "")}/definir-senha`;
      const { data: inviteUser, error: inviteError } =
        await supabaseAdmin.auth.admin.inviteUserByEmail(
          parsedBody.data.email,
          {
            redirectTo: redirectUrl,
            data: { nome_ou_razao: parsedBody.data.name },
          },
        );
      if (inviteError || !inviteUser?.user) {
        request.log.error(inviteError, "Erro ao criar novo ajudante:");
        return reply.code(500).send({
          ok: false,
          code: "INTERNAL_ERROR",
          message: "Erro interno no servidor.",
        });
      }
      const { error: updateError } = await supabaseAdmin
        .from("perfis")
        .update({
          tipo_perfil: "AUXILIAR",
          status: "PENDENTE",
          nome_ou_razao: parsedBody.data.name,
        })
        .eq("id", inviteUser.user.id);
      if (updateError) {
        await supabaseAdmin.auth.admin.deleteUser(inviteUser.user.id);
        request.log.error(
          updateError,
          "Erro ao atualizar tipo de perfil do ajudante:",
        );
        return reply.code(500).send({
          ok: false,
          code: "INTERNAL_ERROR",
          message: "Erro interno no servidor.",
        });
      }
      const { data: userData, error: userError } = await supabaseAdmin
        .from("funcionario_autorizado")
        .insert({ id: inviteUser.user.id, created_by: request.user.id })
        .select("id")
        .single();
      if (userError || !userData) {
        await supabaseAdmin.auth.admin.deleteUser(inviteUser.user.id);
        request.log.error(userError, "Erro ao criar novo ajudante:");
        return reply.code(500).send({
          ok: false,
          code: "INTERNAL_ERROR",
          message: "Erro interno no servidor.",
        });
      }
      return reply.code(201).send({
        ok: true,
        data: {
          id: inviteUser.user.id,
          name: parsedBody.data.name,
          email: inviteUser.user.email ?? parsedBody.data.email,
          status: "PENDENTE",
          rules: [],
        },
      });
    } catch (error) {
      request.log.error(error, "Erro ao criar novo ajudante:");
      return reply.code(500).send({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "Erro interno no servidor.",
      });
    }
  },
);
