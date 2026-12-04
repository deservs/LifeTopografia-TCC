import {
  useState,
  useTransition,
  useEffect,
  useRef,
  type ChangeEvent,
  type DragEvent,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import useOcrPipeline from "../../hook/useOcrPipeline";
import DxfViewer from "../../components/DxfViewer/DxfViewer";
import {
  getFileDownloadUrlApi,
  uploadChatFile3Step,
} from "../Chat/chat.service";
import {
  extrairInformacoes,
  separarTerrenos,
  type TerrenoExtraido,
  type TerrenosExtraidosLista,
} from "../../utils/pdfConversor/textSanitizer";
import {
  validarGeometria,
  type ResultadoValidacao,
} from "../../utils/pdfConversor/validarGeometria";
import {
  gerarDXFString,
  gerarDXFStringMultiplosTerrenos,
  type OpcoesGeracaoDXF,
  type ResultadoGeracaoDXF,
} from "../../utils/pdfConversor/drawDXF";
import {
  getPdfPageCount,
  type PageRange,
} from "../../utils/pdfConversor/pdfConvert";

interface ChatNavigationState {
  fromChatArquivoId?: string;
  conversaId?: string;
  fileName?: string;
}

interface PendingDxfPreview {
  dxfContent: string;
  fileName: string;
  aproximado: boolean;
  avisos: string[];
  label: string;
}

function triggerLocalDxfDownload(content: string, fileName: string) {
  const blob = new Blob([content], { type: "application/dxf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function EnviarArquivos() {
  const ocrPipeline = useOcrPipeline();
  const [, startTransition] = useTransition();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const navState = (location.state as ChatNavigationState | null) ?? null;
  const initialChatArquivoId =
    navState?.fromChatArquivoId || searchParams.get("chatArquivoId") || null;
  const initialConversaId =
    navState?.conversaId || searchParams.get("conversaId") || null;
  const initialChatFileName = navState?.fileName || null;

  const [chatConversaId] = useState<string | null>(initialConversaId);
  const [carregandoDoChat, setCarregandoDoChat] = useState<boolean>(
    Boolean(initialChatArquivoId),
  );
  const [erroCargaChat, setErroCargaChat] = useState<string | null>(null);
  const pendingChatFileRef = useRef<{
    id: string;
    fileName: string | null;
  } | null>(
    initialChatArquivoId
      ? { id: initialChatArquivoId, fileName: initialChatFileName }
      : null,
  );
  const previewSectionRef = useRef<HTMLDivElement | null>(null);

  const [pendingDxfPreview, setPendingDxfPreview] =
    useState<PendingDxfPreview | null>(null);
  const [gerandoPreviewDxf, setGerandoPreviewDxf] = useState(false);
  const [enviandoDxfChat, setEnviandoDxfChat] = useState(false);
  const [dxfEnviadoChat, setDxfEnviadoChat] = useState<{
    fileName: string;
  } | null>(null);
  const [erroEnvioDxf, setErroEnvioDxf] = useState<string | null>(null);

  // Estados do arquivo
  const [arquivoFile, setArquivoFile] = useState<File | null>(null);
  const [arquivoNome, setArquivoNome] = useState<string>("");
  const [tamanhoBytes, setTamanhoBytes] = useState<number>(0);
  const [totalPaginas, setTotalPaginas] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [mostrarPdfNoResultado, setMostrarPdfNoResultado] = useState(true);

  // Etapa do fluxo: "upload" -> "configuracao" -> "resultado"
  const [etapa, setEtapa] = useState<"upload" | "configuracao" | "resultado">(
    "upload",
  );

  // Configurações do usuário antes de processar
  // Bloco 1: Seleção manual de intervalos obrigatória
  const [intervalos, setIntervalos] = useState<PageRange[]>([
    { start: 1, end: 1 },
  ]);
  // Bloco 2: Quantidade explícita de terrenos ("um" = 1 ou "multiplos" >= 2)
  const [modoTerrenos, setModoTerrenos] = useState<"um" | "multiplos">("um");
  const [qtdTerrenosInformada, setQtdTerrenosInformada] = useState<number>(2);
  const [forcarOcrManual, setForcarOcrManual] = useState<boolean>(false);

  // Estados dos terrenos identificados e processados
  const [terrenos, setTerrenos] = useState<
    TerrenosExtraidosLista | TerrenoExtraido[]
  >([]);
  const [expectedLotsCountFinal, setExpectedLotsCountFinal] =
    useState<number>(1);
  const [divergenciaDetectada, setDivergenciaDetectada] =
    useState<boolean>(false);
  const [validacoes, setValidacoes] = useState<
    Record<string, ResultadoValidacao>
  >({});
  const [terrenoAtivoIndex, setTerrenoAtivoIndex] = useState<number>(0);
  const [abaAtivaDetalhe, setAbaAtivaDetalhe] = useState<
    "dados" | "validacao" | "texto"
  >("dados");
  const [resultadoDxf, setResultadoDxf] = useState<ResultadoGeracaoDXF | null>(
    null,
  );

  // Cleanup e criação da URL do Blob do PDF
  useEffect(() => {
    if (!arquivoFile) {
      setPdfBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(arquivoFile);
    setPdfBlobUrl(url);

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [arquivoFile]);

  // Opções para geração de DXF
  const [opcoesDxf] = useState<OpcoesGeracaoDXF>({
    incluirVertices: true,
    incluirIdentificacao: true,
    incluirMedidas: true,
    incluirAzimutes: true,
    incluirConfrontacoes: true,
  });

  // 1. ANÁLISE INICIAL DO PDF AO SELECIONAR (sem rodar OCR)
  const handleSelecionarArquivo = async (file: File) => {
    if (!file || file.type !== "application/pdf") {
      alert("Por favor, selecione um arquivo no formato PDF.");
      return;
    }

    setArquivoFile(file);
    setArquivoNome(file.name);
    setTamanhoBytes(file.size);
    setTerrenos([]);
    setValidacoes({});
    setResultadoDxf(null);
    setPendingDxfPreview(null);
    setDxfEnviadoChat(null);
    setErroEnvioDxf(null);
    setDivergenciaDetectada(false);
    ocrPipeline.limpar();

    try {
      const count = await getPdfPageCount(file);
      setTotalPaginas(count);
      setIntervalos([{ start: 1, end: count }]);
      setEtapa("configuracao");
    } catch (err) {
      console.error("Erro ao analisar páginas do PDF:", err);
      setTotalPaginas(1);
      setIntervalos([{ start: 1, end: 1 }]);
      setEtapa("configuracao");
    }
  };

  const handleInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    setErroCargaChat(null);
    const file = event.target.files?.[0];
    if (file) void handleSelecionarArquivo(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    setErroCargaChat(null);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleSelecionarArquivo(file);
  };

  // Carrega automaticamente PDF vindo do atendimento do chat
  useEffect(() => {
    const target = pendingChatFileRef.current;
    if (!target) return;

    let cancelled = false;
    const controller = new AbortController();

    async function loadFromChat() {
      if (!target) return;
      setCarregandoDoChat(true);
      setErroCargaChat(null);

      try {
        const { downloadUrl, nomeArquivo } = await getFileDownloadUrlApi(
          target.id,
        );
        if (cancelled) return;

        const pdfResponse = await fetch(downloadUrl, {
          signal: controller.signal,
        });
        if (!pdfResponse.ok) {
          throw new Error(
            "Não foi possível baixar o arquivo PDF do atendimento.",
          );
        }

        const blob = await pdfResponse.blob();
        if (cancelled) return;

        const resolvedName = target.fileName || nomeArquivo || "matricula.pdf";
        const pdfFile = new File([blob], resolvedName, {
          type: "application/pdf",
        });

        await handleSelecionarArquivo(pdfFile);
        if (cancelled) return;

        pendingChatFileRef.current = null;
        setCarregandoDoChat(false);
        navigate(location.pathname, { replace: true, state: null });
      } catch (err) {
        if (
          cancelled ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        pendingChatFileRef.current = null;
        setErroCargaChat(
          err instanceof Error
            ? err.message
            : "Não foi possível carregar o PDF do atendimento.",
        );
        setCarregandoDoChat(false);
        setEtapa("upload");
        navigate(location.pathname, { replace: true, state: null });
      }
    }

    void loadFromChat();

    return () => {
      cancelled = true;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gerenciamento dos intervalos de páginas
  const adicionarIntervalo = () => {
    setIntervalos((prev) => [...prev, { start: 1, end: totalPaginas || 1 }]);
  };

  const removerIntervalo = (index: number) => {
    if (intervalos.length <= 1) {
      alert("É necessário manter pelo menos um intervalo de páginas.");
      return;
    }
    setIntervalos((prev) => prev.filter((_, idx) => idx !== index));
  };

  const atualizarIntervalo = (
    index: number,
    campo: "start" | "end",
    valor: number,
  ) => {
    const valNumerico = isNaN(valor) ? 1 : valor;
    setIntervalos((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, [campo]: valNumerico } : item,
      ),
    );
  };

  // 2. INICIAR PROCESSAMENTO DO DOCUMENTO
  const handleIniciarProcessamento = async () => {
    if (!arquivoFile) return;

    // Validação estrita de cada intervalo: 1 <= start <= end <= totalPaginas
    for (let i = 0; i < intervalos.length; i++) {
      const inv = intervalos[i];
      if (inv.start < 1 || inv.end < inv.start || inv.end > totalPaginas) {
        alert(
          `Intervalo ${i + 1} inválido: página ${inv.start} até ${inv.end}.\n` +
            `O documento possui ${totalPaginas} página(s). É obrigatório que 1 <= início <= fim <= ${totalPaginas}.`,
        );
        return;
      }
    }

    const expectedLotsCount =
      modoTerrenos === "um" ? 1 : Math.max(2, qtdTerrenosInformada);
    setExpectedLotsCountFinal(expectedLotsCount);
    setPendingDxfPreview(null);
    setDxfEnviadoChat(null);
    setErroEnvioDxf(null);
    setResultadoDxf(null);

    try {
      const textoCompleto = await ocrPipeline.executarTarefa(arquivoFile, {
        pageRanges: intervalos,
        expectedLotsCount,
        forcarOcr: forcarOcrManual,
      });

      if (textoCompleto) {
        startTransition(() => {
          const terrenosExtraidos = separarTerrenos(textoCompleto, {
            expectedLotsCount,
          });
          const mapaValidacoes: Record<string, ResultadoValidacao> = {};

          for (const t of terrenosExtraidos) {
            mapaValidacoes[t.id] = validarGeometria(t.resultado);
          }

          setTerrenos(terrenosExtraidos);
          setDivergenciaDetectada(
            terrenosExtraidos.divergenciaQtd ||
              terrenosExtraidos.length !== expectedLotsCount,
          );
          setValidacoes(mapaValidacoes);
          setTerrenoAtivoIndex(0);
          setEtapa("resultado");
        });
      }
    } catch (err) {
      console.error("Falha ao executar pipeline de leitura:", err);
    }
  };

  // Reprocessar texto editado de um terreno específico
  const handleAtualizarTextoTerreno = (id: string, novoTexto: string) => {
    const novoResultado = extrairInformacoes(novoTexto);
    const novaValidacao = validarGeometria(novoResultado);

    setTerrenos((prev) =>
      prev.map((t) =>
        t.id === id
          ? { ...t, textoOriginal: novoTexto, resultado: novoResultado }
          : t,
      ),
    );

    setValidacoes((prev) => ({
      ...prev,
      [id]: novaValidacao,
    }));
    setResultadoDxf(null);
    setPendingDxfPreview(null);
    setDxfEnviadoChat(null);
    setErroEnvioDxf(null);
  };

  // GERAÇÃO DE DXF (Etapa 1: apenas gera preview em tela sem download nem upload automático)
  const handleDownloadDxfIndividual = async (terreno: TerrenoExtraido) => {
    const val = validacoes[terreno.id];
    if (!val || !val.resumo.permiteGeracaoDXF || gerandoPreviewDxf) return;

    setGerandoPreviewDxf(true);
    setErroEnvioDxf(null);
    setDxfEnviadoChat(null);
    setResultadoDxf(null);

    try {
      const nomeBase = arquivoNome.replace(/\.pdf$/i, "").trim() || "matricula";
      const fileName = `${nomeBase}_${terreno.id}.dxf`;
      const { stringDxf, avisos } = await gerarDXFString(
        terreno.resultado,
        val,
        {
          ...opcoesDxf,
          nomeArquivo: fileName,
        },
      );

      if (val.resumo.possuiDivergencias) {
        avisos.push(
          `O memorial possui divergências registradas (${val.resumo.avisos} aviso(s), ${val.resumo.erros} erro(s)).`,
        );
      }

      setPendingDxfPreview({
        dxfContent: stringDxf,
        fileName,
        aproximado: val.resumo.dxfAproximado,
        avisos,
        label: terreno.titulo,
      });

      setTimeout(() => {
        previewSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      }, 60);
    } catch (error) {
      setErroEnvioDxf(
        error instanceof Error
          ? error.message
          : "Falha ao gerar pré-visualização do DXF.",
      );
    } finally {
      setGerandoPreviewDxf(false);
    }
  };

  const handleDownloadDxfUnificado = async () => {
    if (gerandoPreviewDxf) return;

    const itensValidos = terrenos
      .map((t) => ({
        id: t.id,
        titulo: t.titulo,
        dados: t.resultado,
        validacao: validacoes[t.id],
      }))
      .filter((item) => item.validacao?.resumo.permiteGeracaoDXF);

    if (itensValidos.length === 0) {
      setErroEnvioDxf(
        "Nenhum dos terrenos identificados possui dados suficientes para gerar DXF.",
      );
      return;
    }

    setGerandoPreviewDxf(true);
    setErroEnvioDxf(null);
    setDxfEnviadoChat(null);
    setResultadoDxf(null);

    try {
      const nomeBase = arquivoNome.replace(/\.pdf$/i, "").trim() || "matricula";
      const fileName = `${nomeBase}_todos_terrenos.dxf`;
      const { stringDxf, avisos } = await gerarDXFStringMultiplosTerrenos(
        itensValidos,
        {
          ...opcoesDxf,
          nomeArquivo: fileName,
        },
      );

      setPendingDxfPreview({
        dxfContent: stringDxf,
        fileName,
        aproximado: itensValidos.some(
          (item) => item.validacao.resumo.dxfAproximado,
        ),
        avisos,
        label: `Unificado (${itensValidos.length} terrenos)`,
      });

      setTimeout(() => {
        previewSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "nearest",
        });
      }, 60);
    } catch (error) {
      setErroEnvioDxf(
        error instanceof Error
          ? error.message
          : "Falha ao gerar pré-visualização do DXF unificado.",
      );
    } finally {
      setGerandoPreviewDxf(false);
    }
  };

  const handleRecusarPreview = () => {
    if (enviandoDxfChat) return;
    setPendingDxfPreview(null);
    setErroEnvioDxf(null);
    setDxfEnviadoChat(null);
    setEtapa("configuracao");
  };

  const handleAprovarEBaixarLocal = () => {
    if (!pendingDxfPreview) return;
    const safeName = pendingDxfPreview.fileName.toLowerCase().endsWith(".dxf")
      ? pendingDxfPreview.fileName
      : `${pendingDxfPreview.fileName}.dxf`;

    triggerLocalDxfDownload(pendingDxfPreview.dxfContent, safeName);
    setResultadoDxf({
      sucesso: true,
      mensagem: pendingDxfPreview.aproximado
        ? "DXF aprovado e baixado com ressalvas/aproximações."
        : "Arquivo DXF aprovado e baixado com sucesso.",
      aproximado: pendingDxfPreview.aproximado,
      avisos: pendingDxfPreview.avisos,
    });
  };

  const handleAprovarEEnviarNoChat = async () => {
    if (!pendingDxfPreview || !chatConversaId || enviandoDxfChat) return;

    const safeName = pendingDxfPreview.fileName.toLowerCase().endsWith(".dxf")
      ? pendingDxfPreview.fileName
      : `${pendingDxfPreview.fileName}.dxf`;

    const dxfFile = new File([pendingDxfPreview.dxfContent], safeName, {
      type: "application/dxf",
    });

    setEnviandoDxfChat(true);
    setErroEnvioDxf(null);

    try {
      await uploadChatFile3Step(chatConversaId, dxfFile);
      setDxfEnviadoChat({ fileName: safeName });
      setResultadoDxf({
        sucesso: true,
        mensagem: `Desenho aprovado e enviado ao atendimento (${safeName}).`,
        aproximado: pendingDxfPreview.aproximado,
        avisos: pendingDxfPreview.avisos,
      });
    } catch (error) {
      setErroEnvioDxf(
        error instanceof Error
          ? error.message
          : "Erro ao enviar o arquivo DXF para o chat.",
      );
    } finally {
      setEnviandoDxfChat(false);
    }
  };

  const formatarTamanho = (bytes: number) => {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  const corBadgeFormato = (formato?: string) => {
    switch (formato) {
      case "georreferenciada":
        return { bg: "#e6fffa", text: "#047857", border: "#10b981" };
      case "convencional":
        return { bg: "#eff6ff", text: "#1d4ed8", border: "#3b82f6" };
      case "mista":
        return { bg: "#f5f3ff", text: "#6d28d9", border: "#8b5cf6" };
      default:
        return { bg: "#fff1f2", text: "#be123c", border: "#f43f5e" };
    }
  };

  const terrenoAtivo = terrenos[terrenoAtivoIndex];
  const validacaoAtiva = terrenoAtivo ? validacoes[terrenoAtivo.id] : null;

  return (
    <>
      <title>Extração de Matrícula e DXF - Life Topografia</title>
      <meta
        name="description"
        content="Ferramenta de extração de dados de matrícula em PDF e geração de arquivos DXF da Life Topografia."
      />
      <div
        style={{
          width: "100%",
          maxWidth: "1350px",
          margin: "0 auto",
          padding: "clamp(14px, 3vw, 24px) clamp(12px, 2.5vw, 16px)",
          fontFamily: '"Poppins", sans-serif',
          color: "#1f2937",
          minWidth: 0,
          boxSizing: "border-box",
          overflowX: "clip",
        }}
      >
        {/* Cabeçalho */}
        <header
          style={{
            marginBottom: "clamp(16px, 3vw, 24px)",
            borderBottom: "1px solid #e5e7eb",
            paddingBottom: "clamp(12px, 2vw, 16px)",
          }}
        >
          <h1
            style={{
              fontSize: "clamp(1.25rem, 4vw, 1.625rem)",
              fontWeight: "700",
              color: "#111827",
              margin: "0 0 6px 0",
              lineHeight: 1.25,
              overflowWrap: "break-word",
            }}
          >
            Leitura de Matrículas e Geração de DXF
          </h1>
          <p
            style={{
              margin: 0,
              color: "#6b7280",
              fontSize: "clamp(0.875rem, 2.2vw, 0.9375rem)",
              lineHeight: 1.5,
            }}
          >
            Visualização integrada do documento PDF, seleção manual de
            intervalos de páginas e extração isolada de múltiplos terrenos.
          </p>
        </header>

        {/* 1. ETAPA DE UPLOAD */}
        {etapa === "upload" &&
          (carregandoDoChat ? (
            <div
              role="status"
              aria-live="polite"
              style={{
                border: "2px dashed #93c5fd",
                borderRadius: "12px",
                padding: "clamp(28px, 6vw, 48px) clamp(14px, 3vw, 20px)",
                textAlign: "center",
                backgroundColor: "#eff6ff",
                marginBottom: "24px",
              }}
            >
              <div style={{ fontSize: "42px", marginBottom: "12px" }}>⏳</div>
              <h3
                style={{
                  fontSize: "clamp(1rem, 3vw, 1.125rem)",
                  fontWeight: "600",
                  margin: "0 0 6px 0",
                  color: "#1e40af",
                  lineHeight: 1.35,
                  overflowWrap: "break-word",
                }}
              >
                Carregando matrícula do atendimento...
              </h3>
              <p
                style={{
                  fontSize: "clamp(0.8125rem, 2vw, 0.875rem)",
                  color: "#475569",
                  margin: 0,
                  lineHeight: 1.5,
                }}
              >
                Baixando e preparando o PDF para leitura e seleção de páginas.
              </p>
            </div>
          ) : (
            <>
              {erroCargaChat && (
                <div
                  role="alert"
                  style={{
                    backgroundColor: "#fef2f2",
                    border: "1px solid #fecaca",
                    color: "#b91c1c",
                    borderRadius: "8px",
                    padding: "12px 14px",
                    marginBottom: "16px",
                    fontSize: "14px",
                    fontWeight: "500",
                    overflowWrap: "anywhere",
                  }}
                >
                  {erroCargaChat}
                </div>
              )}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                style={{
                  border: `2px dashed ${isDragging ? "#3b82f6" : "#cbd5e1"}`,
                  borderRadius: "12px",
                  padding: "clamp(28px, 6vw, 48px) clamp(14px, 3vw, 20px)",
                  textAlign: "center",
                  backgroundColor: isDragging ? "#f0f9ff" : "#f8fafc",
                  transition: "all 0.2s ease",
                  cursor: "pointer",
                  marginBottom: "24px",
                }}
              >
                <input
                  type="file"
                  id="pdf-upload-input"
                  accept="application/pdf"
                  onChange={handleInputChange}
                  style={{ display: "none" }}
                />
                <label
                  htmlFor="pdf-upload-input"
                  style={{ cursor: "pointer", display: "block" }}
                >
                  <h3
                    style={{
                      fontSize: "clamp(1rem, 3vw, 1.125rem)",
                      fontWeight: "600",
                      margin: "0 0 6px 0",
                      color: "#374151",
                      lineHeight: 1.35,
                      overflowWrap: "break-word",
                    }}
                  >
                    Clique ou arraste a Matrícula Imobiliária em PDF aqui
                  </h3>
                  <p
                    style={{
                      fontSize: "clamp(0.8125rem, 2vw, 0.875rem)",
                      color: "#6b7280",
                      margin: 0,
                      lineHeight: 1.5,
                    }}
                  >
                    O PDF será exibido na tela para você consultar as páginas e
                    indicar os memoriais.
                  </p>
                </label>
              </div>
            </>
          ))}

        {/* 2. ETAPA DE CONFIGURAÇÃO (PDF Viewer Lado a Lado com Seleção Manual de Intervalos e Terrenos) */}
        {etapa === "configuracao" && (
          <div
            style={{
              background: "#ffffff",
              border: "1px solid #e5e7eb",
              borderRadius: "12px",
              padding: "clamp(14px, 3vw, 20px)",
              marginBottom: "28px",
              boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
              minWidth: 0,
              maxWidth: "100%",
            }}
          >
            {/* Barra de Informações do Arquivo */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "12px",
                paddingBottom: "16px",
                borderBottom: "1px solid #f3f4f6",
                marginBottom: "20px",
              }}
            >
              <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                <span
                  style={{
                    fontSize: "11px",
                    fontWeight: "700",
                    color: "#6b7280",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Documento Carregado
                </span>
                <h2
                  style={{
                    fontSize: "clamp(0.95rem, 2.5vw, 1.0625rem)",
                    fontWeight: "700",
                    margin: "2px 0 0 0",
                    color: "#111827",
                    overflowWrap: "anywhere",
                    wordBreak: "break-word",
                    lineHeight: 1.3,
                  }}
                >
                  {arquivoNome}
                </h2>
              </div>
              <div
                style={{
                  display: "flex",
                  gap: "8px 12px",
                  alignItems: "center",
                  flexWrap: "wrap",
                }}
              >
                <span
                  style={{
                    background: "#eff6ff",
                    color: "#1d4ed8",
                    padding: "6px 12px",
                    borderRadius: "6px",
                    fontSize: "clamp(12px, 2vw, 14px)",
                    fontWeight: "700",
                    whiteSpace: "nowrap",
                  }}
                >
                  Total: {totalPaginas} página{totalPaginas !== 1 ? "s" : ""}
                </span>
                <span style={{ color: "#9ca3af", fontSize: "13px" }}>
                  ({formatarTamanho(tamanhoBytes)})
                </span>
              </div>
            </div>

            {/* Grid Principal: Visualizador do PDF + Painel de Parâmetros */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns:
                  "repeat(auto-fit, minmax(min(100%, 380px), 1fr))",
                gap: "clamp(16px, 2.5vw, 24px)",
                alignItems: "start",
              }}
            >
              {/* Coluna 1: Visualizador de PDF Embutido */}
              <div
                style={{
                  background: "#f8fafc",
                  borderRadius: "8px",
                  border: "1px solid #e2e8f0",
                  padding: "clamp(10px, 2vw, 14px)",
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "4px 10px",
                    marginBottom: "10px",
                  }}
                >
                  <span
                    style={{
                      fontSize: "13px",
                      fontWeight: "700",
                      color: "#334155",
                    }}
                  >
                    Consulta do PDF ({totalPaginas} pág
                    {totalPaginas !== 1 ? "s" : ""})
                  </span>
                  <span style={{ fontSize: "11px", color: "#64748b" }}>
                    Use o visualizador para localizar as páginas das descrições
                  </span>
                </div>
                {pdfBlobUrl ? (
                  <iframe
                    src={pdfBlobUrl}
                    title="Consulta do PDF"
                    style={{
                      display: "block",
                      width: "100%",
                      maxWidth: "100%",
                      height: "clamp(300px, 55vh, 580px)",
                      border: "1px solid #cbd5e1",
                      borderRadius: "6px",
                      background: "#ffffff",
                    }}
                  />
                ) : (
                  <div
                    style={{
                      height: "clamp(240px, 40vh, 400px)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: "#94a3b8",
                      textAlign: "center",
                      padding: "16px",
                    }}
                  >
                    Carregando visualizador do PDF...
                  </div>
                )}
              </div>

              {/* Coluna 2: Parâmetros Manuais Obrigatórios */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "clamp(14px, 2vw, 20px)",
                  minWidth: 0,
                }}
              >
                {/* Bloco 1: Intervalos de Páginas Obrigatórios */}
                <div
                  style={{
                    background: "#f9fafb",
                    padding: "clamp(12px, 2.5vw, 18px)",
                    borderRadius: "8px",
                    border: "1px solid #e5e7eb",
                    minWidth: 0,
                  }}
                >
                  <h3
                    style={{
                      fontSize: "15px",
                      fontWeight: "700",
                      color: "#111827",
                      margin: "0 0 6px 0",
                    }}
                  >
                    1. Intervalos de Páginas para Leitura
                  </h3>
                  <p
                    style={{
                      fontSize: "13px",
                      color: "#4b5563",
                      margin: "0 0 14px 0",
                      lineHeight: 1.45,
                    }}
                  >
                    Informe onde estão as descrições dos terrenos. Apenas as
                    páginas especificadas serão lidas e processadas.
                  </p>

                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    {intervalos.map((inv, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: "8px 10px",
                          background: "#ffffff",
                          padding: "10px 12px",
                          borderRadius: "6px",
                          border: "1px solid #e2e8f0",
                        }}
                      >
                        <span
                          style={{
                            fontSize: "13px",
                            fontWeight: "600",
                            color: "#374151",
                          }}
                        >
                          Intervalo {idx + 1}:
                        </span>
                        <span style={{ fontSize: "13px", color: "#4b5563" }}>
                          De pág:
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={totalPaginas}
                          value={inv.start}
                          onChange={(e) =>
                            atualizarIntervalo(
                              idx,
                              "start",
                              Number(e.target.value),
                            )
                          }
                          style={{
                            width: "64px",
                            minHeight: "36px",
                            padding: "6px 8px",
                            borderRadius: "4px",
                            border: "1px solid #d1d5db",
                            fontSize: "14px",
                            fontWeight: "600",
                            textAlign: "center",
                          }}
                        />
                        <span style={{ fontSize: "13px", color: "#4b5563" }}>
                          até:
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={totalPaginas}
                          value={inv.end}
                          onChange={(e) =>
                            atualizarIntervalo(
                              idx,
                              "end",
                              Number(e.target.value),
                            )
                          }
                          style={{
                            width: "64px",
                            minHeight: "36px",
                            padding: "6px 8px",
                            borderRadius: "4px",
                            border: "1px solid #d1d5db",
                            fontSize: "14px",
                            fontWeight: "600",
                            textAlign: "center",
                          }}
                        />
                        {intervalos.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removerIntervalo(idx)}
                            style={{
                              background: "#fee2e2",
                              border: "1px solid #fca5a5",
                              color: "#b91c1c",
                              borderRadius: "4px",
                              padding: "4px 10px",
                              minHeight: "34px",
                              cursor: "pointer",
                              fontSize: "13px",
                              fontWeight: "600",
                              marginLeft: "auto",
                              whiteSpace: "nowrap",
                            }}
                            title="Remover este intervalo"
                          >
                            ✕ Remover
                          </button>
                        )}
                      </div>
                    ))}

                    <button
                      type="button"
                      onClick={adicionarIntervalo}
                      style={{
                        alignSelf: "flex-start",
                        maxWidth: "100%",
                        background: "#ffffff",
                        border: "1px dashed #2563eb",
                        borderRadius: "6px",
                        padding: "8px 14px",
                        minHeight: "36px",
                        fontSize: "13px",
                        fontWeight: "600",
                        color: "#2563eb",
                        cursor: "pointer",
                        marginTop: "4px",
                        whiteSpace: "normal",
                        textAlign: "left",
                      }}
                    >
                      + Adicionar outro intervalo de páginas
                    </button>
                  </div>
                </div>

                {/* Bloco 2: Quantidade Explícita de Terrenos */}
                <div
                  style={{
                    background: "#f9fafb",
                    padding: "clamp(12px, 2.5vw, 18px)",
                    borderRadius: "8px",
                    border: "1px solid #e5e7eb",
                    minWidth: 0,
                  }}
                >
                  <h3
                    style={{
                      fontSize: "15px",
                      fontWeight: "700",
                      color: "#111827",
                      margin: "0 0 6px 0",
                    }}
                  >
                    2. Quantos terrenos estão descritos neste documento?
                  </h3>
                  <p
                    style={{
                      fontSize: "13px",
                      color: "#4b5563",
                      margin: "0 0 12px 0",
                      lineHeight: 1.45,
                    }}
                  >
                    Indique a quantidade esperada para segmentar com precisão as
                    descrições.
                  </p>

                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <label
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "10px",
                        fontSize: "14px",
                        cursor: "pointer",
                        background:
                          modoTerrenos === "um" ? "#eff6ff" : "#ffffff",
                        border: `1px solid ${modoTerrenos === "um" ? "#3b82f6" : "#e5e7eb"}`,
                        padding: "10px 14px",
                        borderRadius: "6px",
                      }}
                    >
                      <input
                        type="radio"
                        name="modoTerrenos"
                        checked={modoTerrenos === "um"}
                        onChange={() => setModoTerrenos("um")}
                        style={{ flexShrink: 0, marginTop: "3px" }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ fontWeight: "700" }}>
                          Um terreno (1)
                        </span>
                        <p
                          style={{
                            margin: "2px 0 0 0",
                            fontSize: "12px",
                            color: "#6b7280",
                            lineHeight: 1.4,
                          }}
                        >
                          O documento descreve uma única gleba, lote ou imóvel.
                        </p>
                      </div>
                    </label>

                    <label
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                        fontSize: "14px",
                        cursor: "pointer",
                        background:
                          modoTerrenos === "multiplos" ? "#eff6ff" : "#ffffff",
                        border: `1px solid ${modoTerrenos === "multiplos" ? "#3b82f6" : "#e5e7eb"}`,
                        padding: "10px 14px",
                        borderRadius: "6px",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: "10px",
                        }}
                      >
                        <input
                          type="radio"
                          name="modoTerrenos"
                          checked={modoTerrenos === "multiplos"}
                          onChange={() => setModoTerrenos("multiplos")}
                          style={{ flexShrink: 0, marginTop: "3px" }}
                        />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <span style={{ fontWeight: "700" }}>
                            Mais de um terreno
                          </span>
                          <p
                            style={{
                              margin: "2px 0 0 0",
                              fontSize: "12px",
                              color: "#6b7280",
                              lineHeight: 1.4,
                            }}
                          >
                            Segmentar individualmente descrições de
                            desmembramentos, múltiplos lotes ou glebas.
                          </p>
                        </div>
                      </div>

                      {modoTerrenos === "multiplos" && (
                        <div
                          style={{
                            paddingLeft: "clamp(0px, 4vw, 26px)",
                            paddingTop: "6px",
                            display: "flex",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: "8px",
                          }}
                        >
                          <span
                            style={{
                              fontSize: "13px",
                              fontWeight: "600",
                              color: "#374151",
                            }}
                          >
                            Quantidade de terrenos (obrigatório):
                          </span>
                          <input
                            type="number"
                            min={2}
                            max={100}
                            value={qtdTerrenosInformada}
                            onChange={(e) =>
                              setQtdTerrenosInformada(
                                Math.max(2, Number(e.target.value) || 2),
                              )
                            }
                            style={{
                              width: "70px",
                              minHeight: "34px",
                              padding: "4px 8px",
                              borderRadius: "4px",
                              border: "1px solid #3b82f6",
                              fontSize: "14px",
                              fontWeight: "700",
                              textAlign: "center",
                            }}
                          />
                        </div>
                      )}
                    </label>
                  </div>

                  {/* Opção avançada de OCR */}
                  <div
                    style={{
                      marginTop: "14px",
                      paddingTop: "12px",
                      borderTop: "1px dashed #e5e7eb",
                    }}
                  >
                    <label
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "8px",
                        fontSize: "13px",
                        color: "#4b5563",
                        cursor: "pointer",
                        lineHeight: 1.4,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={forcarOcrManual}
                        onChange={(e) => setForcarOcrManual(e.target.checked)}
                        style={{ flexShrink: 0, marginTop: "3px" }}
                      />
                      <span style={{ minWidth: 0, flex: 1 }}>
                        Forçar reconhecimento visual via PaddleOCR (caso o texto
                        nativo esteja corrompido)
                      </span>
                    </label>
                  </div>
                </div>

                {/* Botão de Ação */}
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={handleIniciarProcessamento}
                    disabled={ocrPipeline.status === "carregando"}
                    style={{
                      background: "#2563eb",
                      color: "#ffffff",
                      border: "none",
                      padding: "12px clamp(14px, 3vw, 28px)",
                      minHeight: "44px",
                      borderRadius: "8px",
                      fontSize: "clamp(14px, 2.5vw, 15px)",
                      fontWeight: "700",
                      lineHeight: 1.3,
                      cursor:
                        ocrPipeline.status === "carregando"
                          ? "not-allowed"
                          : "pointer",
                      boxShadow: "0 2px 4px rgba(37,99,235,0.25)",
                      width: "100%",
                    }}
                  >
                    Iniciar Leitura das Páginas Selecionadas
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* BARRA DE PROGRESSO / STATUS */}
        {ocrPipeline.status === "carregando" && (
          <div
            style={{
              background: "#eff6ff",
              border: "1px solid #bfdbfe",
              padding: "14px clamp(14px, 2.5vw, 20px)",
              borderRadius: "8px",
              marginBottom: "24px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
              <div
                style={{
                  width: "20px",
                  height: "20px",
                  flexShrink: 0,
                  border: "3px solid #3b82f6",
                  borderTopColor: "transparent",
                  borderRadius: "50%",
                  animation: "spin 1s linear infinite",
                }}
              />
              <div style={{ minWidth: 0, flex: 1, overflowWrap: "break-word" }}>
                <p
                  style={{
                    margin: 0,
                    fontWeight: "600",
                    color: "#1e40af",
                    fontSize: "15px",
                  }}
                >
                  Processando Páginas Selecionadas...
                </p>
                <p
                  style={{
                    margin: "2px 0 0 0",
                    color: "#3b82f6",
                    fontSize: "13px",
                  }}
                >
                  {ocrPipeline.progresso}
                </p>
              </div>
            </div>
          </div>
        )}

        {ocrPipeline.status === "erro" && (
          <div
            style={{
              background: "#fef2f2",
              border: "1px solid #fecaca",
              padding: "14px clamp(14px, 2.5vw, 20px)",
              borderRadius: "8px",
              marginBottom: "24px",
              color: "#991b1b",
              overflowWrap: "break-word",
            }}
          >
            <p style={{ margin: 0, fontWeight: "600" }}>
              Erro ao processar as páginas do documento.
            </p>
            <p style={{ margin: "4px 0 0 0", fontSize: "14px" }}>
              {ocrPipeline.progresso}
            </p>
            <p style={{ margin: "4px 0 0 0", fontSize: "14px" }}>
              Recomanda-se verificar se o PDF está corrompido ou se as páginas
              selecionadas estão corretas. Tente novamente ou retorne para
              ajustar os intervalos de páginas.
            </p>
            <button
              type="button"
              onClick={() => setEtapa("configuracao")}
              style={{
                marginTop: "10px",
                background: "#fee2e2",
                border: "1px solid #fca5a5",
                color: "#991b1b",
                padding: "6px 12px",
                minHeight: "36px",
                maxWidth: "100%",
                borderRadius: "4px",
                fontSize: "13px",
                cursor: "pointer",
                fontWeight: "600",
              }}
            >
              Voltar para configuração de páginas
            </button>
          </div>
        )}

        {/* 3. ETAPA DE RESULTADOS E CONFERÊNCIA INDIVIDUAL */}
        {etapa === "resultado" && terrenos.length > 0 && (
          <div>
            {/* Alerta de Divergência de Quantidade de Terrenos (se lots.length !== expectedLotsCount) */}
            {divergenciaDetectada && (
              <div
                style={{
                  background: "#fffbeb",
                  border: "2px solid #f59e0b",
                  borderRadius: "10px",
                  padding: "clamp(12px, 2.5vw, 16px) clamp(14px, 3vw, 20px)",
                  marginBottom: "20px",
                  color: "#92400e",
                  boxShadow: "0 2px 4px rgba(245,158,11,0.1)",
                  overflowWrap: "break-word",
                }}
              >
                <div
                  style={{ display: "flex", alignItems: "center", gap: "10px" }}
                >
                  <div style={{ minWidth: 0 }}>
                    <h4
                      style={{
                        margin: 0,
                        fontSize: "16px",
                        fontWeight: "700",
                        color: "#b45309",
                      }}
                    >
                      Divergência na Quantidade de Terrenos Identificados
                    </h4>
                    <p
                      style={{
                        margin: "4px 0 0 0",
                        fontSize: "14px",
                        color: "#92400e",
                        lineHeight: 1.45,
                      }}
                    >
                      Foram identificados <strong>{terrenos.length}</strong>{" "}
                      terreno(s) na extração do texto, mas foram informados{" "}
                      <strong>{expectedLotsCountFinal}</strong> terreno(s).
                      Confira as descrições abaixo ou retorne para ajustar os
                      intervalos de páginas.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Header de Ações e Resumo Geral */}
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #e5e7eb",
                borderRadius: "12px",
                padding: "clamp(14px, 2.5vw, 18px) clamp(14px, 3vw, 20px)",
                marginBottom: "20px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "14px",
                boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
              }}
            >
              <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "6px 10px",
                  }}
                >
                  <h2
                    style={{
                      fontSize: "clamp(1rem, 3vw, 1.125rem)",
                      fontWeight: "700",
                      margin: 0,
                      color: "#111827",
                      lineHeight: 1.3,
                    }}
                  >
                    {terrenos.length > 1
                      ? `Extração Concluída: ${terrenos.length} Terrenos Identificados`
                      : "Extração Concluída: 1 Terreno Identificado"}
                  </h2>
                  <span
                    style={{
                      background: "#f3f4f6",
                      color: "#4b5563",
                      padding: "3px 8px",
                      borderRadius: "6px",
                      fontSize: "12px",
                      fontWeight: "600",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {ocrPipeline.metodoExtracao === "nativo"
                      ? "Digital Nativo"
                      : "OCR PaddleOCR"}
                  </span>
                </div>
                <p
                  style={{
                    margin: "4px 0 0 0",
                    fontSize: "13px",
                    color: "#6b7280",
                    lineHeight: 1.4,
                  }}
                >
                  Confira individualmente cada lote antes de baixar os arquivos
                  CAD/DXF.
                </p>
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "8px",
                  flexWrap: "wrap",
                  maxWidth: "100%",
                }}
              >
                <button
                  type="button"
                  onClick={() =>
                    setMostrarPdfNoResultado(!mostrarPdfNoResultado)
                  }
                  style={{
                    background: "#f3f4f6",
                    color: "#374151",
                    border: "1px solid #d1d5db",
                    padding: "8px 12px",
                    minHeight: "38px",
                    maxWidth: "100%",
                    borderRadius: "6px",
                    fontSize: "13px",
                    fontWeight: "600",
                    lineHeight: 1.3,
                    whiteSpace: "normal",
                    textAlign: "center",
                    cursor: "pointer",
                  }}
                >
                  {mostrarPdfNoResultado ? "Ocultar PDF" : "Ver PDF Original"}
                </button>

                <button
                  type="button"
                  onClick={() => setEtapa("configuracao")}
                  style={{
                    background: "#f9fafb",
                    color: "#4b5563",
                    border: "1px solid #d1d5db",
                    padding: "8px 12px",
                    minHeight: "38px",
                    maxWidth: "100%",
                    borderRadius: "6px",
                    fontSize: "13px",
                    fontWeight: "600",
                    lineHeight: 1.3,
                    whiteSpace: "normal",
                    textAlign: "center",
                    cursor: "pointer",
                  }}
                >
                  Ajustar Páginas / Configuração
                </button>

                {terrenos.length > 1 && (
                  <button
                    type="button"
                    onClick={handleDownloadDxfUnificado}
                    disabled={gerandoPreviewDxf}
                    style={{
                      backgroundColor: "#1e40af",
                      color: "#ffffff",
                      border: "none",
                      padding: "8px 14px",
                      minHeight: "38px",
                      maxWidth: "100%",
                      borderRadius: "6px",
                      fontWeight: "600",
                      fontSize: "13px",
                      lineHeight: 1.3,
                      whiteSpace: "normal",
                      textAlign: "center",
                      cursor: gerandoPreviewDxf ? "not-allowed" : "pointer",
                      boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
                    }}
                  >
                    {gerandoPreviewDxf
                      ? "Gerando desenho…"
                      : "📐 Pré-visualizar DXF Unificado (Todos os Lotes)"}
                  </button>
                )}
              </div>
            </div>

            {/* Visualizador de PDF retrátil na etapa de resultado para conferência direta */}
            {mostrarPdfNoResultado && pdfBlobUrl && (
              <div
                style={{
                  background: "#ffffff",
                  border: "1px solid #e5e7eb",
                  borderRadius: "10px",
                  padding: "clamp(10px, 2vw, 14px)",
                  marginBottom: "20px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "4px 10px",
                    marginBottom: "8px",
                  }}
                >
                  <span
                    style={{
                      fontSize: "13px",
                      fontWeight: "700",
                      color: "#374151",
                      overflowWrap: "anywhere",
                    }}
                  >
                    📄 PDF Original ({arquivoNome} - {totalPaginas} páginas)
                  </span>
                  <span style={{ fontSize: "12px", color: "#6b7280" }}>
                    Consulte os dados no documento original para confrontar com
                    a extração abaixo
                  </span>
                </div>
                <iframe
                  src={pdfBlobUrl}
                  title="Conferência do PDF Original"
                  style={{
                    display: "block",
                    width: "100%",
                    height: "clamp(260px, 45vh, 420px)",
                    border: "1px solid #d1d5db",
                    borderRadius: "6px",
                  }}
                />
              </div>
            )}

            {/* Etapa 1: Portão de Conferência Visual do DXF */}
            {pendingDxfPreview && (
              <div
                ref={previewSectionRef}
                style={{
                  background: "#ffffff",
                  border: "2px solid #2563eb",
                  borderRadius: "12px",
                  padding: "clamp(12px, 3vw, 20px)",
                  marginBottom: "20px",
                  boxShadow: "0 4px 12px rgba(37, 99, 235, 0.12)",
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "10px",
                    marginBottom: "14px",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: "11px",
                        fontWeight: 700,
                        color: "#1d4ed8",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                      }}
                    >
                      Conferência Visual Obrigatória
                    </span>
                    <h3
                      style={{
                        margin: "2px 0 0 0",
                        fontSize: "clamp(0.95rem, 2.8vw, 1.0625rem)",
                        fontWeight: 700,
                        color: "#111827",
                        overflowWrap: "break-word",
                      }}
                    >
                      Pré-visualização do DXF — {pendingDxfPreview.label}
                    </h3>
                  </div>
                  <span style={{ fontSize: "12px", color: "#64748b" }}>
                    Arraste para mover · Roda do mouse para zoom
                  </span>
                </div>

                <DxfViewer
                  dxfContent={pendingDxfPreview.dxfContent}
                  fileName={pendingDxfPreview.fileName}
                  height="clamp(260px, 50vh, 440px)"
                />

                {pendingDxfPreview.avisos.length > 0 && (
                  <div
                    style={{
                      background: "#fffbeb",
                      border: "1px solid #fde68a",
                      borderRadius: "8px",
                      padding: "12px 14px",
                      marginTop: "14px",
                      color: "#92400e",
                      fontSize: "13px",
                      overflowWrap: "break-word",
                    }}
                  >
                    <strong>Avisos do memorial:</strong>
                    <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
                      {pendingDxfPreview.avisos.map((av, idx) => (
                        <li key={idx}>{av}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div
                  style={{
                    marginTop: "16px",
                    paddingTop: "16px",
                    borderTop: "1px solid #e5e7eb",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "12px",
                  }}
                >
                  <p
                    style={{
                      margin: 0,
                      fontSize: "14px",
                      fontWeight: 700,
                      color: "#0f172a",
                      flex: "1 1 220px",
                      minWidth: 0,
                    }}
                  >
                    O desenho gerado confere com os dados da matrícula?
                  </p>

                  <div
                    style={{
                      display: "flex",
                      gap: "8px",
                      flexWrap: "wrap",
                      maxWidth: "100%",
                    }}
                  >
                    <button
                      type="button"
                      onClick={handleRecusarPreview}
                      disabled={enviandoDxfChat}
                      style={{
                        background: "#fef2f2",
                        color: "#b91c1c",
                        border: "1px solid #fca5a5",
                        padding: "9px 14px",
                        minHeight: "40px",
                        maxWidth: "100%",
                        flex: "1 1 auto",
                        borderRadius: "8px",
                        fontSize: "13px",
                        fontWeight: 700,
                        lineHeight: 1.3,
                        whiteSpace: "normal",
                        textAlign: "center",
                        cursor: enviandoDxfChat ? "not-allowed" : "pointer",
                      }}
                    >
                      ✕ Recusar / Ajustar Intervalos
                    </button>

                    {chatConversaId ? (
                      <>
                        <button
                          type="button"
                          onClick={handleAprovarEBaixarLocal}
                          disabled={enviandoDxfChat}
                          style={{
                            background: "#f8fafc",
                            color: "#334155",
                            border: "1px solid #cbd5e1",
                            padding: "9px 14px",
                            minHeight: "40px",
                            maxWidth: "100%",
                            flex: "1 1 auto",
                            borderRadius: "8px",
                            fontSize: "13px",
                            fontWeight: 600,
                            lineHeight: 1.3,
                            whiteSpace: "normal",
                            textAlign: "center",
                            cursor: enviandoDxfChat ? "not-allowed" : "pointer",
                          }}
                        >
                          📥 Baixar cópia local
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleAprovarEEnviarNoChat()}
                          disabled={enviandoDxfChat || Boolean(dxfEnviadoChat)}
                          style={{
                            background: dxfEnviadoChat ? "#047857" : "#059669",
                            color: "#ffffff",
                            border: "none",
                            padding: "9px 16px",
                            minHeight: "40px",
                            maxWidth: "100%",
                            flex: "1 1 auto",
                            borderRadius: "8px",
                            fontSize: "14px",
                            fontWeight: 700,
                            lineHeight: 1.3,
                            whiteSpace: "normal",
                            textAlign: "center",
                            cursor:
                              enviandoDxfChat || dxfEnviadoChat
                                ? "not-allowed"
                                : "pointer",
                          }}
                        >
                          {enviandoDxfChat
                            ? "Enviando DXF para o chat…"
                            : dxfEnviadoChat
                              ? "✓ Enviado ao Chat"
                              : "✓ Aprovar Desenho e Enviar no Chat"}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={handleAprovarEBaixarLocal}
                        style={{
                          background: "#059669",
                          color: "#ffffff",
                          border: "none",
                          padding: "9px 16px",
                          minHeight: "40px",
                          maxWidth: "100%",
                          flex: "1 1 auto",
                          borderRadius: "8px",
                          fontSize: "14px",
                          fontWeight: 700,
                          lineHeight: 1.3,
                          whiteSpace: "normal",
                          textAlign: "center",
                          cursor: "pointer",
                        }}
                      >
                        ✓ Aprovar e Baixar DXF
                      </button>
                    )}
                  </div>
                </div>

                {erroEnvioDxf && (
                  <div
                    role="alert"
                    style={{
                      marginTop: "12px",
                      background: "#fef2f2",
                      border: "1px solid #fecaca",
                      color: "#b91c1c",
                      padding: "10px 14px",
                      borderRadius: "8px",
                      fontSize: "13px",
                      fontWeight: 600,
                      overflowWrap: "anywhere",
                    }}
                  >
                    {erroEnvioDxf}
                  </div>
                )}

                {dxfEnviadoChat && chatConversaId && (
                  <div
                    role="status"
                    style={{
                      marginTop: "14px",
                      background: "#ecfdf5",
                      border: "1px solid #a7f3d0",
                      color: "#065f46",
                      padding: "14px 16px",
                      borderRadius: "8px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "12px",
                    }}
                  >
                    <span
                      style={{
                        fontSize: "14px",
                        fontWeight: 600,
                        minWidth: 0,
                        flex: "1 1 220px",
                        overflowWrap: "anywhere",
                      }}
                    >
                      ✓ Arquivo <strong>{dxfEnviadoChat.fileName}</strong>{" "}
                      publicado com sucesso no atendimento!
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/chat?conversaId=${encodeURIComponent(chatConversaId)}`,
                          {
                            state: { conversaId: chatConversaId },
                          },
                        )
                      }
                      style={{
                        background: "#0b50bd",
                        color: "#ffffff",
                        border: "none",
                        padding: "9px 16px",
                        minHeight: "40px",
                        maxWidth: "100%",
                        borderRadius: "8px",
                        fontSize: "13px",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      ← Voltar para o Atendimento
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Feedback de Download DXF */}
            {resultadoDxf && (
              <div
                style={{
                  background: resultadoDxf.sucesso
                    ? resultadoDxf.aproximado
                      ? "#fffbeb"
                      : "#ecfdf5"
                    : "#fef2f2",
                  border: `1px solid ${resultadoDxf.sucesso ? (resultadoDxf.aproximado ? "#fde68a" : "#a7f3d0") : "#fecaca"}`,
                  borderRadius: "8px",
                  padding: "12px 14px",
                  marginBottom: "20px",
                  overflowWrap: "break-word",
                  color: resultadoDxf.sucesso
                    ? resultadoDxf.aproximado
                      ? "#92400e"
                      : "#065f46"
                    : "#991b1b",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "8px",
                    fontWeight: "600",
                  }}
                >
                  <span style={{ flexShrink: 0 }}>
                    {resultadoDxf.sucesso
                      ? resultadoDxf.aproximado
                        ? "⚠️"
                        : "✓"
                      : "✕"}
                  </span>
                  <span>{resultadoDxf.mensagem}</span>
                </div>
                {resultadoDxf.avisos.length > 0 && (
                  <ul
                    style={{
                      margin: "8px 0 0 20px",
                      padding: 0,
                      fontSize: "13px",
                    }}
                  >
                    {resultadoDxf.avisos.map((av, i) => (
                      <li key={i}>{av}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Seletor de Terrenos (quando houver mais de um) */}
            {terrenos.length > 1 && (
              <div
                style={{
                  display: "flex",
                  gap: "8px",
                  overflowX: "auto",
                  maxWidth: "100%",
                  WebkitOverflowScrolling: "touch",
                  paddingBottom: "8px",
                  marginBottom: "16px",
                  borderBottom: "2px solid #e5e7eb",
                }}
              >
                {terrenos.map((t, idx) => {
                  const ativo = idx === terrenoAtivoIndex;
                  const v = validacoes[t.id];
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setTerrenoAtivoIndex(idx);
                        setResultadoDxf(null);
                      }}
                      style={{
                        background: ativo ? "#ffffff" : "#f9fafb",
                        border: "1px solid",
                        borderColor: ativo ? "#2563eb" : "#e5e7eb",
                        borderBottomColor: ativo ? "#ffffff" : "#e5e7eb",
                        borderRadius: "8px 8px 0 0",
                        padding: "8px 14px",
                        fontSize: "clamp(13px, 2vw, 14px)",
                        fontWeight: ativo ? "700" : "500",
                        color: ativo ? "#1d4ed8" : "#4b5563",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        marginBottom: "-2px",
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                      }}
                    >
                      <span>{t.titulo}</span>
                      {t.intervaloPaginas && (
                        <span
                          style={{
                            fontSize: "11px",
                            color: "#6b7280",
                            background: "#f3f4f6",
                            padding: "1px 5px",
                            borderRadius: "4px",
                          }}
                        >
                          {t.intervaloPaginas}
                        </span>
                      )}
                      {v?.resumo.possuiDivergencias && (
                        <span style={{ fontSize: "11px", color: "#d97706" }}>
                          ⚠️
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Painel do Terreno Selecionado */}
            {terrenoAtivo && validacaoAtiva && (
              <div
                style={{
                  background: "#ffffff",
                  border: "1px solid #e5e7eb",
                  borderRadius: "12px",
                  padding: "clamp(12px, 3vw, 20px)",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.05)",
                  minWidth: 0,
                }}
              >
                {/* Barra do Terreno Ativo */}
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "12px",
                    paddingBottom: "16px",
                    borderBottom: "1px solid #f3f4f6",
                    marginBottom: "20px",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "6px 10px",
                      }}
                    >
                      <h3
                        style={{
                          fontSize: "clamp(1rem, 3vw, 1.125rem)",
                          fontWeight: "700",
                          margin: 0,
                          color: "#111827",
                          overflowWrap: "break-word",
                        }}
                      >
                        {terrenoAtivo.titulo}
                      </h3>
                      <span
                        style={{
                          background: corBadgeFormato(
                            terrenoAtivo.resultado.formatoDescricao,
                          ).bg,
                          color: corBadgeFormato(
                            terrenoAtivo.resultado.formatoDescricao,
                          ).text,
                          border: `1px solid ${corBadgeFormato(terrenoAtivo.resultado.formatoDescricao).border}`,
                          padding: "3px 10px",
                          borderRadius: "6px",
                          fontWeight: "700",
                          fontSize: "12px",
                          textTransform: "capitalize",
                        }}
                      >
                        {terrenoAtivo.resultado.formatoDescricao}
                      </span>
                      {terrenoAtivo.intervaloPaginas && (
                        <span style={{ fontSize: "12px", color: "#6b7280" }}>
                          ({terrenoAtivo.intervaloPaginas})
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ maxWidth: "100%" }}>
                    <button
                      type="button"
                      onClick={() => handleDownloadDxfIndividual(terrenoAtivo)}
                      disabled={
                        !validacaoAtiva.resumo.permiteGeracaoDXF ||
                        gerandoPreviewDxf
                      }
                      style={{
                        backgroundColor: validacaoAtiva.resumo.permiteGeracaoDXF
                          ? "#059669"
                          : "#9ca3af",
                        color: "#ffffff",
                        border: "none",
                        padding: "8px 16px",
                        minHeight: "40px",
                        maxWidth: "100%",
                        borderRadius: "6px",
                        fontWeight: "600",
                        fontSize: "clamp(13px, 2.2vw, 14px)",
                        lineHeight: 1.3,
                        whiteSpace: "normal",
                        textAlign: "center",
                        cursor:
                          validacaoAtiva.resumo.permiteGeracaoDXF &&
                          !gerandoPreviewDxf
                            ? "pointer"
                            : "not-allowed",
                        boxShadow: "0 1px 2px rgba(0,0,0,0.05)",
                      }}
                    >
                      {gerandoPreviewDxf
                        ? "Gerando desenho…"
                        : "📐 Pré-visualizar DXF deste Terreno"}
                    </button>
                  </div>
                </div>

                {/* Cards de Métricas do Terreno */}
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns:
                      "repeat(auto-fit, minmax(min(100%, 130px), 1fr))",
                    gap: "10px",
                    marginBottom: "20px",
                  }}
                >
                  <div
                    style={{
                      background: "#f8fafc",
                      padding: "12px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: "11px",
                        color: "#64748b",
                        textTransform: "uppercase",
                        fontWeight: "600",
                      }}
                    >
                      Vértices/Coords
                    </span>
                    <p
                      style={{
                        fontSize: "20px",
                        fontWeight: "700",
                        margin: "4px 0 0 0",
                        color: "#0f172a",
                        overflowWrap: "break-word",
                      }}
                    >
                      {terrenoAtivo.resultado.coordenadas.length}
                    </p>
                  </div>
                  <div
                    style={{
                      background: "#f8fafc",
                      padding: "12px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: "11px",
                        color: "#64748b",
                        textTransform: "uppercase",
                        fontWeight: "600",
                      }}
                    >
                      Segmentos
                    </span>
                    <p
                      style={{
                        fontSize: "20px",
                        fontWeight: "700",
                        margin: "4px 0 0 0",
                        color: "#0f172a",
                        overflowWrap: "break-word",
                      }}
                    >
                      {terrenoAtivo.resultado.segmentos.length}
                    </p>
                  </div>
                  <div
                    style={{
                      background: "#f8fafc",
                      padding: "12px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: "11px",
                        color: "#64748b",
                        textTransform: "uppercase",
                        fontWeight: "600",
                      }}
                    >
                      Medidas Conv.
                    </span>
                    <p
                      style={{
                        fontSize: "20px",
                        fontWeight: "700",
                        margin: "4px 0 0 0",
                        color: "#0f172a",
                        overflowWrap: "break-word",
                      }}
                    >
                      {terrenoAtivo.resultado.medidas.length}
                    </p>
                  </div>
                  <div
                    style={{
                      background: "#f8fafc",
                      padding: "12px",
                      borderRadius: "8px",
                      border: "1px solid #e2e8f0",
                      minWidth: 0,
                    }}
                  >
                    <span
                      style={{
                        fontSize: "11px",
                        color: "#64748b",
                        textTransform: "uppercase",
                        fontWeight: "600",
                      }}
                    >
                      Área Declarada
                    </span>
                    <p
                      style={{
                        fontSize: "16px",
                        fontWeight: "700",
                        margin: "6px 0 0 0",
                        color: "#0f172a",
                        overflowWrap: "break-word",
                      }}
                    >
                      {terrenoAtivo.resultado.areaTotal
                        ? `${terrenoAtivo.resultado.areaTotal.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} m²`
                        : "Não informada"}
                    </p>
                  </div>
                </div>

                {/* Sub-Abas do Terreno */}
                <div
                  style={{
                    display: "flex",
                    gap: "4px",
                    overflowX: "auto",
                    maxWidth: "100%",
                    scrollbarWidth: "thin",
                    borderBottom: "1px solid #e5e7eb",
                    marginBottom: "16px",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setAbaAtivaDetalhe("dados")}
                    style={{
                      padding: "10px 12px",
                      background: "none",
                      border: "none",
                      borderBottom: `2px solid ${abaAtivaDetalhe === "dados" ? "#2563eb" : "transparent"}`,
                      color:
                        abaAtivaDetalhe === "dados" ? "#2563eb" : "#6b7280",
                      fontWeight: "600",
                      fontSize: "clamp(13px, 2vw, 14px)",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  >
                    Informações Extraídas
                  </button>
                  <button
                    type="button"
                    onClick={() => setAbaAtivaDetalhe("validacao")}
                    style={{
                      padding: "10px 12px",
                      background: "none",
                      border: "none",
                      borderBottom: `2px solid ${abaAtivaDetalhe === "validacao" ? "#2563eb" : "transparent"}`,
                      color:
                        abaAtivaDetalhe === "validacao" ? "#2563eb" : "#6b7280",
                      fontWeight: "600",
                      fontSize: "clamp(13px, 2vw, 14px)",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  >
                    Validação Geométrica
                  </button>
                  <button
                    type="button"
                    onClick={() => setAbaAtivaDetalhe("texto")}
                    style={{
                      padding: "10px 12px",
                      background: "none",
                      border: "none",
                      borderBottom: `2px solid ${abaAtivaDetalhe === "texto" ? "#2563eb" : "transparent"}`,
                      color:
                        abaAtivaDetalhe === "texto" ? "#2563eb" : "#6b7280",
                      fontWeight: "600",
                      fontSize: "clamp(13px, 2vw, 14px)",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  >
                    Texto Original / Edição
                  </button>
                </div>

                {/* SUB-ABA 1: DADOS */}
                {abaAtivaDetalhe === "dados" && (
                  <div>
                    {terrenoAtivo.resultado.coordenadas.length > 0 && (
                      <div style={{ marginBottom: "20px" }}>
                        <h4
                          style={{
                            fontSize: "14px",
                            fontWeight: "700",
                            margin: "0 0 8px 0",
                          }}
                        >
                          Coordenadas Identificadas (
                          {terrenoAtivo.resultado.coordenadas.length})
                        </h4>
                        <div
                          style={{
                            overflowX: "auto",
                            maxWidth: "100%",
                            WebkitOverflowScrolling: "touch",
                          }}
                        >
                          <table
                            style={{
                              width: "100%",
                              minWidth: "300px",
                              borderCollapse: "collapse",
                              fontSize: "13px",
                            }}
                          >
                            <thead>
                              <tr
                                style={{
                                  background: "#f8fafc",
                                  borderBottom: "1px solid #e2e8f0",
                                  textAlign: "left",
                                }}
                              >
                                <th style={{ padding: "8px 12px" }}>Vértice</th>
                                <th style={{ padding: "8px 12px" }}>
                                  Norte (Y)
                                </th>
                                <th style={{ padding: "8px 12px" }}>
                                  Este (X)
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {terrenoAtivo.resultado.coordenadas.map(
                                (c, i) => (
                                  <tr
                                    key={i}
                                    style={{
                                      borderBottom: "1px solid #f1f5f9",
                                    }}
                                  >
                                    <td
                                      style={{
                                        padding: "8px 12px",
                                        fontWeight: "600",
                                      }}
                                    >
                                      {c.vertice}
                                    </td>
                                    <td
                                      style={{
                                        padding: "8px 12px",
                                        fontFamily: '"Poppins", sans-serif',
                                        whiteSpace: "nowrap",
                                      }}
                                    >
                                      {c.norte.toFixed(4)}
                                    </td>
                                    <td
                                      style={{
                                        padding: "8px 12px",
                                        fontFamily: '"Poppins", sans-serif',
                                        whiteSpace: "nowrap",
                                      }}
                                    >
                                      {c.este.toFixed(4)}
                                    </td>
                                  </tr>
                                ),
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {terrenoAtivo.resultado.segmentos.length > 0 && (
                      <div style={{ marginBottom: "20px" }}>
                        <h4
                          style={{
                            fontSize: "14px",
                            fontWeight: "700",
                            margin: "0 0 8px 0",
                          }}
                        >
                          Segmentos do Perímetro (
                          {terrenoAtivo.resultado.segmentos.length})
                        </h4>
                        <div
                          style={{
                            overflowX: "auto",
                            maxWidth: "100%",
                            WebkitOverflowScrolling: "touch",
                          }}
                        >
                          <table
                            style={{
                              width: "100%",
                              minWidth: "480px",
                              borderCollapse: "collapse",
                              fontSize: "13px",
                            }}
                          >
                            <thead>
                              <tr
                                style={{
                                  background: "#f8fafc",
                                  borderBottom: "1px solid #e2e8f0",
                                  textAlign: "left",
                                }}
                              >
                                <th style={{ padding: "8px 12px" }}>#</th>
                                <th style={{ padding: "8px 12px" }}>Destino</th>
                                <th style={{ padding: "8px 12px" }}>Tipo</th>
                                <th style={{ padding: "8px 12px" }}>
                                  Distância / Desenv.
                                </th>
                                <th style={{ padding: "8px 12px" }}>
                                  Azimute / Curvatura
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {terrenoAtivo.resultado.segmentos.map((s, i) => (
                                <tr
                                  key={i}
                                  style={{ borderBottom: "1px solid #f1f5f9" }}
                                >
                                  <td
                                    style={{
                                      padding: "8px 12px",
                                      color: "#64748b",
                                    }}
                                  >
                                    {i + 1}
                                  </td>
                                  <td
                                    style={{
                                      padding: "8px 12px",
                                      fontWeight: "600",
                                    }}
                                  >
                                    {s.destino}
                                  </td>
                                  <td style={{ padding: "8px 12px" }}>
                                    <span
                                      style={{
                                        background:
                                          s.geometria === "curva"
                                            ? "#fdf4ff"
                                            : "#f0fdf4",
                                        color:
                                          s.geometria === "curva"
                                            ? "#a21caf"
                                            : "#15803d",
                                        padding: "2px 6px",
                                        borderRadius: "4px",
                                        fontSize: "11px",
                                        fontWeight: "600",
                                      }}
                                    >
                                      {s.geometria.toUpperCase()}
                                    </span>
                                  </td>
                                  <td
                                    style={{
                                      padding: "8px 12px",
                                      fontFamily: '"Poppins", sans-serif',
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {s.distancia !== undefined
                                      ? `${s.distancia.toFixed(2)} m`
                                      : s.desenvolvimento !== undefined
                                        ? `D = ${s.desenvolvimento.toFixed(2)} m`
                                        : "—"}
                                  </td>
                                  <td
                                    style={{
                                      padding: "8px 12px",
                                      fontSize: "12px",
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {s.azimute
                                      ? `Az ${s.azimute.graus}°${s.azimute.minutos}'${s.azimute.segundos}"`
                                      : s.raio
                                        ? `Raio = ${s.raio.toFixed(2)} m`
                                        : "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {terrenoAtivo.resultado.medidas.length > 0 && (
                      <div style={{ marginBottom: "20px" }}>
                        <h4
                          style={{
                            fontSize: "14px",
                            fontWeight: "700",
                            margin: "0 0 8px 0",
                          }}
                        >
                          Medidas Convencionais (
                          {terrenoAtivo.resultado.medidas.length})
                        </h4>
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns:
                              "repeat(auto-fit, minmax(min(100%, 160px), 1fr))",
                            gap: "10px",
                          }}
                        >
                          {terrenoAtivo.resultado.medidas.map((m, i) => (
                            <div
                              key={i}
                              style={{
                                background: "#f8fafc",
                                padding: "10px 14px",
                                borderRadius: "6px",
                                border: "1px solid #e2e8f0",
                                minWidth: 0,
                                overflowWrap: "break-word",
                              }}
                            >
                              <span
                                style={{
                                  fontSize: "12px",
                                  color: "#64748b",
                                  textTransform: "capitalize",
                                }}
                              >
                                {m.descricao}
                              </span>
                              <p
                                style={{
                                  margin: "2px 0 0 0",
                                  fontSize: "16px",
                                  fontWeight: "700",
                                  color: "#0f172a",
                                }}
                              >
                                {m.valor.toFixed(2)} m
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* SUB-ABA 2: VALIDAÇÃO */}
                {abaAtivaDetalhe === "validacao" && (
                  <div>
                    <div
                      style={{
                        background: validacaoAtiva.resumo.permiteGeracaoDXF
                          ? "#f0fdf4"
                          : "#fef2f2",
                        border: `1px solid ${validacaoAtiva.resumo.permiteGeracaoDXF ? "#bbf7d0" : "#fecaca"}`,
                        borderRadius: "8px",
                        padding: "12px 14px",
                        marginBottom: "16px",
                        overflowWrap: "break-word",
                      }}
                    >
                      <p
                        style={{
                          margin: 0,
                          fontWeight: "700",
                          color: validacaoAtiva.resumo.permiteGeracaoDXF
                            ? "#15803d"
                            : "#991b1b",
                        }}
                      >
                        {validacaoAtiva.resumo.permiteGeracaoDXF
                          ? validacaoAtiva.resumo.dxfAproximado
                            ? "✓ Terreno apto para geração de DXF (Representação Esquemática/Aproximada)"
                            : "✓ Terreno apto para geração de DXF preciso com coordenadas reais"
                          : "✕ Dados insuficientes para reconstrução gráfica"}
                      </p>
                    </div>

                    {validacaoAtiva.diagnosticos.length > 0 ? (
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                        }}
                      >
                        {validacaoAtiva.diagnosticos.map((d, i) => (
                          <div
                            key={i}
                            style={{
                              padding: "10px 14px",
                              borderRadius: "6px",
                              border: "1px solid",
                              backgroundColor:
                                d.severidade === "erro"
                                  ? "#fef2f2"
                                  : d.severidade === "aviso"
                                    ? "#fffbeb"
                                    : "#eff6ff",
                              borderColor:
                                d.severidade === "erro"
                                  ? "#fecaca"
                                  : d.severidade === "aviso"
                                    ? "#fde68a"
                                    : "#bfdbfe",
                              color:
                                d.severidade === "erro"
                                  ? "#991b1b"
                                  : d.severidade === "aviso"
                                    ? "#92400e"
                                    : "#1e40af",
                              fontSize: "13px",
                              overflowWrap: "break-word",
                            }}
                          >
                            <span
                              style={{
                                fontWeight: "700",
                                textTransform: "uppercase",
                                fontSize: "11px",
                                marginRight: "6px",
                              }}
                            >
                              [{d.severidade}]
                            </span>
                            <span>{d.mensagem}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p style={{ color: "#6b7280", fontSize: "13px" }}>
                        Nenhum aviso ou inconformidade geométrica detectada.
                      </p>
                    )}
                  </div>
                )}

                {/* SUB-ABA 3: TEXTO / EDIÇÃO */}
                {abaAtivaDetalhe === "texto" && (
                  <div>
                    <p
                      style={{
                        fontSize: "13px",
                        color: "#6b7280",
                        margin: "0 0 8px 0",
                      }}
                    >
                      Você pode ajustar o texto transcrito desta descrição se
                      houver algum erro de OCR e recalcular imediatamente:
                    </p>
                    <textarea
                      rows={10}
                      value={terrenoAtivo.textoOriginal}
                      onChange={(e) =>
                        handleAtualizarTextoTerreno(
                          terrenoAtivo.id,
                          e.target.value,
                        )
                      }
                      style={{
                        width: "100%",
                        maxWidth: "100%",
                        minHeight: "180px",
                        padding: "10px",
                        borderRadius: "6px",
                        border: "1px solid #d1d5db",
                        fontFamily: '"Poppins", sans-serif',
                        fontSize: "13px",
                        lineHeight: 1.5,
                        resize: "vertical",
                        boxSizing: "border-box",
                      }}
                    />
                    <div
                      style={{
                        marginTop: "8px",
                        display: "flex",
                        justifyContent: "flex-end",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handleAtualizarTextoTerreno(
                            terrenoAtivo.id,
                            terrenoAtivo.textoOriginal,
                          )
                        }
                        style={{
                          background: "#2563eb",
                          color: "#ffffff",
                          border: "none",
                          padding: "8px 14px",
                          minHeight: "38px",
                          maxWidth: "100%",
                          borderRadius: "6px",
                          fontSize: "13px",
                          fontWeight: "600",
                          cursor: "pointer",
                        }}
                      >
                        🔄 Recalcular este Terreno
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}
