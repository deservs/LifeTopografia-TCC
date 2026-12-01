import crypto from "node:crypto";
import { env } from "../../config/env.js";
import {
  ChatDomainError,
  getProposalForPayment,
  markProposalAsPaid,
  type MensagemRow,
} from "../chat/chatService.js";

export type ProcessProposalPaymentResult =
  | {
      status: "approved";
      paymentId: string;
      paymentMethodLabel: string;
      approvedAt: string;
      proposal: MensagemRow;
      confirmationMessage: MensagemRow | null;
      statusProjeto: "EM_ANDAMENTO";
    }
  | {
      status: "pending_pix";
      pix: {
        qrCode: string;
        qrCodeBase64?: string;
        ticketUrl?: string;
        expiresAt?: string;
        paymentId: string;
      };
    }
  | {
      status: "rejected";
      code: string;
      message: string;
    };

export type CheckProposalPaymentStatusResult =
  | {
      status: "approved";
      paymentId: string;
      paymentMethodLabel: string;
      approvedAt: string;
      proposal: MensagemRow;
      confirmationMessage: MensagemRow | null;
      statusProjeto: string;
    }
  | {
      status: "pending";
    }
  | {
      status: "rejected";
      code: string;
      message: string;
    };

function getMercadoPagoAccessToken(): string {
  const accessToken = env.MERCADO_PAGO_TEST_ACCESS_TOKEN?.trim();
  if (
    !accessToken ||
    accessToken.toLowerCase().includes("placeholder") ||
    accessToken.toLowerCase().startsWith("seu-")
  ) {
    throw new ChatDomainError(
      "PAYMENT_SERVICE_UNAVAILABLE",
      "O checkout está bloqueado até configurar o Access Token de teste do Mercado Pago no servidor.",
      503,
    );
  }
  return accessToken;
}

function getProposalExternalReference(conversaId: string, mensagemId: string): string {
  return crypto
    .createHash("sha256")
    .update(`${conversaId}:${mensagemId}`)
    .digest("hex");
}

async function assertSandboxSeller(accessToken: string): Promise<void> {
  const expectedTestUserId = env.MERCADO_PAGO_TEST_USER_ID?.trim();
  if (!expectedTestUserId || expectedTestUserId.toLowerCase().includes("seu-id")) {
    throw new ChatDomainError(
      "PAYMENT_SERVICE_UNAVAILABLE",
      "O checkout está bloqueado até configurar o ID da conta vendedora de teste em MERCADO_PAGO_TEST_USER_ID.",
      503,
    );
  }
  let response: Response;
  try {
    response = await fetch("https://api.mercadolibre.com/users/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new ChatDomainError(
      "PAYMENT_SERVICE_UNAVAILABLE",
      "Não foi possível validar a conta de teste do Mercado Pago. Nenhuma cobrança foi enviada.",
      503,
    );
  }
  const profile = asRecord(await response.json().catch(() => ({})));
  const actualId = profile.id;
  const actualUserId =
    typeof actualId === "string" || typeof actualId === "number"
      ? String(actualId)
      : undefined;
  if (!response.ok || actualUserId !== expectedTestUserId) {
    throw new ChatDomainError(
      "PAYMENT_SERVICE_UNAVAILABLE",
      "O Access Token não pertence à conta de teste configurada. O checkout foi bloqueado e nenhuma cobrança foi enviada.",
      503,
    );
  }
}

type MercadoPagoOrder = Record<string, unknown>;

