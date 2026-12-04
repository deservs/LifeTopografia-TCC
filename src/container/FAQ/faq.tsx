import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../../lib/apiClient";
import { getAvatarPublicUrl } from "../../utils/users/urlConversor";
import "./faq.css";

interface FaqItem {
  id: number | string;
  question: string;
  answer: string;
  shortDescription?: string;
  imageUrl?: string;
  category: string;
}

interface ServicoFaqRow {
  id: number;
  categoria: string | null;
  titulo: string;
  descricao_curta: string;
  descricao_longa: string | null;
  imagem_url: string | null;
  created_at?: string;
}

const ITEMS_PER_PAGE = 7;

type PaginationEntry = number | "ellipsis";

function getPaginationEntries(
  currentPage: number,
  totalPages: number,
): PaginationEntry[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const entries: PaginationEntry[] = [1];
  const windowStart = Math.max(2, currentPage - 1);
  const windowEnd = Math.min(totalPages - 1, currentPage + 1);

  if (windowStart > 2) {
    entries.push("ellipsis");
  }

  for (let page = windowStart; page <= windowEnd; page += 1) {
    entries.push(page);
  }

  if (windowEnd < totalPages - 1) {
    entries.push("ellipsis");
  }

  entries.push(totalPages);
  return entries;
}

const FAQ_DATA: FaqItem[] = [
  {
    id: 1,
    question: "1. O que é a plataforma LifeTopografia?",
    answer:
      "A LifeTopografia é uma plataforma web responsiva desenvolvida para simplificar e organizar a interação entre clientes e a empresa Nilton Santos Pinto Topografia. O sistema centraliza o envio de documentos, a solicitação de orçamentos, o atendimento via chat e o acompanhamento das etapas do seu projeto.",
    category: "geral",
  },
  {
    id: 2,
    question:
      "2. A plataforma realiza o levantamento topográfico e a medição do terreno diretamente pelo site?",
    answer:
      "Não. A plataforma atua exclusivamente como uma ferramenta digital de apoio e sintetização de informações. As medições físicas, levantamentos planialtimétricos e serviços de campo continuam sendo executados presencialmente pelo topógrafo responsável. O site agiliza a análise prévia e a preparação técnica dos dados.",
    category: "tecnico",
  },
  {
    id: 3,
    question: "3. Para que serve o envio da certidão de matrícula em PDF?",
    answer:
      "Ao anexar o arquivo da matrícula do seu imóvel em PDF, nosso sistema utiliza tecnologia de leitura automatizada para extrair os dados e descrições do terreno. Essas informações são convertidas em instruções técnicas para o software AutoCAD (via rotinas LISP), reduzindo o tempo de digitação manual e agilizando a elaboração do projeto técnico pelo profissional.",
    category: "tecnico",
  },
  {
    id: 4,
    question: "4. Como funciona a solicitação e aprovação de orçamentos?",
    answer:
      "Após você se cadastrar e enviar as informações básicas do seu terreno ou projeto, o topógrafo analisa a complexidade do serviço e emite o orçamento detalhado. Você recebe a notificação no painel do sistema e pode tirar dúvidas diretamente com o profissional por meio do nosso chat integrado.",
    category: "orcamento",
  },
  {
    id: 5,
    question: "5. Quais são as formas de pagamento aceitas na plataforma?",
    answer:
      "Após a aprovação formal do orçamento, o pagamento pode ser efetuado diretamente pelo site com total segurança via PIX ou cartão de crédito, através da integração com o processador de pagamentos homologado Mercado Pago.",
    category: "orcamento",
  },
  {
    id: 6,
    question: "6. Como acompanho o andamento do meu serviço?",
    answer:
      "Na sua área restrita de cliente, você tem acesso ao painel de status do projeto, podendo verificar se o trabalho está em avaliação, agendado, em processo de medição ou concluído.",
    category: "geral",
  },
  {
    id: 7,
    question: "7. Meus dados e documentos estão seguros no site?",
    answer:
      "Sim. A plataforma utiliza banco de dados seguro (PostgreSQL) e mecanismos de criptografia para proteger seus dados cadastrais, arquivos enviados e mensagens de chat, em total observância à Lei Geral de Proteção de Dados (LGPD).",
    category: "seguranca",
  },
];

