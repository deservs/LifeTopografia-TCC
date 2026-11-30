import crypto from "node:crypto";
import { MercadoPagoConfig, Payment } from "mercadopago";
import type { PaymentCreateRequest } from "mercadopago/dist/clients/payment/create/types.js";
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

function getMercadoPagoPaymentClient(): Payment {
  const accessToken = env.MERCADO_PAGO_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new ChatDomainError(
      "PAYMENT_SERVICE_UNAVAILABLE",
      "O processamento de pagamentos via Mercado Pago não está configurado no servidor.",
      503,
    );
  }
  const client = new MercadoPagoConfig({ accessToken });
  return new Payment(client);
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

  const payerEmail =
    readOptionalString(formPayer, "email") ?? input.userEmail?.trim();

  if (!payerEmail) {
    throw new ChatDomainError(
      "PAYER_EMAIL_REQUIRED",
      "Informe o e-mail do pagador para concluir o pagamento.",
      400,
    );
  }

  const idNumber = readOptionalString(formIdentification, "number");
  const idType = readOptionalString(formIdentification, "type");
  const token = readOptionalString(form, "token");
  const installments = readOptionalNumber(form, "installments");
  const issuerId = readOptionalNumber(form, "issuer_id");

  const body: PaymentCreateRequest = {
    transaction_amount: amountReais,
    description: parsed.serviceTitle.slice(0, 255),
    external_reference: `${msg.conversa_id}:${msg.id}`,
    metadata: {
      conversa_id: msg.conversa_id,
      mensagem_id: msg.id,
      user_id: input.userId,
      service_title: parsed.serviceTitle,
    },
    ...(paymentMethodId ? { payment_method_id: paymentMethodId } : {}),
    ...(token ? { token } : {}),
    ...(installments ? { installments } : {}),
    ...(issuerId ? { issuer_id: issuerId } : {}),
    payer: {
      email: payerEmail,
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

  const mpPayment = getMercadoPagoPaymentClient();
  let mpResponse;
  try {
    mpResponse = await mpPayment.create({
      body,
      requestOptions: { idempotencyKey: crypto.randomUUID() },
    });
  } catch (err) {
    const mpMessage =
      err instanceof Error
        ? err.message
        : "Falha de comunicação com o Mercado Pago.";
    throw new ChatDomainError("MERCADOPAGO_ERROR", mpMessage, 502);
  }

  const paymentId = mpResponse.id ? String(mpResponse.id) : "";
  const status = (mpResponse.status ?? "").toLowerCase();
  const paymentMethodLabel = formatPaymentMethodLabel(
    mpResponse.payment_method_id ?? paymentMethodId,
    mpResponse.payment_type_id ?? input.paymentType,
  );

  if (status === "approved") {
    const approvedAt = mpResponse.date_approved ?? new Date().toISOString();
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

  const txData = mpResponse.point_of_interaction?.transaction_data;
  if ((status === "pending" || status === "in_process") && txData?.qr_code) {
    return {
      status: "pending_pix",
      pix: {
        qrCode: txData.qr_code,
        qrCodeBase64: txData.qr_code_base64 ?? undefined,
        ticketUrl: txData.ticket_url ?? undefined,
        expiresAt: formatPixExpiration(mpResponse.date_of_expiration),
        paymentId,
      },
    };
  }

  if (status === "pending" || status === "in_process") {
    return {
      status: "rejected",
      code: mpResponse.status_detail ?? "PAYMENT_IN_PROCESS",
      message:
        "Seu pagamento ficou em análise pelo Mercado Pago. Aguarde a confirmação ou tente outro meio.",
    };
  }

  return {
    status: "rejected",
    code: mpResponse.status_detail ?? "PAYMENT_REJECTED",
    message: mapMercadoPagoRejectionMessage(mpResponse.status_detail),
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

  const mpPayment = getMercadoPagoPaymentClient();
  let mpResponse;
  try {
    mpResponse = await mpPayment.get({ id: input.paymentId });
  } catch (err) {
    const mpMessage =
      err instanceof Error
        ? err.message
        : "Não foi possível consultar o status do pagamento.";
    throw new ChatDomainError("MERCADOPAGO_ERROR", mpMessage, 502);
  }

  const expectedRef = `${msg.conversa_id}:${msg.id}`;
  if (mpResponse.external_reference !== expectedRef) {
    throw new ChatDomainError(
      "FORBIDDEN",
      "Pagamento não pertence a esta proposta.",
      403,
    );
  }

  const status = (mpResponse.status ?? "").toLowerCase();
  if (status === "approved") {
    const paymentId = mpResponse.id ? String(mpResponse.id) : input.paymentId;
    const approvedAt = mpResponse.date_approved ?? new Date().toISOString();
    const paymentMethodLabel = formatPaymentMethodLabel(
      mpResponse.payment_method_id,
      mpResponse.payment_type_id,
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

  if (status === "pending" || status === "in_process") {
    return { status: "pending" };
  }

  return {
    status: "rejected",
    code: mpResponse.status_detail ?? "PAYMENT_REJECTED",
    message: mapMercadoPagoRejectionMessage(mpResponse.status_detail),
  };
}
