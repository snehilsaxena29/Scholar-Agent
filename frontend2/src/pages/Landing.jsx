import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { 
  Search, 
  ShieldCheck, 
  BookOpen, 
  Flame, 
  Sparkles, 
  Cpu, 
  ArrowRight, 
  CheckCircle2, 
  FileText, 
  GitBranch, 
  ExternalLink,
  ChevronRight,
  Database,
  Layers,
  HelpCircle,
  Clock
} from "lucide-react";

const AGENTS = [
  {
    role: "LIBRARIAN",
    title: "The Ingestion Engine",
    model: "Pure Code (0 LLM Calls)",
    badge: "arXiv + Semantic Scholar",
    badgeColor: "bg-brandywine/40 text-venus border-brandywine",
    description:
      "Performs real-time paper discovery on arXiv, enriches citation impact via Semantic Scholar, streams PDFs, strips bibliographies, and embeds text into vector store.",
    stats: "15 Top Chunks Retrieved",
  },
  {
    role: "SKEPTIC",
    title: "Adversarial Reviewer",
    model: "Llama 3.1 8B (temp 0.2)",
    badge: "Adversarial Critique",
    badgeColor: "bg-emotional/20 text-emotional border-emotional/40",
    description:
      "Forbidden from summarizing praise. Actively interrogates every retrieved excerpt to extract acknowledged limitations, sample size gaps, and threats to validity.",
    stats: "Deterministic Extraction",
  },
  {
    role: "SYNTHESIZER",
    title: "The Lead Author",
    model: "Llama 3.3 70B (temp 0.7)",
    badge: "Thematic Synthesis",
    badgeColor: "bg-venus/20 text-venus-light border-venus/40",
    description:
      "Drafts a comprehensive, publication-grade literature review grouped by themes (not paper-by-paper), weaving in critique notes and citing inline.",
    stats: "Generative Prose Quality",
  },
  {
    role: "SUPERVISOR",
    title: "Hallucination Gatekeeper",
    model: "Llama 3.1 8B (temp 0.2)",
    badge: "Cyclic Guardrail",
    badgeColor: "bg-brandywine/30 text-tart border-brandywine",
    description:
      "Cross-references every claim against source excerpts. If ungrounded statements exist, rejects the draft and loops back with specific correction notes.",
    stats: "Max 2 Self-Correction Cycles",
  },
];

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "Zero Hallucinated Citations",
    description:
      "Never cites non-existent papers. If a claim cannot be mapped to real arXiv source passages, the Supervisor refuses to sign off on the draft.",
  },
  {
    icon: Flame,
    title: "63% Profiled Latency Reduction",
    description:
      "Engineered from 153s down to 57s through plain-text PDF parsing (50x faster), bge-small embeddings (2.7x faster), and engine pooling.",
  },
  {
    icon: GitBranch,
    title: "Self-Correcting Cyclic Graph",
    description:
      "Unlike rigid linear chains, Scholar-Agent runs on a LangGraph state machine where the Supervisor sends work backward to be rewritten.",
  },
  {
    icon: Layers,
    title: "Explainable Evidence Drawer",
    description:
      "Every single sentence in the final synthesis is underlined and linked to its exact source passage with semantic similarity scores.",
  },
  {
    icon: Cpu,
    title: "3x Compute & Model Tiering",
    description:
      "Routing deterministic extraction to 8B models while reserving 70B for generative prose cuts token costs and triples daily query capacity.",
  },
  {
    icon: Database,
    title: "Decoupled Storage Architecture",
    description:
      "Zero-config in-process ChromaDB for query-scoped vector retrieval paired with Supabase PostgreSQL for persistent user reviews.",
  },
];

const SAMPLE_QUERIES = [
  "Retrieval augmented generation hallucination in large language models",
  "Graph neural networks for molecular property prediction and drug discovery",
  "Diffusion models vs autoregressive models in multimodal generation",
  "State space models and Mamba architectures for long-sequence tasks",
];