async function requestMercadoPagoOrder(
  accessToken: string,
  operation: "order.create" | "order.get",
  body?: Record<string, unknown>,
  orderId?: string,
): Promise<MercadoPagoOrder> {
  const response = await fetch(
    operation === "order.create"
      ? "https://api.mercadopago.com/v1/orders"
      : `https://api.mercadopago.com/v1/orders/${encodeURIComponent(orderId ?? "")}`,
    {
      method: operation === "order.create" ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(operation === "order.create"
          ? { "X-Idempotency-Key": crypto.randomUUID() }
          : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
  );
  const responseBody: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = asRecord(responseBody);
    const causes = [detail.cause, detail.causes, detail.errors]
      .flatMap((value) => (Array.isArray(value) ? value : value ? [value] : []))
      .map((cause) => {
        const causeRecord = asRecord(cause);
        return {
          code:
            causeRecord.code ??
            causeRecord.error ??
            causeRecord.type,
          description:
            causeRecord.description ??
            causeRecord.message ??
            causeRecord.detail,
        };
      });
    throw {
      status: response.status,
      error:
        readOptionalString(detail, "error") ??
        readOptionalString(detail, "code"),
      message:
        readOptionalString(detail, "message") ??
        readOptionalString(detail, "error_description") ??
        `HTTP ${response.status}`,
      causes,
    };
  }
  return asRecord(responseBody);
}

function getTokenPrefix(token: string): "TEST-" | "APP_USR-" | "CUSTOM" {
  if (token.startsWith("TEST-")) return "TEST-";
  if (token.startsWith("APP_USR-")) return "APP_USR-";
  return "CUSTOM";
}

function isMercadoPagoSandbox(accessToken: string): boolean {
  return accessToken.startsWith("TEST-") || env.MERCADO_PAGO_SANDBOX === "true";
}

function extractMercadoPagoErrorDetails(
  err: unknown,
  context: { operation: string; tokenPrefix: string; sandbox: boolean },
  fallbackMessage: string,
): string {
  const record = asRecord(err);
  const status = typeof record.status === "number" ? record.status : undefined;
  const errorCode =
    typeof record.error === "string" && record.error.trim().length > 0
      ? record.error.trim()
      : undefined;
  const rawMessage =
    typeof record.message === "string" && record.message.trim().length > 0
      ? record.message.trim()
      : err instanceof Error && err.message.trim().length > 0
        ? err.message.trim()
        : undefined;
  const causes = Array.isArray(record.causes)
    ? record.causes
    : record.cause !== undefined
      ? [record.cause]
      : undefined;

  const safeCauses = causes?.map((cause) => {
    const causeRecord = asRecord(cause);
    return {
      code:
        typeof causeRecord.code === 'string' ||
        typeof causeRecord.code === 'number'
          ? String(causeRecord.code)
          : undefined,
      description:
        typeof causeRecord.description === 'string'
          ? causeRecord.description.slice(0, 200)
          : undefined,
    };
  });

  const hasPaymentScopeError =
    status === 401 &&
    (causes ?? []).some((cause) => {
      const causeRecord = asRecord(cause);
      const code = String(causeRecord.code ?? "");
      const description =
        typeof causeRecord.description === "string"
          ? causeRecord.description.toLowerCase()
          : "";
      return (
        code === "7" ||
        description.includes("unauthorized use of live credentials")
      );
    });

  if (hasPaymentScopeError) {
    return (
      "O Mercado Pago recusou esta credencial para Orders. Confirme que o Access Token foi " +
      "copiado da seção Credenciais do ambiente Teste desta mesma aplicação Orders. " +
      "Este checkout permanece bloqueado para credenciais de produção."
    );
  }

  const baseMessage = rawMessage ?? errorCode ?? fallbackMessage;
  const details: string[] = [];
  if (status !== undefined) {
    details.push(`status ${status}`);
  }
  if (errorCode && errorCode !== baseMessage) {
    details.push(errorCode);
  }
  if (safeCauses && safeCauses.length > 0) {
    const serializedCauses = safeCauses
      .map(({ code, description }) =>
        code && description
          ? `${code}: ${description}`
          : description || code || "detalhes omitidos",
      )
      .join("; ");
    if (serializedCauses) {
      details.push(`causes: ${serializedCauses}`);
    }
  }

  return details.length > 0 ? `${baseMessage} (${details.join(" | ")})` : baseMessage;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function readOptionalNumber(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function mapMercadoPagoRejectionMessage(statusDetail?: string | null): string {
  switch (statusDetail) {
    case "cc_rejected_bad_filled_card_number":
    case "cc_rejected_bad_filled_date":
    case "cc_rejected_bad_filled_other":
    case "cc_rejected_bad_filled_security_code":
      return "Verifique os dados do cartão informados e tente novamente.";
    case "cc_rejected_insufficient_amount":
      return "Saldo ou limite insuficiente no cartão para concluir o pagamento.";
    case "cc_rejected_call_for_authorize":
      return "O banco emissor exige autorização prévia para esta compra.";
    case "cc_rejected_card_disabled":
      return "O cartão informado está desabilitado. Contate o banco ou utilize outro meio.";
    case "cc_rejected_duplicated_payment":
      return "Pagamento duplicado detectado. Verifique se a cobrança já foi processada.";
    case "cc_rejected_high_risk":
      return "Pagamento recusado por política antifraude. Tente outro meio de pagamento.";
    default:
      return "A operadora recusou a transação. Verifique os dados ou tente outro meio de pagamento.";
  }
}

function formatPaymentMethodLabel(
  paymentMethodId?: string | null,
  paymentTypeId?: string | null,
): string {
  const method = (paymentMethodId ?? "").trim().toLowerCase();
  const type = (paymentTypeId ?? "").trim().toLowerCase();

  if (method === "pix" || type === "bank_transfer") {
    return "PIX";
  }
  if (type === "debit_card") {
    return method ? `Cartão de Débito (${method.toUpperCase()})` : "Cartão de Débito";
  }
  if (type === "credit_card") {
    return method ? `Cartão de Crédito (${method.toUpperCase()})` : "Cartão de Crédito";
  }
  return method ? method.toUpperCase() : "Mercado Pago";
}

function formatPixExpiration(isoDate?: string | null): string | undefined {
  if (!isoDate) return undefined;
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export async function processProposalPayment(input: {
  userId: string;
  userEmail?: string;
  role: string;
  mensagemId: string;
  valorPedido?: number;
  paymentType?: string;
  selectedPaymentMethod?: string;
  formData: Record<string, unknown>;
}): Promise<ProcessProposalPaymentResult> {
  const { msg, parsed, amountReais } = await getProposalForPayment(
    input.userId,
    input.role,
    input.mensagemId,
  );

  if (parsed.status === "PAGA") {
    throw new ChatDomainError(
      "PROPOSAL_ALREADY_PAID",
      "Esta proposta já foi paga.",
      409,
    );
  }

  if (parsed.status !== "ACEITA") {
    throw new ChatDomainError(
      "PROPOSAL_NOT_ACCEPTED",
      "A proposta precisa estar aceita antes de efetuar o pagamento.",
      400,
    );
  }

  if (
    typeof input.valorPedido === "number" &&
    Math.abs(input.valorPedido - amountReais) > 0.01
  ) {
    throw new ChatDomainError(
      "AMOUNT_MISMATCH",
      "O valor enviado não confere com o valor oficial da proposta.",
      400,
    );
  }

  const form = asRecord(input.formData);
  const formPayer = asRecord(form.payer);
  const formIdentification = asRecord(formPayer.identification);

  const isPixFlow =
    input.selectedPaymentMethod === "bank_transfer" ||
    input.paymentType === "bank_transfer" ||
    readOptionalString(form, "payment_method_id") === "pix";

  const paymentMethodId =
    readOptionalString(form, "payment_method_id") ??
    (isPixFlow ? "pix" : undefined);

  const brickPayerEmail = readOptionalString(formPayer, "email");
  const rawPayerEmail = brickPayerEmail ?? input.userEmail?.trim();

  if (!rawPayerEmail) {
    throw new ChatDomainError(
      "PAYER_EMAIL_REQUIRED",
      "Informe o e-mail do pagador para concluir o pagamento.",
      400,
    );
  }

  const accessToken = getMercadoPagoAccessToken();
  await assertSandboxSeller(accessToken);
  const tokenPrefix = getTokenPrefix(accessToken);
  const sandbox = isMercadoPagoSandbox(accessToken);
  const mpPayerEmail = rawPayerEmail;

  const idNumber = readOptionalString(formIdentification, "number");
  const idType = readOptionalString(formIdentification, "type");
  const token = readOptionalString(form, "token");
  const installments = readOptionalNumber(form, "installments");
  const issuerId = readOptionalNumber(form, "issuer_id");

  const paymentType = isPixFlow
    ? "bank_transfer"
    : input.paymentType === "debit_card" || input.selectedPaymentMethod === "debit_card"
      ? "debit_card"
      : "credit_card";
  if (!isPixFlow && (!token || !paymentMethodId)) {
    throw new ChatDomainError(
      "INVALID_PAYMENT_DATA",
      "Os dados seguros do cartão não chegaram completos ao servidor. Atualize o checkout e tente novamente.",
      400,
    );
  }
  const amount = amountReais.toFixed(2);
  const body: Record<string, unknown> = {
    type: "online",
    processing_mode: "automatic",
    capture_mode: "automatic",
    total_amount: amount,
    description: parsed.serviceTitle.slice(0, 255),
    external_reference: getProposalExternalReference(msg.conversa_id, msg.id),
    transactions: {
      payments: [{
        amount,
        payment_method: {
          id: paymentMethodId ?? "pix",
          type: paymentType,
          ...(!isPixFlow && token ? { token } : {}),
          ...(!isPixFlow && installments ? { installments } : {}),
        },
      }],
    },
    payer: {
      email: mpPayerEmail,
      entity_type: "individual",
      ...(readOptionalString(formPayer, "first_name")
        ? { first_name: readOptionalString(formPayer, "first_name") }
        : {}),
      ...(readOptionalString(formPayer, "last_name")
        ? { last_name: readOptionalString(formPayer, "last_name") }
        : {}),
      ...(idType && idNumber
        ? { identification: { type: idType, number: idNumber } }
        : {}),
    },
  };

  let mpResponse;
  try {
    mpResponse = await requestMercadoPagoOrder(accessToken, "order.create", body);
  } catch (err) {
    const mpMessage = extractMercadoPagoErrorDetails(
      err,
      { operation: "order.create", tokenPrefix, sandbox },
      "Falha de comunicação com o Mercado Pago.",
    );
    throw new ChatDomainError("MERCADOPAGO_ERROR", mpMessage, 502);
  }

  const paymentId = readOptionalString(mpResponse, "id") ?? "";
  const orderStatus = (readOptionalString(mpResponse, "status") ?? "").toLowerCase();
  const transactions = asRecord(mpResponse.transactions);
  const payments = Array.isArray(transactions.payments) ? transactions.payments : [];
  const transaction = asRecord(payments[0]);
  const mpMethod = asRecord(transaction.payment_method);
  const status = (readOptionalString(transaction, "status") ?? orderStatus).toLowerCase();
  const paymentMethodLabel = formatPaymentMethodLabel(
    readOptionalString(mpMethod, "id") ?? paymentMethodId,
    readOptionalString(mpMethod, "type") ?? paymentType,
  );

  if (status === "processed" || orderStatus === "processed") {
    const approvedAt = readOptionalString(mpResponse, "last_updated_date") ?? new Date().toISOString();
    const marked = await markProposalAsPaid(input.userId, msg, parsed, {
      paymentId,
      paidAt: approvedAt,
      paymentMethodLabel,
    });
    return {
      status: "approved",
      paymentId,
      paymentMethodLabel,
      approvedAt,
      proposal: marked.proposal,
      confirmationMessage: marked.confirmationMessage,
      statusProjeto: marked.statusProjeto,
    };
  }

  if ((status === "action_required" || status === "processing") && readOptionalString(mpMethod, "qr_code")) {
    return {
      status: "pending_pix",
      pix: {
        qrCode: readOptionalString(mpMethod, "qr_code")!,
        qrCodeBase64: readOptionalString(mpMethod, "qr_code_base64"),
        ticketUrl: readOptionalString(mpMethod, "ticket_url"),
        expiresAt: formatPixExpiration(readOptionalString(transaction, "date_of_expiration")),
        paymentId,
      },
    };
  }

  if (status === "action_required" || status === "processing") {
    return {
      status: "rejected",
      code: readOptionalString(transaction, "status_detail") ?? "PAYMENT_IN_PROCESS",
      message:
        "Seu pagamento ficou em análise pelo Mercado Pago. Aguarde a confirmação ou tente outro meio.",
    };
  }

  return {
    status: "rejected",
    code: readOptionalString(transaction, "status_detail") ?? readOptionalString(mpResponse, "status_detail") ?? "PAYMENT_REJECTED",
    message: mapMercadoPagoRejectionMessage(readOptionalString(transaction, "status_detail")),
  };
}

export async function checkProposalPaymentStatus(input: {
  userId: string;
  role: string;
  mensagemId: string;
  paymentId: string;
}): Promise<CheckProposalPaymentStatusResult> {
  const { msg, conversa, parsed } = await getProposalForPayment(
    input.userId,
    input.role,
    input.mensagemId,
  );

  if (parsed.status === "PAGA") {
    return {
      status: "approved",
      paymentId: parsed.paymentId ?? input.paymentId,
      paymentMethodLabel: "PIX",
      approvedAt: parsed.paidAt ?? new Date().toISOString(),
      proposal: msg,
      confirmationMessage: null,
      statusProjeto: conversa.status_projeto,
    };
  }

  const accessToken = getMercadoPagoAccessToken();
  await assertSandboxSeller(accessToken);
  let mpResponse;
  try {
    mpResponse = await requestMercadoPagoOrder(accessToken, "order.get", undefined, input.paymentId);
  } catch (err) {
    const mpMessage = extractMercadoPagoErrorDetails(
      err,
      {
        operation: "order.get",
        tokenPrefix: getTokenPrefix(accessToken),
        sandbox: isMercadoPagoSandbox(accessToken),
      },
      "Não foi possível consultar o status do pagamento.",
    );
    throw new ChatDomainError("MERCADOPAGO_ERROR", mpMessage, 502);
  }

  const expectedRef = getProposalExternalReference(msg.conversa_id, msg.id);
  if (readOptionalString(mpResponse, "external_reference") !== expectedRef) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Pagamento não pertence a esta proposta.",
      403,
    );
  }

  const transactions = asRecord(mpResponse.transactions);
  const payments = Array.isArray(transactions.payments) ? transactions.payments : [];
  const transaction = asRecord(payments[0]);
  const mpMethod = asRecord(transaction.payment_method);
  const status = (readOptionalString(transaction, "status") ?? readOptionalString(mpResponse, "status") ?? "").toLowerCase();
  if (status === "processed" || readOptionalString(mpResponse, "status") === "processed") {
    const paymentId = input.paymentId;
    const approvedAt = readOptionalString(mpResponse, "last_updated_date") ?? new Date().toISOString();
    const paymentMethodLabel = formatPaymentMethodLabel(
      readOptionalString(mpMethod, "id"),
      readOptionalString(mpMethod, "type"),
    );
    const marked = await markProposalAsPaid(input.userId, msg, parsed, {
      paymentId,
      paidAt: approvedAt,
      paymentMethodLabel,
    });
    return {
      status: "approved",
      paymentId,
      paymentMethodLabel,
      approvedAt,
      proposal: marked.proposal,
      confirmationMessage: marked.confirmationMessage,
      statusProjeto: marked.statusProjeto,
    };
  }

  if (status === "action_required" || status === "processing") {
    return { status: "pending" };
  }

  return {
    status: "rejected",
    code: readOptionalString(transaction, "status_detail") ?? readOptionalString(mpResponse, "status_detail") ?? "PAYMENT_REJECTED",
    message: mapMercadoPagoRejectionMessage(readOptionalString(transaction, "status_detail")),
  };
}