export default function FAQ() {
  const [faqItems, setFaqItems] = useState<FaqItem[]>(FAQ_DATA);
  const [openItemIds, setOpenItemIds] = useState<Array<number | string>>([1]); // Primeira pergunta aberta por padrão
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState<number>(1);

  const searchInputId = useId();
  const faqSectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;

    async function loadDynamicFaq() {
      const response = await apiRequest<ServicoFaqRow[]>("/api/servicos", {
        auth: false,
      });

      if (!active || !response.ok || !Array.isArray(response.data)) return;
      if (response.data.length === 0) return;

      const orderedRows = [...response.data].sort((a, b) => {
        const timeA = a.created_at ? Date.parse(a.created_at) : Number.NaN;
        const timeB = b.created_at ? Date.parse(b.created_at) : Number.NaN;
        if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
          return timeA - timeB;
        }
        return a.id - b.id;
      });

      const mapped: FaqItem[] = orderedRows.map((row, index) => {
        const cleanTitle =
          row.titulo.trim().replace(/^\d+\.\s*/, "") || row.titulo.trim();
        return {
          id: `db-${row.id}`,
          question: `${FAQ_DATA.length + index + 1}. ${cleanTitle}`,
          answer: row.descricao_longa?.trim() || row.descricao_curta,
          shortDescription:
            row.descricao_longa?.trim() &&
            row.descricao_longa.trim() !== row.descricao_curta.trim()
              ? row.descricao_curta
              : undefined,
          imageUrl: getAvatarPublicUrl(row.imagem_url),
          category: row.categoria?.trim() || "geral",
        };
      });

      setFaqItems([...FAQ_DATA, ...mapped]);
    }

    void loadDynamicFaq();

    return () => {
      active = false;
    };
  }, []);

  const toggleItem = (id: number | string) => {
    setOpenItemIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const normalizedSearch = searchTerm.trim().toLowerCase();
  const hasSearch = normalizedSearch.length > 0;

  const filteredFaq = hasSearch
    ? faqItems.filter(
        (item) =>
          item.question.toLowerCase().includes(normalizedSearch) ||
          item.answer.toLowerCase().includes(normalizedSearch) ||
          (item.shortDescription ?? "")
            .toLowerCase()
            .includes(normalizedSearch),
      )
    : faqItems;

  const totalPages = Math.ceil(filteredFaq.length / ITEMS_PER_PAGE);
  const safeCurrentPage =
    totalPages > 0 ? Math.min(currentPage, totalPages) : 1;
  const startIndex = (safeCurrentPage - 1) * ITEMS_PER_PAGE;
  const visibleFaq = filteredFaq.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  const paginationEntries = getPaginationEntries(safeCurrentPage, totalPages);

  const handleSearchChange = (value: string) => {
    setSearchTerm(value);
    setCurrentPage(1);
  };

  const handlePageChange = (nextPage: number) => {
    if (totalPages <= 0) return;
    const clampedPage = Math.max(1, Math.min(nextPage, totalPages));
    if (clampedPage === safeCurrentPage) return;

    setCurrentPage(clampedPage);
    setOpenItemIds([]);
    faqSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  };

  const expandAll = () => {
    setOpenItemIds(visibleFaq.map((item) => item.id));
  };

  const collapseAll = () => {
    setOpenItemIds([]);
  };

  return (
    <>
      <title>FAQ - Life Topografia</title>
      <meta
        name="description"
        content="Perguntas frequentes sobre serviços de topografia, orçamentos, segurança e funcionamento da plataforma Life Topografia."
      />
      <div className="faq-page">
        {/* Conteúdo Principal */}
        <main className="faq-main">
          {/* Cabeçalho de Título com Divisória Oficial */}
          <div className="faq-title-container">
            <span className="faq-badge">Central de Ajuda &amp; Dúvidas</span>
            <h1 className="faq-title">PERGUNTAS FREQUENTES</h1>
            <p className="faq-subtitle">
              Entenda como funciona a plataforma Life Topografia, o fluxo de
              envio de matrículas em PDF, emissão de orçamentos, execução
              presencial em campo e segurança das informações.
            </p>
            <div className="title-divider" aria-hidden="true">
              <span className="line" />
              <span className="rhombus" />
              <span className="line" />
            </div>
          </div>

          {/* Barra de Filtro e Controles de Acessibilidade */}
          <div className="faq-controls-bar">
            <div className="faq-search-box">
              <span className="search-icon" aria-hidden="true">
                🔍
              </span>
              <input
                id={searchInputId}
                type="search"
                placeholder="Pesquisar por palavra-chave (ex: matrícula, orçamento, Mercado Pago, campo)..."
                value={searchTerm}
                onChange={(e) => handleSearchChange(e.target.value)}
                aria-label="Buscar perguntas frequentes"
              />
              {searchTerm && (
                <button
                  type="button"
                  className="faq-clear-search"
                  onClick={() => handleSearchChange("")}
                  aria-label="Limpar busca"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="faq-actions-buttons">
              <button
                type="button"
                className="faq-action-btn"
                onClick={expandAll}
                title="Expandir todas as respostas"
              >
                Expandir todas
              </button>
              <button
                type="button"
                className="faq-action-btn"
                onClick={collapseAll}
                title="Recolher todas as respostas"
              >
                Recolher todas
              </button>
            </div>
          </div>

          {/* CONTAINER AZUL PRINCIPAL DO FAQ (CONFORME DESIGN SOLICITADO) */}
          <section
            ref={faqSectionRef}
            className="faq-accordion-card"
            aria-label="Lista de Perguntas Frequentes"
          >
            <header className="faq-card-header">
              <div className="faq-card-header-info">
                <h2>Perguntas Frequentes (FAQ) – Life Topografia</h2>
              </div>
            </header>

            <div className="faq-items-list" role="region" aria-live="polite">
              {visibleFaq.length > 0 ? (
                visibleFaq.map((item) => {
                  const isOpen = openItemIds.includes(item.id);
                  const buttonId = `faq-btn-${item.id}`;
                  const panelId = `faq-panel-${item.id}`;

                  return (
                    <article
                      key={item.id}
                      className={`faq-item ${isOpen ? "is-open" : ""}`}
                    >
                      <button
                        id={buttonId}
                        type="button"
                        className="faq-question-btn"
                        onClick={() => toggleItem(item.id)}
                        aria-expanded={isOpen}
                        aria-controls={panelId}
                      >
                        <span className="faq-question-text">
                          {item.question}
                        </span>
                        <span
                          className={`faq-chevron-icon ${isOpen ? "is-rotated" : ""}`}
                          aria-hidden="true"
                        >
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2.5"
                              d="M19 9l-7 7-7-7"
                            />
                          </svg>
                        </span>
                      </button>

                      <div
                        id={panelId}
                        role="region"
                        aria-labelledby={buttonId}
                        className="faq-answer-wrapper"
                        style={{
                          display: isOpen ? "block" : "none",
                        }}
                      >
                        <div className="faq-answer-inner">
                          {item.shortDescription && (
                            <p>
                              <strong>{item.shortDescription}</strong>
                            </p>
                          )}
                          <p>{item.answer}</p>
                          {item.imageUrl && (
                            <img
                              src={item.imageUrl}
                              alt={item.question}
                              loading="lazy"
                              style={{
                                display: "block",
                                maxWidth: "100%",
                                maxHeight: "280px",
                                marginTop: "12px",
                                borderRadius: "8px",
                                objectFit: "cover",
                              }}
                            />
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })
              ) : (
                <div className="faq-empty-state">
                  <span className="empty-icon">🔎</span>
                  <h3>Nenhuma pergunta encontrada</h3>
                  <p>
                    {hasSearch
                      ? `Não encontramos respostas correspondentes ao termo "${searchTerm.trim()}".`
                      : "Nenhuma pergunta disponível no momento."}
                  </p>
                  {hasSearch && (
                    <button
                      type="button"
                      className="btn-reset-search"
                      onClick={() => handleSearchChange("")}
                    >
                      Ver todas as perguntas
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {totalPages > 1 && (
            <nav
              className="faq-pagination"
              aria-label="Paginação das perguntas frequentes"
            >
              <div className="faq-pagination-controls">
                <button
                  type="button"
                  className="faq-pagination-nav-btn"
                  disabled={safeCurrentPage <= 1}
                  onClick={() => handlePageChange(safeCurrentPage - 1)}
                  aria-label="Página anterior"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2.5"
                      d="M15 19l-7-7 7-7"
                    />
                  </svg>
                </button>

                <div className="faq-pagination-pages">
                  {paginationEntries.map((entry, index) =>
                    entry === "ellipsis" ? (
                      <span
                        key={`ellipsis-${index}`}
                        className="faq-pagination-ellipsis"
                        aria-hidden="true"
                      >
                        …
                      </span>
                    ) : (
                      <button
                        key={entry}
                        type="button"
                        className={`faq-pagination-page-btn ${entry === safeCurrentPage ? "is-active" : ""}`}
                        onClick={() => handlePageChange(entry)}
                        aria-label={`Ir para a página ${entry}`}
                        aria-current={
                          entry === safeCurrentPage ? "page" : undefined
                        }
                      >
                        {entry}
                      </button>
                    ),
                  )}
                </div>

                <button
                  type="button"
                  className="faq-pagination-nav-btn"
                  disabled={safeCurrentPage >= totalPages}
                  onClick={() => handlePageChange(safeCurrentPage + 1)}
                  aria-label="Próxima página"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    aria-hidden="true"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2.5"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </button>
              </div>

              <span className="faq-pagination-status" aria-live="polite">
                Página {safeCurrentPage} de {totalPages}
              </span>
            </nav>
          )}

          {/* Card Inferior: Suporte & Contato */}
          <div className="faq-contact-card">
            <div className="faq-contact-text">
              <h3>Ainda tem dúvidas sobre o seu projeto?</h3>
              <p>
                Nossa equipe técnica e agrimensores estão prontos para analisar
                suas necessidades e elaborar o orçamento sob medida.
              </p>
            </div>
            <div className="faq-contact-actions">
              <Link to="/chat" className="btn-faq-chat">
                Falar com a Equipe no Chat →
              </Link>
              <Link to="/servicos" className="btn-faq-services">
                Conhecer Nossos Serviços
              </Link>
            </div>
          </div>
        </main>
      </div>
    </>
  );
}