export default function Landing() {
  const [searchVal, setSearchVal] = useState("");
  const navigate = useNavigate();

  function handleSearchSubmit(e) {
    e.preventDefault();
    if (!searchVal.trim()) return;
    navigate(`/research?q=${encodeURIComponent(searchVal)}`);
  }

  function handleSelectQuery(q) {
    navigate(`/research?q=${encodeURIComponent(q)}`);
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-tristesse text-white">
      {/* Background Decorative Glows */}
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[600px] w-[1000px] -translate-x-1/2 rounded-full bg-gradient-to-b from-brandywine/30 via-venus/10 to-transparent blur-3xl" />
      <div className="pointer-events-none absolute top-[700px] -left-48 h-[500px] w-[500px] rounded-full bg-emotional/10 blur-[120px]" />
      <div className="pointer-events-none absolute top-[1400px] -right-48 h-[600px] w-[600px] rounded-full bg-brandywine/20 blur-[140px]" />

      {/* Hero Section */}
      <section className="relative mx-auto max-w-7xl px-6 pt-12 pb-20 lg:pt-20 lg:pb-32">
        <div className="grid items-center gap-12 lg:grid-cols-12">
          {/* Left Column: Headline and Call-to-Action */}
          <div className="space-y-6 lg:col-span-7">
            <div className="inline-flex items-center gap-2 rounded-full border border-venus/30 bg-haunted/80 px-4 py-1.5 text-xs font-medium tracking-wide text-venus-light backdrop-blur-md">
              <Sparkles className="h-3.5 w-3.5 text-emotional" />
              <span>Multi-Agent Scientific Literature Review</span>
              <span className="rounded-full bg-emotional px-2 py-0.5 text-[10px] font-bold text-white">
                v2.0
              </span>
            </div>

            <h1 className="text-4xl font-extrabold leading-[1.15] tracking-tight sm:text-5xl lg:text-6xl">
              Academic reviews you can{" "}
              <span className="bg-gradient-to-r from-venus-light via-tart to-emotional bg-clip-text text-transparent">
                actually trust.
              </span>
            </h1>

            <p className="max-w-2xl text-base leading-relaxed text-tart/90 sm:text-lg">
              Generic LLMs invent fake citations and hallucinate statistics.{" "}
              <strong className="font-semibold text-white">Scholar-Agent</strong> coordinates four
              autonomous agents to search real arXiv pre-prints, critique methodology, synthesize
              thematic literature reviews, and mathematically verify every statement against source
              excerpts.
            </p>

            {/* Quick Search Launch Bar */}
            <form
              onSubmit={handleSearchSubmit}
              className="relative mt-8 flex max-w-xl flex-col gap-2 rounded-2xl border border-venus/20 bg-haunted/90 p-2 shadow-2xl backdrop-blur-xl sm:flex-row sm:items-center"
            >
              <div className="relative flex flex-1 items-center pl-3">
                <Search className="h-5 w-5 text-venus" />
                <input
                  type="text"
                  value={searchVal}
                  onChange={(e) => setSearchVal(e.target.value)}
                  placeholder="Enter any research topic or query..."
                  className="w-full bg-transparent px-3 py-2.5 text-sm text-white placeholder-tart/50 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="flex items-center justify-center gap-2 rounded-xl bg-emotional px-6 py-3 font-semibold text-white shadow-lg shadow-emotional/30 transition hover:bg-emotional-light active:scale-[0.98]"
              >
                <span>Synthesize</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            {/* Sample Queries */}
            <div className="pt-2">
              <p className="mb-2 text-xs font-medium uppercase tracking-wider text-tart/60">
                Or try a sample literature search:
              </p>
              <div className="flex flex-wrap gap-2">
                {SAMPLE_QUERIES.map((q, i) => (
                  <button
                    key={i}
                    onClick={() => handleSelectQuery(q)}
                    className="rounded-lg border border-haunted-light bg-haunted-dark/70 px-3 py-1 text-xs text-tart transition hover:border-venus/50 hover:bg-haunted hover:text-white"
                  >
                    {q.length > 45 ? q.slice(0, 45) + "…" : q}
                  </button>
                ))}
              </div>
            </div>

            {/* Key Trust Badges */}
            <div className="flex flex-wrap items-center gap-6 pt-4 text-xs font-medium text-tart/80">
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emotional" />
                <span>Live arXiv & Semantic Scholar Ingestion</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-venus" />
                <span>Zero Fabricated Citations</span>
              </div>
              <div className="flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-tart" />
                <span>Sentence-Level Evidence Audits</span>
              </div>
            </div>
          </div>

          {/* Right Column: Visual Product Showcase / Mockup Card */}
          <div className="lg:col-span-5">
            <div className="relative rounded-3xl border border-brandywine/40 bg-gradient-to-b from-haunted via-haunted-dark to-tristesse p-6 shadow-2xl shadow-brandywine/20">
              {/* Header inside Mockup */}
              <div className="flex items-center justify-between border-b border-haunted-light/40 pb-4">
                <div className="flex items-center gap-2">
                  <div className="h-3 w-3 rounded-full bg-emotional" />
                  <div className="h-3 w-3 rounded-full bg-venus" />
                  <div className="h-3 w-3 rounded-full bg-brandywine" />
                  <span className="ml-2 font-mono text-xs text-tart/70">research.langgraph.run</span>
                </div>
                <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  ✓ VERIFIED DRAFT
                </span>
              </div>

              {/* Simulated Agent Status Steps */}
              <div className="my-5 space-y-3">
                <div className="flex items-center justify-between rounded-xl border border-venus/20 bg-haunted-dark/80 p-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brandywine/40 text-venus">
                      <BookOpen className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-white">Librarian</div>
                      <div className="text-[11px] text-tart/70">Indexed 147 chunks from 8 arXiv PDFs</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-venus">0.6s / paper</span>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-venus/20 bg-haunted-dark/80 p-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emotional/20 text-emotional">
                      <Flame className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-white">The Skeptic</div>
                      <div className="text-[11px] text-tart/70">Found 14 threats to validity & small sample gaps</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-tart">Critique Log</span>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-venus/20 bg-haunted-dark/80 p-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-venus/20 text-venus-light">
                      <FileText className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-white">The Synthesizer</div>
                      <div className="text-[11px] text-tart/70">Generated thematic review with inline citations</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-venus-light">Llama 70B</span>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
                  <div className="flex items-center gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
                      <ShieldCheck className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-emerald-200">The Supervisor</div>
                      <div className="text-[11px] text-emerald-300/80">Every factual sentence matched to sources</div>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold text-emerald-400">VERIFIED</span>
                </div>
              </div>

              {/* Sample Output Snippet */}
              <div className="rounded-xl border border-haunted-light bg-haunted-dark/90 p-4">
                <div className="mb-2 flex items-center justify-between text-xs text-tart/60">
                  <span>Synthesized Review Preview</span>
                  <span className="text-emotional">Click sentence for proof</span>
                </div>
                <p className="text-xs leading-relaxed text-tart">
                  "Recent advances in retrieval-augmented models demonstrate substantial gains in
                  factual recall{" "}
                  <span className="rounded bg-brandywine/40 px-1 py-0.5 text-venus underline decoration-venus/60 decoration-dotted">
                    (Lewis et al., 2020)
                  </span>
                  ; however, benchmark evaluations highlight persistent degradation under high-noise
                  distractor passages..."
                </p>
                <div className="mt-3 flex items-center justify-between pt-2 text-[11px] text-tart/70">
                  <span className="font-mono text-emerald-400">⚡ 57s End-to-End Latency</span>
                  <Link
                    to="/research"
                    className="flex items-center gap-1 font-semibold text-emotional hover:underline"
                  >
                    Open Live App <ChevronRight className="h-3 w-3" />
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Metrics / Performance Banner */}
      <section className="border-y border-haunted bg-haunted/40 py-10 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-6">
          <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
            <div className="border-l-2 border-emotional pl-4">
              <div className="text-3xl font-extrabold text-white">63%</div>
              <div className="text-xs uppercase tracking-wider text-emotional">Latency Reduction</div>
              <div className="mt-1 text-xs text-tart/70">153s down to 57s via profiled parsing</div>
            </div>
            <div className="border-l-2 border-venus pl-4">
              <div className="text-3xl font-extrabold text-white">3x</div>
              <div className="text-xs uppercase tracking-wider text-venus">Compute Efficiency</div>
              <div className="mt-1 text-xs text-tart/70">Model routing between 70B & 8B</div>
            </div>
            <div className="border-l-2 border-brandywine pl-4">
              <div className="text-3xl font-extrabold text-white">100%</div>
              <div className="text-xs uppercase tracking-wider text-tart">Auditable Citations</div>
              <div className="mt-1 text-xs text-tart/70">Sentence-level Evidence mapping</div>
            </div>
            <div className="border-l-2 border-tart pl-4">
              <div className="text-3xl font-extrabold text-white">0</div>
              <div className="text-xs uppercase tracking-wider text-white">Fabrications Allowed</div>
              <div className="mt-1 text-xs text-tart/70">Adversarial gate with retry loop</div>
            </div>
          </div>
        </div>
      </section>

      {/* The 4-Agent Architecture Section */}
      <section className="relative mx-auto max-w-7xl px-6 py-24">
        <div className="text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-venus/30 bg-haunted/60 px-3.5 py-1 text-xs font-semibold uppercase tracking-wider text-venus-light">
            <GitBranch className="h-3.5 w-3.5 text-emotional" />
            <span>The Multi-Agent Committee</span>
          </div>
          <h2 className="mt-4 text-3xl font-extrabold sm:text-4xl">
            Why Single-Prompt AI Fails & How Our 4 Agents Succeed
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-tart/80">
            A single prompt telling an LLM to "summarize, critique, write, and verify" does all four
            poorly. Scholar-Agent breaks research into strict functional nodes orchestrated with
            LangGraph.
          </p>
        </div>

        <div className="mt-16 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {AGENTS.map((agent, i) => (
            <div
              key={i}
              className="group relative flex flex-col justify-between rounded-2xl border border-haunted-light bg-haunted/70 p-6 shadow-lg transition duration-300 hover:-translate-y-1 hover:border-venus/50 hover:bg-haunted hover:shadow-xl hover:shadow-brandywine/10"
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-bold tracking-widest text-emotional">
                    AGENT {String.fromCharCode(65 + i)}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${agent.badgeColor}`}
                  >
                    {agent.badge}
                  </span>
                </div>

                <h3 className="mt-4 text-xl font-bold text-white">{agent.role}</h3>
                <p className="text-xs font-medium text-venus-light">{agent.title}</p>
                <div className="mt-1 text-[11px] font-mono text-tart/60">{agent.model}</div>

                <p className="mt-4 text-sm leading-relaxed text-tart/90">{agent.description}</p>
              </div>

              <div className="mt-6 border-t border-haunted-light/60 pt-4">
                <span className="text-xs font-medium text-tart/80">
                  Key Metric: <strong className="text-white">{agent.stats}</strong>
                </span>
              </div>
            </div>
          ))}
        </div>

        {/* Cyclic Loop Callout Banner */}
        <div className="mt-10 rounded-2xl border border-brandywine/50 bg-gradient-to-r from-haunted-surface via-haunted to-haunted-surface p-6 shadow-xl lg:p-8">
          <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-emotional">
                <ShieldCheck className="h-4 w-4" />
                <span>The Cyclic Self-Correction Edge</span>
              </div>
              <h3 className="text-xl font-bold text-white sm:text-2xl">
                The Supervisor can send work backwards.
              </h3>
              <p className="max-w-3xl text-sm leading-relaxed text-tart/90">
                Most AI pipelines are linear DAGs (Directed Acyclic Graphs)—if the model hallucinates
                at the end, the error ships. In Scholar-Agent, when the Supervisor spots an unsupported
                claim, it re-routes the graph back to the Synthesizer with line-by-line correction
                notes to revise the draft before delivery.
              </p>
            </div>
            <Link
              to="/research"
              className="shrink-0 rounded-xl bg-emotional px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-emotional/25 transition hover:bg-emotional-light"
            >
              Test The Pipeline
            </Link>
          </div>
        </div>
      </section>

      {/* Feature Grid ("Features That Feel Like Home") */}
      <section className="border-t border-haunted bg-haunted-surface/40 py-24">
        <div className="mx-auto max-w-7xl px-6">
          <div className="text-center">
            <h2 className="text-3xl font-extrabold sm:text-4xl">
              Engineered for Scientific Rigor
            </h2>
            <p className="mx-auto mt-3 max-w-2xl text-tart/80">
              Every design decision—from plain-text PDF extraction to separate quota buckets—was
              profiled and measured against real research papers.
            </p>
          </div>

          <div className="mt-16 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((feature, idx) => {
              const Icon = feature.icon;
              return (
                <div
                  key={idx}
                  className="rounded-2xl border border-haunted-light bg-haunted/60 p-7 transition hover:border-venus/40 hover:bg-haunted"
                >
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-brandywine/30 text-venus">
                    <Icon className="h-6 w-6 text-venus-light" />
                  </div>
                  <h3 className="mt-5 text-lg font-bold text-white">{feature.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-tart/85">
                    {feature.description}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Call to Action Section */}
      <section className="relative mx-auto max-w-7xl px-6 py-24">
        <div className="relative overflow-hidden rounded-3xl border border-venus/30 bg-gradient-to-b from-haunted via-brandywine/20 to-haunted-dark p-10 text-center shadow-2xl lg:p-16">
          <div className="pointer-events-none absolute -top-24 left-1/2 h-72 w-96 -translate-x-1/2 rounded-full bg-emotional/20 blur-3xl" />
          
          <h2 className="text-3xl font-extrabold tracking-tight sm:text-5xl">
            Ready to generate literature reviews{" "}
            <span className="bg-gradient-to-r from-emotional via-venus-light to-tart bg-clip-text text-transparent">
              without hallucination?
            </span>
          </h2>
          <p className="mx-auto mt-4 max-w-2xl text-base text-tart/90 sm:text-lg">
            Experience the multi-agent committee in action. Search arXiv, inspect the adversarial
            critiques, and download verified literature reviews in PDF, Markdown, and BibTeX.
          </p>

          <div className="mt-8 flex flex-col items-center justify-center gap-4 sm:flex-row">
            <Link
              to="/research"
              className="flex items-center gap-2 rounded-xl bg-emotional px-8 py-3.5 font-bold text-white shadow-xl shadow-emotional/30 transition hover:bg-emotional-light hover:scale-105 active:scale-100"
            >
              <span>Launch Scholar-Agent</span>
              <ArrowRight className="h-5 w-5" />
            </Link>
            <Link
              to="/history"
              className="rounded-xl border border-haunted-light bg-haunted px-6 py-3.5 font-semibold text-tart transition hover:border-venus hover:text-white"
            >
              View Research History
            </Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-haunted-light/40 bg-tristesse py-12 text-sm text-tart/70">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-6 px-6 sm:flex-row">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emotional text-xs font-bold text-white">
              S
            </div>
            <span className="font-bold tracking-tight text-white">Scholar-Agent</span>
            <span className="text-xs text-tart/50">— Autonomous Academic Synthesis</span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs">
            <Link to="/" className="hover:text-white">
              Home
            </Link>
            <Link to="/research" className="hover:text-white">
              Research Workspace
            </Link>
            <Link to="/history" className="hover:text-white">
              History
            </Link>
            <a
              href="https://arxiv.org"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 hover:text-white"
            >
              arXiv API <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href="https://www.semanticscholar.org"
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 hover:text-white"
            >
              Semantic Scholar <ExternalLink className="h-3 w-3" />
            </a>
          </div>

          <div className="text-xs text-tart/50">
            Powered by LangGraph, FastAPI, and Groq.
          </div>
        </div>
      </footer>
    </div>
  );
}
