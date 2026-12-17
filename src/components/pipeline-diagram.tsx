import { PIPELINE_NAMES, type PipelineName } from "@/lib/pipelines";

type Stage = { name: string; detail: string };

const KEYWORD: Stage = { name: "Keyword search", detail: "Full-text search over every chunk of a person's record, ranked by BM25" };
const VECTOR: Stage = { name: "Vector search", detail: "Embedding similarity between the search and every chunk" };
const FUSE: Stage = { name: "Fuse rankings", detail: "Reciprocal rank fusion of the keyword and vector rankings" };
const RERANK: Stage = { name: "Rerank", detail: "A reranker reads each of the top 100 people's whole record" };
const CRITERIA: Stage = {
  name: "Criteria search",
  detail:
    "A language model turns the search into criteria such as level, years and industry, matched against work history, company records and companies named in notes",
};
const MERGE: Stage = {
  name: "Merge rankings",
  detail: "Reciprocal rank fusion of the criteria and vector rankings, the criteria ranking counting twice, so people found by both rank higher",
};
const CHECK_HAIKU: Stage = {
  name: "Criteria check (Haiku)",
  detail: "Claude Haiku reads each of the top people's whole record and passes or fails them on every criterion, quoting the record",
};
const CHECK_SONNET: Stage = {
  name: "Criteria check (Sonnet)",
  detail: "Claude Sonnet reads each of the top people's whole record and passes or fails them on every criterion, quoting the record",
};
const CHECK_DEEPSEEK: Stage = {
  name: "Criteria check (DeepSeek)",
  detail:
    "DeepSeek V4.1 Flash, thinking at high effort, reads each of the top people's whole record and passes or fails them on every criterion, quoting the record",
};

// The stages of each pipeline, in order. Stages in one inner list run side by side.
const PIPELINE_STAGES: Record<PipelineName, Stage[][]> = {
  keyword: [[KEYWORD]],
  vector: [[VECTOR]],
  hybrid: [[KEYWORD, VECTOR], [FUSE]],
  hybrid_rerank: [[KEYWORD, VECTOR], [FUSE], [RERANK]],
  funnel: [[CRITERIA, VECTOR], [MERGE]],
  full_funnel_haiku: [[CRITERIA, VECTOR], [MERGE], [CHECK_HAIKU]],
  full_funnel_sonnet: [[CRITERIA, VECTOR], [MERGE], [CHECK_SONNET]],
  full_funnel_deepseek: [[CRITERIA, VECTOR], [MERGE], [CHECK_DEEPSEEK]],
};

// How the run's pipelines build on one another: each row is one pipeline and its stages. A stored
// run can name a pipeline this version of the site does not have, such as one since renamed; the
// tables still score it, and the diagram names it as not drawn rather than failing the page.
export function PipelineDiagram({ pipelines }: { pipelines: { pipeline: string; label: string }[] }) {
  const rows = pipelines.flatMap(({ pipeline, label }) => {
    const known = PIPELINE_NAMES.find((name) => name === pipeline);
    return known ? [{ pipeline, label, stages: PIPELINE_STAGES[known] }] : [];
  });
  const notDrawn = pipelines.filter(({ pipeline }) => !rows.some((row) => row.pipeline === pipeline));
  const used = [...new Set(rows.flatMap((row) => row.stages.flat()))];

  return (
    <div>
      <ol className="space-y-3">
        {rows.map(({ pipeline, label, stages }) => (
          <li key={pipeline} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
            <span className="w-36 shrink-0 text-sm font-medium">{label}</span>
            <div className="flex flex-wrap items-center gap-y-2">
              <span className="hidden items-center sm:flex">
                <StageChip name="Search" muted />
                <Connector />
              </span>
              {/* A line keeps its connector with the step after it, so a row that wraps on a phone
                  starts its second line with the line into that step. */}
              {stages.map((step, i) => (
                <span key={step.map((stage) => stage.name).join()} className="flex items-center">
                  {i > 0 && <Connector />}
                  <span className="flex flex-col gap-1.5">
                    {step.map((stage) => (
                      <StageChip key={stage.name} name={stage.name} />
                    ))}
                  </span>
                </span>
              ))}
              <span className="hidden items-center sm:flex">
                <Connector />
                <StageChip name="Ranked people" muted />
              </span>
            </div>
          </li>
        ))}
      </ol>
      {notDrawn.length > 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          Not drawn: {notDrawn.map((pipeline) => pipeline.label).join(", ")}, whose stages this version of the site
          does not list.
        </p>
      )}
      <dl className="mt-6 grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
        {used.map((stage) => (
          <div key={stage.name}>
            <dt className="inline font-medium">{stage.name}: </dt>
            <dd className="inline text-muted-foreground">{stage.detail}.</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function StageChip({ name, muted = false }: { name: string; muted?: boolean }) {
  return (
    <span
      className={`rounded-md border px-2.5 py-1 text-xs whitespace-nowrap ${
        muted ? "border-dashed text-muted-foreground" : "border-primary/30 bg-primary/5 text-foreground"
      }`}
    >
      {name}
    </span>
  );
}

// A short line between stages. Its moving sheen is the diagram's one decoration, and it stays
// still for readers who ask for reduced motion.
function Connector() {
  return (
    <>
      <span aria-hidden="true" className="pipeline-flow mx-1.5 h-px w-3 shrink-0 sm:mx-2 sm:w-5" />
      <span className="sr-only">then</span>
    </>
  );
}
