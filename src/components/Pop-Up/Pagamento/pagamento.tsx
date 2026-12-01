import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Payment, initMercadoPago } from "@mercadopago/sdk-react";

import type {
  PagamentoProps,
  PaymentApprovedDetails,
  PaymentBrickSubmitPayload,
  PaymentErrorDetails,
  PaymentUiState,
  PixPaymentDetails,
} from "./pagamento.types";
import "./pagamento.css";

type PaymentComponentProps = ComponentProps<typeof Payment>;
type PaymentInitialization = PaymentComponentProps["initialization"];
type PaymentCustomization = PaymentComponentProps["customization"];
type PaymentOnSubmit = PaymentComponentProps["onSubmit"];
type PaymentOnError = NonNullable<PaymentComponentProps["onError"]>;

const MP_PUBLIC_KEY = (
  import.meta.env.VITE_MERCADO_PAGO_TEST_PUBLIC_KEY || ""
).trim();

const isPublicKeyConfigured =
  MP_PUBLIC_KEY.length > 0 && !MP_PUBLIC_KEY.startsWith("placeholder");
const TEST_PAYER_EMAIL = (
  import.meta.env.VITE_MERCADO_PAGO_TEST_PAYER_EMAIL || ""
).trim();

let isMercadoPagoInitialized = false;

function ensureMercadoPagoInitialized() {
  if (!isPublicKeyConfigured || isMercadoPagoInitialized) {
    return;
  }
  initMercadoPago(MP_PUBLIC_KEY, { locale: "pt-BR" });
  isMercadoPagoInitialized = true;
}

function formatBRL(value: number): string {
  const safeValue = Number.isFinite(value) && value >= 0 ? value : 0;
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(safeValue);
}

function resolveQrCodeSrc(qrCodeBase64?: string): string | null {
  if (!qrCodeBase64) return null;
  const trimmed = qrCodeBase64.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:image/")) return trimmed;
  return `data:image/png;base64,${trimmed}`;
}

