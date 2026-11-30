export type PaymentUiState = "brick" | "pix" | "approved" | "error";

export interface PaymentBrickSubmitPayload {
  idPedido: string;
  conversaId: string;
  mensagemId: string;
  tituloServico: string;
  valorPedido: number;
  paymentType: string;
  selectedPaymentMethod: string;
  formData: Record<string, unknown>;
}

export interface PixPaymentDetails {
  qrCode: string;
  qrCodeBase64?: string;
  ticketUrl?: string;
  expiresAt?: string;
  paymentId?: string;
}

export interface PaymentApprovedDetails {
  idPedido: string;
  conversaId: string;
  mensagemId: string;
  valorPedido: number;
  paymentId?: string;
  paymentMethodLabel?: string;
  approvedAt?: string;
  proposal?: unknown;
  confirmationMessage?: unknown;
  statusProjeto?: string;
}

export interface PaymentErrorDetails {
  title?: string;
  message: string;
  code?: string;
  cause?: string;
  isScriptBlocked?: boolean;
}

export type PaymentSubmissionResult =
  | {
      status: "approved";
      paymentId?: string;
      paymentMethodLabel?: string;
      approvedAt?: string;
      proposal?: unknown;
      confirmationMessage?: unknown;
      statusProjeto?: string;
    }
  | {
      status: "pending_pix";
      pix: PixPaymentDetails;
    }
  | {
      status: "rejected" | "error";
      message: string;
      code?: string;
    };

export type PaymentPixStatusResult =
  | {
      status: "approved";
      paymentId?: string;
      paymentMethodLabel?: string;
      approvedAt?: string;
      proposal?: unknown;
      confirmationMessage?: unknown;
      statusProjeto?: string;
    }
  | {
      status: "pending";
    }
  | {
      status: "rejected";
      message: string;
      code?: string;
    };

export interface PagamentoProps {
  isOpen: boolean;
  onClose: () => void;
  idPedido: string;
  conversaId: string;
  mensagemId: string;
  tituloServico: string;
  descricaoServico: string;
  valorPedido: number;
  payerEmail?: string;
  onSubmitPayment?: (
    payload: PaymentBrickSubmitPayload,
  ) => Promise<PaymentSubmissionResult | void>;
  onCheckPixStatus?: (paymentId: string) => Promise<PaymentPixStatusResult>;
  onPaymentSuccess?: (details: PaymentApprovedDetails) => void;
  onPaymentError?: (error: PaymentErrorDetails) => void;
  initialUiState?: PaymentUiState;
  initialPixData?: PixPaymentDetails | null;
}