function isScriptBlockedError(brickError: {
  type?: string;
  cause?: unknown;
  message?: string;
}): boolean {
  const haystack = [
    brickError.type,
    brickError.message,
    typeof brickError.cause === "string"
      ? brickError.cause
      : JSON.stringify(brickError.cause ?? ""),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return (
    haystack.includes("err_blocked_by_client") ||
    haystack.includes("blocked") ||
    haystack.includes("adblock") ||
    haystack.includes("brave") ||
    haystack.includes("failed to fetch") ||
    haystack.includes("network") ||
    haystack.includes("script") ||
    haystack.includes("load") ||
    haystack.includes("sdk") ||
    haystack.includes("secure_fields_initialization_failed")
  );
}

const SCRIPT_BLOCKED_DETAILS: PaymentErrorDetails = {
  title: "Bloqueador detectado ao carregar o checkout",
  message:
    'O script seguro do Mercado Pago foi bloqueado pelo navegador ou por uma extensão (ex.: AdBlock, uBlock Origin ou Brave Shields — ERR_BLOCKED_BY_CLIENT). Desative o bloqueador para este site e clique em "Tentar novamente" para concluir o pagamento.',
  code: "ERR_BLOCKED_BY_CLIENT",
  isScriptBlocked: true,
};

export default function Pagamento({
  isOpen,
  onClose,
  idPedido,
  conversaId,
  mensagemId,
  tituloServico,
  descricaoServico,
  valorPedido,
  payerEmail,
  onSubmitPayment,
  onCheckPixStatus,
  onPaymentSuccess,
  onPaymentError,
  initialUiState = "brick",
  initialPixData = null,
}: PagamentoProps) {
  const resolvedOrderId = idPedido.trim();
  const resolvedTitle = tituloServico.trim();
  const resolvedDescription = descricaoServico.trim();
  const safeAmount =
    typeof valorPedido === "number" &&
    Number.isFinite(valorPedido) &&
    valorPedido > 0
      ? Number(valorPedido.toFixed(2))
      : 0;
  const resolvedEmail = TEST_PAYER_EMAIL || payerEmail?.trim() || undefined;

  const [uiState, setUiState] = useState<PaymentUiState>(initialUiState);
  const [isBrickReady, setIsBrickReady] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkingPixStatus, setCheckingPixStatus] = useState(false);
  const [brickResetKey, setBrickResetKey] = useState(0);
  const [pixData, setPixData] = useState<PixPaymentDetails | null>(
    initialPixData,
  );
  const [approvedData, setApprovedData] =
    useState<PaymentApprovedDetails | null>(null);
  const [errorData, setErrorData] = useState<PaymentErrorDetails | null>(null);
  const [pixCopied, setPixCopied] = useState(false);

  const rawId = useId().replace(/:/g, "");
  const brickContainerId = `mp-payment-brick-${rawId}-${brickResetKey}`;
  const isBrickReadyRef = useRef(isBrickReady);

  useEffect(() => {
    isBrickReadyRef.current = isBrickReady;
  }, [isBrickReady]);

  if (isOpen && safeAmount > 0 && isPublicKeyConfigured) {
    ensureMercadoPagoInitialized();
  }

  const latestPropsRef = useRef({
    idPedido: resolvedOrderId,
    conversaId,
    mensagemId,
    tituloServico: resolvedTitle,
    valorPedido: safeAmount,
    onSubmitPayment,
    onCheckPixStatus,
    onPaymentSuccess,
    onPaymentError,
  });

  useEffect(() => {
    latestPropsRef.current = {
      idPedido: resolvedOrderId,
      conversaId,
      mensagemId,
      tituloServico: resolvedTitle,
      valorPedido: safeAmount,
      onSubmitPayment,
      onCheckPixStatus,
      onPaymentSuccess,
      onPaymentError,
    };
  }, [
    resolvedOrderId,
    conversaId,
    mensagemId,
    resolvedTitle,
    safeAmount,
    onSubmitPayment,
    onCheckPixStatus,
    onPaymentSuccess,
    onPaymentError,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    setUiState(initialUiState);
    setPixData(initialPixData);
    setApprovedData(null);
    setErrorData(null);
    setIsBrickReady(false);
    setIsSubmitting(false);
    setCheckingPixStatus(false);
    setPixCopied(false);
    setBrickResetKey((prev) => prev + 1);
  }, [isOpen, mensagemId, initialUiState, initialPixData]);

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (isSubmitting) return;
    onClose();
  }, [isSubmitting, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        handleClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!pixCopied) return;
    const timer = window.setTimeout(() => setPixCopied(false), 2600);
    return () => window.clearTimeout(timer);
  }, [pixCopied]);

  // Fallback caso o script do Mercado Pago seja bloqueado silenciosamente (ex.: Brave Shields / AdBlock)
  useEffect(() => {
    if (
      !isOpen ||
      safeAmount <= 0 ||
      !isPublicKeyConfigured ||
      uiState !== "brick" ||
      isBrickReady
    ) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      if (!isBrickReadyRef.current) {
        setErrorData(SCRIPT_BLOCKED_DETAILS);
        setUiState("error");
        latestPropsRef.current.onPaymentError?.(SCRIPT_BLOCKED_DETAILS);
      }
    }, 12000);

    return () => window.clearTimeout(timeoutId);
  }, [isOpen, safeAmount, uiState, isBrickReady, brickResetKey]);

  const verifyPixStatus = useCallback(async () => {
    const checkHandler = latestPropsRef.current.onCheckPixStatus;
    const paymentId = pixData?.paymentId;
    if (!checkHandler || !paymentId || checkingPixStatus) return;

    setCheckingPixStatus(true);
    try {
      const result = await checkHandler(paymentId);
      if (result.status === "approved") {
        const approved: PaymentApprovedDetails = {
          idPedido: latestPropsRef.current.idPedido,
          conversaId: latestPropsRef.current.conversaId,
          mensagemId: latestPropsRef.current.mensagemId,
          valorPedido: latestPropsRef.current.valorPedido,
          paymentId: result.paymentId ?? paymentId,
          paymentMethodLabel: result.paymentMethodLabel || "PIX",
          approvedAt: result.approvedAt,
          proposal: result.proposal,
          confirmationMessage: result.confirmationMessage,
          statusProjeto: result.statusProjeto,
        };
        setApprovedData(approved);
        setUiState("approved");
        latestPropsRef.current.onPaymentSuccess?.(approved);
      } else if (result.status === "rejected") {
        const rejected: PaymentErrorDetails = {
          title: "Pagamento PIX não concluído",
          message: result.message,
          code: result.code,
        };
        setErrorData(rejected);
        setUiState("error");
        latestPropsRef.current.onPaymentError?.(rejected);
      }
    } catch {
      // Mantém a tela do QR Code para nova tentativa no próximo ciclo
    } finally {
      setCheckingPixStatus(false);
    }
  }, [pixData?.paymentId, checkingPixStatus]);

  useEffect(() => {
    if (
      !isOpen ||
      uiState !== "pix" ||
      !pixData?.paymentId ||
      !onCheckPixStatus
    ) {
      return;
    }

    const intervalId = window.setInterval(() => {
      void verifyPixStatus();
    }, 5000);

    return () => window.clearInterval(intervalId);
  }, [isOpen, uiState, pixData?.paymentId, onCheckPixStatus, verifyPixStatus]);

  const brickInitialization = useMemo<PaymentInitialization>(
    () => ({
      amount: safeAmount,
      ...(resolvedEmail
        ? { payer: { email: resolvedEmail, entityType: "individual" } }
        : {}),
    }),
    [safeAmount, resolvedEmail],
  );

  const brickCustomization = useMemo<PaymentCustomization>(
    () => ({
      paymentMethods: {
        creditCard: "all",
        debitCard: "all",
        bankTransfer: "all",
        maxInstallments: 12,
      },
      visual: {
        hideFormTitle: false,
        style: {
          theme: "dark",
          customVariables: {
            textPrimaryColor: "#f8fafc",
            textSecondaryColor: "#94a3b8",
            inputBackgroundColor: "#0f1c3f",
            formBackgroundColor: "#0b132b",
            baseColor: "#0b50bd",
            baseColorFirstVariant: "#00a2ff",
            baseColorSecondVariant: "#083d93",
            buttonTextColor: "#ffffff",
            errorColor: "#f87171",
            successColor: "#00c853",
            outlinePrimaryColor: "#00a2ff",
            outlineSecondaryColor: "#1e3a5f",
            borderRadiusSmall: "8px",
            borderRadiusMedium: "12px",
            borderRadiusLarge: "16px",
            fontSizeSmall: "13px",
            fontSizeMedium: "14px",
            fontSizeLarge: "16px",
            fontWeightNormal: "400",
            fontWeightSemiBold: "600",
            formPadding: "4px",
          },
        },
      },
    }),
    [],
  );

  const handleBrickReady = useCallback(() => {
    setIsBrickReady(true);
  }, []);

  const handleBrickError = useCallback<PaymentOnError>((brickError) => {
    const wasReady = isBrickReadyRef.current;
    setIsBrickReady(true);
    setIsSubmitting(false);

    const blocked = isScriptBlockedError(brickError);
    const details: PaymentErrorDetails = blocked
      ? SCRIPT_BLOCKED_DETAILS
      : {
          title: "Falha ao carregar o checkout",
          message:
            brickError.message ||
            "Não foi possível inicializar o formulário seguro do Mercado Pago. Caso utilize bloqueador de anúncios ou Brave Shields, desative-o e tente novamente.",
          cause:
            typeof brickError.cause === "string" ? brickError.cause : undefined,
        };

    if (blocked || !wasReady || brickError.type === "critical") {
      setErrorData(details);
      setUiState("error");
    }

    latestPropsRef.current.onPaymentError?.(details);
  }, []);

  const handleBrickSubmit = useCallback<PaymentOnSubmit>(async (param) => {
    const {
      idPedido: currentOrderId,
      conversaId: currentConversaId,
      mensagemId: currentMensagemId,
      tituloServico: currentTitle,
      valorPedido: currentAmount,
      onSubmitPayment: submitHandler,
      onPaymentSuccess: successHandler,
      onPaymentError: errorHandler,
    } = latestPropsRef.current;

    const payload: PaymentBrickSubmitPayload = {
      idPedido: currentOrderId,
      conversaId: currentConversaId,
      mensagemId: currentMensagemId,
      tituloServico: currentTitle,
      valorPedido: currentAmount,
      paymentType: param.paymentType,
      selectedPaymentMethod: param.selectedPaymentMethod,
      formData: param.formData as unknown as Record<string, unknown>,
    };

    if (!submitHandler) {
      const details: PaymentErrorDetails = {
        title: "Integração de cobrança indisponível",
        message: "Não foi possível conectar o envio do pagamento ao servidor.",
        code: "NO_SUBMIT_HANDLER",
      };
      setErrorData(details);
      setUiState("error");
      errorHandler?.(details);
      return;
    }

    setIsSubmitting(true);

    try {
      const result = await submitHandler(payload);

      if (!result) {
        return;
      }

      if (result.status === "pending_pix") {
        setPixData(result.pix);
        setPixCopied(false);
        setUiState("pix");
        return;
      }

      if (result.status === "approved") {
        const approved: PaymentApprovedDetails = {
          idPedido: currentOrderId,
          conversaId: currentConversaId,
          mensagemId: currentMensagemId,
          valorPedido: currentAmount,
          paymentId: result.paymentId,
          paymentMethodLabel:
            result.paymentMethodLabel ||
            (param.selectedPaymentMethod === "bank_transfer"
              ? "PIX"
              : "Cartão"),
          approvedAt: result.approvedAt,
          proposal: result.proposal,
          confirmationMessage: result.confirmationMessage,
          statusProjeto: result.statusProjeto,
        };
        setApprovedData(approved);
        setUiState("approved");
        successHandler?.(approved);
        return;
      }

      const rejected: PaymentErrorDetails = {
        title: "Pagamento não autorizado",
        message:
          result.message ||
          "A operadora recusou a transação. Verifique os dados ou tente outro meio de pagamento.",
        code: result.code,
      };
      setErrorData(rejected);
      setUiState("error");
      errorHandler?.(rejected);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Erro de comunicação ao processar o pagamento. Tente novamente.";
      const failed: PaymentErrorDetails = {
        title: "Erro ao processar pagamento",
        message,
      };
      setErrorData(failed);
      setUiState("error");
      errorHandler?.(failed);
    } finally {
      setIsSubmitting(false);
    }
  }, []);

  const handleRetryPayment = useCallback(() => {
    setErrorData(null);
    setPixData(null);
    setPixCopied(false);
    setIsBrickReady(false);
    setIsSubmitting(false);
    setUiState("brick");
    setBrickResetKey((prev) => prev + 1);
  }, []);

  const handleCopyPixCode = useCallback(async () => {
    const code = pixData?.qrCode?.trim();
    if (!code) return;

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const tempInput = document.createElement("textarea");
        tempInput.value = code;
        tempInput.setAttribute("readonly", "");
        tempInput.style.position = "fixed";
        tempInput.style.opacity = "0";
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand("copy");
        document.body.removeChild(tempInput);
      }
      setPixCopied(true);
    } catch {
      setPixCopied(false);
    }
  }, [pixData?.qrCode]);

  if (!isOpen) {
    return null;
  }

  const formattedAmount = formatBRL(safeAmount);
  const qrCodeSrc = resolveQrCodeSrc(pixData?.qrCodeBase64);

  return (
    <div
      className="mp-checkout-overlay"
      role="presentation"
      onClick={handleClose}
    >
      <section
        className="mp-checkout-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mp-checkout-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="mp-checkout-header">
          <div className="mp-checkout-heading">
            <span className="mp-brand-pill">
              LIFE TOPOGRAFIA • CHECKOUT MERCADO PAGO
            </span>
            <h1 id="mp-checkout-title">Pagamento do Serviço Técnico</h1>
          </div>

          <button
            type="button"
            className="mp-close-btn"
            onClick={handleClose}
            disabled={isSubmitting}
            aria-label="Fechar janela de pagamento"
            title="Fechar"
          >
            ✕
          </button>
        </header>

        <div className="mp-checkout-body">
          <div className="mp-checkout-grid">
            {/* Coluna A: Resumo da Proposta (somente leitura) */}
            <aside
              className="mp-order-summary"
              aria-labelledby="mp-summary-title"
            >
              <div className="mp-summary-top">
                <span className="mp-order-badge">
                  Proposta #{resolvedOrderId}
                </span>
                <h2 id="mp-summary-title">Resumo da Proposta</h2>
              </div>

              <div className="mp-service-box">
                <span className="mp-field-caption">Serviço Contratado</span>
                <p className="mp-service-title">{resolvedTitle}</p>
                {resolvedDescription && (
                  <p className="mp-service-description">
                    {resolvedDescription}
                  </p>
                )}
              </div>

              <ul className="mp-trust-list">
                <li>
                  <span>
                    Atendimento vinculado à conversa{" "}
                    <strong className="mp-nowrap">
                      #{conversaId.slice(0, 8).toUpperCase()}
                    </strong>
                  </span>
                </li>
                <li>
                  <span>Aprovação imediata via PIX ou Cartão em até 12x</span>
                </li>
                <li>
                  <span>
                    Ambiente criptografado Mercado Pago (conformidade LGPD /
                    PCI)
                  </span>
                </li>
              </ul>

              <div className="mp-total-card" aria-live="polite">
                <span className="mp-total-label">Total a pagar</span>
                <strong className="mp-total-value">{formattedAmount}</strong>
              </div>
            </aside>

            {/* Coluna B: Gateway Mercado Pago & Estados Visuais */}
            <div className="mp-gateway-panel">
              {safeAmount <= 0 ? (
                <div className="mp-state-card mp-error-state" role="alert">
                  <div className="mp-status-icon is-error" aria-hidden="true">
                    !
                  </div>
                  <span className="mp-state-pill is-error">VALOR INVÁLIDO</span>
                  <h2>Não foi possível iniciar o pagamento</h2>
                  <p className="mp-state-subtitle">
                    O valor da proposta selecionada é inválido. Feche esta
                    janela e solicite uma atualização da proposta no chat.
                  </p>
                  <div className="mp-state-actions">
                    <button
                      type="button"
                      className="mp-btn-primary"
                      onClick={handleClose}
                    >
                      Voltar ao chat
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {uiState === "brick" && (
                    <div className="mp-brick-wrapper">
                      <div className="mp-gateway-header">
                        <h2>Escolha como deseja pagar</h2>
                        <p>
                          Preencha os dados diretamente no ambiente protegido do
                          Mercado Pago.
                        </p>
                      </div>

                      {!isPublicKeyConfigured ? (
                        <div className="mp-config-alert" role="alert">
                          <strong>Chave pública de teste não configurada</strong>
                          <p>
                            Defina <code>VITE_MERCADO_PAGO_TEST_PUBLIC_KEY</code>
                            no arquivo <code>.env</code> com a chave do ambiente
                            Teste do Mercado Pago para habilitar o Payment Brick.
                          </p>
                        </div>
                      ) : (
                        <div className="mp-brick-stage">
                          {!isBrickReady && (
                            <div
                              className="mp-brick-skeleton"
                              role="status"
                              aria-live="polite"
                              aria-label="Carregando formulário de pagamento"
                            >
                              <div className="mp-skeleton-spinner-row">
                                <span
                                  className="mp-spinner"
                                  aria-hidden="true"
                                />
                                <span>
                                  Conectando ao checkout seguro Mercado Pago…
                                </span>
                              </div>
                              <div className="mp-skeleton-bar is-lg" />
                              <div className="mp-skeleton-bar is-md" />
                              <div className="mp-skeleton-row">
                                <div className="mp-skeleton-bar" />
                                <div className="mp-skeleton-bar" />
                              </div>
                              <div className="mp-skeleton-bar is-btn" />
                            </div>
                          )}

                          <div
                            className={`mp-brick-mount ${isBrickReady ? "is-ready" : "is-loading"}`}
                          >
                            <Payment
                              key={`${mensagemId}-${brickResetKey}`}
                              id={brickContainerId}
                              initialization={brickInitialization}
                              customization={brickCustomization}
                              locale="pt"
                              onReady={handleBrickReady}
                              onError={handleBrickError}
                              onSubmit={handleBrickSubmit}
                            />
                          </div>

                          {isSubmitting && (
                            <div
                              className="mp-submitting-overlay"
                              role="status"
                              aria-live="polite"
                            >
                              <span className="mp-spinner" aria-hidden="true" />
                              <span>Validando pagamento com segurança…</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {uiState === "pix" && pixData && (
                    <div className="mp-state-card mp-pix-state" role="status">
                      <span className="mp-state-pill is-pix">
                        PIX GERADO • AGUARDANDO PAGAMENTO
                      </span>
                      <h2>Escaneie o QR Code para pagar</h2>
                      <p className="mp-state-subtitle">
                        Abra o aplicativo do seu banco, escolha pagar via PIX e
                        escaneie o código abaixo ou use o Copia e Cola.
                      </p>

                      <div className="mp-pix-qr-frame">
                        {qrCodeSrc ? (
                          <img
                            src={qrCodeSrc}
                            alt={`QR Code PIX para a proposta ${resolvedOrderId}`}
                            className="mp-pix-qr-image"
                          />
                        ) : (
                          <div className="mp-pix-qr-fallback">
                            <p>Use o código PIX Copia e Cola abaixo</p>
                          </div>
                        )}
                      </div>

                      {pixData.expiresAt && (
                        <p className="mp-pix-expiry">
                          Válido até:{" "}
                          <strong className="mp-nowrap">
                            {pixData.expiresAt}
                          </strong>
                        </p>
                      )}

                      <div className="mp-pix-copy-box">
                        <span className="mp-field-caption">
                          Código PIX (Copia e Cola)
                        </span>
                        <div className="mp-pix-code-preview">
                          <code>{pixData.qrCode}</code>
                        </div>
                        <button
                          type="button"
                          className={`mp-btn-primary ${pixCopied ? "is-copied" : ""}`}
                          onClick={handleCopyPixCode}
                        >
                          {pixCopied
                            ? "✓ Código PIX copiado!"
                            : "Copiar código PIX"}
                        </button>
                      </div>

                      <div className="mp-state-actions">
                        {onCheckPixStatus && pixData.paymentId && (
                          <button
                            type="button"
                            className="mp-btn-secondary"
                            disabled={checkingPixStatus}
                            onClick={() => void verifyPixStatus()}
                          >
                            {checkingPixStatus
                              ? "Verificando pagamento…"
                              : "Já paguei — verificar confirmação"}
                          </button>
                        )}
                        {pixData.ticketUrl && (
                          <a
                            href={pixData.ticketUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mp-btn-secondary"
                          >
                            Abrir comprovante PIX ↗
                          </a>
                        )}
                        <button
                          type="button"
                          className="mp-btn-ghost"
                          onClick={handleRetryPayment}
                        >
                          Escolher outro meio de pagamento
                        </button>
                      </div>
                    </div>
                  )}

                  {uiState === "approved" && (
                    <div
                      className="mp-state-card mp-approved-state"
                      role="status"
                      aria-live="polite"
                    >
                      <div
                        className="mp-status-icon is-success"
                        aria-hidden="true"
                      >
                        ✓
                      </div>
                      <span className="mp-state-pill is-success">
                        PAGAMENTO CONFIRMADO
                      </span>
                      <h2>Pagamento aprovado!</h2>
                      <p className="mp-state-subtitle">
                        Seu pagamento foi confirmado pelo Mercado Pago. O status
                        da proposta foi atualizado no chat.
                      </p>

                      <dl className="mp-receipt-list">
                        <div>
                          <dt>Proposta</dt>
                          <dd className="mp-nowrap">#{resolvedOrderId}</dd>
                        </div>
                        <div>
                          <dt>Valor pago</dt>
                          <dd className="mp-nowrap">
                            {formatBRL(approvedData?.valorPedido ?? safeAmount)}
                          </dd>
                        </div>
                        {approvedData?.paymentMethodLabel && (
                          <div>
                            <dt>Método</dt>
                            <dd>{approvedData.paymentMethodLabel}</dd>
                          </div>
                        )}
                        {approvedData?.paymentId && (
                          <div>
                            <dt>ID da transação</dt>
                            <dd className="mp-nowrap">
                              {approvedData.paymentId}
                            </dd>
                          </div>
                        )}
                      </dl>

                      <div className="mp-state-actions">
                        <button
                          type="button"
                          className="mp-btn-primary"
                          onClick={handleClose}
                        >
                          Voltar ao chat
                        </button>
                      </div>
                    </div>
                  )}

                  {uiState === "error" && (
                    <div className="mp-state-card mp-error-state" role="alert">
                      <div
                        className="mp-status-icon is-error"
                        aria-hidden="true"
                      >
                        !
                      </div>
                      <span className="mp-state-pill is-error">
                        ATENÇÃO NO PAGAMENTO
                      </span>
                      <h2>
                        {errorData?.title ||
                          "Não foi possível concluir o pagamento"}
                      </h2>
                      <p className="mp-state-subtitle">
                        {errorData?.message ||
                          "Ocorreu uma recusa ou falha temporária ao processar sua transação."}
                      </p>

                      {errorData?.isScriptBlocked && (
                        <div className="mp-error-tip">
                          <strong>Como liberar o checkout:</strong>
                          <p>
                            No Brave, clique no ícone do escudo na barra de
                            endereços e desative &ldquo;Shields&rdquo;. Em
                            extensões como AdBlock ou uBlock Origin, pause o
                            bloqueio para esta página.
                          </p>
                        </div>
                      )}

                      {(errorData?.code || errorData?.cause) && (
                        <p className="mp-error-code">
                          Referência:{" "}
                          <code>{errorData.code || errorData.cause}</code>
                        </p>
                      )}

                      <div className="mp-state-actions">
                        <button
                          type="button"
                          className="mp-btn-primary"
                          onClick={handleRetryPayment}
                        >
                          Tentar novamente
                        </button>
                        <button
                          type="button"
                          className="mp-btn-ghost"
                          onClick={handleClose}
                        >
                          Fechar
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
